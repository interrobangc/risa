// The Vitest limits (vitest.config.mjs): each test's and each hook's time limit,
// scaled for the machine's load, so a busy machine's slow git commands don't
// time out files that pass alone. At a load of 15 or under they are the fixed
// 20 s and 60 s: a hook gets a minute, since about 54 files boot PGlite and run
// the whole migrate in a beforeAll, 8 s on a green CI shard and up to 21 s on a
// slow one (RISA-2300). Above it the scale is twice as steep as the check budget's
// (loadScale in check-budget.mjs: the load against 15): 1 + 2 × (load/15 − 1),
// at most 5 times (RISA-1096). The load is read once, before the run, which then
// adds its own: beside a CPU burner, ten of the slowest files took a 1-minute
// load of 27-33 past 200 within two minutes, and their tests and waits slowed
// far more than the load read at the start said.
//
// The load: the higher of the 1-minute and 5-minute loads (RISA-1088: the
// 5-minute alone lags a second check starting beside this one, so a run at a
// 1-minute load near 50 got the idle limits). From RISA_TEST_LOAD when set
// (tests, one shell, or the check's tooling rerun: check-tooling.mjs), else
// RISA_LOAD_FILE (as the load gate reads it, dispatch/load-gate.mjs), else the OS.
//
// scaledWait is the same scale for a wait inside a test (a poll's timeout, a
// script's wait knob), whose fixed clock the Vitest limits don't reach.
//
// testWorkers is the Vitest worker count (RISA-1096, RISA-1275): the cores less
// one shared among the check lease's slots (RISA_CHECK_SLOTS, else 2, as
// lease_slots in lease.sh reads it), at least 2, so two checks starting on a
// quiet machine don't each take every core; then divided by the check budget's
// scale above a load of 15 (at a load of 38 on 16 cores and 2 slots, 3), so a
// busy machine's run adds less to its own load: its workers each run git by the
// dozen. Vitest's own count (null) only at 1 slot and a load of 15 or under.
import { readFileSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";
import { loadScale } from "../check-budget.mjs";
import { MIN_WORKERS, workerBudget } from "../dispatch/load-gate.mjs";

export const BASE = Object.freeze({ testTimeout: 20_000, hookTimeout: 60_000 });
/** The test scale's steepness against the check budget's, and its cap. */
export const STEEP = Object.freeze({ slope: 2, max: 5 });

/**
 * The scale for the test limits and waits: 1 at a load of 15 or under or unread,
 * then 1 + 2 × (load/15 − 1), at most 5.
 * @param {number | null | undefined} load
 */
export function testScale(load) {
  return Math.min(STEEP.max, 1 + STEEP.slope * (loadScale(load, undefined, Infinity) - 1));
}

/**
 * The load the limits scale for from a loadavg-style text ("1m 5m 15m", or one
 * number): the higher of the first two, or the one number; null when unreadable.
 * @param {string} text
 */
export function peakLoad(text) {
  const nums = String(text).replace(/[{},]/g, " ").trim().split(/\s+/).filter(Boolean).map(Number);
  if (!nums.length || nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return Math.max(...nums.slice(0, 2));
}

/** The load the limits scale for, or null when it can't be read. */
export function testLoad(env = process.env) {
  if (env.RISA_TEST_LOAD !== undefined && env.RISA_TEST_LOAD !== "") return peakLoad(env.RISA_TEST_LOAD);
  if (env.RISA_LOAD_FILE) {
    try {
      return peakLoad(readFileSync(env.RISA_LOAD_FILE, "utf8"));
    } catch {
      return null;
    }
  }
  return peakLoad(loadavg().join(" "));
}

/**
 * @param {{ load?: number | null }} [facts]
 * @returns {{ testTimeout: number, hookTimeout: number, scale: number }}
 */
export function testLimits({ load = null } = {}) {
  const scale = testScale(load);
  return {
    testTimeout: Math.round(BASE.testTimeout * scale),
    hookTimeout: Math.round(BASE.hookTimeout * scale),
    scale,
  };
}

/**
 * MS, a test's own wait, scaled as the limits are: unchanged at a load of 15 or
 * under, up to five times above it. The load is read at each call unless given.
 * @param {number} ms
 * @param {{ load?: number | null }} [facts]
 */
export function scaledWait(ms, { load = testLoad() } = {}) {
  return Math.round(ms * testScale(load));
}

/**
 * The check lease's slots, as lease_slots in lease.sh reads them: RISA_CHECK_SLOTS
 * when set and not empty, else 2. One that isn't a whole number of 1 or more is 2.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function checkSlots(env = process.env) {
  const n = Number(env.RISA_CHECK_SLOTS);
  return env.RISA_CHECK_SLOTS && Number.isInteger(n) && n >= 1 ? n : 2;
}

/**
 * The Vitest worker count: the cores less one divided by the check slots
 * (rounded down), at least 2; above a load of 15 that divided again by the check
 * budget's scale (at most 3), at least 2. Null (Vitest's own count, the cores
 * less one) only at 1 slot and a load of 15 or under or unread.
 * @param {{ load?: number | null, cores?: number, slots?: number }} [facts]
 * @returns {number | null}
 */
export function testWorkers({ load = null, cores = availableParallelism(), slots = checkSlots() } = {}) {
  const scale = loadScale(load);
  if (slots <= 1 && scale <= 1) return null;
  const share = Math.max(MIN_WORKERS, Math.floor(workerBudget(cores) / Math.max(1, slots)));
  return Math.max(MIN_WORKERS, Math.round(share / scale));
}
