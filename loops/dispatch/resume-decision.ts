// The resume after a limit: once a stall's reset has passed, the dispatcher's tick brings back
// each managed orchestrator or planner marked stalled (usage's limits.ts: the drain's own `limited`
// marks, or a StopFailure's `rate_limit`), with `--continue` and the carry-on prompt
// (open-session.sh --carry-on), one per tick. A resume never counts toward the reopen limit.
//
// resumeDecision (pure), each tick:
//   - claims each managed prd-/plan- session whose mark's reset has passed, or whose mark is
//     an account swap's (`swap`: counted as reset at once, never waiting for the old
//     account's reset, so it reopens with --carry-on on the current account, where
//     open-session finds no transcript and opens fresh), or whose role the machine's `agents`
//     setting moved to another program (RISA-4383: the limit was the old one's), or that opens on
//     another account than the one it was stopped on (RISA-6378: its lane moved to one with room)
//     (never while the drain says limited): the dispatcher's state records the claim, then the mark is cleared,
//     so the pick sees it as resuming, never as a death to count;
//   - a mark on a headless slice or side agent (a slice- or side- session) is only cleared,
//     never claimed or reported: its orchestrator restarts its slices (risa slice --restart),
//     and one an account swap ended is restarted by step-reopen.ts (RISA-4609);
//   - a mark on a session opened by hand is only reported (once: the mark is cleared after the
//     report is filed); one on another managed session (a kept backlog or inbox session) is
//     cleared, since the keep-alive brings those back;
//   - a mark on an open lead of an area (RISA-1427) that is still live: the lead is told, as nobody else would write to
//     it, and the mark cleared once it was;
//   - each claim then: dropped when its worktree, managed record or topic is gone, or the session
//     came back meanwhile (a record started after the stall); left alone while paused, draining,
//     on hold, run by another machine (its claim, RISA-6160), unread (git gives no answer on whether its topic landed), being rotated, with a landing marker (a journal for its branch, or a landing
//     under it) or, while live, running a `prd` command; a live one is ended (TERM, KILL
//     END_WAIT_MS later), then resumed on a later tick; a dead one is resumed, the oldest claim
//     first, one per tick;
//   - a claim held by a landing journal whose pid is dead gets one report (naming the session,
//     the branch and `land --resume <branch>`) and records it (`journalReported`: the journal's
//     branch and start), so that journal is never reported again; a live journal only waits, and
//     a new journal for the branch (another start) reports again.
import { END_WAIT_MS, SWAP_ERROR, accountDrain, drainHolds } from "../scheduling/door.ts";
import { ROTATING_GRACE_MS, areaOf } from "../sessions/door.ts";
import { stallHolds, usageWord } from "../usage/door.ts";
import { timeOf } from "../shared/time-of.ts";
import { branchKinds, toolCmd } from "../config/config.ts";
import { kindOfName, topicOfName } from "../roles/door.ts";
import { onOwnAccount } from "../providers/door.ts";

/** a landing journal: the session its branch belongs to, its start, whether its pid runs */
export type ResumeJournal = { session: string; branch: string; started: string | null; live: boolean };
export type ResumeMark = {
  session: string;
  /** The account it was made on, as readings name it; null: Claude Code's default folder. */
  account?: string | null;
  stalled: {
    at?: string | number | null;
    error?: string;
    resetsAt?: string | number | null;
    pid?: number | null;
  };
};
export type ResumeSession = {
  name: string;
  live: boolean;
  managed: boolean;
  pid?: number | null;
  started?: string | null;
  rotating?: boolean;
  rotatingAt?: number | string | null;
  /** The program it is opened again on: one with its own account is resumed by its own drain. */
  cli?: string | null;
  /** That program isn't its record's: the machine's `agents` setting moved its role (RISA-4383). */
  moved?: boolean;
  /** The account it is opened again on, as readings name it, where one is chosen for it: one marked on another waits for no reset (RISA-6378). */
  opensOn?: string | null;
  /** That account's drain, where it isn't the machine's current one. */
  drain?: ResumeFacts["drain"];
  /** Its kind: one whose role's account the repo pins is resumed by that account's drain. */
  kind?: string | null;
};
/**
 * at: when it was claimed; since: when it stalled; pid: the stalled session's; termPid,
 * termAt: the TERM this resume sent a live one; journalReported: the dead landing journal
 * already reported for it; left: it opens on another account than the one it was stopped on
 */
