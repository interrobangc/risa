// The Vitest limits (vitest.config.mjs): each test's and each hook's time limit,
// scaled for the machine's load, so a busy machine's slow git commands don't
// time out files that pass alone. At a load of 15 or under they are the fixed
// 20 s and 60 s: a hook gets a minute, since about 54 files boot PGlite and run
// the whole migrate in a beforeAll, 8 s on a green CI shard and up to 21 s on a
// slow one (RISA-2300). Above it the scale is twice as steep as the check budget's
// (loadScale in check-budget.ts: the load against 15): 1 + 2 × (load/15 − 1),
// at most 5 times (RISA-1096). The load is read once, before the run, which then
// adds its own: beside a CPU burner, ten of the slowest files took a 1-minute
// load of 27-33 past 200 within two minutes, and their tests and waits slowed
// far more than the load read at the start said. So each test file reads the
// load and speed again as it starts (fileLimits, from test-setup.mjs, before the
// file's cases are collected, which is when Vitest fixes each one's limit): a load
// that rises during the run lengthens the later files' limits, and the limits the
// run started with stay the floor (RISA-4294: x1.00 at a check's start, a load of
// 69 on 16 cores four minutes later, and ~20 s timeouts).
//
// The load: the higher of the 1-minute and 5-minute loads (RISA-1088: the
// 5-minute alone lags a second check starting beside this one, so a run at a
// 1-minute load near 50 got the idle limits). From RISA_TEST_LOAD when set
// (tests, one shell, or the check's tooling rerun: check-tooling.ts), else
// RISA_LOAD_FILE (as the load gate reads it, dispatch/load-gate.ts), else the OS.
//
// The CPU's speed (RISA-3885): a hot Mac throttles its CPU while its load stays low, so
// on macOS the limits also grow with what the CPU has lost: `CPU_Speed_Limit` in
// `pmset -g therm`, a percentage of full speed. The lost part is as steep as the load's,
// 1 + 2 × (100/speed − 1), since the run heats the CPU further after its one reading: 1.86
// at a limit of 70, where cases that take 10-50 s took 120-296 s at loads of 6-19. The two
// multiply (a busy machine can be throttled too), together at most 5 times. No such line
// (Apple silicon prints none), a failed command or another OS is full speed. From
// RISA_TEST_SPEED when set (tests, one shell), else the command, whose answer a process
// keeps for 30 s, as scaledWait asks at each call. It changes neither the worker count nor
// the check budget.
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
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";
import { loadScale } from "../check-budget.ts";
import { MIN_WORKERS, workerBudget } from "../dispatch/load-gate.ts";

export const BASE = Object.freeze({ testTimeout: 20_000, hookTimeout: 60_000 });
/** The test scale's steepness against the check budget's, and its cap. */
export const STEEP = Object.freeze({ slope: 2, max: 5 });

/** How long a process keeps one reading of the CPU's speed, in ms. */
export const SPEED_KEPT_MS = 30_000;

/**
 * The scale for the test limits and waits: 1 at a load of 15 or under or unread,
 * then 1 + 2 × (load/15 − 1); times 1 + 2 × (100/speed − 1) for a CPU held to SPEED
 * percent (1 at full speed or unread); at most 5.
 * @param {number | null | undefined} load
 * @param {number | null} [speed]
 */
export function testScale(load, speed = null) {
  const steep = (/** @type {number} */ times) => 1 + STEEP.slope * (times - 1);
  const slowed = speed !== null && speed > 0 && speed < 100 ? 100 / speed : 1;
  return Math.min(STEEP.max, steep(loadScale(load, undefined, Infinity)) * steep(slowed));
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

/** @type {{ at: number, speed: number | null } | undefined} */
let kept;

/** macOS's own CPU speed limit in percent, read at most once in SPEED_KEPT_MS; null when there is none. */
function machineSpeed() {
  if (process.platform !== "darwin") return null;
  const now = performance.now();
  if (!kept || now - kept.at >= SPEED_KEPT_MS) {
    const r = spawnSync("/usr/bin/pmset", ["-g", "therm"], { encoding: "utf8", timeout: 5_000 });
    const limit = r.status === 0 ? /CPU_Speed_Limit\s*=\s*(\d+)/.exec(r.stdout) : null;
    kept = { at: now, speed: limit ? Number(limit[1]) : null };
  }
  return kept.speed;
}

/**
 * The CPU's speed the limits scale for, in percent of full: RISA_TEST_SPEED when set, else the
 * machine's; null (full speed) when it can't be read.
 */
export function testSpeed(env = process.env) {
  if (!env.RISA_TEST_SPEED) return machineSpeed();
  const speed = Number(env.RISA_TEST_SPEED);
  return Number.isFinite(speed) ? speed : null;
}

/**
 * @param {{ load?: number | null, speed?: number | null }} [facts]
 * @returns {{ testTimeout: number, hookTimeout: number, scale: number }}
 */
export function testLimits({ load = null, speed = null } = {}) {
  const scale = testScale(load, speed);
  return {
    testTimeout: Math.round(BASE.testTimeout * scale),
    hookTimeout: Math.round(BASE.hookTimeout * scale),
    scale,
  };
}

/**
 * The limits one test file gets: the run's own (START, the config's, read once
 * before the run), raised to the limits at the load and speed as the file starts,
 * never lowered. Unless given, the load is read now and the speed as machineSpeed
 * keeps it.
 * @param {{ testTimeout: number, hookTimeout: number }} start
 * @param {{ load?: number | null, speed?: number | null }} [facts]
 * @returns {{ testTimeout: number, hookTimeout: number }}
 */
export function fileLimits(start, { load = testLoad(), speed = testSpeed() } = {}) {
  const now = testLimits({ load, speed });
  return {
    testTimeout: Math.max(start.testTimeout, now.testTimeout),
    hookTimeout: Math.max(start.hookTimeout, now.hookTimeout),
  };
}

/** The key the config provides its start limits under (vitest.config.mjs), for followLoad. */
export const START_LIMITS = "risaStartLimits";

/**
 * A test file's setup step (test-setup.mjs): SET (vi.setConfig) gets fileLimits from START, the
 * config's provided limits; with none (a config that provides none), nothing is set.
 * @param {{ testTimeout: number, hookTimeout: number } | undefined} start
 * @param {(limits: { testTimeout: number, hookTimeout: number }) => void} set
 * @param {{ load?: number | null, speed?: number | null }} [facts]
 */
export function followLoad(start, set, facts) {
  if (start) set(fileLimits(start, facts));
}

/**
 * MS, a test's own wait, scaled as the limits are: unchanged at a load of 15 or
 * under on a full-speed CPU, up to five times past either. Unless given, the load is
 * read at each call and the speed as machineSpeed keeps it.
 * @param {number} ms
 * @param {{ load?: number | null, speed?: number | null }} [facts]
 */
export function scaledWait(ms, { load = testLoad(), speed = testSpeed() } = {}) {
  return Math.round(ms * testScale(load, speed));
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
