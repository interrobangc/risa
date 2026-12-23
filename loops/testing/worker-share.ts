// The workers' share (RISA-2837): each check's Vitest run sized its pool alone (testWorkers in
// test-limits.mjs: the cores less one over the 2 shared check slots, 7 on 16 cores), from a
// load that lags its own start; with up to 5 check leases at once (2 shared, 2 load-free, 1
// short) that was up to 35 workers, each spawning git, bash and node by the dozen, and the
// load reached 76-82 on 16 cores. Now each run claims its workers in a machine-wide registry
// (WORKERS_DIR: one file per Vitest process, its pid's name, its worker count inside) and
// takes at most what the live runs before it leave of the cores less one, never fewer than
// MIN_WORKERS: a lone run on an idle machine is sized as before.
//
// Node's own modules alone: vitest.config.mjs loads it.
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism, homedir } from "node:os";
import { join } from "node:path";

type Env = Record<string, string | undefined>;

/**
 * The fewest workers a run takes however full the share is. testWorkers (test-limits.mjs) imports
 * it and workerBudget from here, one definition for
 * both: this module stays light, and test-limits.mjs reaches the check budget's whole import graph.
 */
export const MIN_WORKERS = 2;

/** The workers the machine's runs share: the cores less one (Vitest's own count), at least 1. */
export const workerBudget = (cores: number): number => Math.max(1, cores - 1);

/** A claim older than this is a reused pid's, never a live run's (checks stop at 2400 s). */
export const CLAIM_MAX_MS = 3 * 3600_000;

/** The registry's lock (RISA-2986): a folder, its holder's {pid, at} in OWNER inside. */
export const LOCK = "lock";
const OWNER = "owner";

/** How long a claim waits for the lock before it claims without it (said on stderr). */
const LOCK_WAIT_MS = 10_000;

/** The registry's folder: RISA_WORKERS_DIR, else ~/.risa/workers. */
export function workersDir(env: Env = process.env): string {
  return env.RISA_WORKERS_DIR || join(homedir(), ".risa", "workers");
}

/**
 * The workers a new run takes: OWN (its own count; null for Vitest's, the cores less one) when
 * no other run holds any, else at most the cores less one less the OTHERS' workers, at least
 * MIN_WORKERS. Null (Vitest's own count) only when OWN is null and the share is untouched.
 */
export function shareWorkers({
  own,
  others,
  cores,
}: {
  own: number | null;
  others: number;
  cores: number;
}): number | null {
  if (!(others > 0)) return own;
  const budget = workerBudget(cores);
  const mine = own ?? budget;
  return Math.max(MIN_WORKERS, Math.min(mine, budget - others));
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** Removes PATH (a `.tmp` name in the registry) when it is older than CLAIM_MAX_MS at NOW. */
function sweepTmp(path: string, now: number): void {
  try {
    if (now - statSync(path).mtimeMs >= CLAIM_MAX_MS) rmSync(path, { recursive: true, force: true });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return; // it went while we looked (its run renamed or removed it): nothing to sweep.
    console.error(`test workers: could not remove the stale ${path}: ${code ?? (e as Error).message}`);
  }
}

/** The lock folder's holder ({pid, at}), or null when it has none readable. */
function lockOwner(lock: string): { pid: number; at: number } | null {
  try {
    const o = JSON.parse(readFileSync(join(lock, OWNER), "utf8"));
    return Number.isInteger(o?.pid) && Number.isFinite(o?.at) ? o : null;
  } catch {
    return null; // fallback: no holder to read: the caller judges it by its folder's age
  }
}

const sleepMs = (ms: number): string => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Takes DIR's lock for PID: a staging folder holding its owner file, renamed onto LOCK, so the
 * lock never stands without its holder (a rename onto a folder that has one fails). A lock whose
 * holder is dead or older than CLAIM_MAX_MS is broken (moved aside, checked, removed); a live one
 * is waited on up to LOCK_WAIT_MS. Returns the lock's owner token, or null when it wasn't taken
 * (the registry can't be written, or the wait ran out), said on stderr.
 */
function takeLock(dir: string, pid: number, now: number): string | null {
  const lock = join(dir, LOCK);
  const token = JSON.stringify({ pid, at: now });
  const staging = join(dir, `${pid}.lock.tmp`);
  try {
    mkdirSync(dir, { recursive: true });
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging);
    writeFileSync(join(staging, OWNER), token);
  } catch (e) {
    console.error(`test workers: can't lock the worker registry ${dir}: ${(e as Error).message}`);
    return null;
  }
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      renameSync(staging, lock);
      return token;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "ENOTEMPTY" && code !== "EEXIST") {
        rmSync(staging, { recursive: true, force: true });
        console.error(`test workers: can't lock the worker registry ${dir}: ${(e as Error).message}`);
        return null;
      }
    }
    if (breakStale(dir, pid, now)) continue;
    if (Date.now() >= until) {
      rmSync(staging, { recursive: true, force: true });
      console.error(
        `test workers: the worker registry ${dir} stayed locked ${LOCK_WAIT_MS} ms; claiming without it`,
      );
      return null;
    }
    sleepMs(10);
  }
}