export type Claim = {
  at: number;
  since: number | null;
  pid: number | null;
  error: string;
  left?: boolean;
  termPid?: number | null;
  termAt?: number | null;
  journalReported?: { branch: string; started: string | null };
};
export type ResumeAct =
  | { type: "end"; session: string; pid: number }
  | { type: "kill"; session: string; pid: number }
  | { type: "open"; session: string; worktree: string; why: string };
export type ResumeDecision = {
  claim: { session: string; claim: Claim }[];
  clear: string[];
  /** The live leads to tell their limit has reset, each one's mark cleared once it was told. */
  wake: string[];
  report: { sessions: string[]; text: string } | null;
  drop: { session: string; why: string }[];
  acts: ResumeAct[];
  waits: { session: string; why: string }[];
  reports: { session: string; text: string; journal: { branch: string; started: string | null } }[];
};

/** prd/<topic> or plan/<topic> → its session (prd-<topic>, plan-<topic>), else null. */
export const sessionOfBranch = (branch: string) => {
  const kind = branchKinds().kindOf(branch);
  const topic = kind === "prd" || kind === "plan" ? branchKinds().nameOf(branch, kind) : null;
  return kind && topic && !topic.includes("/") ? `${kind}-${topic}` : null;
};

/** What a tick's resume is decided from (resumeDecision). */
export type ResumeFacts = {
  marks: ResumeMark[];
  sessions: ResumeSession[];
  worktrees: { name: string; branch: string }[];
  /** ELSEWHERE: the other machine whose claim runs the topic. */
  rows?: { topic: string; state?: string; flags?: string[]; elsewhere?: string }[];
  /** The topics git gives no answer on, landed or not (RISA-5617), and why. */
  unread?: Record<string, string>;
  claimed?: Record<string, Claim>;
  /** The sessions of the open leads of areas; null: not read, so a lead's mark waits. */
  leads?: Set<string> | null;
  landing?: Set<string>;
  journals?: ResumeJournal[];
  commands?: Set<string> | null;
  drain: { state: "normal" | "draining" | "limited"; why: string; allow?: string | null };
  /** The drain of each program with an account of its own, by its id: its sessions are resumed by it (none: unknown, never holds). */
  ownDrains?: Record<
    string,
    { state: "normal" | "draining" | "limited"; why: string; allow?: string | null }
  >;
  /** The drain of the account the repo pins for a kind's role: its sessions reopen on it, so are resumed by it. */
  pinDrains?: Partial<Record<"prd" | "plan", ResumeFacts["drain"]>>;
  paused?: boolean;
  now: number;
  endWaitMs?: number;
};

/** What each claim is judged on, looked up by session. */
type Known = {
  records: Map<string, ResumeSession>;
  /** session → its worktree */
  trees: Map<string, string>;
  drainOf: (session: string) => {
    state: "normal" | "draining" | "limited";
    why: string;
    allow?: string | null;
  };
  now: number;
};
/** A dead claimed session that may be resumed now. */
type Ready = { session: string; worktree: string; at: number; swap: boolean; moved: boolean; left: boolean };

