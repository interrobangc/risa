// The dispatcher's state (moved from loops/dispatch.mjs): the loop and its wake on
// new mail, the paths under .loops/, the PRD cap, the state file and the log. The lock's
// reads and stop, the paths and the state file's read and write are lock-holder.ts's (light,
// RISA-4173), re-exported here; taking the lock is lock.ts's.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { listMessages, movedBox, ownMailbox, readNote } from "../messaging/door.ts";
import { loadConfig, toolCmd } from "../config/config.ts";
import { staleCode } from "./code-stamp.ts";
import { pathsOf as lockPaths, readStateFile, updateStateFile } from "./lock-holder.ts";
import type { ContextEntry } from "./dispatch-context.ts";
import type { StuckEntry } from "./dispatch-stuck.ts";
import type { KeepState } from "./keep-alive.ts";
import type { DigestState, HomeState, MachineState } from "../fleet/door.ts";
import { hubOut } from "./tick-steps.ts";
import type { Claim } from "./resume-decision.ts";
import type { LandIdleState } from "../landing/land-idle.ts";
import { landingDirOf } from "../landing/door.ts";
import type { SwapEnded } from "./swap-reopen.ts";
import type { SelfEnd, StandingRun } from "./dispatch-pick.ts";
import { waveFiles } from "../scheduling/door.ts";
import type { Offer } from "../scheduling/door.ts";

export { alive, lockHolder, stopHolder } from "./lock-holder.ts";

/**
 * The dispatcher's loop: STEP (one tick), then a sleep of EVERY seconds, until
 * stopped. Before each tick but the first, CURRENT (the tool's own code
 * hash) is compared with STARTED: changed, it returns { stale: true } without
 * ticking, so the caller re-execs between ticks. --once ticks once. With WOKEN the
 * sleep runs in steps of at most a second and ends early once WOKEN() is true (a new
 * message in the mailbox); without it the sleep is one call.
 */
export async function runLoop({
  every,
  once = false,
  step,
  started,
  current,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  woken,
  onError,
}: {
  every: number;
  once?: boolean;
  step: () => unknown;
  started: string | null;
  current: () => string | null;
  sleep?: (ms: number) => Promise<unknown>;
  woken?: () => boolean;
  /** A step threw E: the extra ms to wait on top of EVERY and go on, or null to rethrow. */
  onError?: (e: unknown) => number | null;
}) {
  for (let n = 0; ; n++) {
    if (n > 0) {
      const now = current();
      if (staleCode(started, now)) return { stale: true, from: started, to: now };
    }
    let extra = 0;
    try {
      await step();
    } catch (e) {
      const wait = onError ? onError(e) : null;
      if (wait === null || once) throw e;
      extra = wait;
    }
    if (once) return { stale: false };
    if (extra) await sleep(extra);
    if (!woken) {
      await sleep(every * 1000);
      continue;
    }
    for (let left = every * 1000; left > 0; left -= 1000) {
      await sleep(Math.min(1000, left));
      if (left > 1000 && woken()) break;
    }
  }
}

/**
 * The loop's onError for a down hub: a hub error (hubOut) says one line per outage through SAY
 * and gives the backoff, 5 s doubling to 60 s; any other error gives null. CLEAR, after a step
 * that ended cleanly, resets both.
 */
export function hubOutage(say: (line: string) => void) {
  let backoff = 0;
  let told = false;
  return {
    onError(e: unknown) {
      if (!hubOut(e)) return null;
      if (!told) {
        say(`dispatch: the hub went down (${firstLine(e)}); the dispatcher waits and goes on`);
        told = true;
      }
      backoff = backoff ? Math.min(backoff * 2, 60) : 5;
      return backoff * 1000;
    },
    clear() {
      backoff = 0;
      told = false;
    },
  };
}

/**
 * Whether the mailbox holds a message the last tick didn't see: any id in UNDELIVERED
 * not in SEEN.
 */
export function newMail(seen: Iterable<string>, undelivered: Iterable<string>) {
  const known = new Set(seen);
  for (const id of undelivered) if (!known.has(id)) return true;
  return false;
}

/**
 * The ids of the undelivered messages in MAIN's own mailbox (messages.ts ownMailbox),
 * oldest first; null when it can't be read. In a moved checkout they are the pickup's note's
 * (messages.ts readNote; none yet: null), never a hub call. Each tick lists them (its `mail`), and the
 * loop's sleep wakes on one the tick didn't see.
 */
let mailTold: string | null = null;
export function undeliveredIds(main: string, env = process.env) {
  try {
    const dir = ownMailbox(main, env);
    const at = movedBox(dir);
    const note = at && readNote(dir);
    const ids = at
      ? note && (note.boxes[at.box]?.unshown ?? []).map((n) => `m${n}`)
      : listMessages(dir)
          .filter((m) => !m.deliveredAt)
          .map((m) => String(m.id));
    mailTold = null;
    return ids;
  } catch (e) {
    // Once per failure: the loop's sleep reads it every second.
    const told = `state: the mailbox unreadable: ${(e as Error).message}`;
    if (told !== mailTold) console.error(told);
    mailTold = told;
    return null;
  }
}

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

/** The highest --cap: the slots (lib.sh, 1-19). */
export const MAX_CAP = 19;

