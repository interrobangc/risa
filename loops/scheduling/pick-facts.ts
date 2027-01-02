// What the pick (pick.ts) reads and answers (RISA-5075): its facts, its answer and its few numbers. Nothing
// here loads a module: the door takes the constants at once.

import type { IdleEnd } from "../sessions/door.ts";
import type { DEFAULT_CAPS } from "./caps.ts";
import type { UrgentItem } from "./urgent-hotfix.ts";
import type { WaveGo } from "./wave-min.ts";

/** A managed session that died is reopened this many times; the next death is an ask. */
export const MAX_REOPENS = 2;

/** A planner whose `--waits` question has been open this long holds no planner slot (rule 6, RISA-4634). */
export const WAITING_PLANNER_MS = 15 * 60_000;

/** The answers a reopen ask offers. */
export const REOPEN_OPTIONS: string[] = ["reopen again", "hold the topic"];

/** How many lanes the fixes topics together may hold (rule 5): the lane cap - 1, or 1 at a cap of 1. */
export const fixesShare = (prds: number): number => (prds > 1 ? prds - 1 : 1);

/** The start of the reason a fixes topic waits on the share (rule 5); close-rules.ts reads it. */
export const SHARE_WHY = "fixes topics hold";

/**
 * A `backlog prd list --json` row: state worked out, waiting (triaged) items
 * counted (and their ids, and those of type feature), open ones (triaged or in-progress; none given: waiting), and
 * blocked ones (waiting on another item; in neither count); hotPaths: its hot list as paths, a
 * context:<name> claim expanded (RISA-1908), which the overlap rule and the park read (none, from
 * an older list: hot); redirect: the topic the project files this one's waiting items in
 * (backlog.redirects, RISA-4233); elsewhere: the other machine whose running claim this is (applyClaims, RISA-6160);
 * noLane: that claim is a planner's or a topic's at rest, which holds no lane there (RISA-5449)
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
  elsewhere?: string;
  noLane?: true;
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
 * idleEnd: the dispatcher ended it for sitting idle, or it ended itself at rest, and what it waited on
 * (sessions' idle-end.ts, RISA-5240, RISA-5225);
 * bye: when it signed off with `risa bye` (its record's `bye`; session.sh clears it on each start), so its end is no death (RISA-2902);
 * resuming: the resume after a limit has claimed it (dispatch/resume-decision.ts); stalled: its stall mark's
 * reset is still ahead (scheduling's stalledSessions); unknown: ps failed, or its record can't be read (`unread`,
 * RISA-6161), so `live` is no reading
 */
export type PickSession = {
  name: string;
  live: boolean;
  /** Live only by its start claim: it isn't up yet. */
  starting?: boolean;
  managed?: boolean;
  rotating?: boolean;
  rotatingAt?: number | string | null;
  resuming?: boolean;
  stalled?: boolean;
  unknown?: boolean;
  unread?: true;
  removing?: string;
  lander?: string;
  selfEnded?: string | boolean;
  selfEndItems?: string[];
  idleEnd?: IdleEnd | null;
  bye?: number | string | null;
  /** Why its reopen can't open on Claude, judged on its own account (null: it can); unset: its kind's loginHeld. */
  loginHeld?: string | null;
  /** The program with an account of its own it is recorded on, null for one on the accounts; unset: no record says. */
  own?: string | null;
  /** Up or not, the machine's `agents` setting names another program for its role than the one it is recorded on (RISA-4383). */
  moved?: true;
};

/**
 * `asked`: every topic asked about this tick, one that was read then in no `topics`; `own`: those of `topics` unread
 * for a cause of their own, not `all`, whose words may be the same.
 */
