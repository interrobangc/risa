// When the dispatcher does what it does now and then (cut from base.ts): the periods and limits, whether one is
// due, and the time it reckons by. Pure but for the clock.
import { readFileSync } from "node:fs";

/** How often an idle tick runs `tidy --yes`. */
export const TIDY_EVERY_MS = 3600_000;
/** A tidy started longer ago than this is taken for ended, whatever process has its pid now. */
export const TIDY_LIMIT_MS = 6 * TIDY_EVERY_MS;
/** How often the pickup (`dev-sync`) runs by default, in seconds (RISA_PICKUP_EVERY). */
export const PICKUP_EVERY_S = 300;
/** The longest a pickup may take before the tick gives up on it (a hung fetch). */
export const PICKUP_TIMEOUT_MS = 120_000;
/** The worktree command's own limit: it installs, and may start and migrate a stack. */
export const SETUP_TIMEOUT_MS = 30 * 60_000;
/** A reopened session live this long has recovered: its reopen count is dropped. */
export const REOPEN_RESET_MS = 30 * 60_000;

/** The unblock pass's period (RISA-1268): landings and drops are minutes apart. */
export const UNBLOCK_EVERY_MS = 10 * 60_000;

/** Whether this tick runs the unblock pass: none yet, or the last UNBLOCK_EVERY_MS ago or more. */
export const unblockDue = (state: { lastUnblock?: number }, now: number) =>
  typeof state.lastUnblock !== "number" || now - state.lastUnblock >= UNBLOCK_EVERY_MS;

/** The pickup's period in ms from RISA_PICKUP_EVERY (seconds), or null when it is off. */
export function pickupEvery(value: string | undefined) {
  if (value === "off") return null;
  const n = Number(value);
  return (value && Number.isFinite(n) && n > 0 ? n : PICKUP_EVERY_S) * 1000;
}

/** Whether this tick runs the pickup: not paused, not off, a period since the last (or none yet). */
export function pickupDue(
  state: { lastPickup?: number },
  now: number,
  { paused, everyMs }: { paused: boolean; everyMs: number | null },
) {
  if (paused || everyMs === null) return false;
  return typeof state.lastPickup !== "number" || now - state.lastPickup >= everyMs;
}

/** Whether this tick runs tidy: nothing else happened, not paused, one hour since the last. */
export function tidyDue(
  state: { lastTidy?: number },
  now: number,
  tick: { action: string; paused: boolean },
) {
  if (tick.action !== "none" || tick.paused) return false;
  return typeof state.lastTidy === "number" && now - state.lastTidy >= TIDY_EVERY_MS;
}

/** The time now, ms: RISA_CLOCK_FILE's epoch seconds when set, else the real clock. */
export const nowOf = (env = process.env) => {
  if (env.RISA_CLOCK_FILE) {
    const s = Number(readFileSync(env.RISA_CLOCK_FILE, "utf8").trim());
    if (Number.isFinite(s)) return s * 1000;
  }
  return Date.now();
};
