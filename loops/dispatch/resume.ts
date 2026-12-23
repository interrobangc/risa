// The dispatcher's resume steps (moved from loops/dispatch.mjs): the pin bump, the resume
// after a limit, the finish of a landed topic, and the land-idle backstop.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { commandUnder } from "./dispatch-context.ts";
import { SWAP_ERROR, landingUnder } from "./drain-core.ts";
import { JournalDown, journalOf, landingPids } from "../landing/journal-store.ts";
import {
  applyFinish,
  failedKey,
  finishDecision,
  finishPick,
  gatherFinish,
  landedWithCode,
} from "../landing/finish.ts";
import { doneFlags, landedTopics } from "../landing/landed.ts";
import { LAND_IDLE_SESSION, gatherLandIdle, landIdleDecide } from "../landing/land-idle.ts";
import { workOffWhy } from "./keep-alive.ts";
import { listHubRecords, putHubRecord } from "../store/hub-kinds.ts";
import { newestOf } from "../shared/versions.ts";
import { pinBumpBrief, pinBumpDue, pinMarkKey, pinName, noticesAside } from "../fleet/door.ts";
import { listMessages, markDone, ownMailbox } from "../messaging/door.ts";
import { resumeDecision, resumingOf, sessionOfBranch } from "./resume-decision.ts";
import { clearStalled, readReadings } from "../usage/door.ts";
import { branchKinds, loadConfig, toolCmd } from "../config/config.ts";
import { HERE, launchBin } from "./base.ts";
import { alive, projectName, readState, updateState } from "./state.ts";
import { endSession, run } from "./run.ts";
import { releaseScript } from "../sessions/release-script.ts";
import { machineOf } from "./facts.ts";
import { openHotfix } from "./steps.ts";
import { DRAIN_SESSION } from "./drain.ts";
import type { pathsOf } from "./state.ts";
import type { Tell } from "./steps.ts";
import type { gather } from "./facts.ts";
import type { Drain } from "./drain-core.ts";
import type { RotationGates } from "./dispatch-context.ts";
import type { LandIdleAction } from "../landing/land-idle.ts";
import { isSafe } from "../landing/releases.ts";
import type { Release } from "../landing/releases.ts";
import type { ResumeDecision, ResumeJournal } from "./resume-decision.ts";
import type { Journal } from "../landing/journal-store.ts";
import { kindOfName, topicOfName } from "../roles/door.ts";

// ---- the pin bump ---------------------------------------------------------------

/** The marks' hub record kind. */
const PIN_BUMP_KIND = "pin-bump";

/** The hub's `pin-bump` marks, read and written (injected in tests). */
export type PinMarks = {
  list: (opts: { env: NodeJS.ProcessEnv }) => { key: string; record: any }[];
  put: (args: { key: string; record: any; at: string; env: NodeJS.ProcessEnv }) => unknown;
};

/** The hub's `pin-bump` marks, through loops/store/hub-kinds.ts. */
export const hubPinMarks: PinMarks = {
  list: ({ env }) => listHubRecords({ kind: PIN_BUMP_KIND, env }),
  put: ({ key, record, at, env }) => putHubRecord({ kind: PIN_BUMP_KIND, key, record, at, env }),
};

/** A pin bump's hotfix session and worktree (`hotfix-pin-v0-2-0`, pinName's form). */
const pinHotfix = (name: string) => /^pin-v\d/.test(topicOfName(name, "hotfix") ?? "");

/** Why the tick's gates hold the pin bump, or null: the urgent hotfix's, less the lane cap. */
function pinHeldWhy(facts: ReturnType<typeof gather>["facts"]): string | null {
  if (facts.paused) return "the dispatcher is paused";
  const workOff = workOffWhy(facts.work);
  if (workOff) return workOff;
  if (facts.drain && facts.drain.state !== "normal")
    return `usage is ${facts.drain.state}: ${facts.drain.why}`;
  return facts.busy ? "the machine is busy" : null;
}

/**
 * Why another pin bump stops NAME's, or null: a pin hotfix live here (one whose liveness can't be
 * read counts), or another version's worktree with changes or commits not on TRUNK. NAME's own
 * leftover worktree doesn't: its opening reuses it.
 */
