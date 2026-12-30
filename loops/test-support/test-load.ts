// test-load.ts: the test limits' leaf (test-limits.mjs tells the scale and re-exports all of
// this). The tests' setup step (test-setup.mjs) imports it before each file is collected, so
// it imports nothing but node: modules: a loops/ module the setup step evaluated is one a test
// file's vi.mock no longer reaches (RISA-4294: test-limits.mjs's own imports reached the
// store's live backend, and four files' mocked hub calls counted nothing).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";

export const BASE = Object.freeze({ testTimeout: 20_000, hookTimeout: 60_000 });
/** The test scale's steepness against the check budget's, and its cap. */
export const STEEP = Object.freeze({ slope: 2, max: 5 });
/** The load the scale starts above: the check budget's refLoad (check-budget.ts DEFAULTS, a test holds them equal). */
export const REF_LOAD = 15;

/** How long a process keeps one reading of the CPU's speed, in ms. */
export const SPEED_KEPT_MS = 30_000;

export type Facts = { load?: number | null; speed?: number | null; cores?: number | null };
export type Limits = { testTimeout: number; hookTimeout: number };

/**
 * The scale for the test limits and waits: 1 at a load of 15 or under or unread,
 * then 1 + 2 × (load/15 − 1); times 1 + 2 × (100/speed − 1) for a CPU held to SPEED
 * percent (1 at full speed or unread); at most 5. With CORES under 15 (the machine's
 * physical cores, testCores), the load is against CORES instead of 15.
 */
export function testScale(
  load: number | null | undefined,
  speed: number | null = null,
  cores: number | null = null,
): number {
  const steep = (times: number) => 1 + STEEP.slope * (times - 1);
  const ref = cores !== null && Number.isFinite(cores) && cores >= 1 ? Math.min(REF_LOAD, cores) : REF_LOAD;
  const l = Number(load);
  const busy =
    load === null || load === undefined || !Number.isFinite(l) || l <= 0 ? 1 : Math.max(1, l / ref);
  const slowed = speed !== null && speed > 0 && speed < 100 ? 100 / speed : 1;
  return Math.min(STEEP.max, steep(busy) * steep(slowed));
}

/**
 * The load the limits scale for from a loadavg-style text ("1m 5m 15m", or one
 * number): the higher of the first two, or the one number; null when unreadable.
 */
