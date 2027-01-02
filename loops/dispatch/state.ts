// The dispatcher's state file: its type, its read, and `updateState`, its one writer; with it the paths under
// .loops/ and the caps as set. lock-holder.ts has the file's own read and write, untyped and light, and the
// lock's reads and stop, which are re-exported here (RISA-4173).
import { spawnSync } from "node:child_process";
import { loadConfig, toolCmd } from "../config/config.ts";
import { landingDirOf } from "../landing/door.ts";
import { waveFiles } from "../scheduling/door.ts";
import type { CpuMark, PauseState, SelfEnd, StandingRun, SwapEnded } from "../scheduling/door.ts";
import type { DigestState, MachineState } from "../fleet/door.ts";
import type { SharedState } from "./step-shared.ts";
import type { ContextEntry } from "./dispatch-context.ts";
import type { StuckEntry } from "./dispatch-stuck.ts";
import type { KeepState, ToldLimit } from "./keep-alive.ts";
import type { LandIdleState } from "./land-idle.ts";
import type { LaneIdleState } from "./lane-idle.ts";
import { pathsOf as lockPaths, readStateFile, storedCap, updateStateFile } from "./lock-holder.ts";
import type { Claim } from "./resume-decision.ts";
import type { Removal } from "./start-removal.ts";

export { MAX_CAP, alive, lockHolder, stopHolder, storedCap } from "./lock-holder.ts";

/**
 * This project's name (its config's `name`), the suffix session.sh qualifies a Remote Control name
 * with (session-names.ts), so keep-alive doesn't take another project's session for this one's
 * (RISA-1230); null when the config can't be read.
 */
export function projectName(env = process.env) {
  try {
    return loadConfig({ env }).config.name ?? null;
  } catch (e) {
    console.error(`state: the config failed to load: ${(e as Error).message}`);
    return null;
  }
}

/** The dispatcher's paths: lock-holder.ts's, with the landing folder read through landingDirOf (RISA-4216) and the wave's files. */
export function pathsOf(main: string, env = process.env) {
  const paths = lockPaths(main, env);
  return { ...paths, ...waveFiles(paths.loops), landing: landingDirOf(main, env) };
}

/** The PRD cap and what set it: the stored --cap, else RISA_MAX_PRDS, else 4. */
export function prdCapOf(file: string, env = process.env) {
  const stored = storedCap(file);
  if (stored !== null) return { cap: stored, from: `${toolCmd.prd} dispatch --cap` };
  const fromEnv = positive(env.RISA_MAX_PRDS, 0);
  return fromEnv ? { cap: fromEnv, from: "RISA_MAX_PRDS" } : { cap: 4, from: "default" };
}

