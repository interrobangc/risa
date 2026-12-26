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
// 69 on 16 cores four minutes later, and ~20 s timeouts). Each case reads the load once
// more as it starts, its limit never under its file's (caseLimit, from test-runner.ts;
// RISA-4623: files started at a load of 5-7 timed out at 20 s as it rose); a limit a
// case, describe or file sets itself stands. A hook keeps its file's limit.
//
// The load: the higher of the 1-minute and 5-minute loads (RISA-1088: the
// 5-minute alone lags a second check starting beside this one, so a run at a
// 1-minute load near 50 got the idle limits). From RISA_TEST_LOAD when set
// (tests, one shell, or the check's tooling rerun: check-tooling.ts), else
// RISA_LOAD_FILE (as the load gate reads it, shared/load.ts), else the OS.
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
// The cores (RISA-4416): on macOS the load is against the machine's physical cores when it has
// fewer than 15 (testCores, test-load.ts): an Intel Mac's 16 threads are 8 cores, and its rm.sh
// cases, a dozen node starts each, ran 21-25 s at a load of 7-10 under the unstretched 20 s.
//
// scaledWait is the same scale for a wait inside a test (a poll's timeout, a
// script's wait knob), whose fixed clock the Vitest limits don't reach.
//
// testWorkers is the Vitest worker count (RISA-1096, RISA-1275): the cores (poolCores: a
// Mac's physical ones, RISA-5031) less
// one shared among the check lease's slots (RISA_CHECK_SLOTS, else 2, as
// lease_slots in lease.sh reads it), at least 2, so two checks starting on a
// quiet machine don't each take every core; then divided by the check budget's
// scale above a load of 15 (at a load of 38 on 16 cores and 2 slots, 3), so a
// busy machine's run adds less to its own load: its workers each run git by the
// dozen. Vitest's own count (null) only at 1 slot and a load of 15 or under.
import { loadScale } from "../check-budget.ts";
import { MIN_WORKERS, workerBudget } from "../testing/worker-share.ts";
import { poolCores, testCores, testLoad, testScale, testSpeed } from "./test-load.ts";

// The limits, the load and the speed live in the leaf test-load.ts, which the setup step imports.
export {
  BASE,
  CONNECT_BASE,
  caseConnect,
  connectSecs,
  fileLimits,
  FOLLOWS,
  followLoad,
  peakLoad,
  poolCores,
  REF_LOAD,
  SPEED_KEPT_MS,
  START_LIMITS,
  STEEP,
  stretchConnect,
  testCores,
  testLimits,
  testLoad,
  testScale,
  testSpeed,
} from "./test-load.ts";

/**
 * MS, a test's own wait, scaled as the limits are: unchanged at a load of 15 (or
 * the Mac's physical cores, if fewer) or under on a full-speed CPU, up to five times
 * past either. Unless given, the load is read at each call, the speed as
 * machineSpeed keeps it and the cores as testCores reads them.
 * @param {number} ms
 * @param {{ load?: number | null, speed?: number | null, cores?: number | null }} [facts]
 */
export function scaledWait(ms, { load = testLoad(), speed = testSpeed(), cores = testCores() } = {}) {
  return Math.round(ms * testScale(load, speed, cores));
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
export function testWorkers({ load = null, cores = poolCores(), slots = checkSlots() } = {}) {
  const scale = loadScale(load);
  if (slots <= 1 && scale <= 1) return null;
  const share = Math.max(MIN_WORKERS, Math.floor(workerBudget(cores) / Math.max(1, slots)));
  return Math.max(MIN_WORKERS, Math.round(share / scale));
}
