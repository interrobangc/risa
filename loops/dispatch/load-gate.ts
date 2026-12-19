// The load gate: is the machine too busy to start more work? Busy is the
// 5-minute load above RISA_LOAD_BUSY (default twice the core count, or
// LIGHT_BUSY_PER_CORE times it with RISA_LOAD_LANE=light: quick and slice checks,
// slice starts);
// RISA_LOAD_GATE=off is never busy, and a load that can't be read isn't
// busy either. A check (check-run.sh, inside its lease) waits while it's busy, for
// at most RISA_LOAD_WAIT seconds (load_gate_wait in lib.sh), a quick or slice
// check at most its own expected seconds (check_gate, RISA-4087), any check holding its
// lease at most one RISA_LOAD_TREND window (RISA-3314); a slice worktree's
// creation (commands/new.sh) only names a busy load, unless RISA_SLICE_LOAD_WAIT
// sets it a wait, at most one RISA_LOAD_TREND window (RISA-4052); `start` only warns; the
// dispatcher starts nothing new; `status` prints it.
//
// A small check never waits (RISA-2714): with RISA_LOAD_CHECK_LIST naming the
// check's test files (check-run.sh passes check-hook.sh's list), their seconds
// in the checkout's ci/test-times.json (TABLE_FILE) summed at most RISA_LOAD_SMALL_SECS
// (SMALL_CHECK_SECS) leave the gate open whatever the load: a one-file check
// runs in seconds, so waiting minutes for a load built for long runs costs more
// than it spares. A file the table lacks, no table, or an empty list (a check
// with no test files still runs eslint and the type check, RISA-2762) gives no
// estimate. With none, the check's expected seconds (RISA_LOAD_CHECK_EXPECT, the
// check lease's own, arms-checkout.ts) under RISA_LOAD_CHECK_SHORT (the short
// slot's bound, lease.sh's lease_short_max, which `lease.sh run` hands a check)
// make it small too (RISA-3322: a project with no table); with neither, the gate
// as before. A table estimate wins.
//
//   node load-gate.ts          one line for scripts: "<busy|ok|off|unread> <load or -> <threshold> <cores>"
//   node load-gate.ts --say    one line for people (status)
//   node load-gate.ts --json   the whole result
//
// RISA_LOAD_FILE stands in for the reading (tests): the file's numbers are
// the 1, 5 and 15 minute loads (one number alone is the 5-minute load).
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism, homedir, loadavg } from "node:os";
import { join } from "node:path";
import { isMain } from "../shared/is-main.mjs";

export type Gate = {
  busy: boolean;
  off: boolean;
  load: number | null;
  threshold: number;
  cores: number;
  setting: boolean;
  estimate: number | null;
  expect: number | null;
  small: boolean;
};

type Env = Record<string, string | undefined>;

/**
 * The durations table, relative to the checkout: its one name (RISA-2781). ci/test-times.mjs and
 * landing/codex-review.ts import it from here: this module, started from shell (lib.sh) and copied
 * into fixtures with loops/ alone, stays light, reaching no CI tooling.
 */
export const TABLE_FILE = "ci/test-times.json";

/**
 * The load per core quick and slice checks and slice starts wait above (RISA-3331): once a
 * flat 30, whatever the cores, so a 10-core machine started a check at 29.7 that ended at
 * 51.6, and ~0.5 s tests crossed Vitest's 5 s limit. Twice the cores (20 on 10) starts it
 * where the rise a check adds (about 22 there) ends near 42, short tests still under it.
 * lease.sh reads this line as text (lease_light_x100_to; RISA-3923): keep its form.
 */
export const LIGHT_BUSY_PER_CORE = 2;

/** A check whose test files' seconds (ci/test-times.json) sum to at most this passes at once. */
export const SMALL_CHECK_SECS = 60;

const positive = (s: string | undefined): number | null =>
  s !== undefined && s !== "" && Number.isFinite(Number(s)) && Number(s) > 0 ? Number(s) : null;

/**
 * load: the 5-minute load (null when unreadable); env: the settings; estimate: the check's
 * test seconds (estimateSeconds), null when unknown or not a check.
 */