/**
 * Breaks DIR's lock when its holder is dead or past CLAIM_MAX_MS (or it has no holder and its
 * folder is that old): moved aside first, so of two breakers one moves it; one that moved a
 * lock taken fresh meanwhile puts it back. True when it was broken.
 */
function breakStale(dir: string, pid: number, now: number): boolean {
  const lock = join(dir, LOCK);
  const owner = lockOwner(lock);
  let age: number;
  try {
    age = owner ? now - owner.at : now - statSync(lock).mtimeMs;
  } catch {
    return true; // fallback: the lock went while we looked: take it on the next try
  }
  if (owner && alive(owner.pid) && age < CLAIM_MAX_MS) return false;
  if (!owner && age < CLAIM_MAX_MS) return false;
  const aside = join(dir, `${pid}.lock.stale.tmp`);
  try {
    rmSync(aside, { recursive: true, force: true });
    renameSync(lock, aside);
  } catch {
    return true; // fallback: another run moved it first: try to take it again
  }
  const moved = lockOwner(aside);
  if (moved && owner && (moved.pid !== owner.pid || moved.at !== owner.at)) {
    try {
      renameSync(aside, lock); // a fresh lock, taken between our read and our move: its holder's
    } catch {
      // fallback: a third run holds the lock now: the fresh one's holder runs unlocked
    }
    return false;
  }
  console.error(
    `test workers: broke the stale worker-registry lock in ${dir} (holder ${owner?.pid ?? "unknown"})`,
  );
  rmSync(aside, { recursive: true, force: true });
  return true;
}

/**
 * Releases DIR's lock when TOKEN still holds it: moved aside, then removed, so the lock folder
 * never stands empty (a racer's rename onto an empty folder would succeed and lose its lock).
 */
function releaseLock(dir: string, token: string, pid: number): void {
  const lock = join(dir, LOCK);
  const owner = lockOwner(lock);
  if (!owner || JSON.stringify({ pid: owner.pid, at: owner.at }) !== token) return;
  const aside = join(dir, `${pid}.lock.done.tmp`);
  rmSync(aside, { recursive: true, force: true });
  renameSync(lock, aside);
  rmSync(aside, { recursive: true, force: true });
}

/**
 * The workers the live runs in DIR hold, but SELF's; a dead run's claim (or a stale one) is
 * removed on the way. A missing folder holds none; any other failure to read it is raised: read
 * as none, every run would size its pool alone, the overload RISA-2837 ends. A claim being
 * written (claimWorkers' temp file) is no claim yet; an unreadable one is removed, said on stderr.
 * A temp file (or the lock's staging folder) past CLAIM_MAX_MS is a killed run's and is removed
 * (RISA-2986); the lock folder isn't a claim.
 */
export function workersInUse(
  dir: string,
  { self = process.pid, now = Date.now() }: { self?: number; now?: number } = {},
): number {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw e;
  }
  let sum = 0;
  for (const name of names) {
    if (name.endsWith(".tmp")) {
      sweepTmp(join(dir, name), now);
      continue;
    }
    const pid = Number(name);
    if (!Number.isInteger(pid) || pid <= 0 || pid === self) continue;
    const file = join(dir, name);
    let claim: { workers?: unknown; at?: unknown } | null;
    try {
      claim = JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue; // its run just ended
      console.error(`test workers: removed the unreadable worker claim ${file}: ${(e as Error).message}`);
      rmSync(file, { force: true });
      continue;
    }
    const n = Number(claim?.workers);
    const at = claim?.at;
    if (alive(pid) && typeof at === "number" && Number.isFinite(at) && now - at < CLAIM_MAX_MS && n > 0)
      sum += n;
    else rmSync(file, { force: true });
  }
  return sum;
}

/**
 * Claims this run's workers in DIR: OWN shared against the live runs (shareWorkers), written
 * under PID (whole: a temp file renamed over it) until the process exits. The read and the write
 * hold DIR's lock (takeLock), so runs starting together each see the claims before theirs
 * (RISA-2986). A registry that can't be written leaves the share as read, said on stderr; one
 * that can't be read is raised.
 */
export function claimWorkers({
  own,
  cores = availableParallelism(),
  dir = workersDir(),
  pid = process.pid,
  now = Date.now(),
}: {
  own: number | null;
  cores?: number;
  dir?: string;
  pid?: number;
  now?: number;
}): { workers: number | null; others: number } {
  const token = takeLock(dir, pid, now);
  try {
    const others = workersInUse(dir, { self: pid, now });
    const workers = shareWorkers({ own, others, cores });
    const file = join(dir, String(pid));
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(`${file}.tmp`, JSON.stringify({ workers: workers ?? workerBudget(cores), at: now }));
      renameSync(`${file}.tmp`, file);
      if (pid === process.pid) process.once("exit", () => rmSync(file, { force: true }));
    } catch (e) {
      console.error(`test workers: can't claim test workers in ${dir}: ${(e as Error).message}`);
    }
    return { workers, others };
  } finally {
    if (token) releaseLock(dir, token, pid);
  }
}
