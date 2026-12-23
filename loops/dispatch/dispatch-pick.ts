// The dispatcher's pick: what `dispatch` does this tick, and why it
// passed every other topic over. Pure: the facts in (the dispatcher gathers
// them), one action and its reasons out. No hold: a topic whose plan just
// landed is `planned` like any other and may start once its planner is gone
// (rule 4). "Being planned" is the row's `draft` flag (state `draft`), never a
// folder: a store topic's planner works in a detached checkout `.loops/plan-<topic>`
// (worktreesOf lists it with `detached: true`), a repo topic's on plan/<topic>.
//
// The rules, in order (plans/orchestration-3-prd.md, _The pick_):
//   1. Paused: nothing.
//   2. A prd/ or plan/ worktree whose session record is `managed` with no live
//      session, and not marked `rotating` in the last ROTATING_GRACE_MS:
//      `reopen`. After MAX_REOPENS reopens: an `ask` ("reopen again" or "hold
//      the topic"), and the topic is skipped while that ask is open. A row
//      flagged `hold` (the answer "hold the topic") is never reopened. A
//      worktree with no managed record was opened by hand: only reported, but
//      it still takes a slot and its hot files. A session the resume claimed
//      (dispatch/resume-decision.ts: stalled on a usage limit, its reset passed) is the resume's:
//      never reopened here, so it never counts toward MAX_REOPENS. Nor is one whose stall
//      mark's reset is still ahead (`stalled`: ended on its own account's limit while the
//      dispatcher's is normal): the resume takes it after that reset. A session whose
//      liveness is unknown (`unknown`: ps failed, as in a sandbox) is no death: never
//      reopened. Nor is a standing topic's orchestrator with nothing open (no triaged or
//      in-progress item) and no slice worktree: it would only hold the lane (RISA-1193). Nor
//      one that ended itself (`selfEnded`: `end` from its own session, RISA-3188) with no slice
//      worktree: it found nothing sliceable, so it is neither reopened nor counted until new
//      work appears (selfEndBlock: an item it didn't have, a topic that held hot files at its
//      end no longer running, or an item a declared wait named no longer named). Its reopen is
//      its topic's start (RISA-2759): below rule 5's wave minimum with no go it stays down, new
//      work or not, the urgent topic aside; a go reopens it, new work or not.
//      A plan folder (branch or detached) is finished when its row is not `draft`, `to-write`
//      or `replan`: a finished one is tidy's, never reopened. A planner's restarts (this rule's
//      reopens and rule 6's plans of a `draft` row) share one per-topic count, facts.planRestarts,
//      kept in the dispatcher's state and reset when the row's `draft` clears: past MAX_REOPENS,
//      an ask. A lander topic's orchestrator (fix-lander, PRD _The switch_) is read first, ahead of
//      the landed, hold and not-managed cases: marked `running` (its wave is the lander's) and not
//      live, never reopened; marked `open` (its wave landed or was handed back) and not live,
//      reopened on a held row and on an idle standing one too, managed or not, with `counted:
//      false` (no reopen limit, no "died again" ask for that one reopen); a drain or a usage
//      limit passes it over as any reopen. Marked `opened` (that reopen taken) it is an ordinary
//      dead session.
//   3. Busy: no start and no plan (reopens still happen). Draining or limited
//      (drain-core.ts, facts.drain): no start, plan, reopen or reopen ask, except that
//      while draining the allowance's topic (facts.drain.allow: `dispatch --allow`)
//      still may (drain-core.ts drainHolds).
//   4. A `planned` topic may `start` when a slot is free, every `After` topic
//      is `done` or landed (rule 8's guard: a finished topic whose row stayed planned,
//      RISA-4334), no running topic shares a hot-file prefix with it, no earlier
//      planned topic held back only by a running topic's hot files shares one
//      with it (that topic reserves them against later rows, RISA-2041), no
//      `alone` topic runs (and nothing runs when it is the `alone` one), and
//      it has no open question (one awaiting an answer; a defaulted one
//      doesn't count, nor one marked `blocks: no`, RISA-4676). Never while a planner session for it is live in its
//      checkout (the record plan-<topic>), nor while a plan/<topic> branch worktree exists (a repo topic's,
//      or a planner's from before the draft flag: it delays the start until `rm` or tidy
//      removes it). A detached plan checkout alone blocks nothing. A `draft` row
//      never starts (its state isn't `planned`). A spent row (spentRow: planned, not standing, no prd/
//      worktree, no unfinished items, triaged or claimed (RISA-1166): its work
//      all landed but its row stayed planned, RISA-1040) is never started; its reason says to mark it done
//      or add items. The dispatcher never marks it done itself. A parked row (parkedRow: nothing
//      open or waiting, only blocked items, RISA-1268) is never started, never spent and never
//      offered as done; its reason says it has only blocked items.
//   5. A fixes topic (`standing`) also needs at least caps.fixesMin waiting
//      items: the wave minimum (wave-min.ts, RISA-1658; 3 by default), a gate, not a
//      preference. Its go (facts.waveGo: `dispatch --wave-go`, the user's or the coordinator's)
//      lets it start below the minimum. Two may run at once when rule 4 lets them (RISA-1032),
//      but all fixes topics together hold at most fixesShare lanes: the lane cap - 1, or the one
//      lane at a cap of 1, so a lane always stays for other work (the user, 2026-12-01). A start
//      waits while they hold that many; nothing running ends (a reopen keeps its lane).
//      URGENT_TOPIC (`fixes-urgent`, any work the user or the backlog session deems urgent) goes
//      first: it starts before every other start and plan, needs no minimum, and the share never
//      holds it (it counts in it, so the other fixes topics give way). With no lane free it waits
//      for the next fixes hand-over, which closes to give it that lane (commands/close-verdict.ts standingClose).
//      A lone urgent item (urgent-hotfix.ts loneUrgent: one waiting, no urgent orchestrator, no
//      go) gets a hotfix in place of that start: `hotfix`, with the item and its hotfix's name
//      (RISA-1659). Each live hotfix-urgent-* worktree whose session opened (urgent-hotfix.ts
//      hotfixLanes) counts as a running urgent session, in the lanes, in the share and against an
//      `alone` topic (RISA-1741); an idle urgent row with a stranded claim waiting counts as planned.
//      A parked standing topic (facts.parked, RISA-1569) doesn't start: one that closed with
//      nothing runnable, its waiting items all left for running topics' hot files. The pick can't
//      know an item's files (the orchestrator reads them), so the dispatcher remembers instead
//      (standingMemory). It does know the running topics holding hot files (hotKeepers): a
//      wave-minimum reason and a go's start name them, though not the items (RISA-2150). A parked one stays
//      parked while every topic that held hot files at its start still runs and no new item is filed; its reason names those topics. One that closed with
//      nothing runnable while no topic held hot files (its items waiting on the user or a CI
//      diagnostic no declared wait names, RISA-2630) stays parked until a new item or a wave go. Nor does one whose waiting
//      items all wait outside it (RISA-1972): each named by a live declared wait (facts.waited, a
//      CI run's or a command's: `job watch --note <id>`); the wave minimum counts only the rest.
//      Nor does one whose waiting items the project files in another topic (its row's `redirect`,
//      from backlog.redirects, RISA-4233): they count for nothing here without a wave go.
//   6. A `to-write` topic with waiting items, a `replan` one (flagged
//      `replan`: sent back to its planner, RISA-998; it needs no waiting
//      items), or a `draft` one with no plan folder and no live planner (its
//      planner stopped: the new one reads the hand-over; it needs no waiting items,
//      and past MAX_REOPENS restarts it is an ask, rule 2's count)
//      may be `plan`ned, in row order, when every
//      `After` topic is `done` or landed (rule 4) and no planner runs, other than ones whose
//      topic has an open question (at most caps.planners + 1 planners, less those whose topic
//      has a `--waits` question open WAITING_PLANNER_MS or more: RISA-4634), and
//      the lookahead has room: the planned topics waiting to start (state
//      `planned`, not `standing`, not `hold`, not running, not spent, not parked, not on a
//      running topic's hot files: RISA-2735) plus the
//      planners running (a plan worktree, branch or detached, whose row is `to-write`,
//      `replan` or `draft`, and whose removal wasn't cut off: RISA-4610) number fewer than the lane cap (caps.prds) + 1. A `hold` topic
//      is never planned here (its state is `hold`, not `to-write`); planning
//      one early stays possible by hand (`plan`).
//   7. Starts before plans; within each, row order, but URGENT_TOPIC starts first (rule 5).
//      `hold`, `done`, `idle` and spent rows are never picked.
//   8. A landed topic (facts.landed, landing/landed-items.ts's landedTopics: its last
//      landing is in dev with only docs past it and no slice left in its
//      plan) is never started or reopened, whatever its row says: the guard
//      beside the `done` flag (B-431: planner-3 landed with its row still
//      planned, and was started nine times). A standing topic is never one.
//   9. The work switch off (machine.ts; facts.work): no start and no plan,
//      each planned, to-write and replan row's reason naming it (reopens still happen).
//  10. Retired: a `design` row once waited on a design review's go; it starts on
//      its landed plan like any row (skeptic-placement, RISA-2207).
//
// Hot files collide when a prefix of one topic starts with a prefix of the
// other, as plain text (`loops/sessions/session` and
// `loops/sessions/session.sh`); a topic with no hot files collides with nothing.

