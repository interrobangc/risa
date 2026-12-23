// The watch's settings, clocks and words (RISA-5043). Pure.
//
// Settings (minutes unless said): RISA_WATCH_QUIET_MIN (20), RISA_WATCH_RESTART_MIN (10),
// RISA_WATCH_NO_PROGRESS_MIN (45), RISA_WATCH_BUSY_STALE_MIN (90, no progress under a running child: a
// hung run), RISA_WATCH_LEFT_MIN (60, a `left` mark's recheck without --until), RISA_WATCH_UNREAD_MIN
// (10, a handed-off headless slice's unread message's age to nudge it), RISA_WATCH_SLEEP_GAP (seconds,
// 600), RISA_WATCH_POLL (seconds, 60).
import { span } from "../shared/span.ts";

/** What an orchestrator marks that it did about a slice. */
export const MARKS = ["nudged", "replied", "restarted", "left", "asked"];

export const MIN = 60_000;
/** A time in ms, or null for none or one that can't be read. */
export const ms = (t: string | null | undefined) => {
  const n = Date.parse(t ?? "");
  return Number.isNaN(n) ? null : n;
};
export const iso = (n: number) => new Date(n).toISOString();
export const ago = (n: number) => span(Math.max(0, n));

/** The settings from ENV, defaults filled in. */
export function settingsFrom(env: NodeJS.ProcessEnv = {}) {
  const num = (k: string, d: number) => {
    const v = Number(env[k]);
    return env[k] && Number.isFinite(v) && v > 0 ? v : d;
  };
  return {
    quietMin: num("RISA_WATCH_QUIET_MIN", 20),
    restartMin: num("RISA_WATCH_RESTART_MIN", 10),
    noProgressMin: num("RISA_WATCH_NO_PROGRESS_MIN", 45),
    busyStaleMin: num("RISA_WATCH_BUSY_STALE_MIN", 90),
    leftMin: num("RISA_WATCH_LEFT_MIN", 60),
    unreadMin: num("RISA_WATCH_UNREAD_MIN", 10),
    sleepGapSec: num("RISA_WATCH_SLEEP_GAP", 600),
    pollSec: num("RISA_WATCH_POLL", 60),
  };
}

/**
 * This reading's clock reset. Pure. A gap over the sleep gap since the last reading
 * resets the clocks to now; else the last reset stands. A wake (kern.waketime)
 * later than both is the reset.
 */
export function readingClock(
  state: { lastReadingAt?: string | null; clockFrom?: string | null } | null,
  now: number,
  sleepGapSec: number,
  wokeAt: number | null = null,
): { clockFrom: number | null; gapSeconds: number | null } {
  const last = ms(state?.lastReadingAt);
  const gap = last === null ? null : Math.round((now - last) / 1000);
  let from = gap !== null && gap > sleepGapSec ? now : ms(state?.clockFrom);
  if (wokeAt !== null && wokeAt <= now && (from === null || wokeAt > from)) from = wokeAt;
  return { clockFrom: from, gapSeconds: gap !== null && gap > sleepGapSec ? gap : null };
}

/** A `left` mark's recheck time from --until (an ISO time, or +<n>m / +<n>h), or null. Pure. */
export function parseUntil(until: string | undefined, now: number) {
  if (!until) return null;
  const rel = /^\+(\d+)([mh])$/.exec(until);
  if (rel) return iso(now + Number(rel[1]) * (rel[2] === "h" ? 60 : 1) * MIN);
  const abs = ms(until);
  return abs === null ? null : iso(abs);
}