export function loadGate({
  load,
  cores,
  env = {},
  estimate = null,
}: {
  load: number | null;
  cores: number;
  env?: Env;
  estimate?: number | null;
}): Gate {
  const off = env.RISA_LOAD_GATE === "off";
  const set = positive(env.RISA_LOAD_BUSY);
  const threshold = set ?? (env.RISA_LOAD_LANE === "light" ? LIGHT_BUSY_PER_CORE * cores : 2 * cores);
  const readable = typeof load === "number" && Number.isFinite(load);
  const known = typeof estimate === "number" && Number.isFinite(estimate) && estimate >= 0;
  const expect = positive(env.RISA_LOAD_CHECK_EXPECT);
  const small = known
    ? (estimate as number) <= (positive(env.RISA_LOAD_SMALL_SECS) ?? SMALL_CHECK_SECS)
    : expect !== null && expect < (positive(env.RISA_LOAD_CHECK_SHORT) ?? 0);
  return {
    busy: !off && readable && (load as number) > threshold && !small,
    off,
    load: readable ? load : null,
    threshold,
    cores,
    setting: set !== null,
    estimate: known ? estimate : null,
    expect,
    small,
  };
}

/**
 * The seconds PATHS (test files, relative to the checkout) take by TABLE (ci/test-times.json's
 * files), summed; null when one is missing from it, and null for no paths: a check with no
 * test files still runs its static steps (eslint, the type check), which the table doesn't
 * time, so it is unknown, never small (RISA-2762).
 */