import { awaitsAnswer, fromHere, holdsTopic } from "../attention/door.ts";
import { isLateCard } from "../planning/door.ts";
import { NEVER_HOT, branchKinds, liveHot, toolCmd } from "../config/config.ts";
import { WORK_VAR } from "../config/machine.ts";
import { URGENT_TOPIC, hotfixLanes, loneUrgent, strandedClaims, urgentWaiting } from "./urgent-hotfix.ts";
import { DEFAULT_WAVE_MIN, goText } from "./wave-min.ts";
import type { Ask } from "../attention/door.ts";
import { toldOf } from "../messaging/door.ts";
import type { JobRecord } from "../jobs/door.ts";
import type { UrgentItem } from "./urgent-hotfix.ts";
import type { WaveGo } from "./wave-min.ts";
import { ROTATING_GRACE_MS } from "../sessions/door.ts";
import { kindOfName, topicOfName } from "../roles/door.ts";
import { usageWord } from "../usage/door.ts";

export { ROTATING_GRACE_MS, URGENT_TOPIC };

/** A managed session that died is reopened this many times; the next death is an ask. */
export const MAX_REOPENS = 2;
/** A planner whose `--waits` question has been open this long holds no planner slot (rule 6, RISA-4634). */
export const WAITING_PLANNER_MS = 15 * 60_000;
/** The `session` of the asks the dispatcher files itself. */
export const DISPATCH_SESSION = "dispatch";
/** The `session` of the keep-alive's own question (keep-alive.ts): no topic's question, never a reopen one. */
export const KEEP_SESSION = "dispatch-keep";
/** The answers a reopen ask offers. */
export const REOPEN_OPTIONS: string[] = ["reopen again", "hold the topic"];
/** The caps when the caller gives none: RISA_MAX_PRDS, RISA_MAX_PLANNERS, the wave minimum (wave-min.ts). */
export const DEFAULT_CAPS = { prds: 4, planners: 1, fixesMin: DEFAULT_WAVE_MIN };
/** How many lanes the fixes topics together may hold (rule 5): the lane cap - 1, or 1 at a cap of 1. */
export const fixesShare = (prds: number): number => (prds > 1 ? prds - 1 : 1);
/** The start of the reason a fixes topic waits on the share (rule 5); commands/close-verdict.ts reads it. */
export const SHARE_WHY = "fixes topics hold";

/**
 * A `backlog prd list --json` row: state worked out, waiting (triaged) items
 * counted (and their ids, and those of type feature), open ones (triaged or in-progress; none given: waiting), and
 * blocked ones (waiting on another item; in neither count); hotPaths: its hot list as paths, a
 * context:<name> claim expanded (RISA-1908), which the overlap rule and the park read (none, from
 * an older list: hot); redirect: the topic the project files this one's waiting items in
 * (backlog.redirects, RISA-4233)
 */
export type PickRow = {
  topic: string;
  flags?: string[];
  after?: string[];
  hot?: string[];
  hotPaths?: string[];
  state: string;
  waiting?: number;
  waitingIds?: string[];
  featureIds?: string[];
  open?: number;
  blocked?: number;
  redirect?: string;
  review?: { hash: string };
};
/**
 * A worktree in .loops: only prd/<topic> and plan/<topic> branches count, and a
 * detached plan-<topic> checkout (a store topic's planner; branch "")
 */
export type PickWorktree = { name: string; branch: string; detached?: boolean };
/**
 * A session record (prd-<topic>, plan-<topic>) with its liveness; rotatingAt
 * is when it was marked rotating (ms or ISO; none counts as just now); removing: when
 * `rm` began taking its worktree down (RISA-1571), so its end is no death;
 * lander: the lander's mark (fix-lander): `running`, `open` or `opened`;
 * selfEnded: it ended itself (end-session.sh) since its last start (RISA-3188): the mark's time;
 * selfEndItems: its topic's waiting ids at that end, as the end recorded them (RISA-3324);
 * bye: when it signed off with `risa bye` (its record's `bye`; session.sh clears it on each start), so its end is no death (RISA-2902);
 * resuming: the resume after a limit has claimed it (dispatch/resume-decision.ts); stalled: its stall mark's
 * reset is still ahead (drain-core.ts stalledSessions); unknown: ps failed, so `live` is no reading
 */
export type PickSession = {
  name: string;
  live: boolean;
  managed?: boolean;
  rotating?: boolean;
  rotatingAt?: number | string | null;
  resuming?: boolean;
  stalled?: boolean;
  unknown?: boolean;
  removing?: string;
  lander?: string;
  selfEnded?: string | boolean;
  selfEndItems?: string[];
  bye?: number | string | null;
  /** Why its reopen can't open on Claude, judged on its own account (null: it can); unset: its kind's loginHeld. */
  loginHeld?: string | null;
};
export type PickAsk = {
  id: string;
  kind: string;
  topic: string;
  session?: string | null;
  /** How blocking it is (asks.ts blocksOf): `now`, `soon` or `no`; none reads `now`. */
  blocks?: string | null;
  /** Whether it takes its recommended answer at its time (`--defaults`); false: it waits (`--waits`). */
  defaults?: boolean;
  askedAt?: string | null;
  answeredAt?: string | null;
  doneAt?: string | null;
  defaulted?: boolean;
  machine?: string | null;
};
/**
 * reopens: each prd session's reopens; planRestarts: each topic's planner restarts (rules 2 and 6);
 * codexFailed: each session whose start failed (Codex's or Claude's, RISA-4112), by its failure
 *   line, counted in those two (RISA-4035);
 * machine: this machine's name: only its asks are the dispatcher's own (asks.ts fromHere, RISA-1798);
 * parked: the standing topics that closed with nothing runnable (standingMemory);
 * selfEnds: each self-ended prd session's topic as it was at its end (selfEndMemory);
 * waveGo: each fixes topic's go to start or cut a wave below the wave minimum (wave-min.ts);
 * urgentItems: the urgent topic's triaged and in-progress items with their notes (urgent-hotfix.ts);
 * unlanded: the fix topics one builder builds whose branch holds code not landed (RISA-4689);
 * waited: item id → the live declared wait that names it (waitedItems, RISA-1972)
 */
export type PickFacts = {
  rows: PickRow[];
  worktrees?: PickWorktree[];
  sessions?: PickSession[];
  asks?: PickAsk[];
  reopens?: Record<string, number>;
  planRestarts?: Record<string, number>;
  codexFailed?: Record<string, string>;
  busy?: boolean;
  paused?: boolean;
  caps?: Partial<typeof DEFAULT_CAPS>;
  now?: number;
  machine?: string;
  drain?: { state: "normal" | "draining" | "limited"; why: string; allow?: string | null };
  /** The drain of each program with an account of its own, by its id, and the kinds (`prd`, `plan`) whose role runs on one: judged by it, not `drain`. */
  ownDrains?: Record<
    string,
    { state: "normal" | "draining" | "limited"; why: string; allow?: string | null }
  >;
  ownKinds?: Record<string, string>;
  /** Why a kind (`prd`, `plan`, `hotfix`) can't open on the machine's accounts: its account is logged out (login-check.ts). */
  loginHeld?: Record<string, string>;
  landed?: Record<string, { sha: string }>;
  unlanded?: string[];
  work?: { on: boolean; why: string };
  parked?: Record<string, StandingRun>;
  selfEnds?: Record<string, SelfEnd>;
  waveGo?: Record<string, WaveGo>;
  urgentItems?: UrgentItem[];
  waited?: Record<string, string>;
};
/**
 * A standing topic's start as the dispatcher remembers it: its waiting items' ids and the
 * running topics that held hot files then; parked: it closed with those items untouched;
 * coordinator: the start was the coordinator's order (its wave go, coordinatorOrdered)
 */
export type StandingRun = { items: string[]; by: string[]; parked?: boolean; coordinator?: boolean };
/**
 * A standing topic as its self-ended orchestrator left it (RISA-3188): the end's mark (at, its
 * session's selfEnded), its waiting items' ids, the other running topics holding hot files, and
 * its waiting items a declared wait named
 */
export type SelfEnd = { at?: string | boolean; items: string[]; by: string[]; waited: string[] };
/** down: its worktree's orchestrator is gone and nothing brings it back by itself (RISA-4392, dead-lane.ts). */
export type Reason = { topic?: string; why: string; down?: true };
/**
 * counted: false on the planned reopen of a lander topic's closer (rule 2): neither counted nor limited;
 * hotfix: a lone urgent item's (item) hotfix, named name (urgent-hotfix.ts loneUrgent)
 */
