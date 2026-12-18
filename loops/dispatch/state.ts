// The dispatcher's state (moved from loops/dispatch.mjs): the loop and its wake on
// new mail, the paths under .loops/, the PRD cap, the state file, and the lock with its
// takeover.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { listMessages, movedBox, ownMailbox, readNote } from "../asks/messages.ts";
import { loadConfig, toolCmd } from "../config/config.ts";
import { staleCode } from "./base.ts";
import { pidAlive } from "./dispatch-tick.ts";
import type { ContextEntry } from "./dispatch-context.ts";
import type { StuckEntry } from "./dispatch-stuck.ts";
import type { KeepState } from "./keep-alive.ts";
import type { HomeState } from "../fleet/home.ts";
import { hubOut } from "./tick-steps.ts";
import type { DigestState } from "../fleet/fleet-digest.ts";
import type { MachineState } from "../fleet/fleet-machine.ts";
import type { Claim } from "./resume-decision.ts";
import type { LandIdleState } from "../landing/land-idle.ts";
import { landingDirOf } from "../landing/journal-store.ts";
import type { SelfEnd, StandingRun } from "./dispatch-pick.ts";
import type { Offer } from "../fleet/fleet-claims.ts";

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

export function pathsOf(main: string, env = process.env) {
  const loops = join(main, ".loops");
  return {
    main,
    loops,
    lock: join(loops, ".dispatch.lock"),
    state: join(loops, ".dispatch.json"),
    log: join(loops, ".dispatch.log"),
    sessions: env.RISA_SESSIONS_DIR || join(loops, ".sessions"),
    asks: env.RISA_ASKS_DIR || join(loops, ".asks"),
    requests: env.RISA_REQUESTS_DIR || join(loops, ".requests"),
    notices: env.RISA_NOTICES_DIR || join(loops, ".notices"),
    cap: join(loops, ".prd-cap"),
    allow: join(loops, ".drain-allow"),
    waveMin: join(loops, ".wave-min"),
    waveGo: join(loops, ".wave-go"),
    watch: env.RISA_WATCH_DIR || join(loops, ".watch"),
    usage: env.RISA_USAGE_DIR || join(dirname(env.RISA_SESSIONS_DIR || join(loops, ".sessions")), ".usage"),
    landing: landingDirOf(main, env),
  };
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
  // The coordinator's mailbox messages sent, key (`park:`, `start:`, `hotfix:`) → when (RISA-2257):
  // a repeat tick sends none; dispatch-pick.ts coordinatorTells drops a key once its cause passed.
  coordinatorTold?: Record<string, string>;
  hubDown?: boolean;
  offer?: Offer | null;
};

export function readState(file: string): DispatchState {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    // fallback: no state file yet (written by rename, so never half read)
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`state: ${file} unreadable: ${(e as Error).message}`);
    return {};
  }
}