/** The pause's part of it (`paused`, `pauseLifting`, `pauseFollower`) is scheduling's to word. */
export type DispatchState = PauseState & {
  lastTickAt?: number;
  /** The process that last took the lock, and when: its age counts from here until it ticks (dispatch-tick.ts). */
  started?: { pid: number; at: string };
  /** The command a tick waits on, from its start to its end (step-memory.ts beatRuns): when it began and its limit (epoch ms). */
  busy?: { what: string; at: number; until: number };
  /** The CPU's counters as an earlier tick read them, for the brake on starts over the load (scheduling's loadBrake). */
  cpu?: CpuMark;
  reopens?: Record<string, number>;
  planRestarts?: Record<string, number>;
  /**
   * Each session whose start failed (Codex's, or Claude's with no record, RISA-4112), by its
   * launch's failure line (RISA-4035): its count is the death check's own (reopens for a prd
   * session, planRestarts for a planner's topic).
   */
  codexFailed?: Record<string, string>;
  asked?: Record<string, { id: string; topic: string }>;
  lastTidy?: number;
  /** the `tidy --yes` that runs, or whose result no tick has said yet (step-tidy.ts) */
  tidy?: { pid: number; at: number };
  /** The removals of starts that came to nothing, by session, each until a tick finds it ended (start-removal.ts). */
  removals?: Record<string, Removal>;
  /** The main checkout's HEAD the services were last asked to run on, or needed no restart for (step-services.ts). */
  servicesOn?: string;
  lastUnblock?: number;
  lastPickup?: number;
  /** Since when this checkout takes no new work (fleet's checkoutFit), and whether that was reported (step-notice.ts). */
  checkoutNotice?: { since: number; told: boolean };
  /** Since when the store's marker can't be read here, so the lead is unknown, and whether that was reported (step-notice.ts). */
  leadNotice?: { since: number; told: boolean };
  /** The topic branches origin refused as not a fast-forward, by branch: the local tip refused, reported (step-branch-push.ts). */
  pushNotice?: Record<string, { tip: string; told: boolean }>;
  moveNotice?: { kind: string; key: string; report?: { id: string; at: number; hub?: boolean } };
  context?: Record<string, ContextEntry>;
  stuck?: {
    lastTickAt?: number;
    clockFrom?: number | null;
    sessions?: Record<string, StuckEntry>;
    reported?: string[];
  };
  keepAlive?: KeepState;
  drain?: { state?: string; unknownReported?: boolean; reported?: string[]; allow?: string | null };
  swap?: { at?: string | number | null; reported?: string[] };
  // Each session an account swap ended and nothing has reopened yet (RISA-4609, step-reopen.ts).
  swapEnded?: Record<string, SwapEnded>;
  inboxReported?: boolean;
  /** Each kept session that is down and can't open: by what, and since when (step-kept-down.ts). Its report is found among the asks, never from here. */
  keptDown?: Record<string, { cause: string; since: number }>;
  /** The spent limits told of, each a kept session's model on an account, until when (step-keep-alive.ts, RISA-5613). */
  modelTold?: ToldLimit[];
  // The live tender's waitingAt last reported (tender-wait-step.ts, RISA-2530).
  tenderWaitReported?: string;
  /** The last lead step's answer: who said it, whether this machine led (null: no lease in use), and what it said. */
  lead?: LeadState;
  /** What the state tender beats for as the dispatcher's seat (fleet's seat-beat.ts). */
  launch?: OwnLaunch;
  /** The sessions replaced in their seats that this machine is closing, each told once: by kind, the launch (step-seats.ts). */
  seatClosed?: Record<string, string>;
  /** The kinds a session with no launch of its own sits on here, told once each (step-seats.ts). */
  seatUnadopted?: Record<string, string>;
  fleet?: DigestState;
  /** Whether the project shares the main backlog chat, as last told, and why its key doesn't count, as last said (step-shared.ts). */
  shared?: SharedState;
  sharedWhy?: string;
  machine?: MachineState;
  resume?: { claimed?: Record<string, Claim> };
  finish?: { reported?: string[] };
  landIdle?: LandIdleState;
  laneIdle?: LaneIdleState;
  /** The running one's code and start; `startsAgain`: it settles a restart with its caller (an older release's doesn't). */
  code?: {
    hash: string | null;
    pid: number;
    at: string;
    root?: string;
    follows?: boolean;
    every?: number;
    startsAgain?: boolean;
  };
  /**
   * The last end's mark: BY is the stop request's (--stop, --restart), absent for a stray signal or a crash. CRASHED:
   * an error of its own ended a lasting dispatcher, until it starts again or a --stop says to leave it.
   */
  stopped?: { pid: number; stoppedAt: string; why: string; by?: string; crashed?: boolean } | null;
  stopRequest?: StopRequest | null;
  /** The pid a --restart through the service stopped: the service's start reads it as --restarted, then clears it. */
  restartedFrom?: number | null;
  designSent?: Record<string, string>;
  standing?: Record<string, StandingRun>;
  // Each self-ended orchestrator's topic at its end (RISA-3188, scheduling/pick-standing.ts selfEndMemory).
  selfEnds?: Record<string, SelfEnd>;
  // The stray .loops folders whose refused start was logged (RISA-2232), dropped once gone.
  strayFolders?: string[];
  // The coordinator's mailbox messages sent, key (`park:`, `start:`, `dead:`, `held:`) → when (RISA-2257):
  // a repeat tick sends none; scheduling/pick-words.ts coordinatorTells drops a key once its cause passed.
  coordinatorTold?: Record<string, string>;
  // Each topic whose worktree has no orchestrator and none coming → since when (RISA-4392, dead-lane.ts).
  deadLanes?: Record<string, string>;
  /**
   * Each topic parked as of the last tick that picked: a worktree with nobody in it, holding no lane (scheduling's
   * lanesNow). Gone once its reopen is tried: from then on its lane is its own, a failed launch's too.
   */
  parkedLanes?: string[];
  /** Those of parkedLanes that held a lane at that tick, as it couldn't tell (lanesNow's `unsure`). */
  parkedUnsure?: string[];
  /** Each session outside a lane seen up and not known to have ended since, by its process (step-side-down.ts). */
  sideUp?: Record<string, string>;
  /** Since when each of sideUp that its program's service may still bring back was seen down (ms). */
  sideGone?: Record<string, number>;
  /** The messages on those that went down since, each by its id, till it is sent. */
  sideDown?: Record<string, string>;
  /** Since when nobody is at work and nothing may start, with work left, and whether that was told (idle-queue.ts). */
  idleQueue?: { since: number; told?: true };
  /** Mail that has waited long (step-untaken.ts): when this dispatcher first saw each oldest message so. */
  untaken?: Record<string, number>;
  /** Each topic git gives no answer on, landed or not: since when, seen last, whether it was told, and its last cause of its own (unread-landing.ts). */
  landedUnread?: Record<string, { since: number; last: number; told?: true; why?: string }>;
  /** Each topic whose start here a fault holds (`*`: every topic's): since when, and when it was last seen (start-held.ts). */
  heldStarts?: Record<string, { since: number; last: number }>;
  hubDown?: boolean;
};