export type Pick = {
  action: "start" | "plan" | "hotfix" | "reopen" | "ask" | "resume" | "none";
  topic?: string;
  session?: string;
  worktree?: string;
  why?: string;
  text?: string;
  options?: string[];
  item?: string;
  name?: string;
  counted?: false;
  reasons: Reason[];
};

const asTime = (t: number | string | null | undefined): number =>
  typeof t === "number" ? t : typeof t === "string" ? Date.parse(t) : NaN;

/** prd/<topic> or plan/<topic> → { kind, topic }; anything else → null. */
export function worktreeKind(branch: string): { kind: "prd" | "plan"; topic: string } | null {
  const kind = branchKinds().kindOf(branch);
  const topic = kind === "prd" || kind === "plan" ? branchKinds().nameOf(branch, kind) : null;
  return kind && topic && !topic.includes("/") ? { kind: kind as "prd" | "plan", topic } : null;
}

/**
 * A .loops worktree's kind and topic: its branch's (worktreeKind), or a detached
 * plan-<topic> checkout's from its folder name; anything else → null.
 */
export function worktreeOf(w: PickWorktree): { kind: "prd" | "plan"; topic: string } | null {
  if (!w.detached) return worktreeKind(w.branch);
  const topic = topicOfName(w.name, "plan");
  return topic && !topic.includes("/") ? { kind: "plan" as const, topic } : null;
}

/** MAP's own entry for KEY, a topic name: one named as an inherited property (`constructor`) has none (RISA-4538). */
const entryOf = <T>(map: Record<string, T> | undefined, key: string): T | undefined =>
  map && Object.hasOwn(map, key) ? map[key] : undefined;

/** Whether a row's state is a planner's at work: to-write, replan or draft. */
const planning = (state: string | undefined): boolean =>
  state === "to-write" || state === "replan" || state === "draft";

/**
 * The planner restart counts (topic → restarts, rules 2 and 6) that stay: a topic's count resets
 * once its row's `draft` clears (a finished plan), so only a row flagged `draft`, or one still
 * `to-write` or `replan`, keeps its count. Pure: the dispatcher writes what it drops.
 */
export function planRestartsKept(
  counts: Record<string, number> = {},
  rows: { topic: string; state: string; flags?: string[] }[] = [],
): Record<string, number> {
  const byTopic = new Map(rows.map((r) => [r.topic, r]));
  return Object.fromEntries(
    Object.entries(counts).filter(([t]) => {
      const r = byTopic.get(t);
      return !!r && ((r.flags ?? []).includes("draft") || planning(r.state));
    }),
  );
}

/**
 * The first pair of hot-file prefixes that collide (one starts with the other,
 * as plain text), the longer one first; null when none does. A path no topic
 * holds (liveHot, NEVER: NEVER_HOT or a project's neverHot) collides with nothing (RISA-2806, RISA-3325).
 */
export function hotCollision(
  a: string[] = [],
  b: string[] = [],
  never: readonly string[] = NEVER_HOT,
): string | null {
  for (const x of liveHot(a, never))
    for (const y of liveHot(b, never)) {
      if (!x || !y) continue;
      if (x.startsWith(y)) return x;
      if (y.startsWith(x)) return y;
    }
  return null;
}

/**
 * The running topic and the hot file that hold ROW back (RISA-3138): the first of RUNNING (in
 * order, ROW's own topic skipped) whose hot files collide with ROW's (hotCollision, on hotPaths
 * where the list has them), or null. The pick's one hot-file check: its start, its lookahead
 * and its reasons all read this.
 */
export function hotHold(row: PickRow, running: PickRow[]): { topic: string; file: string } | null {
  for (const o of running) {
    if (o.topic === row.topic) continue;
    const file = hotCollision(row.hotPaths ?? row.hot, o.hotPaths ?? o.hot);
    if (file) return { topic: o.topic, file };
  }
  return null;
}

/**
 * The items the live declared waits name (RISA-1972): item id → `wait <job id> (<condition>)`,
 * for each id-shaped word (B-12, RISA-1552) in a wait's note, condition or label. WAITS: the
 * live waits only (jobs' liveWait); the first wait naming an id wins.
 * NORMALIZE (config.ts backlogIds' normalize) keys each id as the backlog row names it, so a
 * wait naming a former id (B-772) matches its row's RISA-772; none: as written. A `commit:`
 * condition's ids are the work awaited, not the waiting item (RISA-2569): the topic holding that
 * item lands the commit, so they're skipped; its note and label still name items.
 */
export function waitedItems(
  waits: JobRecord[],
  normalize: (id: string) => string = (id) => id,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const w of waits) {
    const waited = w.watch?.condition ?? "";
    const condition = waited.startsWith("commit:") ? "" : waited;
    for (const [id] of `${toldOf(w).note ?? ""} ${condition} ${w.label ?? ""}`.matchAll(
      /\b[A-Z][A-Z0-9]*-\d+\b/g,
    ))
      out[normalize(id)] ??= `wait ${w.id} (${waited})`;
  }
  return out;
}

/**
 * ROW's waiting items that wait outside it (RISA-1972): those a live declared wait names
 * (WAITED, waitedItems), each `<id> on <wait>`. Its blocked items are in no count already.
 */
export function outsideWaits(row: PickRow, waited: Record<string, string> = {}): string[] {
  return (row.waitingIds ?? []).filter((id) => waited[id]).map((id) => `${id} on ${waited[id]}`);
}

/**
 * Whether `row` is parked (RISA-1268): nothing open or waiting, and at least one item blocked
 * (waiting on another item). It has work ahead that can't start: it is never started, planned,
 * counted toward the lookahead, or offered as done (rules 4 and 6).
 */
export function parkedRow(row: PickRow): boolean {
  return (row.open ?? row.waiting ?? 0) === 0 && (row.waiting ?? 0) === 0 && (row.blocked ?? 0) > 0;
}

/**
 * Whether `row` is spent (RISA-1040): planned, not standing, no prd/<topic>
 * worktree, and no unfinished items: none triaged and none claimed (RISA-1166:
 * a worktree removed with its items in progress leaves them to restart). Its
 * work all landed but its row stayed `planned`: it is never started and fills
 * no lookahead (rules 4 and 6).
 */
export function spentRow(row: PickRow, worktrees: PickWorktree[] = []): boolean {
  if (row.state !== "planned" || (row.flags ?? []).includes("standing")) return false;
  if (parkedRow(row)) return false;
  if ((row.open ?? row.waiting ?? 0) !== 0) return false;
  return !worktrees.some((w) => {
    const k = worktreeKind(w.branch);
    return k?.kind === "prd" && k.topic === row.topic;
  });
}

/**
 * The asks that hold a topic (the pick's questionOf; landing/land-idle.ts's too): questions that
 * await an answer (a defaulted one has its answer), less one marked `blocks: no`, a card filed
 * unwaited (asks.ts holdsTopic) and the keep-alive's own. The dispatcher's own holds whatever its
 * mark: let through, the pick would file it again each tick.
 */
export const openQuestions = <A extends { kind?: string; session?: string | null }>(asks: A[]): A[] =>
  asks.filter((a) => {
    const ask = a as unknown as Ask;
    return a.session === DISPATCH_SESSION ? awaitsAnswer(ask) : a.session !== KEEP_SESSION && holdsTopic(ask);
  });

/** The topics running in FACTS: a prd/ worktree's, or a row whose state is `running`. */
export function runningTopics(facts: PickFacts): Set<string> {
  return new Set([
    ...(facts.worktrees ?? []).flatMap((w) => {
      const k = worktreeKind(w.branch);
      return k?.kind === "prd" ? [k.topic] : [];
    }),
    ...(facts.rows ?? []).filter((r) => r.state === "running").map((r) => r.topic),
  ]);
}

/**
 * The running topics other than TOPIC holding a live hot file (RISA-2150): a waiting item of
 * TOPIC that touches one is left, and a run of it with nothing else parks (parkedBlock).
 */
export function hotKeepers(facts: PickFacts, topic: string): string[] {
  const running = runningTopics(facts);
  return (facts.rows ?? [])
    .filter((r) => r.topic !== topic && running.has(r.topic) && liveHot(r.hotPaths ?? r.hot).some(Boolean))
    .map((r) => r.topic);
}

/** The note a below-minimum reason carries when running topics hold hot files (RISA-2150). */
const hotKeepersNote = (facts: PickFacts, topic: string): string => {
  const by = hotKeepers(facts, topic);
  return by.length
    ? `; running topics holding hot files: ${by.join(", ")} (a waiting item that touches them parks the wave after a go)`
    : "";
};

/**
 * What the dispatcher remembers of starting standing TOPIC (RISA-1569): its waiting items' ids
 * and the other running topics with hot files, `by: []` when none runs (RISA-2630: its items may
 * still wait on the user or a CI run no declared wait names). Null when it isn't standing.
 * FACTS: the facts the pick started it on.
 */