function pinRunningWhy(facts: ReturnType<typeof gather>["facts"], name: string, trunk: string) {
  const live = facts.sessions.find((s) => pinHotfix(s.name) && (s.live || s.unknown));
  if (live) return `${live.name} is live`;
  for (const w of facts.worktrees) {
    if (!pinHotfix(w.name) || w.name === `hotfix-${name}`) continue;
    const changes = run("git", ["-C", w.dir, "status", "--porcelain"]);
    const ahead = run("git", ["-C", w.dir, "rev-list", "--count", `${trunk}..HEAD`]);
    if (!changes.ok || !ahead.ok)
      return `${w.name}'s worktree couldn't be read (${(changes.ok ? ahead : changes).err.split("\n").pop()})`;
    if (changes.out || ahead.out !== "0") return `${w.name}'s worktree holds unlanded work`;
  }
  return null;
}

/**
 * A project pinning `risaVersion` below the newest safe Risa release on the hub, with no mark
 * holding that version back: opens the hotfix `pin-v<x>-<y>-<z>` on the bump's brief (openHotfix),
 * then marks the version on the hub. Run only where the home gate lets work start; held by the
 * pause, the work switch, the usage limit and the load gate (pinHeldWhy), and by another pin bump
 * still running (pinRunningWhy), each one line. Nothing is queued, so what opens is the newest
 * safe release at that moment. A failed opening writes no mark (a later tick tries again) and is
 * told to the coordinator once. A down hub logs one line and skips the step. Each tick first sets
 * the mailbox's Risa release notices aside (setNoticesAside): this step alone answers them.
 * Returns whether it opened one.
 */
