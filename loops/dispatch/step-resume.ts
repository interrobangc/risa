// The resume after a usage limit as two steps of the tick (RISA-5075). The first, before
// the pick, reads the stall marks, the claims and the landing journals, resume-decision.ts decides, and its
// claims and marks are applied, so a claimed session is never a death the reopen rule counts. The second,
// after the pick, ends a live stalled session or wakes this tick's one.
import { JournalDown, journalOf, landingPids } from "../landing/door.ts";
import type { Journal } from "../landing/door.ts";
import { readReadings } from "../usage/door.ts";
import { commandUnder } from "./dispatch-context.ts";
import { onOwnAccount } from "../providers/door.ts";
import { SWAP_ERROR, landingUnder, ownProgram } from "../scheduling/door.ts";
import type { Drain, PickFacts } from "../scheduling/door.ts";
import { drainOf } from "./drain-reading.ts";
import type { AccountsNow } from "./drain-reading.ts";
import { DRAIN_SESSION } from "./step-end.ts";
import { resumeDecision, resumingOf, sessionOfBranch } from "./resume-decision.ts";
import type { Claim, ResumeAct, ResumeDecision, ResumeJournal, ResumeSession } from "./resume-decision.ts";
import { headlessNames } from "./end-session.ts";
import { chosenAt } from "./model-limit.ts";
import { alive, readState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { DoorFacts, StepDoor } from "./step-door.ts";
import type { Mode, Say, Step } from "./step.ts";

/** What it is handed: with the hub down there is no more. */
export type ResumeFacts = DoorFacts & { mode: Pick<Mode, "dryRun"> };
/**
 * DRAIN: what holds a resume. LANES: a test's: the claimed lanes whose sessions alone
 * are taken; every other mark and claim is left as it was. JOURNAL: the landing journals.
 */
type Earlier = {
  drain: Drain;
  /** The machine's current account; unset, or the fleet's lock unread: a mark holds wherever its session opens. */
  acct?: Pick<AccountsNow, "account" | "lockUnread">;
  /** The rows the pick reads, the other machines' claims applied; unset: the tick's own. */
  rows?: PickFacts["rows"];
  /** The sessions of the open leads of areas; null: not read. */
  leads?: Set<string> | null;
  lanes?: string[];
  journal?: Pick<Journal, "list">;
};
/** What the resume decided, and the sessions the pick leaves to it. */
export type Resumed = { decision: ResumeDecision; resuming: Set<string> };

/** Nothing decided, SESSIONS left to the resume. */
export const nothingResumed = (sessions: Iterable<string> = []): Resumed => ({
  decision: { claim: [], clear: [], wake: [], report: null, drop: [], acts: [], waits: [], reports: [] },
  resuming: new Set(sessions),
});

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Table = ReturnType<DoorFacts["g"]["processes"]> | null;
type Mark = Parameters<typeof resumeDecision>[0]["marks"][number];

/**
 * The landings under way: the sessions with one, their journals (live by TABLE), and the journals' pids. A
 * journal that can't be read is never "no landing": every session of HELD, claimed or marked, then waits
 * this tick as one with a landing marker does, and one line says why.
 */
function landingsOf(
  { p, env }: DoorFacts,
  { journal, held, table }: { journal: Earlier["journal"]; held: string[]; table: Table },
  say: Say,
) {
  const landing = new Set<string>();
  let journals: ReturnType<Journal["list"]> = [];
  try {
    journals = (journal ?? journalOf({ env: { ...env, RISA_LANDING_DIR: p.landing } })).list();
  } catch (e) {
    if (!(e instanceof JournalDown)) throw e;
    for (const s of held) landing.add(s);
    say(
      `resume: the landing journal couldn't be read, so no claimed session is ended or reopened this tick: ${e.message}`,
    );
  }
  const ours: ResumeJournal[] = [];
  for (const j of journals) {
    const branch = String(j.branch ?? "");
    const session = sessionOfBranch(branch);
    if (!session) continue;
    landing.add(session);
    const pid = Number(j.pid);
    const live = Number.isInteger(pid) && pid > 0 && (table ? table.has(pid) : alive(pid));
    ours.push({ session, branch, started: j.started == null ? null : String(j.started), live });
  }
  return { landing, journals: ours, pids: landingPids(journals) };
}

/** The program R's session is opened again on, null for one on the accounts, and whether the machine's setting moved it there. */
function programAgain({ facts }: DoorFacts["g"], r: DoorFacts["g"]["records"][number]) {
  const ran = onOwnAccount(r.record.cli)?.id ?? null;
  if (!facts.sessions.find((s) => s.name === r.name)?.moved) return { cli: ran };
  // Its topic's row may still name the program it ran on.
  const cli = ownProgram(facts, String(r.record.kind), r.record.topic);
  return { cli, moved: cli !== ran };
}

/**
 * The account R's session is opened again on, and that account's drain where it isn't the current one (ACCT). Nothing
 * for a program with an account of its own, where no account is chosen, or where that can't be read (said): it then
 * waits for its reset, as before.
 */
function accountAgain(
  { p, g, env }: DoorFacts,
  r: DoorFacts["g"]["records"][number],
  acct: Earlier["acct"],
  say: Say,
): Pick<ResumeSession, "opensOn" | "drain"> {
  const { kind, account } = r.record;
  if (!acct || acct.lockUnread || r.record.managed !== true || onOwnAccount(r.record.cli)) return {};
  if (kind !== "prd" && kind !== "plan") return {};
  try {
    const recorded = typeof account === "string" ? account : null;
    const opensOn = chosenAt({ main: p.main, kind, recorded, env });
    if (opensOn === undefined) return {};
    if (opensOn === acct.account) return { opensOn };
    const { state, why, allow = null } = drainOf(p, g, env, opensOn);
    return { opensOn, drain: { state, why, allow } };
  } catch (e) {
    say(`resume: which account ${r.name} opens on couldn't be read: ${messageOf(e)}`);
    return {};
  }
}

/** What the decision is made from, for the sessions MINE takes. */
function readResume(
  facts: DoorFacts,
  { drain, acct, rows, journal, leads }: Earlier,
  { claimed, marks, mine }: { claimed: Record<string, Claim>; marks: Mark[]; mine: (s: string) => boolean },
  say: Say,
): Parameters<typeof resumeDecision>[0] {
  const { g } = facts;
  let table: Table = null;
  try {
    table = g.processes();
  } catch (e) {
    // commands: null below
    say(`resume: the process list couldn't be read: ${messageOf(e)}`);
  }
  const held = [...Object.keys(claimed), ...marks.map((m) => m.session)];
  const { landing, journals, pids } = landingsOf(facts, { journal, held, table }, say);
  const commands: Set<string> | null = table ? new Set() : null;
  for (const r of g.records) {
    if (!r.live || !r.record.pid || !table) continue;
    if (landingUnder(r.record.pid, table, pids)) landing.add(r.name);
    if (commandUnder(r.record.pid, table, facts.handed.commandLineArgs)) commands?.add(r.name);
  }
  return {
    marks,
    sessions: g.records
      .filter((r) => mine(r.name))
      .map((r) => ({
        name: r.name,
        live: r.live,
        managed: r.record.managed === true,
        pid: r.record.pid ?? null,
        started: r.record.started ?? null,
        rotating: r.record.rotating === true,
        rotatingAt: r.rotatingAt,
        ...programAgain(g, r),
        ...(held.includes(r.name) ? accountAgain(facts, r, acct, say) : {}),
        kind: r.record.kind ?? null,
      })),
    worktrees: g.facts.worktrees,
    rows: rows ?? g.facts.rows,
    claimed,
    leads,
    landing,
    journals,
    commands,
    drain,
    unread: g.facts.landedUnread?.topics,
    ownDrains: g.facts.ownDrains,
    pinDrains: g.facts.pinDrains,
    paused: g.facts.paused,
    now: g.facts.now,
  };
}

/** Says what D's claims, drops and reports would do. */
function sayWould(d: ResumeDecision, say: Say) {
  for (const c of d.claim)
    say(`resume: would claim ${c.session} (stalled on a limit that holds it no longer)`);
  for (const session of d.wake) say(`resume: would tell ${session} its limit has reset`);
  for (const x of d.drop) say(`resume: would drop ${x.session} (${x.why})`);
  if (d.report) say(`resume: would report ${d.report.sessions.join(", ")} (opened by hand, never resumed)`);
  for (const r of d.reports)
    say(`resume: would report ${r.session} (a dead landing journal for ${r.journal.branch}: land --resume)`);
}

/** What a live lead is told once its limit has reset: nobody else writes to it. */
const LEAD_CARRY_ON =
  "The usage limit this session stopped on has reset. Carry on where you left off: your record note says what is under way.";

/** Applies D's claims, drops, spent marks and reports through DOOR. */
export function claimResumes(d: ResumeDecision, door: StepDoor, say: Say) {
  const clear = (session: string) => {
    try {
      door.clearStalled(session);
    } catch (e) {
      say(`resume: clearing ${session}'s stall mark failed: ${messageOf(e)}`);
    }
  };
  const report = (text: string) => {
    const failed = door.report({ topic: "dispatch", text, session: DRAIN_SESSION });
    if (failed !== null) say(`resume: filing the report failed: ${failed}`);
    return failed === null;
  };
  // The claim is written before the mark goes, so neither a crash nor a failed write loses it.
  if (d.claim.length || d.drop.length)
    door.update((s) => {
      const c = { ...s.resume?.claimed };
      for (const x of d.claim) c[x.session] = x.claim;
      for (const x of d.drop) delete c[x.session];
      s.resume = { ...s.resume, claimed: c };
    });
  for (const x of d.claim) {
    clear(x.session);
    say(
      x.claim.error === SWAP_ERROR
        ? `resume: claimed ${x.session} (ended by the account swap: resumed at once on the current account)`
        : `resume: claimed ${x.session} (stalled on a limit, ${x.claim.error}, that holds it no longer)`,
    );
  }
  for (const x of d.drop) say(`resume: dropped ${x.session} (${x.why})`);
  for (const session of d.clear) clear(session);
  for (const session of d.wake) {
    try {
      door.mail(LEAD_CARRY_ON, session);
    } catch (e) {
      say(
        `resume: ${session} couldn't be told its limit has reset, a later tick tries again: ${messageOf(e)}`,
      );
      continue;
    }
    clear(session);
    say(`resume: told ${session} its limit has reset`);
  }
  if (d.report && report(d.report.text)) {
    for (const session of d.report.sessions) clear(session);
    say(`resume: reported ${d.report.sessions.join(", ")} (opened by hand, never resumed)`);
  }
  for (const r of d.reports) {
    if (!report(r.text)) continue;
    // Recorded once filed, so this journal is never reported again (a failed filing retries).
    door.update((s) => {
      const c = s.resume?.claimed?.[r.session];
      if (c) c.journalReported = r.journal;
    });
    say(`resume: reported ${r.session} (a dead landing journal for ${r.journal.branch}: land --resume)`);
  }
}

/** Before the pick: what is resumed this tick, claimed and marked. */
export const resumeStep: Step<Earlier, Resumed, ResumeFacts> = {
  name: "resume",
  runs: () => true,
  fails: "said",
  step(facts, earlier, say) {
    const { p, mode } = facts;
    const { lanes } = earlier;
    const mine = (s: string) => !lanes || lanes.some((t) => s === `prd-${t}` || s === `plan-${t}`);
    const all = readState(p.state).resume?.claimed ?? {};
    const claimed = Object.fromEntries(Object.entries(all).filter(([s]) => mine(s)));
    const marks = readReadings(p.usage)
      .filter((r) => r?.stalled && typeof r.stalled === "object" && mine(String(r.session)))
      .map((r) => ({ session: String(r.session), account: r.account ?? null, stalled: r.stalled! }));
    if (!marks.length && !Object.keys(claimed).length) return nothingResumed(Object.keys(all));
    const decision = resumeDecision(readResume(facts, earlier, { claimed, marks, mine }, say));
    if (mode.dryRun) sayWould(decision, say);
    else claimResumes(decision, stepDoor(facts), say);
    for (const w of decision.waits) say(`resume: ${w.session} waits (${w.why})`);
    // The claims left aside stay the resume's: the pick leaves those sessions to it as before.
    const resuming = resumingOf(claimed, decision);
    for (const s of Object.keys(all)) if (!mine(s)) resuming.add(s);
    return { decision, resuming };
  },
};

/**
 * Marks in the facts each session the resume takes. RESUME null: its step failed, and whatever was claimed
 * before stays the resume's. Returns what it decided.
 */
export const resumingStep: Step<{ resume: Resumed | null }, Resumed, ResumeFacts> = {
  name: "resume",
  runs: () => true,
  fails: "throws",
  step({ p, g }, { resume: decided }) {
    const resume = decided ?? nothingResumed(Object.keys(readState(p.state).resume?.claimed ?? {}));
    for (const s of g.facts.sessions) if (resume.resuming.has(s.name)) s.resuming = true;
    return resume;
  },
};

/**
 * Which of ACTS run here. With the work switch off (WORKOFF) only a claimed lane's wake: OPENS, the
 * session of the tick's resume when it is one, null else. Pure.
 */
export const actsHere = (acts: ResumeAct[], workOff: string | null, opens: string | null) =>
  !workOff ? acts : acts.filter((a) => a.type === "open" && a.session === opens);

/** Applies ACTS through DOOR: TERM or KILL to a live stalled session, or its wake. Returns whether it acted. */
export function actOnResume(
  acts: ResumeAct[],
  { now, headless }: { now: number; headless: Set<string> },
  door: StepDoor,
  say: Say,
): boolean {
  for (const a of acts) {
    if (a.type === "open") {
      const woken = door.wake(a.worktree);
      // Never counted. The claim goes once its session started; one that never did is retried.
      if (woken.ok) door.update((s) => void delete s.resume?.claimed?.[a.session]);
      say(
        `  ${a.session}: ${woken.ok ? woken.said : `it didn't start (${woken.said}); a later tick retries`}`,
      );
      continue;
    }
    const ends = { name: a.session, pid: a.pid, headless: headless.has(a.session) };
    if (a.type === "end") {
      const sent = door.end({ ...ends, signal: "SIGTERM" });
      door.update((s) => {
        const c = s.resume?.claimed?.[a.session];
        if (c) Object.assign(c, { termPid: a.pid, termAt: now });
      });
      say(`resume: ended ${a.session} (pid ${a.pid}, ${sent}): resumed once it has ended`);
      continue;
    }
    const sent = door.end({ ...ends, signal: "SIGKILL" });
    say(
      ends.headless
        ? `resume: ${a.session} outlived its stop: stopped it again (pid ${a.pid}, ${sent})`
        : `resume: ${a.session} ignored TERM: killed it (pid ${a.pid})`,
    );
  }
  return acts.length > 0;
}

/** After the pick: the acts of what was decided before it. */
export const resumeActsStep: Step<{ acts: ResumeAct[] }, boolean, ResumeFacts> = {
  name: "resume",
  runs: (mode) => !mode.dryRun,
  fails: "said",
  step: (facts, { acts }, say) =>
    acts.length > 0 &&
    actOnResume(acts, { now: facts.g.facts.now, headless: headlessNames(facts.g) }, stepDoor(facts), say),
};