export function standingRun(facts: PickFacts, topic: string): StandingRun | null {
  const rows = facts.rows ?? [];
  const row = rows.find((r) => r.topic === topic);
  if (!row?.flags?.includes("standing") || !row.waitingIds) return null;
  return {
    items: [...row.waitingIds],
    by: hotKeepers(facts, topic),
    ...(coordinatorOrdered(facts, topic) ? { coordinator: true } : {}),
  };
}

/**
 * The dispatcher's memory of its standing starts, brought up to FACTS (RISA-1569): RUNS (topic →
 * StandingRun) as they stay, and the parked ones the pick reads. A run whose prd/ worktree is
 * still there stays as it is. One whose worktree is gone is parked when it closed with nothing
 * runnable: the same items waiting, none claimed or new, and every `by` topic still running (none
 * held hot files: `by` empty, RISA-2630). A parked one stays parked while every `by` topic runs
 * and no new item is filed; anything else is forgotten, so the next start is the pick's as before.
 * A wave go starts a parked one with `by` empty (parkedBlock); the start's run replaces it.
 */
export function standingMemory(
  runs: Record<string, StandingRun> = {},
  facts: PickFacts,
): { runs: Record<string, StandingRun>; parked: Record<string, StandingRun> } {
  const running = runningTopics(facts);
  const hasWorktree = new Set(
    (facts.worktrees ?? []).flatMap((w) => {
      const k = worktreeKind(w.branch);
      return k?.kind === "prd" ? [k.topic] : [];
    }),
  );
  const kept: Record<string, StandingRun> = {};
  const parked: Record<string, StandingRun> = {};
  for (const [topic, run] of Object.entries(runs)) {
    const order = run.coordinator ? { coordinator: true } : {};
    if (hasWorktree.has(topic)) {
      kept[topic] = { items: run.items, by: run.by, ...order };
      continue;
    }
    const row = (facts.rows ?? []).find((r) => r.topic === topic);
    const ids = row?.waitingIds;
    if (!row || !ids?.length || !run.by.every((t) => running.has(t))) continue;
    const had = new Set(run.items);
    if (!ids.every((id) => had.has(id))) continue;
    if (!run.parked && ids.length !== had.size) continue;
    kept[topic] = parked[topic] = { items: run.items, by: run.by, parked: true, ...order };
  }
  return { runs: kept, parked };
}

/**
 * The topics PARKED standing ROW waits on (RISA-1569), or null when it may start: none recorded,
 * a `by` topic no longer running, or a waiting item it didn't have (a new one; with no ids, more
 * waiting than it had). An empty list: it closed with nothing runnable and no topic held hot
 * files (RISA-2630), so only a new item or a wave go (GO: the row's facts.waveGo[topic]) starts it.
 */
export function parkedBlock(
  row: PickRow,
  run: StandingRun | undefined,
  running: Set<string>,
  go?: unknown,
): string[] | null {
  if (!run?.parked || !(row.flags ?? []).includes("standing")) return null;
  if (!run.by.length && go) return null;
  if (!run.by.every((t) => running.has(t))) return null;
  const had = new Set(run.items);
  const fresh = row.waitingIds ? row.waitingIds.some((id) => !had.has(id)) : (row.waiting ?? 0) > had.size;
  return fresh ? null : run.by;
}

/**
 * The dispatcher's snapshots of self-ended orchestrators (RISA-3188), brought up to FACTS: ENDS
 * (session → SelfEnd) kept for each prd session still marked selfEnded on a standing row by the
 * same end (its mark's time: a reopened session that ended itself again before any tick saw it
 * restarted is a new end, with the item that reopened it), a new one taken from the end's own
 * record of its waiting ids (selfEndItems, RISA-3324: an item filed between the end and this
 * gather is new to it) or, from a mark with none (an older release's), FACTS as it is now, and
 * the rest (reopened, gone) forgotten.
 */
export function selfEndMemory(ends: Record<string, SelfEnd> = {}, facts: PickFacts): Record<string, SelfEnd> {
  const rows = facts.rows ?? [];
  const waited = facts.waited ?? {};
  const out: Record<string, SelfEnd> = {};
  for (const s of facts.sessions ?? []) {
    if (!s.selfEnded || kindOfName(s.name) !== "prd") continue;
    const topic = s.name.slice(4);
    const row = rows.find((r) => r.topic === topic);
    if (!row?.flags?.includes("standing")) continue;
    const kept = ends[s.name];
    const items = [...(s.selfEndItems ?? row.waitingIds ?? [])];
    out[s.name] =
      kept && kept.at === s.selfEnded
        ? kept
        : {
            at: s.selfEnded,
            items,
            by: hotKeepers(facts, topic),
            waited: items.filter((id) => waited[id]),
          };
  }
  return out;
}

/**
 * Whether a self-ended orchestrator of ROW stays down (RISA-3188): no snapshot yet (END
 * missing), or nothing new since it: no waiting item it didn't have (with no ids, no more than
 * it had), every topic that held hot files at its end still running, and every item a declared
 * wait named then still named (WAITED).
 */
export function selfEndBlock(
  row: PickRow,
  end: SelfEnd | undefined,
  running: Set<string>,
  waited: Record<string, string> = {},
): boolean {
  if (!end) return true;
  const had = new Set(end.items);
  const fresh = row.waitingIds ? row.waitingIds.some((id) => !had.has(id)) : (row.waiting ?? 0) > had.size;
  return !fresh && end.by.every((t) => running.has(t)) && end.waited.every((id) => waited[id]);
}

/**
 * Whether TOPIC's wave go is what starts it (RISA-2630): parked with nothing runnable and no
 * topic holding hot files, no new item since. Its start spends the go, or each close would
 * start it again.
 */
export function goUnparks(facts: PickFacts, topic: string): boolean {
  const row = (facts.rows ?? []).find((r) => r.topic === topic);
  const by = row ? parkedBlock(row, entryOf(facts.parked, topic), runningTopics(facts)) : null;
  return !!by && !by.length && !!entryOf(facts.waveGo, topic);
}

/**
 * The reason a standing ROW parked with no topic holding hot files gives (RISA-2630): its N
 * waiting items unchanged since it closed.
 */
const closedParked = (row: PickRow, n: number): string =>
  `parked: it closed with nothing runnable (${n} item${n === 1 ? "" : "s"} unchanged since); a new item or \`${toolCmd.prd} dispatch --wave-go ${row.topic}\` starts it`;

/**
 * Whether TOPIC's start is the coordinator's order (RISA-2257): its wave go (`dispatch
 * --wave-go <topic> --by coordinator`) is the coordinator's.
 */
export const coordinatorOrdered = (facts: PickFacts, topic: string): boolean =>
  entryOf(facts.waveGo, topic)?.by === "coordinator";

/**
 * The coordinator's mailbox messages on its parked starts (RISA-2257): one per parked
 * standing row (parkedBlock) whose start it ordered, before it (its go waits) or at it (the
 * run remembers), keyed `park:<topic>`, naming the topics it waits on and what clears it.
 */
export function parkTells(facts: PickFacts): { key: string; topic: string; text: string }[] {
  const running = runningTopics(facts);
  return (facts.rows ?? []).flatMap((r) => {
    const run = entryOf(facts.parked, r.topic);
    const by = parkedBlock(r, run, running, entryOf(facts.waveGo, r.topic));
    if (!by || !(run?.coordinator || coordinatorOrdered(facts, r.topic))) return [];
    const n = r.waiting ?? run?.items.length ?? 0;
    if (!by.length)
      return [
        {
          key: `park:${r.topic}`,
          topic: r.topic,
          text: `Your order to start ${r.topic} is ${closedParked(r, n)}.`,
        },
      ];
    const ending = by.length === 1 ? `${by[0]} ending` : "one of them ending";
    const rm = by.map((t) => `\`${toolCmd.prd} rm ${t}\` if ${t} is held with nothing of its own`).join("; ");
    return [
      {
        key: `park:${r.topic}`,
        topic: r.topic,
        text: [
          `Your order to start ${r.topic} is parked: its ${n} waiting item${n === 1 ? "" : "s"} wait${n === 1 ? "s" : ""} on ${by.join(", ")}'s hot files, so it won't start.`,
          `Clears: a new item or ${ending} starts it; ${rm}.`,
        ].join("\n"),
      },
    ];
  });
}

/**
 * The dispatcher's coordinator messages (state coordinatorTold: key → when told) brought up to
 * FACTS (RISA-2257): TOLD less each key whose cause has passed (`park:<topic>` once it isn't a
 * parked tell any more, its topic running included; `start:<topic>` once the topic runs or its
 * coordinator's go is gone; `hotfix:<name>` once its item isn't the lone urgent one waiting),
 * and the park tells not yet told, which the tick sends and keys.
 */