/** The marks whose reset has passed: each claimed, cleared or reported. CLAIMS: every claim now, the ones before among them. */
function claimMarks(
  marks: ResumeMark[],
  claimed: Record<string, Claim>,
  { records, trees, drainOf, now, leads }: Known & Pick<ResumeFacts, "leads">,
) {
  const out: Pick<ResumeDecision, "claim" | "clear" | "wake" | "report"> = {
    ...{ claim: [], clear: [], wake: [] },
    report: null,
  };
  const claims = { ...claimed };
  const hand: string[] = [];
  for (const m of [...marks].sort((a, b) => a.session.localeCompare(b.session))) {
    if (drainOf(m.session).state === "limited") continue;
    const rec = records.get(m.session);
    // Its lane moved since, or the current account did: the limit it met isn't the one it goes on under.
    const left = !!rec?.managed && rec.opensOn !== undefined && rec.opensOn !== (m.account ?? null);
    // A swap's mark is reset at once, and a moved session's: it goes to the current account, or the other program.
    const elsewhere = m.stalled?.error === SWAP_ERROR || (rec?.managed && rec.moved) || left;
    if (!m.stalled || (!elsewhere && stallHolds(m.stalled, now))) continue;
    if (claims[m.session] || ["slice", "side"].includes(kindOfName(m.session) ?? ""))
      out.clear.push(m.session);
    else if (trees.has(m.session) && rec?.managed) {
      const pid = Number(m.stalled.pid);
      const claim = {
        at: now,
        since: timeOf(m.stalled.at),
        pid: Number.isInteger(pid) && pid > 0 ? pid : null,
        error: String(m.stalled.error ?? "rate_limit"),
        ...(left ? { left } : {}),
      };
      claims[m.session] = claim;
      out.claim.push({ session: m.session, claim });
    } else if (rec && !rec.managed) hand.push(m.session);
    else if (rec?.live && areaOf(m.session) !== null && (leads === null || leads?.has(m.session))) {
      if (leads) out.wake.push(m.session);
    } else out.clear.push(m.session);
  }
  if (hand.length)
    out.report = {
      sessions: hand,
      text: `${hand.join(", ")} stopped on a usage limit that has now reset. The dispatcher resumes only the sessions it started, never one opened by hand: carry on in ${hand.length === 1 ? "it" : "them"} (${toolCmd.prd} open <name> if ${hand.length === 1 ? "it has" : "they have"} ended).`,
    };
  return { ...out, claims };
}

/** A claim held by a landing: it waits, and a dead landing's journal is reported once. */
function waitForLanding(session: string, c: Claim, journals: ResumeJournal[], out: ResumeDecision) {
  out.waits.push({ session, why: "it has a landing marker: a landing first" });
  const mine = journals.filter((j) => j.session === session);
  const gone = mine.find(
    (j) => !j.live && !(c.journalReported?.branch === j.branch && c.journalReported?.started === j.started),
  );
  if (gone && !mine.some((j) => j.live))
    out.reports.push({
      session,
      journal: { branch: gone.branch, started: gone.started },
      text: `${session} stopped on a usage limit that has reset, but its resume waits on a landing journal for ${gone.branch}${gone.started ? ` (started ${gone.started})` : ""} whose landing is no longer running. Run ${toolCmd.prd} land --resume ${gone.branch} from the main checkout to finish or undo that landing; the resume follows on a later tick.`,
    });
}

/** Why SESSION, an orchestrator's, isn't resumed yet by UNREAD: git gives no answer on whether its topic landed. */
function unreadLanding(session: string, unread: Record<string, string> = {}): string | null {
  const topic = topicOfName(session, "prd");
  if (!topic || !Object.hasOwn(unread, topic)) return null;
  return `whether its topic has landed can't be read: ${unread[topic]}`;
}

/** One claim C of SESSION judged into OUT; READY takes one that may be resumed. */
function judgeClaim(
  session: string,
  c: Claim,
  facts: Known &
    Pick<ResumeFacts, "rows" | "unread" | "paused" | "landing" | "journals" | "commands" | "endWaitMs">,
  out: ResumeDecision,
  ready: Ready[],
) {
  const { records, trees, drainOf, now } = facts;
  const { rows = [], unread, paused, landing, journals = [], commands, endWaitMs = END_WAIT_MS } = facts;
  const topic = topicOfName(session, "prd") ?? topicOfName(session, "plan") ?? session;
  const rec = records.get(session);
  const worktree = trees.get(session);
  const row = rows.find((r) => r.topic === topic);
  const started = timeOf(rec?.started ?? null);
  if (!worktree) return void out.drop.push({ session, why: "its worktree is gone" });
  if (!rec?.managed) return void out.drop.push({ session, why: "it has no managed record" });
  // Before a done row: landed or not, it is resumed once that can be read.
  const unknown = unreadLanding(session, unread);
  if (unknown) return void out.waits.push({ session, why: unknown });
  if (row?.state === "done") return void out.drop.push({ session, why: "its topic is done" });
  if (started !== null && c.since !== null && started > c.since && !(rec.pid && rec.pid === c.pid))
    return void out.drop.push({ session, why: "it came back meanwhile (a session started after the stall)" });
  // Neither ended nor opened: a session here would be a second one on the topic.
  if (row?.elsewhere) return void out.waits.push({ session, why: `${row.elsewhere} runs its topic` });
  if (paused) return void out.waits.push({ session, why: "the dispatcher is paused" });
  if (drainHolds(drainOf(session), topic))
    return void out.waits.push({
      session,
      why: `${usageWord(records.get(session)?.cli)} is ${drainOf(session).state}`,
    });
  if (row?.flags?.includes("hold")) return void out.waits.push({ session, why: "its topic is on hold" });
  if (landing?.has(session) || journals.some((j) => j.session === session)) {
    return waitForLanding(session, c, journals, out);
  }
  if (rec.live) {
    const pid = Number(rec.pid);
    if (commands === null) return void out.waits.push({ session, why: "the process table can't be read" });
    if (commands?.has(session))
      return void out.waits.push({ session, why: `it runs a ${toolCmd.prd} command` });
    if (c.termPid === pid && c.termAt != null && now - c.termAt >= endWaitMs)
      return void out.acts.push({ type: "kill", session, pid });
    if (c.termPid === pid) return void out.waits.push({ session, why: "sent TERM; waiting for it to end" });
    return void out.acts.push({ type: "end", session, pid });
  }
  const rotatedAt = timeOf(rec.rotatingAt ?? null);
  if (rec.rotating && (rotatedAt === null || now - rotatedAt < ROTATING_GRACE_MS))
    return void out.waits.push({ session, why: "it is being rotated" });
  ready.push({
    session,
    worktree,
    at: c.at,
    swap: c.error === SWAP_ERROR,
    moved: !!rec.moved,
    left: !!c.left,
  });
}