export function estimateSeconds(
  paths: string[],
  table: Record<string, unknown> | null | undefined,
): number | null {
  if (!table || typeof table !== "object" || paths.length === 0) return null;
  let sum = 0;
  for (const raw of paths) {
    const s = table[raw.replace(/^\.\//, "")];
    if (typeof s !== "number" || !Number.isFinite(s) || s < 0) return null;
    sum += s;
  }
  return sum;
}

/**
 * DIR's durations table's files (TABLE_FILE's `files`: test file → seconds); throws when it
 * can't be read or has no files map. check-hook.sh's unit tier reads it too (RISA-2799).
 */
export function readTableFiles(dir: string): Record<string, unknown> {
  const files = JSON.parse(readFileSync(join(dir, TABLE_FILE), "utf8")).files;
  if (!files || typeof files !== "object") throw new Error(`${TABLE_FILE} has no files map`);
  return files;
}

/** The check's estimate: RISA_LOAD_CHECK_LIST's files against DIR's ci/test-times.json, or null. */
function checkEstimate(env: Env, dir: string): number | null {
  if (!env.RISA_LOAD_CHECK_LIST) return null;
  try {
    const paths = readFileSync(env.RISA_LOAD_CHECK_LIST, "utf8")
      .split("\n")
      .map((l: string) => l.trim())
      .filter(Boolean);
    return estimateSeconds(paths, readTableFiles(dir));
  } catch {
    return null;
  }
}

/** The 5-minute load from a loadavg-style text ("1m 5m 15m", or one number), or null. */
export function parseLoad(text: unknown): number | null {
  const nums = String(text).replace(/[{},]/g, " ").trim().split(/\s+/).filter(Boolean).map(Number);
  if (!nums.length || nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return nums.length >= 2 ? nums[1] : nums[0];
}

/** The load loadScale starts above, and the most it scales by. */
export const REF_LOAD = 15;
export const MAX_LOAD_SCALE = 3;

/**
 * How much a limit grows for the load: the load against a reference one, never below 1
 * and at most maxScale times; 1 for a load that is missing or not a positive number.
 * vitest.config.mjs scales its test and hook limits by it too (test-limits.mjs), and
 * job.ts the wait for a runner's start (startLimit).
 */
export function loadScale(
  load: number | string | null | undefined,
  ref: number = REF_LOAD,
  maxScale: number = MAX_LOAD_SCALE,
): number {
  const l = Number(load);
  if (load === null || load === undefined || load === "" || !Number.isFinite(l) || l <= 0) return 1;
  return Math.min(maxScale, Math.max(1, l / ref));
}

/** This machine's 5-minute load, from RISA_LOAD_FILE, else the OS; null when unreadable. */
export function readLoad(env: Env = process.env): number | null {
  if (env.RISA_LOAD_FILE) {
    try {
      return parseLoad(readFileSync(env.RISA_LOAD_FILE, "utf8"));
    } catch {
      return null;
    }
  }
  const l: number = loadavg()[1];
  return Number.isFinite(l) ? l : null;
}

/** The gate on this machine: the load from RISA_LOAD_FILE, else the OS; DIR: the checkout a check runs in. */
export function readLoadGate(env: Env = process.env, dir: string = process.cwd()): Gate {
  return loadGate({
    load: readLoad(env),
    cores: availableParallelism(),
    env,
    estimate: checkEstimate(env, dir),
  });
}

// The workers' share (RISA-2837): each check's Vitest run sized its pool alone (testWorkers in
// test-limits.mjs: the cores less one over the 2 shared check slots, 7 on 16 cores), from a
// load that lags its own start; with up to 5 check leases at once (2 shared, 2 load-free, 1
// short) that was up to 35 workers, each spawning git, bash and node by the dozen, and the
// load reached 76-82 on 16 cores. Now each run claims its workers in a machine-wide registry
// (WORKERS_DIR: one file per Vitest process, its pid's name, its worker count inside) and
// takes at most what the live runs before it leave of the cores less one, never fewer than
// MIN_WORKERS: a lone run on an idle machine is sized as before.

/**
 * The fewest workers a run takes however full the share is. testWorkers (test-limits.mjs) imports
 * it and workerBudget from here, one definition for both: this module stays light (lib.sh runs it
 * for every check), and test-limits.mjs reaches the check budget's whole import graph.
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
    console.error(`load-gate: could not remove the stale ${path}: ${code ?? (e as Error).message}`);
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
    console.error(`load-gate: can't lock the worker registry ${dir}: ${(e as Error).message}`);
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
        console.error(`load-gate: can't lock the worker registry ${dir}: ${(e as Error).message}`);
        return null;
      }
    }
    if (breakStale(dir, pid, now)) continue;
    if (Date.now() >= until) {
      rmSync(staging, { recursive: true, force: true });
      console.error(
        `load-gate: the worker registry ${dir} stayed locked ${LOCK_WAIT_MS} ms; claiming without it`,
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
    `load-gate: broke the stale worker-registry lock in ${dir} (holder ${owner?.pid ?? "unknown"})`,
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
      console.error(`load-gate: removed the unreadable worker claim ${file}: ${(e as Error).message}`);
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
      console.error(`load-gate: can't claim test workers in ${dir}: ${(e as Error).message}`);
    }
    return { workers, others };
  } finally {
    if (token) releaseLock(dir, token, pid);
  }
}

const fmt = (n: number | null): string => (n === null ? "-" : String(Math.round(n * 100) / 100));

export function stateOf(g: Gate): string {
  return g.off ? "off" : g.load === null ? "unread" : g.busy ? "busy" : "ok";
}

export function sayGate(g: Gate, env: Env = {}): string {
  const against = g.setting
    ? `${fmt(g.threshold)} (RISA_LOAD_BUSY)`
    : `${fmt(g.threshold)} (twice ${g.cores} cores)`;
  if (g.off) return "load gate: off (RISA_LOAD_GATE=off)";
  if (g.load === null) return `load gate: can't read the load; not busy (threshold ${against})`;
  const wait = positive(env.RISA_LOAD_WAIT) ?? 600;
  const start = Math.min(wait, positive(env.RISA_LOAD_TREND) || 150, positive(env.RISA_SLICE_LOAD_WAIT) ?? 0);
  const waiting = g.setting
    ? "checks wait"
    : `full checks wait (quick checks and slices above ${fmt(LIGHT_BUSY_PER_CORE * g.cores)})`;
  if (g.small && g.load !== null && g.load > g.threshold)
    return `load gate: 5-minute load ${fmt(g.load)} over ${against}, but ${g.estimate === null ? `the check takes about ${fmt(g.expect)}s` : `the check's tests take about ${fmt(g.estimate)}s`}: no wait`;
  return g.busy
    ? `load gate: 5-minute load ${fmt(g.load)} over ${against}: BUSY, ${waiting} up to ${wait}s, ${start ? `slice starts up to ${start}s` : "slice starts don't wait"}`
    : `load gate: 5-minute load ${fmt(g.load)} against ${against}: not busy`;
}

if (isMain(import.meta.url)) {
  const arg = process.argv[2];
  const g = readLoadGate();
  if (arg === "--json") console.log(JSON.stringify({ state: stateOf(g), ...g }));
  else if (arg === "--say") console.log(sayGate(g, process.env));
  else if (arg === undefined) console.log(`${stateOf(g)} ${fmt(g.load)} ${fmt(g.threshold)} ${g.cores}`);
  else {
    console.error(`load-gate.ts: unknown argument ${arg} (--say, --json)`);
    process.exit(2);
  }
}