export type LandedUnread = { topics: Record<string, string>; all?: string; own?: string[]; asked?: string[] };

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
 * parkedLanes: the topics parked at the last tick (pick-view.ts lanesNow, its `unsure` too), less one whose reopen
 *   was tried since: one that comes back waits its turn;
 * parkedUnsure: those of parkedLanes that held a lane at that tick, as it couldn't tell or another machine ran them;
 * parkedNow: the topics parked now, and no other, from a caller that hands no sessions (close-rules.ts, RISA-6162);
 * selfEnds: each self-ended prd session's topic as it was at its end (selfEndMemory);
 * waveGo: each fixes topic's go to start or cut a wave below the wave minimum (wave-min.ts);
 * urgentItems: the urgent topic's triaged and in-progress items with their notes (urgent-hotfix.ts);
 * unlanded: the fix topics one builder builds whose branch holds code not landed (RISA-4689);
 * landedUnread: the topics git gave no answer on, each with why, and `all`, why where it is what they all rest on:
 *   whether one landed isn't known, so it is neither started nor reopened, and an `After` on it isn't met (RISA-5617);
 * waited: item id → the live declared wait that names it (waitedItems, RISA-1972);
 * waitHolds: topic → its live named wait's line, `over` once the wait's hold on a reopen ran out (RISA-5225);
 * laneWaits: every live declared wait of a topic; absent: they couldn't be read (RISA-5240);
 * unreadWaits: the jobs whose record is there and can't be read, by id: none of them has ended (RISA-5225);
 * words: topic → a message a session or the user sent it since its session was ended idle (RISA-5240);
 * refused: topic → why this machine can't take its start, plan or return this tick, found after an earlier pick of it:
 *   the pick passes it over, so that a later topic isn't held up by it (RISA-5466)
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
  drain?: {
    state: "normal" | "draining" | "limited";
    why: string;
    allow?: string | null;
    /** Set when the drain is only the fleet's lock on an account this machine doesn't list (RISA-2660): its why. Nothing opens here, and the home offers its start. */
    unlisted?: string;
  };
  /** The drain of each program with an account of its own, by its id, and the kinds (`prd`, `plan`) whose role runs on one: judged by it, not `drain`. */
  ownDrains?: Record<
    string,
    { state: "normal" | "draining" | "limited"; why: string; allow?: string | null }
  >;
  ownKinds?: Record<string, string>;
  /** By session name (`prd-<topic>`, `plan-<topic>`), those that start on another program than their kind's: its id, null for one on the accounts. It wins over `ownKinds` (RISA-5425). */
  ownTopics?: Record<string, string | null>;
  /** The drain of the account the repo pins for a kind's role, for a kind it pins one for: judged by it, not `drain`, the current account's (RISA-5403). */
  pinDrains?: Partial<
    Record<"prd" | "plan", { state: "normal" | "draining" | "limited"; why: string; allow?: string | null }>
  >;
  /** The topics no start, or no plan, opens for now, each with why: its model's own limit is spent on every account it may open on (RISA-5612). */
  modelHeld?: Partial<Record<"prd" | "plan", Record<string, string>>>;
  /** Why a kind (`prd`, `plan`) can't open on the machine's accounts: its account is logged out (login-check.ts). */
  loginHeld?: Record<string, string>;
  landed?: Record<string, { sha: string }>;
  unlanded?: string[];
  landedUnread?: LandedUnread;
  work?: { on: boolean; why: string };
  parked?: Record<string, StandingRun>;
  parkedLanes?: string[];
  parkedUnsure?: string[];
  parkedNow?: string[];
  selfEnds?: Record<string, SelfEnd>;
  waveGo?: Record<string, WaveGo>;
  urgentItems?: UrgentItem[];
  waited?: Record<string, string>;
  waitHolds?: Record<string, { line: string; over?: boolean }>;
  laneWaits?: { id: string; topic: string; over?: boolean; timed?: boolean }[];
  unreadWaits?: string[];
  words?: Record<string, string>;
  refused?: Record<string, string>;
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

/** counted: false on the planned reopen of a lander topic's closer (rule 2): neither counted nor limited. */
export type Pick = {
  action: "start" | "plan" | "reopen" | "ask" | "resume" | "none";
  topic?: string;
  session?: string;
  worktree?: string;
  why?: string;
  text?: string;
  options?: string[];
  counted?: false;
  /** a reopen of a topic whose session was ended idle: no death, so not counted (RISA-5240) */
  comeback?: true;
  /** a reopen of a topic that held no lane, or whose last launch failed: it passes this machine's gate and claims as a start does (RISA-6014) */
  returns?: true;
  reasons: Reason[];
};

export const asTime = (t: number | string | null | undefined): number =>
  typeof t === "number" ? t : typeof t === "string" ? Date.parse(t) : NaN;

/** MAP's own entry for KEY, a topic name: one named as an inherited property (`constructor`) has none (RISA-4538). */
export const entryOf = <T>(map: Record<string, T> | undefined, key: string): T | undefined =>
  map && Object.hasOwn(map, key) ? map[key] : undefined;

/** Whether a row's state is a planner's at work: to-write, replan or draft. */
export const planning = (state: string | undefined): boolean =>
  state === "to-write" || state === "replan" || state === "draft";
