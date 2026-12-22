// This machine's load, and how much a limit grows with it. RISA_LOAD_FILE stands in for the
// reading (tests): the file's numbers are the 1, 5 and 15 minute loads (one number alone is the
// 5-minute load).
import { readFileSync } from "node:fs";
import { loadavg } from "node:os";

type Env = Record<string, string | undefined>;

/** The 5-minute load from a loadavg-style text ("1m 5m 15m", or one number), or null. */
export function parseLoad(text: unknown): number | null {
  const nums = String(text).replace(/[{},]/g, " ").trim().split(/\s+/).filter(Boolean).map(Number);
  if (!nums.length || nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return nums.length >= 2 ? nums[1] : nums[0];
}

/** A setting's number above 0, or null for one unset, unreadable or not above 0. */
export function positive(s: string | undefined): number | null {
  const n = Number(s);
  return n > 0 && Number.isFinite(n) ? n : null;
}

/** The load loadScale starts above, and the most it scales by. */
export const REF_LOAD = 15;
export const MAX_LOAD_SCALE = 3;

/**
 * How much a limit grows for the load: the load against a reference one, never below 1
 * and at most maxScale times; 1 for a load that is missing or not a positive number.
 * vitest.config.mjs scales its test and hook limits by it too (test-limits.mjs), and
 * jobs/record.ts the wait for a runner's start (startLimit).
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
      // fallback: unreadable, which never counts as busy
      return null;
    }
  }
  const l: number = loadavg()[1];
  return Number.isFinite(l) ? l : null;
}