export function peakLoad(text: string): number | null {
  const nums = String(text).replace(/[{},]/g, " ").trim().split(/\s+/).filter(Boolean).map(Number);
  if (!nums.length || nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return Math.max(...nums.slice(0, 2));
}

/** The load the limits scale for, or null when it can't be read. */
export function testLoad(env: NodeJS.ProcessEnv = process.env): number | null {
  if (env.RISA_TEST_LOAD !== undefined && env.RISA_TEST_LOAD !== "") return peakLoad(env.RISA_TEST_LOAD);
  if (env.RISA_LOAD_FILE) {
    try {
      return peakLoad(readFileSync(env.RISA_LOAD_FILE, "utf8"));
    } catch (e) {
      const { code, message } = e as NodeJS.ErrnoException;
      if (code !== "ENOENT" && code !== "ENOTDIR")
        console.error(`test-load: reading ${env.RISA_LOAD_FILE} failed: ${message}`);
      return null;
    }
  }
  return peakLoad(loadavg().join(" "));
}

let kept: { at: number; speed: number | null } | undefined;

/** macOS's own CPU speed limit in percent, read at most once in SPEED_KEPT_MS; null when there is none. */
function machineSpeed(): number | null {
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
export function testSpeed(env: NodeJS.ProcessEnv = process.env): number | null {
  if (!env.RISA_TEST_SPEED) return machineSpeed();
  const speed = Number(env.RISA_TEST_SPEED);
  return Number.isFinite(speed) ? speed : null;
}

/**
 * The physical cores the load is against (RISA-4416): RISA_TEST_CORES when set (tests, one shell),
 * else on macOS `sysctl hw.physicalcpu`, read once a process; null (the load against 15) when it
 * can't be read or on another OS. An Intel Mac's 16 threads are 8 cores: at a load of 7-10 its rm
 * cases ran 21-25 s, and at 11-16 up to 100 s, under limits of 20 s that the load against 15 kept.
 * CI's Linux runners keep the load against 15.
 */
export function testCores(env: NodeJS.ProcessEnv = process.env): number | null {
  if (!env.RISA_TEST_CORES) return machineCores();
  const n = Number(env.RISA_TEST_CORES);
  return Number.isFinite(n) && n >= 1 ? n : null;
}

let keptCores: { cores: number | null } | undefined;

function machineCores(): number | null {
  if (process.platform !== "darwin") return null;
  if (!keptCores) {
    const r = spawnSync("/usr/sbin/sysctl", ["-n", "hw.physicalcpu"], { encoding: "utf8", timeout: 5_000 });
    const n = r.status === 0 ? Number(String(r.stdout).trim()) : Number.NaN;
    keptCores = { cores: Number.isInteger(n) && n >= 1 ? n : null };
  }
  return keptCores.cores;
}

/**
 * The cores a test run's pools are sized by (RISA-5031): the machine's threads, or its physical
 * cores (testCores) if fewer. An Intel Mac's 16 threads are 8 cores: one run sized for 16 took 7
 * workers, each case starting git, bash and node, and put the 1-minute load past 70.
 */
export function poolCores(env: NodeJS.ProcessEnv = process.env): number {
  return Math.floor(Math.min(availableParallelism(), testCores(env) ?? Infinity));
}

/** The seconds a hub connect waits unstretched: store/hub-db.ts CONNECT_SECONDS (a test holds them equal). */
export const CONNECT_BASE = 5;

/**
 * The seconds a test's hub connect waits (RISA_HUB_CONNECT_SECS, store/hub-db.ts), stretched as
 * the test limits are (RISA-4997): a loaded worker's connect to the test Postgres passed the
 * fixed 5 s while a bare connect took 0.2 s, under test limits already five times their base.
 */
export function connectSecs({ load = null, speed = null, cores = null }: Facts = {}): number {
  return Math.ceil(CONNECT_BASE * testScale(load, speed, cores));
}

export function testLimits({ load = null, speed = null, cores = null }: Facts = {}): Limits & {
  scale: number;
} {
  const scale = testScale(load, speed, cores);
  return {
    testTimeout: Math.round(BASE.testTimeout * scale),
    hookTimeout: Math.round(BASE.hookTimeout * scale),
    scale,
  };
}

/**
 * The limits one test file gets: the run's own (START, the config's, read once
 * before the run), raised to the limits at the load and speed as the file starts,
 * never lowered. Unless given, the load is read now, the speed as machineSpeed
 * keeps it and the cores as testCores reads them.
 */
export function fileLimits(
  start: Limits,
  { load = testLoad(), speed = testSpeed(), cores = testCores() }: Facts = {},
): Limits {
  const now = testLimits({ load, speed, cores });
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
 */
export function followLoad(start: Limits | undefined, set: (limits: Limits) => void, facts?: Facts): void {
  if (!start) return;
  const { speed = testSpeed(), cores = testCores() } = facts ?? {};
  (globalThis as Record<symbol, unknown>)[FILE_FACTS] = { speed, cores };
  set(fileLimits(start, { ...facts, speed, cores }));
}

/**
 * A test file's setup step: ENV's RISA_HUB_CONNECT_SECS is connectSecs at the load, speed and
 * cores as the file starts (read now unless given), for the file's own connects and every
 * command it starts with its environment.
 */
export function stretchConnect(env: NodeJS.ProcessEnv, facts: Facts = {}): void {
  const { load = testLoad(env), speed = testSpeed(env), cores = testCores(env) } = facts;
  env.RISA_HUB_CONNECT_SECS = String(connectSecs({ load, speed, cores }));
}

/**
 * The connect wait of a case starting now (RISA-5250), as caseLimit: SECS, the wait set so far, raised to
 * connectSecs at the load read now (from ENV, loadFrom's), never lowered.
 */
export function caseConnect(secs: number, env: NodeJS.ProcessEnv, facts: Omit<Facts, "load">): number {
  return Math.max(secs, connectSecs({ ...facts, load: testLoad(env) }));
}

/** Where followLoad leaves the speed and cores it read: the runner has its own copy of this module. */
const FILE_FACTS = Symbol.for("risa.testFileFacts");

/** The speed and cores the file's setup step read, else read now (a config with no such step). */
export function fileFacts(): Omit<Facts, "load"> {
  const read = (globalThis as Record<symbol, unknown>)[FILE_FACTS] as Omit<Facts, "load"> | undefined;
  return read ?? { speed: testSpeed(), cores: testCores() };
}

/**
 * The limit a file's default cases are collected with (test-runner.ts): just past the cap, so
 * Vitest's own timer never ends a case before caseLimit does, and no limit a case would set.
 */
export const FOLLOWS = BASE.testTimeout * STEEP.max + 1;

/** The part of ENV that says where the load is read, copied, so a case's stubbed env doesn't move it. */
export function loadFrom(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { RISA_TEST_LOAD: env.RISA_TEST_LOAD, RISA_LOAD_FILE: env.RISA_LOAD_FILE };
}

/**
 * The limit of a case starting now (RISA-4623): the file's own, raised to the limit at the load
 * read now (from ENV, loadFrom's), never lowered. The speed and cores are the file's: reading
 * them can start a process.
 */
export function caseLimit(file: number, env: NodeJS.ProcessEnv, facts: Omit<Facts, "load">): number {
  return Math.max(file, testLimits({ ...facts, load: testLoad(env) }).testTimeout);
}

// Taken at load, so a case's fake timers never hold its own limit.
const { setTimeout: startTimer, clearTimeout: stopTimer } = globalThis;
const clock = performance.now.bind(performance);

/**
 * RUN, held to LIMIT ms as Vitest holds a case: past it, its timeout error (the words
 * checks/timed-out.ts and tooling-run.ts read), also for a RUN that blocked the timer.
 */
export async function held(run: () => unknown, limit: number): Promise<void> {
  const end = clock() + limit;
  const late = () => {
    const error = new Error(
      `Test timed out in ${limit}ms.\nIf this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".`,
    );
    error.stack = String(error); // its frames would be this file's, not the case's
    return error;
  };
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      run(),
      new Promise((_, reject) => {
        timer = startTimer(() => reject(late()), limit);
      }),
    ]);
  } finally {
    stopTimer(timer);
  }
  if (clock() >= end) throw late();
}