export function coordinatorTells(
  told: Record<string, string> | undefined = {},
  facts: PickFacts,
): { told: Record<string, string>; due: { key: string; topic: string; text: string }[] } {
  const running = runningTopics(facts);
  const parks = parkTells(facts);
  const lone = loneUrgent(facts);
  const holds = (key: string): boolean => {
    const at = key.indexOf(":");
    const kind = key.slice(0, at);
    const name = key.slice(at + 1);
    if (kind === "park") return parks.some((t) => t.key === key);
    if (kind === "start") return !running.has(name) && coordinatorOrdered(facts, name);
    if (kind === "hotfix") return lone?.name === name;
    // A pin bump's failed opening, a dead lane: kept here, dropped by their own steps (resume.ts, dead-lane.ts).
    if (kind === "pin" || kind === "dead") return true;
    return false;
  };
  const kept = Object.fromEntries(Object.entries(told).filter(([k]) => holds(k)));
  return { told: kept, due: parks.filter((t) => !(t.key in kept)) };
}

export function pick(facts: PickFacts): Pick {
  // An idle urgent row with a stranded claim waiting (urgent-hotfix.ts) is planned: it has work.
  const urgentStranded = facts.urgentItems ? urgentWaiting(facts).length : 0;
  // A planned urgent row's waiting count has only its triaged items: its stranded claims are
  // startable work too (RISA-2175). An idle row turned planned counts them in `waiting` already.
  const urgentRow = (facts.rows ?? []).find((r) => r.topic === URGENT_TOPIC);
  const strandedExtra = urgentRow && urgentRow.state !== "idle" ? strandedClaims(facts) : [];
  const rows = (facts.rows ?? []).map((r): PickRow =>
    r.topic === URGENT_TOPIC && r.state === "idle" && urgentStranded
      ? { ...r, state: "planned", waiting: urgentStranded }
      : r,
  );
  const caps = { ...DEFAULT_CAPS, ...facts.caps };
  const now = facts.now ?? Date.now();
  const byTopic = new Map(rows.map((r) => [r.topic, r]));
  const order = new Map(rows.map((r, i) => [r.topic, i]));
  const sessions = new Map((facts.sessions ?? []).map((s) => [s.name, s]));
  const reopens = facts.reopens ?? {};
  const planRestarts = facts.planRestarts ?? {};
  // A planner's restarts are counted per topic (rules 2 and 6); an orchestrator's per session.
  const reopensOf = (w: { kind: string; topic: string; session: string }): number =>
    (w.kind === "plan" ? entryOf(planRestarts, w.topic) : reopens[w.session]) ?? 0;
  const flags = (r: PickRow | undefined): string[] => r?.flags ?? [];
  /** Why a landed topic stays down (rule 8), or null; never a standing one. */
  const landedWhy = (topic: string): string | null => {
    const l = entryOf(facts.landed, topic);
    if (!l || flags(byTopic.get(topic)).includes("standing")) return null;
    return `landed in dev as ${l.sha.slice(0, 7)} with no slice left`;
  };
  // Near or past a usage limit: nothing new opens (drain-core.ts).
  // A start or reopen (`prd`) or a plan (`plan`) is judged by the drain of the program its role runs on:
  // its own account's (none read: unknown, never holds) for a kind in ownKinds, else the accounts'. A lone
  // urgent item's hotfix (`hotfix`) is an interactive role, on the default program: always the accounts'.
  type DrainKind = "prd" | "plan" | "hotfix";
  const ownOf = (kind: DrainKind) => (kind === "hotfix" ? undefined : facts.ownKinds?.[kind]);
  const heldOf = (kind: DrainKind, s?: PickSession) => {
    const own = ownOf(kind);
    const d = own ? facts.ownDrains?.[own] : facts.drain;
    const login = own ? undefined : s?.loginHeld !== undefined ? s.loginHeld : facts.loginHeld?.[kind];
    if (login && d?.state !== "limited") return { state: "draining", why: login, allow: null, login: true };
    return d && d.state !== "normal" ? { ...d, login: false } : null;
  };
  const whyOfHeld = (kind: DrainKind, s?: PickSession) => {
    const h = heldOf(kind, s);
    if (h?.login) return h.why;
    return h ? `${usageWord(ownOf(kind))} is ${h.state}: ${h.why}` : "";
  };
  // The drain named when nothing is picked: a hotfix's only while a lone urgent item waits for one.
  const heldKind =
    (["prd", "plan", ...(loneUrgent(facts) ? (["hotfix"] as const) : [])] as const).find((k) => heldOf(k)) ??
    null;
  const planHeldWhy = whyOfHeld("plan");
  // Whether the drain holds TOPIC's KIND: as drain-core.ts drainHolds (not imported: drain-core.ts imports keep-alive.ts, which imports this).
  const holds = (topic: string, kind: DrainKind = "prd", s?: PickSession): boolean => {
    const h = heldOf(kind, s);
    return !!h && !(h.state === "draining" && h.allow && h.allow === topic);
  };
  // The work switch (rule 9): off, nothing new starts or is planned in this repo.
  const workOff =
    facts.work && !facts.work.on
      ? `the work switch is off (${facts.work.why}; ${WORK_VAR}=1 turns it on for one process)`
      : null;

  // An open question is one that awaits an answer and holds its topic: a defaulted one has its answer.
  const asks = openQuestions(facts.asks ?? []);
  // A late card (asks.ts isLateCard) holds its row from starting until a replan or a dismissal.
  const lateOf = (topic: string): PickAsk | undefined =>
    (facts.asks ?? []).find((a) => a.topic === topic && isLateCard(a as Ask));
  const questionOf = (topic: string): PickAsk | undefined => asks.find((a) => a.topic === topic);
  const reopenAskOf = (topic: string): PickAsk | undefined =>
    asks.find((a) => a.topic === topic && a.session === DISPATCH_SESSION && fromHere(a, facts.machine));

  const worktrees = (facts.worktrees ?? [])
    .flatMap((w) => {
      const k = worktreeOf(w);
      return k ? [{ ...w, ...k, session: `${k.kind}-${k.topic}` }] : [];
    })
    .sort((a, b) => (order.get(a.topic) ?? Infinity) - (order.get(b.topic) ?? Infinity));
  const prdWorktrees = worktrees.filter((w) => w.kind === "prd");
  const planWorktrees = worktrees.filter((w) => w.kind === "plan");
  const running = new Set([
    ...prdWorktrees.map((w) => w.topic),
    ...rows.filter((r) => r.state === "running").map((r) => r.topic),
  ]);
  const runningRows = [...running].map((t) => byTopic.get(t) ?? { topic: t, state: "running" });

  const reasons: Reason[] = [];
  let reopen: Pick | null = null;

  /** Whether TOPIC has work in flight that its items don't show: a slice worktree, or a builder's unlanded code. */
  const inFlight = (topic: string): boolean =>
    !!facts.unlanded?.includes(topic) ||
    (facts.worktrees ?? []).some((w) => branchKinds().sliceOf(w.branch)?.topic === topic);
  const standing = (r: PickRow | undefined): boolean => flags(r).includes("standing");
  const urgent = (r: PickRow): boolean => r.topic === URGENT_TOPIC;
  // A standing row's waiting items the project files in another topic, with no go: none is its work (RISA-4233).
  const redirected = (r: PickRow): number =>
    standing(r) && !urgent(r) && r.redirect && !entryOf(facts.waveGo, r.topic) ? (r.waiting ?? 0) : 0;
  // A standing row with no item of its own open (triaged or in-progress) and nothing in flight: nothing to reopen for.
  const idleStanding = (r: PickRow | undefined): boolean =>
    !!r && standing(r) && (r.open ?? r.waiting ?? 0) - redirected(r) <= 0 && !inFlight(r.topic);
  // A planned row's start is judged by its CLI's drain: the urgent topic's, while a lone urgent item
  // waits, is a hotfix (on Claude), not an orchestrator's start.
  const startKind = (r: PickRow): DrainKind => (urgent(r) && loneUrgent(facts) ? "hotfix" : "prd");
  // The waiting items an orchestrator could start now: less those a live declared wait names (RISA-1972).
  // A planned urgent row's stranded claims are startable too (RISA-2175).
  const startable = (r: PickRow): number =>
    (r.waiting ?? 0) -
    (standing(r) ? outsideWaits(r, facts.waited).length : 0) +
    (urgent(r) ? strandedExtra.length : 0);
  // What counts toward the wave minimum: the startable items less the waiting features, no fix a
  // slice cuts (RISA-2285; one on a declared wait is already out of startable).
  const cuttable = (r: PickRow): number =>
    redirected(r) ? 0 : startable(r) - (r.featureIds ?? []).filter((id) => !facts.waited?.[id]).length;
  // Under the wave minimum with no go (rule 5): a standing topic other than the urgent one that no path starts.
  const short = (r: PickRow): boolean =>
    standing(r) && !urgent(r) && cuttable(r) < caps.fixesMin && !entryOf(facts.waveGo, r.topic);

  // ---- rule 2: the sessions in the worktrees ----
  // Why each worktree's topic is passed over.
  const worktreeWhy = new Map<string, string>();
  // The topics whose orchestrator is gone with no reopen, resume, ask or lander to come (RISA-4392).
  const down = new Set<string>();
  for (const w of worktrees) {
    const s = sessions.get(w.session);
    const what = w.kind === "plan" ? "its planner" : "its orchestrator";
    const row = byTopic.get(w.topic);
    // A plan worktree is a planner at work while its row is `to-write`, `replan` or `draft`.
    const finished = w.kind === "plan" ? row && !planning(row.state) : row?.state === "done";
    const rotatedAt = asTime(s?.rotatingAt);
    let why: string;
    // A landed planner's worktree is tidy's; the topic speaks for itself.
    if (finished && w.kind === "plan") continue;
    const landed = w.kind === "prd" ? landedWhy(w.topic) : null;
    /** WHY, for an orchestrator that nothing here brings back: its topic is down once it is known gone. */
    const staysDown = (text: string): string => {
      if (w.kind === "prd" && !s?.live && !s?.unknown) down.add(w.topic);
      return text;
    };
    if (finished) why = staysDown("done; its worktree is left over");
    // The user's brake (or the answer "hold the topic"): a dead session stays down, the closer of a
    // done lander wave included (RISA-2571).
    else if (flags(row).includes("hold") && !s?.live) why = `on hold; ${what} isn't live (not reopened)`;
    // Signed off on purpose with `risa bye` (session.sh clears the mark on each start): no death (RISA-2902).
    else if (s?.bye && !s.live)
      why = staysDown(
        `${what} signed off (risa bye): not reopened (${toolCmd.prd} rm ${w.name} frees its lane)`,
      );
    // The lander's wave (fix-lander): its orchestrator was ended on purpose, and comes back once.
    else if (w.kind === "prd" && s?.lander === "running" && !s.live)
      why = `its wave is run by the lander (\`${toolCmd.prd} lander state ${w.topic}\`): not reopened`;
    else if (w.kind === "prd" && s?.lander === "open" && !s.live) {
      if (s.unknown) why = `${what}'s liveness unknown (ps failed): not reopened`;
      else if (s.resuming) why = `${what} stopped on a usage limit: the resume brings it back (not counted)`;
      else if (s.stalled)
        why = `${what} stopped on a usage limit: not reopened before its reset (the resume brings it back)`;
      else if (holds(w.topic, "prd", s))
        why = `its wave is done; ${what} isn't reopened while ${whyOfHeld("prd", s)}`;
      else {
        why = `its wave is done: ${what} comes back to close it`;
        reopen ??= {
          action: "reopen",
          topic: w.topic,
          session: w.session,
          worktree: w.name,
          why: `${w.session}'s wave is done: the closer (not counted)`,
          counted: false,
          reasons: [],
        };
      }
    } else if (landed && !s?.live)
      why = staysDown(`${landed}: not reopened (${toolCmd.prd} rm ${w.name} marks it done)`);
    // Closed on purpose (RISA-1571): rm marked the record before its teardown, so a session that
    // ended before the worktree went (rm's own end of its caller, or rm stopped part way) is no death.
    else if (s?.removing && !s.live)
      why = staysDown(
        `${what} ended through ${toolCmd.prd} rm, its worktree left: not reopened (${toolCmd.prd} rm ${w.name} finishes it)`,
      );
    else if (!s?.managed)
      why = s?.live ? `running, opened by hand` : `opened by hand, ${what} isn't live (left alone)`;
    else if (s.live) why = w.kind === "plan" ? "being planned" : "running";
    else if (s.unknown) why = `${what}'s liveness unknown (ps failed): not reopened`;
    else if (s.resuming) why = `${what} stopped on a usage limit: the resume brings it back (not counted)`;
    else if (s.stalled)
      why = `${what} stopped on a usage limit: not reopened before its reset (the resume brings it back)`;
    else if (s.rotating && (Number.isNaN(rotatedAt) || now - rotatedAt < ROTATING_GRACE_MS))
      why = `${what} is being rotated`;
    else if (holds(w.topic, w.kind === "plan" ? "plan" : "prd", s))
      why = `${what} died; not reopened while ${whyOfHeld(w.kind === "plan" ? "plan" : "prd", s)}`;
    else if (w.kind === "prd" && idleStanding(row))
      why = staysDown(
        `${what} died with nothing waiting: not reopened (${toolCmd.prd} rm ${w.name} frees its lane)`,
      );
    else if (
      w.kind === "prd" &&
      s.selfEnded &&
      row &&
      standing(row) &&
      !inFlight(w.topic) &&
      !entryOf(facts.waveGo, w.topic) &&
      selfEndBlock(row, facts.selfEnds?.[w.session], running, facts.waited)
    )
      why = staysDown(
        `${what} ended itself with nothing sliceable: not reopened or counted until new work appears (${toolCmd.prd} rm ${w.name} frees its lane)`,
      );
    else if (w.kind === "prd" && s.selfEnded && row && standing(row) && !inFlight(w.topic) && short(row))
      // A self-ended standing orchestrator's reopen is its topic's start (RISA-2759): under the wave
      // minimum with no go it stays down, whatever came or went since its end.
      why = staysDown(
        `${what} ended itself; ${cuttable(row)} waiting, under the wave minimum of ${caps.fixesMin}: not reopened or counted until it is met (a go: ${toolCmd.prd} dispatch --wave-go ${w.topic}; ${toolCmd.prd} rm ${w.name} frees its lane)`,
      );
    else if (reopensOf(w) >= MAX_REOPENS) {
      const open = reopenAskOf(w.topic);
      if (open) why = `${what} died after ${MAX_REOPENS} reopens; waits on ask ${open.id}`;
      else {
        why = `${what} died after ${MAX_REOPENS} reopens`;
        reopen ??= {
          action: "ask",
          topic: w.topic,
          session: w.session,
          worktree: w.name,
          why: `${w.session} died again after ${MAX_REOPENS} reopens`,
          text: `${w.session} (${w.name}) died again after ${MAX_REOPENS} reopens. Reopen it once more, or hold ${w.topic}?`,
          options: REOPEN_OPTIONS,
          reasons: [],
        };
      }
    } else {
      why = `${what} died`;
      reopen ??= {
        action: "reopen",
        topic: w.topic,
        session: w.session,
        worktree: w.name,
        why: `${w.session} died (reopen ${reopensOf(w) + 1} of ${MAX_REOPENS})`,
        reasons: [],
      };
    }
    worktreeWhy.set(w.topic, worktreeWhy.has(w.topic) ? `${worktreeWhy.get(w.topic)}; ${why}` : why);
  }

  if (facts.paused)
    return {
      action: "none",
      why: "the dispatcher is paused",
      reasons: [{ why: "the dispatcher is paused" }],
    };

  // ---- rules 4 and 5: who may start ----
  const aloneRunning = runningRows.find((r) => flags(r).includes("alone"));
  // Each live hotfix-urgent-* worktree is a running urgent session: a lane, and in the share.
  const urgentHotfixNames = hotfixLanes(facts);
  const urgentHotfixes = urgentHotfixNames.length;
  const lanesHeld = running.size + urgentHotfixes;
  const slotFree = lanesHeld < caps.prds;
  const share = fixesShare(caps.prds);
  const fixesHeld = runningRows.filter(standing).length + urgentHotfixes;
  // An `After` topic is met once done, or once landed with its row left planned (RISA-4334: its
  // close-out never marked it, and its dependents waited on a topic that would never run again).
  const unmet = (r: PickRow): string[] =>
    (r.after ?? []).filter((t) => byTopic.get(t)?.state !== "done" && !landedWhy(t));

  const sharesText = (h: { topic: string; file: string }): string => `shares ${h.file} with ${h.topic}`;
  /**
   * Why `r` may not start, or null when it may. A hot-file hold behind another block is named
   * too (RISA-3138): a free slot or a met wait still leaves it held, and the dry run says so.
   */
  const startBlock = (r: PickRow): string | null => {
    const why = firstBlock(r);
    const hot = why ? hotHold(r, runningRows) : null;
    if (hot) return why !== sharesText(hot) ? `${why}; and it ${sharesText(hot)}` : why;
    const kept = why ? reservedHold(r) : null;
    return kept && why !== reservedText(kept) ? `${why}; and ${reservedText(kept)}` : why;
  };
  /**
   * Why `r` waits on its planner, or null: a plan/<topic> branch worktree blocks (a repo topic's,
   * or one from before the draft flag); a detached checkout alone doesn't: only its live planner
   * does. A planner still ending after its folder went (rm, tidy) blocks nothing, as before.
   * firstBlock and reserving both read it (RISA-3859).
   */
  const plannerBlock = (r: PickRow): string | null => {
    const plan = planWorktrees.find((w) => w.topic === r.topic && !w.detached);
    if (plan)
      return planning(byTopic.get(r.topic)?.state)
        ? "being planned"
        : `its plan worktree ${plan.name} is still there (rm or tidy removes it)`;
    const checkout = planWorktrees.find((w) => w.topic === r.topic && w.detached);
    return checkout && sessions.get(checkout.session)?.live
      ? `its planner ${checkout.session} is live`
      : null;
  };
  /**
   * The running topic whose hot files hold back `o`, when `o` would start but for them: planned,
   * not held, no open question, no late answer, no unmet `After` (as firstBlock's head), no plan
   * worktree or live planner, not under the wave minimum. Such a row reserves its hot files against rows after it (RISA-2041); a row
   * held for any other reason may never start, so it reserves nothing. A missing slot or the
   * fixes share doesn't stop it.
   */
  const reserving = (o: PickRow): { topic: string; file: string } | null =>
    planned.includes(o) &&
    !holds(o.topic, startKind(o)) &&
    !flags(o).includes("hold") &&
    !questionOf(o.topic) &&
    !lateOf(o.topic) &&
    !unmet(o).length &&
    !plannerBlock(o) &&
    !short(o)
      ? hotHold(o, runningRows)
      : null;
  /**
   * The earlier reserving row (urgent topic first, then row order, as startPick) whose hot files
   * collide with `r`'s, or null: `r` would start ahead of it and keep it waiting longer. Never
   * reaches back: a row is held only by one before it.
   */
  const reservedHold = (r: PickRow): { topic: string; file: string; by: string } | null => {
    for (const o of planOrder) {
      if (o === r || o.topic === r.topic) return null;
      const by = reserving(o);
      const file = by && hotCollision(r.hotPaths ?? r.hot, o.hotPaths ?? o.hot);
      if (by && file) return { topic: o.topic, file, by: by.topic };
    }
    return null;
  };
  const reservedText = (h: { topic: string; file: string; by: string }): string =>
    `its hot file ${h.file} is reserved by ${h.topic}, which waits on ${h.by}`;
  /** The first reason `r` may not start, or null when it may. */
  const firstBlock = (r: PickRow): string | null => {
    const q = questionOf(r.topic);
    if (q) return `has an open question (${q.id})`;
    const late = lateOf(r.topic);
    if (late)
      return `its card ${late.id} was answered late: "${(late as Ask).answer}" (\`${toolCmd.backlog} prd set ${r.topic} flags+=replan\` for a new card, or \`${toolCmd.prd} asks --done ${late.id}\` on the user's word that the plan stands)`;
    const waits = unmet(r);
    if (waits.length) return `waits for ${waits.join(", ")}`;
    const planner = plannerBlock(r);
    if (planner) return planner;
    if (!slotFree)
      return `no free slot (${lanesHeld} of ${caps.prds} running)${urgent(r) ? ": the next fixes hand-over gives it a lane" : ""}`;
    if (standing(r) && !urgent(r) && fixesHeld >= share)
      return `${SHARE_WHY} ${fixesHeld} of the ${share} lane${share === 1 ? "" : "s"} they may (lane cap ${caps.prds}${caps.prds > 1 ? " - 1" : ""})`;
    if (aloneRunning) return `${aloneRunning.topic} runs alone`;
    // A live urgent hotfix is a running session too (RISA-1741).
    const others = [...runningRows.map((x) => x.topic), ...urgentHotfixNames];
    if (flags(r).includes("alone") && others.length)
      return `runs alone, and ${others.join(", ")} ${others.length > 1 ? "are" : "is"} running`;
    const hot = hotHold(r, runningRows);
    if (hot) return sharesText(hot);
    const kept = reservedHold(r);
    if (kept) return reservedText(kept);
    const elsewhere = redirected(r);
    if (elsewhere)
      return `nothing of its own: the project files its ${elsewhere} waiting item${elsewhere === 1 ? "" : "s"} in ${r.redirect} (backlog.redirects): move ${elsewhere === 1 ? "it" : "them"} (\`${toolCmd.backlog} set ${r.waitingIds?.join(" ") || "<ids>"} prd=${r.redirect}\`), or start it with \`${toolCmd.prd} dispatch --wave-go ${r.topic}\``;
    // A standing topic whose waiting items all wait outside it (a CI run, a declared wait) has
    // nothing an orchestrator could start now (RISA-1972): no start, only a restart and a close.
    const outside = standing(r) ? outsideWaits(r, facts.waited) : [];
    if (outside.length && startable(r) <= 0)
      return `nothing startable: its waiting item${outside.length === 1 ? "" : "s"} wait${outside.length === 1 ? "s" : ""} outside it (${outside.join("; ")}); the wait's end or a new item starts it`;
    // A held `by` topic runs only because its prd/ worktree is there (RISA-2227): rm frees it.
    const heldNote = (by: string[]): string =>
      by
        .filter((t) => flags(byTopic.get(t)).includes("hold"))
        .map((t) => ` (held: \`risa rm ${t}\` frees its hot files, its hold kept)`)
        .join("");
    const run = entryOf(facts.parked, r.topic);
    const by = parkedBlock(r, run, running, entryOf(facts.waveGo, r.topic));
    if (by && !by.length) return closedParked(r, r.waiting ?? run?.items.length ?? 0);
    if (by) {
      const n = r.waiting ?? 0;
      return `parked: its ${n} waiting item${n === 1 ? "" : "s"} wait${n === 1 ? "s" : ""} on ${by.join(", ")}'s hot files (it closed with nothing runnable; a new item or ${by.length === 1 ? `${by[0]} ending` : "one of them ending"} starts it)${heldNote(by)}`;
    }
    return null;
  };

  const spent = (r: PickRow): boolean => spentRow(r, facts.worktrees);
  const planned = rows.filter(
    (r) =>
      r.state === "planned" && !running.has(r.topic) && !landedWhy(r.topic) && !spent(r) && !parkedRow(r),
  );
  // The start order: the urgent topic first, then row order (startPick's).
  const planOrder = [...planned.filter(urgent), ...planned.filter((r) => !urgent(r))];
  const mayStart = planned.filter((r) => !startBlock(r) && !holds(r.topic, startKind(r)));
  const strong = mayStart.filter((r) => !short(r));
  // The urgent topic first, whatever its row; then row order.
  const startPick = strong.find(urgent) ?? strong[0] ?? null;

  // ---- rule 6: who may be planned ----
  // A worktree whose removal was cut off is no planner (RISA-4610): only its own topic waits on it.
  const leaving = (w: { session: string }): boolean => {
    const s = sessions.get(w.session);
    return !!s?.removing && !s.live && !s.unknown;
  };
  const planners = planWorktrees.filter((w) => {
    const state = byTopic.get(w.topic)?.state;
    return !running.has(w.topic) && !leaving(w) && (state === undefined || planning(state));
  });
  const activePlanners = planners.filter((w) => !questionOf(w.topic));
  // One long on a `--waits` question may wait on the user all night: it holds no slot (RISA-4634),
  // though the lookahead counts it. Answered, it is active again and fills the cap.
  const longWaiting = (topic: string): boolean =>
    asks.some(
      (a) => a.topic === topic && a.defaults === false && now - asTime(a.askedAt) >= WAITING_PLANNER_MS,
    );
  const slotPlanners = planners.filter((w) => !longWaiting(w.topic));
  const capFull = activePlanners.length >= caps.planners;
  const plannerFree = !capFull && slotPlanners.length < caps.planners + 1;
  // The lookahead: plans written ahead of the lanes, so none goes stale on a topic held meanwhile.
  // A planned row parked on a running topic's hot files can't start until that topic ends, so it
  // doesn't fill the lookahead (RISA-2735): left out, it would hold every plan behind a lane it
  // can't take.
  const onHot = (r: PickRow): boolean => hotHold(r, runningRows) !== null;
  const lookaheadRows = planned.filter((r) => !flags(r).includes("standing") && !flags(r).includes("hold"));
  const waitingPlans = lookaheadRows.filter((r) => !onHot(r));
  const leftOut = lookaheadRows.length - waitingPlans.length;
  const leftOutNote = leftOut ? ` (${leftOut} more left out: on a running topic's hot files)` : "";
  const ahead = waitingPlans.length + planners.length;
  const lookahead = caps.prds + 1;
  /** Why `r` may not be planned, or null when it may. */
  const planBlock = (r: PickRow): string | null => {
    if (r.state === "to-write" && !(r.waiting ?? 0)) return "nothing waiting to plan";
    const own = planWorktrees.find((w) => w.topic === r.topic);
    if (own && leaving(own)) return `the removal of its worktree ${own.name} isn't finished`;
    if (own || sessions.get(`plan-${r.topic}`)?.live) return "being planned";
    const q = questionOf(r.topic);
    if (q) return `has an open question (${q.id})`;
    const waits = unmet(r);
    if (waits.length) return `waits for ${waits.join(", ")}`;
    if (!plannerFree)
      return `a planner is running (${(capFull ? activePlanners : slotPlanners).map((w) => w.session).join(", ")})`;
    if (ahead >= lookahead)
      return `the lookahead is full: ${waitingPlans.length} planned waiting${leftOutNote}${planners.length ? ` and ${planners.length} being planned` : ""}, lane cap ${caps.prds} + 1 (plan it by hand: ${toolCmd.prd} plan)`;
    return null;
  };
  const toWrite = rows.filter((r) => planning(r.state));
  // A row flagged `hold` is never planned, whatever its state: a "hold" answer to a draft's restart
  // ask flags the row mid-tick, and its state is still `draft` until the next `prd list`.
  const planPick =
    toWrite.find((r) => !flags(r).includes("hold") && !planBlock(r) && !holds(r.topic, "plan")) ?? null;
  // Rule 6's restart of a draft past MAX_REOPENS (rule 2's count): the ask, as rule 2's. The topic
  // then waits on it as on any open question (planBlock).
  // A start or plan whose launch (Codex's or Claude's, RISA-4112) failed MAX_REOPENS times
  // (RISA-4035): the same ask, naming the failure line, and the topic waits on it; an answer to
  // reopen clears the count.
  const codexStuck = (kind: "prd" | "plan", topic: string): string | null => {
    const line = facts.codexFailed?.[`${kind}-${topic}`];
    const count = kind === "plan" ? entryOf(planRestarts, topic) : reopens[`prd-${topic}`];
    return line !== undefined && (count ?? 0) >= MAX_REOPENS ? line : null;
  };
  const codexAsk = startPick
    ? codexStuck("prd", startPick.topic) !== null
    : !!planPick && codexStuck("plan", planPick.topic) !== null;
  const restartAsk =
    codexAsk || (planPick?.state === "draft" && (entryOf(planRestarts, planPick.topic) ?? 0) >= MAX_REOPENS);

  // A lone urgent item goes to a hotfix in place of the urgent start, under the same lane test.
  const lone = startPick && urgent(startPick) ? loneUrgent(facts) : null;
  const chosen: { action: "start" | "plan" | "hotfix" | "ask"; row: PickRow } | null = reopen
    ? null
    : workOff || facts.busy
      ? null
      : startPick
        ? { action: codexAsk ? "ask" : lone ? "hotfix" : "start", row: startPick }
        : planPick
          ? { action: restartAsk ? "ask" : "plan", row: planPick }
          : null;
  const firstWhy = (topic: string | undefined): string =>
    lone && topic === startPick?.topic ? `${topic}'s hotfix opens first` : `${topic} starts first`;

  // ---- the reasons, in row order ----
  for (const r of rows) {
    if (chosen?.row === r) continue;
    const wt = worktreeWhy.get(r.topic);
    if (reopen?.topic === r.topic) continue;
    let why: string | null;
    if (wt) why = wt;
    else if (running.has(r.topic)) why = "running";
    else if (r.state === "done") continue;
    else if (r.state === "hold") why = "on hold";
    // Parked before landed: a landed topic with only blocked items left is never offered as done.
    else if (r.state === "planned" && parkedRow(r)) why = "only blocked items";
    else if (r.state === "planned" && landedWhy(r.topic))
      why = `${landedWhy(r.topic)}: never started again (mark it done: ${toolCmd.backlog} prd set ${r.topic} flags=done)`;
    else if (r.state === "planned" && spent(r))
      why = `no waiting items left: mark it done (${toolCmd.backlog} prd set ${r.topic} flags+=done) or add items`;
    else if (r.state === "idle") why = "no waiting items";
    else if (workOff && (r.state === "planned" || planning(r.state))) why = workOff;
    else if (r.state === "planned") {
      why = startBlock(r);
      if (!why && holds(r.topic, startKind(r))) why = `no start while ${whyOfHeld(startKind(r))}`;
      if (!why && short(r))
        why = `${cuttable(r)} waiting${startable(r) < (r.waiting ?? 0) ? ` (${(r.waiting ?? 0) - startable(r)} more on a declared wait)` : ""}${cuttable(r) < startable(r) ? ` (${startable(r) - cuttable(r)} more a feature)` : ""}, under the wave minimum of ${caps.fixesMin} (a go: ${toolCmd.prd} dispatch --wave-go ${r.topic})${hotKeepersNote(facts, r.topic)}`;
      if (!why && facts.busy) why = "the machine is busy";
      if (!why && reopen) why = `waits a tick: ${reopen.why}`;
      if (!why) why = `waits a tick: ${firstWhy(startPick?.topic)}`;
    } else if (planning(r.state)) {
      why = planBlock(r);
      if (!why && holds(r.topic, "plan")) why = `no plan while ${planHeldWhy}`;
      if (!why && facts.busy) why = "the machine is busy";
      if (!why && reopen) why = `waits a tick: ${reopen.why}`;
      if (!why)
        why = `waits a tick: ${chosen?.action === "plan" || chosen?.action === "ask" ? `${chosen.row.topic} is planned first` : firstWhy(chosen?.row.topic)}`;
    } else why = `state ${r.state}`;
    reasons.push({ topic: r.topic, why, ...(down.has(r.topic) ? { down: true as const } : {}) });
  }
  for (const w of worktrees)
    if (!byTopic.has(w.topic) && reopen?.topic !== w.topic)
      reasons.push({
        topic: w.topic,
        why: `${worktreeWhy.get(w.topic)} (no registry row)`,
        ...(down.has(w.topic) ? { down: true as const } : {}),
      });

  if (reopen) return { ...reopen, reasons };
  if (chosen?.action === "hotfix" && lone)
    return {
      action: "hotfix",
      topic: chosen.row.topic,
      item: lone.item,
      name: lone.name,
      why: `one urgent item waiting (${lone.item}): a hotfix, hotfix-${lone.name}, not a one-item wave (a wave instead: ${toolCmd.prd} dispatch --wave-go ${URGENT_TOPIC})`,
      reasons,
    };
  if (chosen?.action === "ask") {
    const t = chosen.row.topic;
    const kind = chosen.row === startPick ? "prd" : "plan";
    const failed = codexAsk ? codexStuck(kind, t) : null;
    if (failed !== null)
      return {
        action: "ask",
        topic: t,
        session: `${kind}-${t}`,
        worktree: `${kind}-${t}`,
        why: `${kind}-${t}'s start failed ${MAX_REOPENS} times, not started again: ${failed}`,
        text: `${kind}-${t}'s start failed ${MAX_REOPENS} times (${failed}), so the dispatcher stopped starting it. Start it once more, or hold ${t}?`,
        options: REOPEN_OPTIONS,
        reasons,
      };
    return {
      action: "ask",
      topic: t,
      session: `plan-${t}`,
      worktree: `plan-${t}`,
      why: `plan-${t} stopped again on a draft after ${MAX_REOPENS} restarts`,
      text: `plan-${t} (plan-${t}) stopped again on its draft after ${MAX_REOPENS} restarts. Reopen it once more, or hold ${t}?`,
      options: REOPEN_OPTIONS,
      reasons,
    };
  }
  if (chosen) {
    const r = chosen.row;
    const waveGo = entryOf(facts.waveGo, r.topic);
    const why =
      chosen.action === "plan"
        ? r.state === "replan"
          ? "flagged replan"
          : r.state === "draft"
            ? `a draft with no live planner (restart ${(entryOf(planRestarts, r.topic) ?? 0) + 1} of ${MAX_REOPENS})`
            : `${r.waiting} waiting, no plan yet${leftOut ? ` (the lookahead leaves out ${leftOut} planned on a running topic's hot files)` : ""}`
        : flags(r).includes("standing")
          ? `${r.waiting ?? 0} waiting fixes${urgent(r) ? ", urgent: goes first" : ""}${
              urgent(r) && strandedExtra.length
                ? `, and ${strandedExtra.length} stranded claim${strandedExtra.length === 1 ? "" : "s"} (${strandedExtra.join(", ")})`
                : ""
            }${
              urgent(r) && waveGo && loneUrgent({ ...facts, waveGo: {} })
                ? `, a wave and not a hotfix on ${goText(waveGo)}`
                : ""
            }${
              !urgent(r) && cuttable(r) < caps.fixesMin && waveGo
                ? `, under the wave minimum of ${caps.fixesMin} on ${goText(waveGo)}${hotKeepersNote(facts, r.topic)}`
                : ""
            }`
          : "planned, and nothing stops it";
    return { action: chosen.action, topic: r.topic, why, reasons };
  }
  return {
    action: "none",
    why: workOff ?? (heldKind ? whyOfHeld(heldKind) : facts.busy ? "the machine is busy" : "nothing to do"),
    reasons,
  };
}

/** The pick as lines a person reads: the action, then each topic passed over. */
export function formatPick(p: Pick): string[] {
  const head =
    p.action === "none"
      ? `nothing: ${p.why}`
      : `${p.action} ${p.action === "reopen" || p.action === "ask" || p.action === "resume" ? p.session : p.topic}: ${p.why}`;
  return [head, ...p.reasons.filter((r) => r.topic).map((r) => `  ${r.topic}: ${r.why}`)];
}