/** Re-reads the state, applies FN, writes it atomically: a --pause written mid-tick survives. */
export function updateState(file: string, fn: (s: DispatchState) => void) {
  const s = readState(file);
  fn(s);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`);
  renameSync(tmp, file);
  return s;
}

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

/** Whether PID is alive; a zombie or exiting process isn't (dispatch-tick.ts pidAlive, RISA-2295). */
export const alive = (pid: number) => !!pid && pidAlive(pid);

/** The running dispatcher's pid, or null (no lock, or its pid is gone). */
export function lockHolder(lock: string) {
  try {
    const pid = Number(readFileSync(lock, "utf8").trim());
    return alive(pid) ? pid : null;
  } catch (e) {
    // fallback: no lock
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`state: the lock ${lock} unreadable: ${(e as Error).message}`);
    return null;
  }
}

/** How long a takeover guard's owner file may stand before it counts as a crashed taker's and is removed. */
export const TAKEOVER_STALE_MS = 10_000;
/** How long a taker waits for another's takeover guard before it gives up. */
const TAKEOVER_WAIT_MS = 2_000;
/** A takeover guard's owner file name starts so: `owner.<pid>.<random>`, unique to one taker. */
const GUARD_OWNER = "owner.";

export const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** `guard`'s entries, or null when it is gone. */
const guardNames = (guard: string) => {
  try {
    return readdirSync(guard);
  } catch (e) {
    // fallback: no guard stands
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`state: the guard ${guard} unreadable: ${(e as Error).message}`);
    return null;
  }
};

/**
 * Now on the filesystem's clock: a probe's mtime, written beside `path`; the
 * process clock when it can't be written (mirrors backlog/lock.ts's, RISA-1213).
 */
const fsNow = (path: string) => {
  const probe = `${path}.clock.${process.pid}`; // beside path, never in a guard
  try {
    writeFileSync(probe, "");
    return statSync(probe).mtimeMs;
  } catch (e) {
    console.error(
      `state: the clock probe ${probe} failed, the process clock judges: ${(e as Error).message}`,
    );
    return Date.now();
  } finally {
    try {
      unlinkSync(probe);
    } catch {
      // fallback: never written
    }
  }
};

/**
 * True when `path` exists and is older than TAKEOVER_STALE_MS on the filesystem's
 * own clock, so a skewed file clock can't misjudge a guard (RISA-1213). The clock
 * probe goes beside `probeAt` (default `path`): an owner file is judged with no
 * probe landing in its guard.
 */
const guardOld = (path: string, probeAt: string = path) => {
  let mtime;
  try {
    mtime = statSync(path).mtimeMs;
  } catch (e) {
    // fallback: gone: released meanwhile
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`state: ${path} unreadable: ${(e as Error).message}`);
    return false;
  }
  return fsNow(probeAt) - mtime > TAKEOVER_STALE_MS;
};

/**
 * Takes `guard` for PID: its owner file name when this taker now holds it, null when
 * another's stands. Made whole in a directory of its own (one owner file) and renamed
 * into place, so a held guard is never empty; the rename lands only where no guard
 * is or an empty leftover is. A fresh empty guard is an older taker's (made bare by
 * mkdir) and is waited on.
 */
function takeGuard(guard: string, pid: number) {
  const names = guardNames(guard);
  if (names && names.length === 0 && !guardOld(guard)) return null;
  const owner = `${GUARD_OWNER}${pid}.${Math.random().toString(16).slice(2, 14)}`;
  const tmp = `${guard}.new.${owner}`;
  mkdirSync(tmp);
  try {
    writeFileSync(join(tmp, owner), "");
    renameSync(tmp, guard);
    return owner;
  } catch (e) {
    try {
      unlinkSync(join(tmp, owner));
    } catch {
      // fallback: never written
    }
    rmdirSync(tmp);
    if (["EEXIST", "ENOTEMPTY", "EPERM"].includes((e as NodeJS.ErrnoException).code ?? "")) return null;
    throw e;
  }
}

/** Drops `guard`'s OWNER file, then the guard if that left it empty. */
function dropGuard(guard: string, owner: string) {
  try {
    unlinkSync(join(guard, owner));
  } catch {
    // fallback: not ours (any more): leave whatever stands
    return;
  }
  try {
    rmdirSync(guard);
  } catch {
    // fallback: gone, or a new taker's guard was renamed onto the empty one meanwhile
  }
}

/**
 * Takes the lock: { ok: true } or { ok: false, pid } (another runs; 0 when a
 * racing taker's takeover outlasts the wait). A dead holder's lock is taken over
 * under a guard directory (`<lock>.takeover`, holding one owner file and renamed
 * into place): only the guard's holder re-reads the lock, removes a still-dead
 * holder's and writes its own, so of two takers racing over one stale lock exactly
 * one holds it (B-454). A guard whose owner file is older than TAKEOVER_STALE_MS is
 * a crashed taker's and is removed by that owner file's name, then rmdir: a fresh
 * guard made meanwhile holds another owner file and survives (RISA-1212).
 * `between` (tests only) runs after the stale holder is read, before the takeover;
 * `onGuardStale` (tests only) after a guard is judged a crashed taker's, before its removal.
 */
export function takeLock(
  lock: string,
  {
    pid = process.pid,
    between,
    onGuardStale,
  }: { pid?: number; between?: () => void; onGuardStale?: () => void } = {},
) {
  mkdirSync(dirname(lock), { recursive: true });
  const guard = `${lock}.takeover`;
  const deadline = Date.now() + TAKEOVER_WAIT_MS;
  for (;;) {
    try {
      writeFileSync(lock, `${pid}\n`, { flag: "wx" });
      return { ok: true };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const holder = lockHolder(lock);
    if (holder && holder !== pid) return { ok: false, pid: holder };
    between?.();
    const owner = takeGuard(guard, pid);
    if (!owner) {
      // Another taker is mid-takeover: wait for it, or clear a crashed one's guard.
      for (const name of (guardNames(guard) ?? []).filter((n: string) => n.startsWith(GUARD_OWNER))) {
        if (!guardOld(join(guard, name), guard)) continue;
        onGuardStale?.();
        dropGuard(guard, name);
      }
      if (Date.now() > deadline) return { ok: false, pid: lockHolder(lock) ?? 0 };
      pause(20);
      continue;
    }
    try {
      // Re-read under the guard: a racing taker may have taken it since.
      const now = lockHolder(lock);
      if (now && now !== pid) return { ok: false, pid: now };
      try {
        unlinkSync(lock);
      } catch {
        // fallback: already gone
      }
      writeFileSync(lock, `${pid}\n`, { flag: "wx" });
      return { ok: true };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      return { ok: false, pid: lockHolder(lock) ?? 0 };
    } finally {
      dropGuard(guard, owner);
    }
  }
}

/**
 * Sends HOLDER TERM and waits RISA_DISPATCH_STOP_SECS (10) for it to free the lock:
 * true once it has. It releases the lock on its way out (a zombie still answers kill 0).
 * BY (--stop, --restart) goes in the state first, for the stop mark's why (RISA-1037).
 */
export async function stopHolder(
  { lock, state }: { lock: string; state: string },
  holder: number,
  by: string,
) {
  try {
    updateState(state, (s) => {
      s.stopRequest = { pid: holder, by };
    });
  } catch (e) {
    // the TERM still stops it; its mark just won't say who sent it
    console.error(`state: the stop request failed to save: ${(e as Error).message}`);
  }
  process.kill(holder, "SIGTERM");
  const held = () => lockHolder(lock) === holder;
  const waits = Math.max(1, Math.round(Number(process.env.RISA_DISPATCH_STOP_SECS || 10) * 10));
  for (let i = 0; i < waits && held(); i++) await new Promise((r) => setTimeout(r, 100));
  return !held();
}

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

/** A stop mark's words: its why, then who stopped it ("SIGTERM by --stop"). */
export const stopText = (m: { why: string; by?: string }) => (m.by ? `${m.why} by ${m.by}` : m.why);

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
