// The lock on a request's file (request-store.ts), so a cancel and the dispatcher's opening stamp never
// both win (RISA-3790), and the two file helpers its callers share. On the hub a compare-and-set does its work.
import { closeSync, linkSync, openSync, readdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { RequestError } from "./request-error.ts";

/** The errno code of E, a caught filesystem error. */
const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code;

/** Deletes FILE; one gone already is fine. */
export const gone = (file: string) => {
  try {
    unlinkSync(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
};

/** FILE's age in ms by its mtime, or undefined once it is gone. */
export const ageOf = (file: string) => {
  try {
    return Date.now() - statSync(file).mtimeMs;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
};

/** How long a request's lock is waited for before the act gives up (RISA-3790). */
export const LOCK_WAIT_MS = 50;

/** A lock older than this is a crashed holder's: it is removed and taken over. */
export const LOCK_STALE_MS = 5_000;

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Creates FILE exclusively: true when this call made it, false when it already exists. */
const createExcl = (file: string) => {
  try {
    closeSync(openSync(file, "wx"));
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    return false;
  }
};

/**
 * Removes TAKEOVER, a takeover lock read as stale, without ever removing a live one
 * another process made in its place (RISA-3800): it reads the file's inode and mtime
 * with one stat, moves it aside by rename (atomic, so one contender alone gets that
 * file) and checks the moved file's inode and mtime before it drops it: Linux reuses
 * a freed inode at once, and rename keeps mtime, which a stale file's sets more than
 * LOCK_STALE_MS before any live replacement's. A live replacement
 * taken by mistake is linked back (a newer one already there stays) and false is
 * returned (wait). True when the caller should try the lock again at once: the
 * stale one was dropped, or another process got there first. HOOKS.afterStale runs
 * between the stat and the rename, for tests only.
 */
function dropStaleTakeover(takeover: string, hooks?: { afterStale?: () => void }): boolean {
  let read;
  try {
    read = statSync(takeover);
  } catch (e) {
    if (codeOf(e) === "ENOENT") return true;
    throw e;
  }
  if (Date.now() - read.mtimeMs <= LOCK_STALE_MS) return false;
  hooks?.afterStale?.();
  const aside = `${takeover}.stale.${process.pid}.${randomBytes(4).toString("hex")}`;
  try {
    renameSync(takeover, aside);
  } catch (e) {
    if (codeOf(e) === "ENOENT") return true;
    throw e;
  }
  const moved = statSync(aside);
  if (moved.ino === read.ino && moved.mtimeMs === read.mtimeMs) {
    gone(aside);
    return true;
  }
  try {
    linkSync(aside, takeover);
  } catch (e) {
    if (codeOf(e) !== "EEXIST") throw e;
  } finally {
    gone(aside);
  }
  return false;
}

/** True unless no process has PID (kill 0 says ESRCH); EPERM is a live process another user owns. */
const pidAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    if (codeOf(e) === "ESRCH") return false;
    if (codeOf(e) === "EPERM") return true;
    throw e;
  }
};

/**
 * Removes the files dropStaleTakeover moved TAKEOVER aside to (`<takeover>.stale.<pid>.<hex>`)
 * whose pid is no longer alive: a taker killed between its rename and its check left them
 * (RISA-3801). No age test: an aside is a moved stale takeover, and a live taker holds its own
 * only between rename and check. Run under the takeover lock, so one process sweeps at a time;
 * a file another sweeper already removed is skipped (gone ignores ENOENT). AFTERLIST runs
 * between the listing and the removals, for tests only.
 */
function sweepStaleAsides(takeover: string, afterList?: () => void) {
  const prefix = `${basename(takeover)}.stale.`;
  const dir = dirname(takeover);
  const names = readdirSync(dir);
  afterList?.();
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    const pid = Number(name.slice(prefix.length).split(".")[0]);
    if (!Number.isInteger(pid) || pid <= 0 || pidAlive(pid)) continue;
    gone(join(dir, name));
  }
}

/**
 * Takes over LOCK, a lock read as stale, under its takeover lock (`<lock>.takeover`,
 * by exclusive create), so two processes that both read it stale can't each remove
 * the other's fresh one (RISA-3798): it re-reads LOCK's age and removes it only if
 * still older than LOCK_STALE_MS. True when the caller should try the lock again at
 * once; false when another process holds the takeover lock (wait for it). A takeover
 * lock older than LOCK_STALE_MS is a crashed taker's: it is moved aside by rename and
 * checked by inode and mtime before it is dropped, so a live replacement is never removed
 * (dropStaleTakeover, RISA-3800). Holding the takeover lock, it first sweeps asides a killed
 * taker left (sweepStaleAsides, RISA-3801). HOOKS is for tests only; production never passes it.
 */
export function takeOverStaleLock(
  lock: string,
  hooks?: { afterStale?: () => void; afterSweepList?: () => void },
): boolean {
  const takeover = `${lock}.takeover`;
  if (!createExcl(takeover)) return dropStaleTakeover(takeover, hooks);
  try {
    sweepStaleAsides(takeover, hooks?.afterSweepList);
    const age = ageOf(lock);
    if (age !== undefined && age > LOCK_STALE_MS) gone(lock);
  } finally {
    gone(takeover);
  }
  return true;
}

/**
 * Runs FN holding request ID's lock (`<id>.lock` in DIR, taken by exclusive create),
 * so a cancel and the dispatcher's opening stamp never both win (RISA-3790). Waits
 * up to LOCK_WAIT_MS for a live lock, then throws RequestError; takes over one older
 * than LOCK_STALE_MS, one process at a time (takeOverStaleLock); always removes its own lock.
 */
export function withRequestLock<T>(dir: string, id: string, fn: () => T): T {
  const lock = join(dir, `${id}.lock`);
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    if (createExcl(lock)) break;
    const age = ageOf(lock);
    if (age === undefined) continue;
    if (age > LOCK_STALE_MS && takeOverStaleLock(lock)) continue;
    if (Date.now() >= until) throw new RequestError(`request ${id} is busy (locked); try again`);
    pause(5);
  }
  try {
    return fn();
  } finally {
    gone(lock);
  }
}