/** The stored --cap (.loops/.prd-cap, lib.sh reads it too), or null when none or not 1-MAX_CAP. */
export function storedCap(file: string) {
  let text;
  try {
    text = readFileSync(file, "utf8").trim();
  } catch (e) {
    // fallback: no stored cap
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`state: ${file} unreadable: ${(e as Error).message}`);
    return null;
  }
  const n = /^[1-9][0-9]?$/.test(text) ? Number(text) : 0;
  return n >= 1 && n <= MAX_CAP ? n : null;
}

/** The PRD cap and what set it: the stored --cap, else RISA_MAX_PRDS, else 4. */
export function prdCapOf(file: string, env = process.env) {
  const stored = storedCap(file);
  if (stored !== null) return { cap: stored, from: `${toolCmd.prd} dispatch --cap` };
  const fromEnv = positive(env.RISA_MAX_PRDS, 0);
  return fromEnv ? { cap: fromEnv, from: "RISA_MAX_PRDS" } : { cap: 4, from: "default" };
}

export type DispatchState = {
  paused?: {
    at: string;
    why: string;
    until?: string;
    by?: string;
    machine?: string;
    hub?: boolean;
    pending?: { at: string; why: string; until?: string; by?: string };
  } | null;
  /** The `at` of the hub pause whose lift here has begun (drain.ts holdStep): its report is still due. */
  pauseLifting?: string;
  /** The machine whose follower mark is on the hub (dispatch-pause.ts syncPause). */
  pauseFollower?: string;
  lastTickAt?: number;
  /** The command a tick waits on, from its start to its end (tick.ts beatRuns): when it began and its limit (epoch ms). */
  busy?: { what: string; at: number; until: number };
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
  lastUnblock?: number;
  lastPickup?: number;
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
  // Each session an account swap ended and nothing has reopened yet (RISA-4609, swap-reopen.ts).
  swapEnded?: Record<string, SwapEnded>;
  inboxReported?: boolean;
  // The live tender's waitingAt last reported (tender-wait-step.ts, RISA-2530).
  tenderWaitReported?: string;
  home?: HomeState;
  fleet?: DigestState;
  // Whether the last home step held the project's home: the digest is built there alone (RISA-3734).
  homeHeld?: boolean;
  machine?: MachineState;
  resume?: { claimed?: Record<string, Claim> };
  finish?: { reported?: string[] };
  landIdle?: LandIdleState;
  code?: { hash: string | null; pid: number; at: string; root?: string; follows?: boolean; every?: number };
  /** The last end's mark: BY is the stop request's (--stop, --restart), absent for a stray signal or a crash. */
  stopped?: { pid: number; stoppedAt: string; why: string; by?: string } | null;
  stopRequest?: { pid: number; by: string } | null;
  /** The pid a --restart through the service stopped: the service's start reads it as --restarted, then clears it. */
  restartedFrom?: number | null;
  designSent?: Record<string, string>;
  standing?: Record<string, StandingRun>;
  // Each self-ended orchestrator's topic at its end (RISA-3188, dispatch-pick.ts selfEndMemory).
  selfEnds?: Record<string, SelfEnd>;
  // The stray .loops folders whose refused start was logged (RISA-2232), dropped once gone.
  strayFolders?: string[];
  // The coordinator's mailbox messages sent, key (`park:`, `start:`, `hotfix:`, `dead:`) → when (RISA-2257):
  // a repeat tick sends none; dispatch-pick.ts coordinatorTells drops a key once its cause passed.
  coordinatorTold?: Record<string, string>;
  // Each topic whose worktree has no orchestrator and none coming → since when (RISA-4392, dead-lane.ts).
  deadLanes?: Record<string, string>;
  hubDown?: boolean;
  offer?: Offer | null;
};

export const readState = (file: string): DispatchState => readStateFile<DispatchState>(file);

/** Re-reads the state, applies FN, writes it atomically: a --pause written mid-tick survives. */
export const updateState = (file: string, fn: (s: DispatchState) => void) =>
  updateStateFile<DispatchState>(file, fn);

/** NOW as the log's and the state's time: ISO to the second. */
export const stamp = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");

/** Adds one entry to the dispatch log: NOW and its first line, the rest indented under it. */
export function logEntry({ loops, log }: { loops: string; log: string }, lines: string[], now: number) {
  mkdirSync(loops, { recursive: true });
  appendFileSync(
    log,
    lines.map((l, i) => (i ? (l.startsWith("  ") ? l : `  ${l}`) : `${stamp(now)} ${l}`)).join("\n") + "\n",
  );
}

/** Counts one restart of TOPIC's planner in S (dispatch-pick.ts rules 2 and 6). */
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

/** An error's first line, for a log line or a stop mark: "Error: boom". */
export const firstLine = (e: unknown) =>
  (e instanceof Error ? `${e.name}: ${e.message}` : String(e)).split("\n")[0];

/** Removes the lock when this process holds it. */
export const releaseLock = (lock: string) => {
  try {
    if (Number(readFileSync(lock, "utf8").trim()) === process.pid) unlinkSync(lock);
  } catch {
    // fallback: gone
  }
};

/** S as a positive number, else D. */
export const positive = (s: string | undefined, d: number) => (s && Number(s) > 0 ? Number(s) : d);