/**
 * This tick's resume. Pure.
 * facts.landing: sessions with a landing marker or a landing under them; commands: live sessions
 *   running a `prd` command (null: the process table couldn't be read); journals: the landing
 *   journals, each with its session and whether its pid runs
 */
export function resumeDecision({
  marks,
  sessions,
  worktrees,
  rows = [],
  unread,
  claimed = {},
  leads,
  landing = new Set(),
  journals = [],
  commands = new Set(),
  drain,
  ownDrains,
  pinDrains,
  paused = false,
  now,
  endWaitMs = END_WAIT_MS,
}: ResumeFacts): ResumeDecision {
  const records = new Map(sessions.map((s) => [s.name, s]));
  /** session → its worktree */
  const trees = new Map<string, string>();
  for (const w of worktrees) {
    const s = sessionOfBranch(w.branch);
    if (s) trees.set(s, w.name);
  }
  // The drain a session is resumed by: that of the program open-session.ts opens it on.
  const drainOf = (session: string) => {
    const own = onOwnAccount(records.get(session)?.cli);
    const its = records.get(session)?.drain;
    if (!own && its) return its;
    if (!own) return accountDrain({ drain, pinDrains }, records.get(session)?.kind ?? "") ?? drain;
    return ownDrains?.[own.id] ?? { state: "normal" as const, why: `no ${own.label} reading` };
  };
  const known: Known = { records, trees, drainOf, now };
  const { claims, ...marked } = claimMarks(marks, claimed, { ...known, leads });
  const out: ResumeDecision = { ...marked, drop: [], acts: [], waits: [], reports: [] };
  const ready: Ready[] = [];
  const facts = { ...known, rows, unread, paused, landing, journals, commands, endWaitMs };
  for (const [session, c] of Object.entries(claims)) judgeClaim(session, c, facts, out, ready);
  ready.sort((a, b) => a.at - b.at || a.session.localeCompare(b.session));
  const [first, ...rest] = ready;
  if (first)
    out.acts.push({
      type: "open",
      session: first.session,
      worktree: first.worktree,
      why: first.swap
        ? `ended by the account swap: the carry-on prompt on the current account (not counted toward the reopen limit)`
        : first.moved
          ? `stopped on a usage limit, and its role runs on another program now: started fresh there (not counted toward the reopen limit)`
          : first.left
            ? `stopped on a usage limit, and it opens on another account now: the carry-on prompt there (not counted toward the reopen limit)`
            : `stopped on a usage limit that has reset: --continue with the carry-on prompt (not counted toward the reopen limit)`,
    });
  for (const r of rest)
    out.waits.push({ session: r.session, why: `one resume a tick: ${first?.session} first` });
  return out;
}

/** The sessions the pick must leave to the resume: claimed now or before. Pure. */
export function resumingOf(claimed: Record<string, Claim>, d: ResumeDecision) {
  const dropped = new Set(d.drop.map((x) => x.session));
  return new Set([...Object.keys(claimed), ...d.claim.map((x) => x.session)].filter((s) => !dropped.has(s)));
}
