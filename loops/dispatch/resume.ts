// The dispatcher's resume steps (moved from loops/dispatch.mjs): the pin bump, the resume
// after a limit, the finish of a landed topic, and the land-idle backstop.
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commandUnder } from "./dispatch-context.ts";
import { SWAP_ERROR, landingUnder } from "./drain-core.mjs";
import { listRecords as listLandings } from "../landing/land-journal.mjs";
import {
  applyFinish,
  failedKey,
  finishDecision,
  finishPick,
  gatherFinish,
  landedWithCode,
} from "../landing/finish.ts";
import { doneFlags, landedTopics } from "../landing/landed.mjs";
import { LAND_IDLE_SESSION, gatherLandIdle, landIdleDecide } from "../landing/land-idle.ts";
import { workOffWhy } from "./keep-alive.mjs";
import { listHubRecords, putHubRecord } from "../store/hub-kinds.ts";
import {
  PIN_BUMP_KIND,
  newestSafe,
  pinBumpBrief,
  pinBumpDue,
  pinMarkKey,
  pinRequestName,
  refusalsToRecord,
} from "../landing/pin-bump.ts";
import { createRequest, readRequests } from "../sessions/session-requests.ts";
import { resumeDecision, resumingOf, sessionOfBranch } from "./resume-decision.ts";
import { clearStalled, readReadings } from "../cost/usage.mjs";
import { branchKinds, loadConfig, toolCmd } from "../config/config.mjs";
import { HERE, launchBin } from "./base.ts";
import { alive, projectName, readState, updateState } from "./state.ts";
import { endSession, run } from "./run.ts";
import { releaseScript } from "../sessions/release-script.ts";
import { machineOf } from "./facts.ts";
import { DRAIN_SESSION } from "./drain.ts";
import type { pathsOf } from "./state.ts";
import type { gather } from "./facts.ts";
import type { Drain } from "./drain-core.mjs";
import type { RotationGates } from "./dispatch-context.ts";
import type { LandIdleAction } from "../landing/land-idle.ts";
import type { PinMark } from "../landing/pin-bump.ts";
import type { Release } from "../landing/releases.ts";
import type { ResumeDecision, ResumeJournal } from "./resume-decision.ts";

// ---- the pin bump ---------------------------------------------------------------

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

/**
 * The pin bump's first step, on every tick with a hub, whatever the work switch and the home
 * gate say: this machine's refused pin-bump requests copied onto their hub marks as
 * `refusedAt` (refusalsToRecord), so the hourly retry reads only the hub. Returns the marks
 * as they now stand, for pinStep; null with no pin, Risa's own repo, or when the hub couldn't
 * be read (one line said).
 */