export function pinStep(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  {
    env,
    out,
    list,
    marks,
    tell,
  }: {
    env: NodeJS.ProcessEnv;
    out: (l: string) => void;
    list: (opts: { env: NodeJS.ProcessEnv }) => Release[];
    marks: PinMarks;
    tell: Tell;
  },
): boolean {
  let config;
  try {
    config = loadConfig({ env }).config;
  } catch (e) {
    out(`resume: the config failed to load: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
  const pin = config.risaVersion ? String(config.risaVersion) : null;
  const self = config.tool?.self === true;
  // A project with no pin (or Risa's own) has no pin bump: the hub isn't read for it.
  if (!pin || self) return false;
  const { now } = g.facts;
  const project = projectName(env);
  let version;
  try {
    const newest = newestOf("risa", list({ env }), isSafe);
    setNoticesAside(p, { pin, newest: newest?.version ?? null, env, out, now });
    version = pinBumpDue({
      project,
      pin,
      newest: newest?.version ?? null,
      marks: marks.list({ env }).map((r) => r.record),
      self,
      now,
    });
  } catch (e) {
    out(`pin bump skipped: couldn't read the hub (${e instanceof Error ? e.message : String(e)})`);
    return false;
  }
  const name = version ? pinName(version) : null;
  const key = name ? `pin:${name}` : null;
  forgetPinTells(p, key);
  if (!version || !name || !key || !project) return false;
  const why = pinHeldWhy(g.facts) ?? pinRunningWhy(g.facts, name, branchKinds(config).trunk);
  if (why) {
    out(`pin bump to v${version} not opened: ${why}`);
    return false;
  }
  const opened = openHotfix(
    p,
    {
      name,
      by: "coordinator",
      what: `the pin bump (${pin} to ${version})`,
      brief: pinBumpBrief(version, pin),
      key,
    },
    { bin: launchBin({ main: p.main, env }), tell, out, now },
  );
  if (!opened) return false;
  forgetPinTells(p, null);
  const at = new Date(now).toISOString();
  try {
    marks.put({
      key: pinMarkKey(project, version),
      record: { project, version, from: pin, machine: machineOf(env), at },
      at,
      env,
    });
  } catch (e) {
    out(
      `pin bump: hotfix-${name} opened, but its mark wasn't written (${e instanceof Error ? e.message : String(e)})`,
    );
  }
  return true;
}

/**
 * Marks done every Risa release notice in the project's own mailbox (pin-bump.ts noticesAside),
 * one line each naming the release that answers it: the pin bump alone acts on releases, so no
 * backlog or coordinator session takes a notice, and after an outage none is acted on one by
 * one (RISA-3910, RISA-3912). An unreadable mailbox is one line; the pin bump goes on.
 */
function setNoticesAside(
  p: ReturnType<typeof pathsOf>,
  {
    pin,
    newest,
    env,
    out,
    now,
  }: { pin: string; newest: string | null; env: NodeJS.ProcessEnv; out: (l: string) => void; now: number },
) {
  const dir = ownMailbox(p.main, env);
  let aside;
  try {
    aside = noticesAside({ messages: listMessages(dir, { now }), pin, newest });
  } catch (e) {
    out(`release notices not read: ${e instanceof Error ? e.message : String(e)}`);
    return;
  }
  for (const n of aside) {
    try {
      markDone(dir, n.id, now);
      out(`release notice ${n.id} (v${n.version}) set aside: ${n.why}`);
    } catch (e) {
      out(
        `release notice ${n.id} (v${n.version}) not set aside: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
}

/** Forgets the failed openings told to the coordinator (tellOnce's `pin:` keys), less KEEP. */
function forgetPinTells(p: ReturnType<typeof pathsOf>, keep: string | null) {
  const gone = Object.keys(readState(p.state).coordinatorTold ?? {}).filter(
    (k) => k.startsWith("pin:") && k !== keep,
  );
  if (gone.length)
    updateState(p.state, (s) => {
      for (const k of gone) delete s.coordinatorTold?.[k];
    });
}

// ---- the resume after a limit -----------------------------------------------------

/** Files one report under the drain's session. Returns whether it was filed. */
function fileReport(
  p: ReturnType<typeof pathsOf>,
  env: NodeJS.ProcessEnv,
  text: string,
  out: (l: string) => void,
) {
  const r = run(
    "node",
    [
      join(HERE, "commands", "ask-front.ts"),
      "ask",
      "--topic",
      "dispatch",
      "--report",
      text,
      "--session",
      DRAIN_SESSION,
    ],
    { cwd: p.main, env: { ...env, RISA_ASKS_DIR: p.asks } },
  );
  if (!r.ok) out(`resume: filing the report failed: ${(r.err || r.out).split("\n").pop()}`);
  return r.ok;
}

/**
 * The resume's decision, and its claims and marks applied (before the pick, so a claimed
 * session is never a death the reopen rule counts). Returns the decision and the sessions
 * the pick leaves to it. The landing journals come through the journal store (JOURNAL, the
 * tests'; default journalOf on P's landing folder). A journal that can't be read (JournalDown)
 * is never taken as "no landing": every claimed session, and every one claimed this tick,
 * waits as one with a landing marker does (none ended or reopened), and one line says why.
 */
export function resumePrep(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  drain: Drain,
  {
    dryRun,
    env,
    out,
    lanes,
    journal,
  }: {
    dryRun: boolean;
    env: NodeJS.ProcessEnv;
    out: (l: string) => void;
    lanes?: string[];
    journal?: Pick<Journal, "list">;
  },
) {
  const now = g.facts.now;
  // Away from the home (lanes given): this machine's claimed lanes' sessions only; every other
  // mark and claim is left as it was, for the home to resume.
  const mine = (s: string) => !lanes || lanes.some((t) => s === `prd-${t}` || s === `plan-${t}`);
  const allClaimed = readState(p.state).resume?.claimed ?? {};
  const claimed = Object.fromEntries(Object.entries(allClaimed).filter(([s]) => mine(s)));
  const marks = readReadings(p.usage)
    .filter((r) => r?.stalled && typeof r.stalled === "object" && mine(String(r.session)))
    .map((r) => ({ session: String(r.session), stalled: r.stalled! }));
  if (!marks.length && !Object.keys(claimed).length)
    return Object.keys(allClaimed).length
      ? {
          decision: {
            claim: [],
            clear: [],
            report: null,
            drop: [],
            acts: [],
            waits: [],
            reports: [],
          } as ResumeDecision,
          resuming: new Set(Object.keys(allClaimed)),
        }
      : null;
  let table: Map<number, { ppid: number; args: string }> | null = null;
  try {
    table = g.processes();
  } catch (e) {
    // commands: null below
    out(`resume: the process list couldn't be read: ${e instanceof Error ? e.message : String(e)}`);
  }
  const landing: Set<string> = new Set();
  let journals: ReturnType<Journal["list"]> = [];
  try {
    journals = (journal ?? journalOf({ env: { ...env, RISA_LANDING_DIR: p.landing } })).list();
  } catch (e) {
    if (!(e instanceof JournalDown)) throw e;
    // Never "no landing": every session the resume holds or claims now waits this tick.
    for (const s of Object.keys(claimed)) landing.add(s);
    for (const m of marks) landing.add(m.session);
    out(
      `resume: the landing journal couldn't be read, so no claimed session is ended or reopened this tick: ${e.message}`,
    );
  }
  const journalPids = landingPids(journals);
  const held: ResumeJournal[] = [];
  for (const j of journals) {
    const branch = String(j.branch ?? "");
    const s = sessionOfBranch(branch);
    if (!s) continue;
    landing.add(s);
    const pid = Number(j.pid);
    const runs = Number.isInteger(pid) && pid > 0 && (table ? table.has(pid) : alive(pid));
    held.push({ session: s, branch, started: j.started == null ? null : String(j.started), live: runs });
  }
  const commands: Set<string> | null = table ? new Set() : null;
  for (const r of g.records) {
    if (!r.live || !r.record.pid || !table) continue;
    if (landingUnder(r.record.pid, table, journalPids)) landing.add(r.name);
    if (commandUnder(r.record.pid, table)) commands?.add(r.name);
  }
  const d = resumeDecision({
    marks,
    sessions: g.records
      .filter((r: (typeof g.records)[number]) => mine(r.name))
      .map((r: (typeof g.records)[number]) => ({
        name: r.name,
        live: r.live,
        managed: r.record.managed === true,
        pid: r.record.pid ?? null,
        started: r.record.started ?? null,
        rotating: r.record.rotating === true,
        rotatingAt: r.rotatingAt,
        cli: r.record.cli ?? null,
      })),
    worktrees: g.facts.worktrees,
    rows: g.facts.rows,
    claimed,
    landing,
    journals: held,
    commands,
    drain,
    ownDrains: g.facts.ownDrains,
    paused: g.facts.paused,
    now,
  });
  const clear = (session: string) => {
    try {
      clearStalled(p.usage as string, session);
    } catch (e) {
      out(`resume: clearing ${session}'s stall mark failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  if (dryRun) {
    for (const c of d.claim)
      out(`resume: would claim ${c.session} (stalled on a limit; its reset has passed)`);
    for (const x of d.drop) out(`resume: would drop ${x.session} (${x.why})`);
    if (d.report) out(`resume: would report ${d.report.sessions.join(", ")} (opened by hand, never resumed)`);
    for (const r of d.reports)
      out(
        `resume: would report ${r.session} (a dead landing journal for ${r.journal.branch}: land --resume)`,
      );
  } else {
    // The claim is written before the mark goes, so neither a crash nor a failed write loses it.
    if (d.claim.length || d.drop.length)
      updateState(p.state, (s) => {
        const c = { ...s.resume?.claimed };
        for (const x of d.claim) c[x.session] = x.claim;
        for (const x of d.drop) delete c[x.session];
        s.resume = { ...s.resume, claimed: c };
      });
    for (const x of d.claim) {
      clear(x.session);
      out(
        x.claim.error === SWAP_ERROR
          ? `resume: claimed ${x.session} (ended by the account swap: resumed at once on the current account)`
          : `resume: claimed ${x.session} (stalled on a limit, ${x.claim.error}; its reset has passed)`,
      );
    }
    for (const x of d.drop) out(`resume: dropped ${x.session} (${x.why})`);
    for (const session of d.clear) clear(session);
    if (d.report && fileReport(p, env, d.report.text, out)) {
      for (const session of d.report.sessions) clear(session);
      out(`resume: reported ${d.report.sessions.join(", ")} (opened by hand, never resumed)`);
    }
    for (const r of d.reports) {
      if (!fileReport(p, env, r.text, out)) continue;
      // Recorded once filed, so this journal is never reported again (a failed filing retries).
      updateState(p.state, (s) => {
        const c = s.resume?.claimed?.[r.session];
        if (c) c.journalReported = r.journal;
      });
      out(`resume: reported ${r.session} (a dead landing journal for ${r.journal.branch}: land --resume)`);
    }
  }
  for (const w of d.waits) out(`resume: ${w.session} waits (${w.why})`);
  // The claims left aside stay the resume's: the pick leaves those sessions to it as before.
  const resuming = resumingOf(claimed, d);
  for (const s of Object.keys(allClaimed)) if (!mine(s)) resuming.add(s);
  return { decision: d, resuming };
}

/**
 * Wakes the session of WORKTREE (a folder of .loops) after a usage limit, in the background
 * (offload-runner-0): open-session.ts chooses its command with the carry-on prompt, from the
 * release launchBin names; a dead headless record with its conversation comes back with
 * `--bg --resume` (session.sh --headless --resume), one without starts a fresh headless session.
 * Only a headless choice runs: a live one (attach) or a tab command is refused, never a tab.
 */
export function wake(p: ReturnType<typeof pathsOf>, worktree: string, env: NodeJS.ProcessEnv) {
  const bin = launchBin({ main: p.main, env });
  const opts = { cwd: p.main, env: { ...env, RISA_SESSIONS_DIR: p.sessions } };
  const chose = run(
    "node",
    [join(bin, "sessions", "open-session.ts"), join(p.loops, worktree), "--carry-on"],
    opts,
  );
  if (!chose.ok) return chose;
  let choice: { session?: string; mode?: string; command?: string; headless?: boolean };
  try {
    choice = JSON.parse(chose.out);
  } catch (e) {
    return {
      ok: false,
      code: null,
      out: "",
      err: `open-session.ts's choice isn't JSON: ${(e as Error).message}`,
    };
  }
  if (choice.headless !== true || !choice.command)
    return {
      ok: false,
      code: null,
      out: "",
      err: `${choice.session ?? worktree} has no background launch (${choice.mode === "attach" ? "it is live" : `its open is ${choice.mode ?? "unknown"}`})`,
    };
  const r = run("bash", ["-c", choice.command], opts);
  return r.ok
    ? {
        ...r,
        out: `woken in the background (${choice.mode === "resume" ? "resuming its conversation" : "a fresh session"})`,
      }
    : r;
}

/** The resume's acts: TERM or KILL a live stalled session, or reopen one. Returns whether it acted. */
export function resumeActs(
  p: ReturnType<typeof pathsOf>,
  d: ResumeDecision,
  {
    now,
    out,
    env,
    headless,
  }: { now: number; out: (l: string) => void; env: NodeJS.ProcessEnv; headless: Set<string> },
) {
  let acted = false;
  for (const a of d.acts) {
    acted = true;
    if (a.type === "end") {
      const sent = endSession(p, env, {
        name: a.session,
        pid: a.pid,
        headless: headless.has(a.session),
        signal: "SIGTERM",
      });
      updateState(p.state, (s) => {
        const c = s.resume?.claimed?.[a.session];
        if (c) c.termPid = a.pid;
        if (c) c.termAt = now;
      });
      out(`resume: ended ${a.session} (pid ${a.pid}, ${sent}): resumed once it has ended`);
    } else if (a.type === "kill" && headless.has(a.session)) {
      const sent = endSession(p, env, { name: a.session, pid: a.pid, headless: true, signal: "SIGKILL" });
      out(`resume: ${a.session} outlived its stop: stopped it again (pid ${a.pid}, ${sent})`);
    } else if (a.type === "kill") {
      endSession(p, env, { name: a.session, pid: a.pid, headless: false, signal: "SIGKILL" });
      out(`resume: ${a.session} ignored TERM: killed it (pid ${a.pid})`);
    } else {
      const r = wake(p, a.worktree, env);
      // Never counted. The claim goes once its session started; one that never did is retried.
      if (r.ok)
        updateState(p.state, (s) => {
          delete s.resume?.claimed?.[a.session];
        });
      const last = (r.err || r.out).split("\n").pop() || "ok";
      out(
        `  ${a.session}: ${r.ok ? last : `it didn't start (failed (exit ${r.code ?? "timeout"}): ${last}); a later tick retries`}`,
      );
    }
  }
  return acted;
}

// ---- the finish of a landed topic --------------------------------------------------

/**
 * The finish step: gathers each landed topic's facts, decides, picks one, and acts
 * on it (or, dry, prints what it would do). Returns whether it acted.
 */
export function finishStep(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  drain: Drain,
  { dryRun, env, out }: { dryRun: boolean; env: NodeJS.ProcessEnv; out: (l: string) => void },
) {
  const paused = g.facts.paused;
  const draining = drain.state !== "normal";
  if (paused || draining) return false;
  const kinds = branchKinds();
  const rows: { topic: string; flags: string[] }[] = g.facts.rows;
  const standing = new Set(rows.filter((r) => r.flags?.includes("standing")).map((r) => r.topic));
  const worktreeOf = new Map(
    g.facts.worktrees.flatMap((w) => {
      const t = kinds.nameOf(w.branch, "prd");
      return t && !t.includes("/") ? [[t, w.name]] : [];
    }),
  );
  const slots: Set<string> = new Set();
  const slotDir = join(p.loops, ".slots");
  for (const n of existsSync(slotDir) ? readdirSync(slotDir) : [])
    try {
      slots.add(readFileSync(join(slotDir, n, "name"), "utf8").trim());
    } catch (e) {
      // fallback: no name file, or a stray file among the slots: not a slot
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR")
        out(`resume: slot ${n} couldn't be read: ${e instanceof Error ? e.message : String(e)}`);
    }
  const open = (t: string) => "flags" in doneFlags(rows, t);
  // Row order first, then the worktrees and slots no row names.
  const topics = [
    ...new Set([
      ...rows.map((r) => r.topic),
      ...[...worktreeOf.keys()].sort(),
      ...[...slots].filter((n) => n && kindOfName(n) !== "plan" && !n.includes("/")).sort(),
    ]),
  ].filter((t) => !standing.has(t) && (worktreeOf.has(t) || slots.has(t) || open(t)));
  const reported = readState(p.state).finish?.reported ?? [];
  const trunk = env.TRUNK || kinds.trunk;
  const plain = landedTopics(p.main, topics, trunk, { rows });
  const code = landedWithCode(
    p.main,
    topics.filter((t) => !plain[t]),
    trunk,
  );
  const landedOnes = topics.filter((t) => plain[t] || code[t]);
  // Only gatherFinish reads the table, so ps runs only when a landed topic needs it (RISA-3677).
  let table: Map<number, { ppid: number; args: string }> | undefined;
  if (landedOnes.length)
    try {
      table = g.processes();
    } catch (e) {
      // gatherFinish reads it itself
      out(`resume: the process list couldn't be read: ${e instanceof Error ? e.message : String(e)}`);
    }
  const candidates = landedOnes.map((topic) => {
    const facts = gatherFinish(topic, { main: p.main, env, now: g.facts.now, reported, rows, table });
    return {
      topic,
      tip: facts.tip,
      name: facts.worktree?.name ?? topic,
      decision: finishDecision(facts),
    };
  });
  // A key whose topic is no longer a candidate is spent: the topic finished or moved on.
  const live = new Set(candidates.map((c) => c.topic));
  const kept = reported.filter((k) => live.has(k.split("\t")[0]));
  const c = finishPick(candidates, { paused, draining, reported });
  if (dryRun) {
    for (const x of candidates)
      if (x.decision?.kind === "wait") out(`finish: ${x.topic} waits (${x.decision.why})`);
    const d = c?.decision;
    if (d?.kind === "act")
      out(`finish: would end ${d.end.length ? d.end.join(", ") : "no session"}, rm ${c?.name} (${d.why})`);
    else if (d?.kind === "report") out(`finish: would report ${d.topic}: ${d.why}`);
    return false;
  }
  const filed: string[] = [];
  if (c?.decision) {
    const d = c.decision;
    const did = applyFinish(d, { main: p.main, env: { ...env, RISA_ASKS_DIR: p.asks }, name: c.name });
    // An act ends sessions and removes the worktree: later steps read ps again (RISA-3046).
    if (d.kind === "act") g.processes.stale();
    if (d.kind === "report" && did.filed) filed.push(d.key);
    if (d.kind === "act" && !did.ok) filed.push(failedKey(d.topic, c.tip));
    const [first, ...rest] = (did.report ?? "").split("\n");
    out(`finish: ${first}${did.filed ? "" : " (its report wasn't filed)"}`);
    for (const l of rest) out(`  ${l}`);
  }
  if (filed.length || kept.length !== reported.length)
    updateState(p.state, (s) => {
      s.finish = { ...s.finish, reported: [...new Set([...kept, ...filed])] };
    });
  return !!c;
}

// ---- the land-idle backstop -------------------------------------------------------

/** One land-idle report's text. */
function landIdleText(a: LandIdleAction, idleMin: number) {
  const head =
    a.since === "start"
      ? `${a.session} started at ${a.landedAt}, has landed nothing since and has sat idle ${a.minutes} min (${a.why}).`
      : `${a.session} landed prd/${a.topic} at ${a.landedAt} and has sat idle ${a.minutes} min since with no rotation (${a.why}).`;
  if (a.type === "nudge")
    return `${head} If it stays idle ${2 * idleMin} min, the dispatcher runs ${toolCmd.prd} rotate ${a.topic} to free its lane.`;
  if (a.type === "report-refused")
    return `${toolCmd.prd} rotate ${a.topic}, run by the dispatcher after ${a.session}'s ${a.since === "start" ? "start" : "landing"} at ${a.landedAt}, failed: ${a.line ?? "no output"}. It isn't tried again for this landing: rotate or close it by hand (${toolCmd.prd} rotate ${a.topic}).`;
  return head;
}

/**
 * The land-idle backstop: gathers, decides, files each nudge and report, runs each rotate.
 * Returns whether it acted.
 */
export function landIdleStep(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  drain: Drain,
  {
    dryRun,
    env,
    out,
    gates = {},
  }: { dryRun: boolean; env: NodeJS.ProcessEnv; out: (l: string) => void; gates?: RotationGates },
) {
  const paused = g.facts.paused;
  const draining = drain.state !== "normal";
  if (paused || draining) return false;
  const facts = {
    ...gatherLandIdle({
      main: p.main,
      env,
      sessionsDir: p.sessions,
      records: g.records,
      pickFacts: g.facts,
      paused,
      draining,
    }),
    gates,
  };
  const prev = readState(p.state).landIdle ?? {};
  const { actions, state } = landIdleDecide(facts, prev, g.facts.now);
  if (dryRun) {
    for (const a of actions)
      if (a.type === "gated") out(`land-idle: ${a.session} isn't rotated here: ${a.why}`);
      else
        out(
          `land-idle: would ${a.type === "nudge" ? "report" : a.type === "rotate" ? "rotate" : "report the failed rotate of"} ${a.topic} (${a.why})`,
        );
    return false;
  }
  const idleMin = facts.idleMin ?? 10;
  const report = (topic: string, text: string) =>
    run(
      "node",
      [
        join(HERE, "commands", "ask-front.ts"),
        "ask",
        "--topic",
        topic,
        "--report",
        text,
        "--session",
        LAND_IDLE_SESSION,
      ],
      {
        cwd: p.main,
        env: { ...env, RISA_ASKS_DIR: p.asks },
      },
    );
  let acted = false;
  for (const a of actions) {
    // The home is another machine's: no fresh orchestrator here; the line once per reason (RISA-1084).
    if (a.type === "gated") {
      if (prev[a.topic]?.gated === a.why) continue;
      out(`land-idle: ${a.session} isn't rotated here: ${a.why}`);
      acted = true;
      continue;
    }
    acted = true;
    if (a.type === "rotate") {
      const r = run("bash", [releaseScript(launchBin({ main: p.main, env }), "rotate.sh"), a.topic], {
        cwd: p.main,
        env,
      });
      g.processes.stale();
      const first =
        (r.out || r.err).split("\n")[0]?.trim() || (r.ok ? "done" : `exit ${r.code ?? "timeout"}`);
      if (!r.ok) {
        // Reported once, next tick (report-refused), from the entry.
        const e = state[a.topic];
        if (e) e.failed = first;
        out(`land-idle: ${toolCmd.prd} rotate ${a.topic} failed: ${first}`);
        continue;
      }
      const f = report(
        a.topic,
        `${landIdleText(a, idleMin)} The dispatcher ran ${toolCmd.prd} rotate ${a.topic}: ${first}`,
      );
      out(`land-idle: rotated ${a.topic}: ${first}${f.ok ? "" : " (its report wasn't filed)"}`);
      continue;
    }
    const f = report(a.topic, landIdleText(a, idleMin));
    if (!f.ok) {
      // Not filed: try it again next tick.
      if (a.type === "nudge") delete state[a.topic];
      else if (state[a.topic]) delete state[a.topic].refusedAt;
      out(`land-idle: filing the report for ${a.topic} failed: ${(f.err || f.out).split("\n").pop()}`);
      continue;
    }
    out(`land-idle: reported ${a.topic} (${a.type === "nudge" ? a.why : "the rotate failed"})`);
  }
  if (JSON.stringify(state) !== JSON.stringify(prev)) updateState(p.state, (s) => void (s.landIdle = state));
  return acted;
}