/** Who asked PID to stop. ID: a --restart's, by which it and PID settle who starts the next one (restart-left.ts). */
export type StopRequest = { pid: number; by: string; id?: string };

/** The launch this dispatcher sits in its seat by, and the process it is of: a re-exec keeps both. */
export type OwnLaunch = { pid: number; id: string };
/** What the lead step keeps between ticks (step-lead.ts): the digest's prebuild and its lines read it. */
export type LeadState = { pid?: number; holds?: boolean | null; said?: string };

export const readState = (file: string): DispatchState => readStateFile<DispatchState>(file);

/** Re-reads the state, applies FN, writes it atomically: a --pause written mid-tick survives. */
export const updateState = (file: string, fn: (s: DispatchState) => void) =>
  updateStateFile<DispatchState>(file, fn);

/** Writes the pause's part of the state, and no other. */
export const setPauseHere = (file: string, fn: (s: PauseState) => void) => updateState(file, fn);

/** Counts one restart of TOPIC's planner in S (scheduling/pick.ts rules 2 and 6). */
export const countRestart = (s: DispatchState, topic: string) => {
  s.planRestarts = { ...s.planRestarts, [topic]: (s.planRestarts?.[topic] ?? 0) + 1 };
};

/** The running dispatcher's --every: the one its start wrote, else its command line's, else null. */
export function everyOf(pid: number, state: DispatchState) {
  const kept = state.code?.pid === pid ? Number(state.code?.every) : 0;
  if (kept > 0) return kept;
  const r = spawnSync("ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8" });
  const m = /(?:^|\s)--every\s+([0-9.]+)(?:\s|$)/.exec(r.stdout ?? "");
  return m && Number(m[1]) > 0 ? Number(m[1]) : null;
}

/** S as a positive number, else D. */
export const positive = (s: string | undefined, d: number) => (s && Number(s) > 0 ? Number(s) : d);