export function pinRefusalStep(
  p: ReturnType<typeof pathsOf>,
  { env, out, marks }: { env: NodeJS.ProcessEnv; out: (l: string) => void; marks: PinMarks },
): PinMark[] | null {
  // A project with no pin (or Risa's own) has no pin bump: the hub isn't read for it.
  let config;
  try {
    config = loadConfig({ env }).config;
  } catch (e) {
    out(`resume: the config failed to load: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
  if (!config.risaVersion || config.tool?.self === true) return null;
  try {
    const records = marks.list({ env }).map((r) => r.record);
    const project = projectName(env);
    const refused = project
      ? refusalsToRecord(records, readRequests(p.requests), machineOf(env), project)
      : [];
    for (const mark of refused) {
      const key = pinMarkKey(String(mark.project), mark.version);
      marks.put({ key, record: mark, at: mark.refusedAt as string, env });
      records[records.findIndex((r) => r?.project === mark.project && r?.version === mark.version)] = mark;
      out(`pin bump: request ${mark.request} for v${mark.version} was refused; filed again after an hour`);
    }
    return records;
  } catch (e) {
    out(`pin bump skipped: couldn't read the hub (${e instanceof Error ? e.message : String(e)})`);
    return null;
  }
}

/**
 * A project pinning `risaVersion` below the newest safe Risa release on the hub, with no mark
 * holding that version back (MARKS, from pinRefusalStep): files a `backlog pin-v<x>-<y>-<z>`
 * session request with the bump's brief, then marks it on the hub, overwriting an older mark.
 * Run only where the home gate lets work start. Nothing filed (the work switch off, a refused
 * create): no mark, so a later tick tries again. A down hub logs one line and skips the step.
 */
export function pinStep(
  p: ReturnType<typeof pathsOf>,
  g: ReturnType<typeof gather>,
  {
    env,
    out,
    list,
    marks,
    records,
  }: {
    env: NodeJS.ProcessEnv;
    out: (l: string) => void;
    list: (opts: { env: NodeJS.ProcessEnv }) => Release[];
    marks: PinMarks;
    records: PinMark[];
  },
) {
  let config;
  try {
    config = loadConfig({ env }).config;
  } catch (e) {
    out(`resume: the config failed to load: ${e instanceof Error ? e.message : String(e)}`);
    return;
  }
  const pin = config.risaVersion ? String(config.risaVersion) : null;
  const self = config.tool?.self === true;
  if (!pin || self) return;
  const project = projectName(env);
  let version;
  try {
    const newest = newestSafe("risa", list({ env }));
    version = pinBumpDue({
      project,
      pin,
      newest: newest?.version ?? null,
      marks: records,
      self,
      now: g.facts.now,
    });
  } catch (e) {
    out(`pin bump skipped: couldn't read the hub (${e instanceof Error ? e.message : String(e)})`);
    return;
  }
  if (!version || !project) return;
  const name = pinRequestName(version);
  const workOff = workOffWhy(g.facts.work);
  if (workOff) {
    out(`pin bump to v${version} not filed: ${workOff}`);
    return;
  }
  const tmp = join(p.loops, `.pin-brief-${process.pid}-${Date.now()}.md`);
  let request;
  try {
    writeFileSync(tmp, pinBumpBrief(version, pin));
    request = createRequest(p.requests, { name, brief: tmp, from: null, now: g.facts.now });
  } catch (e) {
    out(`pin bump to v${version} not filed: ${e instanceof Error ? e.message : String(e)}`);
    return;
  } finally {
    rmSync(tmp, { force: true });
  }
  const at = new Date(g.facts.now).toISOString();
  try {
    marks.put({
      key: pinMarkKey(project, version),
      record: { project, version, from: pin, machine: machineOf(env), request: request.id, at },
      at,
      env,
    });
  } catch (e) {
    out(
      `pin bump: request ${request.id} filed, but its mark wasn't written (${e instanceof Error ? e.message : String(e)})`,
    );
    return;
  }
  out(`pin bump: request ${request.id} filed (backlog ${name}: ${pin} to ${version})`);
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
      join(HERE, "asks", "ask.ts"),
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
 * the pick leaves to it.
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
  }: { dryRun: boolean; env: NodeJS.ProcessEnv; out: (l: string) => void; lanes?: string[] },
) {
  const now = g.facts.now;
  // Away from the home (lanes given): this machine's claimed lanes' sessions only; every other
  // mark and claim is left as it was, for the home to resume.
  const mine = (s: string) => !lanes || lanes.some((t) => s === `prd-${t}` || s === `plan-${t}`);
  const allClaimed = readState(p.state).resume?.claimed ?? {};
  const claimed = Object.fromEntries(Object.entries(allClaimed).filter(([s]) => mine(s)));
  const marks = readReadings(p.usage)
    .filter((r) => r?.stalled && typeof r.stalled === "object" && mine(String(r.session)))
    .map((r) => ({ session: String(r.session), stalled: r.stalled }));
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
  const journals = listLandings(p.landing);
  const journalPids = new Set(journals.map((r) => Number(r.pid)).filter((n) => Number.isInteger(n) && n > 0));
  const landing: Set<string> = new Set();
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
      })),
    worktrees: g.facts.worktrees,
    rows: g.facts.rows,
    claimed,
    landing,
    journals: held,
    commands,
    drain,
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
      const r = run(
        "bash",
        [
          releaseScript(launchBin({ main: p.main }), "open-session.sh"),
          a.worktree,
          "--background",
          "--carry-on",
        ],
        {
          cwd: p.main,
        },
      );
      // Never counted. The claim goes once its tab opened; one that never did is retried.
      if (r.ok)
        updateState(p.state, (s) => {
          delete s.resume?.claimed?.[a.session];
        });
      const last = (r.err || r.out).split("\n").pop() || "ok";
      out(
        `  ${a.session}: ${r.ok ? last : `its tab never opened (failed (exit ${r.code}): ${last}); a later tick retries`}`,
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
      ...[...slots].filter((n) => n && !n.startsWith("plan-") && !n.includes("/")).sort(),
    ]),
  ].filter((t) => !standing.has(t) && (worktreeOf.has(t) || slots.has(t) || open(t)));
  const reported = readState(p.state).finish?.reported ?? [];
  const trunk = env.TRUNK || kinds.trunk;
  const plain = landedTopics(p.main, topics, trunk);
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
        join(HERE, "asks", "ask.ts"),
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
