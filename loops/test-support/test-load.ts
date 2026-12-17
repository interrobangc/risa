// test-load.ts: the test limits' leaf (test-limits.mjs tells the scale and re-exports all of
// this). The tests' setup step (test-setup.mjs) imports it before each file is collected, so
// it imports nothing but node: modules: a loops/ module the setup step evaluated is one a test
// file's vi.mock no longer reaches (RISA-4294: test-limits.mjs's own imports reached the
// store's live backend, and four files' mocked hub calls counted nothing).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { loadavg } from "node:os";

export const BASE = Object.freeze({ testTimeout: 20_000, hookTimeout: 60_000 });
/** The test scale's steepness against the check budget's, and its cap. */
export const STEEP = Object.freeze({ slope: 2, max: 5 });
/** The load the scale starts above: the check budget's refLoad (check-budget.ts DEFAULTS, a test holds them equal). */
export const REF_LOAD = 15;

/** How long a process keeps one reading of the CPU's speed, in ms. */
export const SPEED_KEPT_MS = 30_000;

export type Facts = { load?: number | null; speed?: number | null };
export type Limits = { testTimeout: number; hookTimeout: number };

/**
 * The scale for the test limits and waits: 1 at a load of 15 or under or unread,
 * then 1 + 2 × (load/15 − 1); times 1 + 2 × (100/speed − 1) for a CPU held to SPEED
 * percent (1 at full speed or unread); at most 5.
 */
export function testScale(load: number | null | undefined, speed: number | null = null): number {
  const steep = (times: number) => 1 + STEEP.slope * (times - 1);
  const l = Number(load);
  const busy =
    load === null || load === undefined || !Number.isFinite(l) || l <= 0 ? 1 : Math.max(1, l / REF_LOAD);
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
    } catch {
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

export function testLimits({ load = null, speed = null }: Facts = {}): Limits & { scale: number } {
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
 */
export function fileLimits(start: Limits, { load = testLoad(), speed = testSpeed() }: Facts = {}): Limits {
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
 */
export function followLoad(start: Limits | undefined, set: (limits: Limits) => void, facts?: Facts): void {
  if (start) set(fileLimits(start, facts));
}
