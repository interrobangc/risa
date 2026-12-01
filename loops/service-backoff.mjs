// Crash-loop backoff for a service's wrapper (the services-2 PRD, _Backoff_): the
// host restarts a crashed service after its throttle (10 s) forever, so the wrapper
// (service-run.sh) keeps the start times of the last 10 minutes in the state file and,
// at LIMIT or more starts in WINDOW_MS, sleeps before running the command: FIRST_S,
// doubling with each further start, capped at CAP_S.
//
// - nextDelay(starts, now): the delay in seconds before this start (0 when none).
// - recordStart(state, now): the state with now appended to `starts`, pruned to KEEP_MS.
//
// CLI, as the wrapper runs it before its prechecks:
//
//   node service-backoff.mjs record <state file>
//
// reads the state file (missing or bad is {}), records this start, sets `backoffUntil`
// (epoch ms) when the delay is above 0 (else drops it), writes the file atomically, and
// prints two lines: the delay in seconds, then `starts` as JSON (the wrapper's later
// state writes keep it).
import { readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The window the starts are counted in, in ms. */
export const WINDOW_MS = 5 * 60 * 1000;
/** How long a start is kept in the state file, in ms. */
export const KEEP_MS = 10 * 60 * 1000;
/** The number of starts in WINDOW_MS at which the wrapper backs off. */
export const LIMIT = 5;
/** The first delay, in seconds. */
export const FIRST_S = 30;
/** The longest delay, in seconds. */
export const CAP_S = 600;

/**
 * The delay in seconds before a start, given STARTS (epoch ms, this one included) at NOW:
 * 0 under LIMIT starts in WINDOW_MS, otherwise min(FIRST_S × 2^(n − LIMIT), CAP_S).
 * @param {number[]} starts
 * @param {number} now
 */
export function nextDelay(starts, now) {
  const n = starts.filter((t) => now - t < WINDOW_MS && t <= now).length;
  if (n < LIMIT) return 0;
  return Math.min(FIRST_S * 2 ** (n - LIMIT), CAP_S);
}

/**
 * STATE with NOW appended to its `starts`, and the starts older than KEEP_MS dropped.
 * Starts that aren't numbers are dropped too. STATE is not changed.
 * @param {Record<string, unknown>} state
 * @param {number} now
 */
export function recordStart(state, now) {
  const prior = Array.isArray(state.starts) ? state.starts : [];
  const starts = prior.filter((t) => typeof t === "number" && Number.isFinite(t) && now - t < KEEP_MS);
  return { ...state, starts: [...starts, now] };
}

/** The state file's object, or {} when it is missing or unreadable. */
function readState(/** @type {string} */ file) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * The CLI's `record`: records a start in FILE and returns its delay and starts.
 * @param {string} file
 * @param {number} [now]
 */
export function record(file, now = Date.now()) {
  /** @type {Record<string, unknown>} */
  const state = recordStart(readState(file), now);
  const starts = /** @type {number[]} */ (state.starts);
  const delay = nextDelay(starts, now);
  if (delay > 0) state.backoffUntil = now + delay * 1000;
  else delete state.backoffUntil;
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state)}\n`);
  renameSync(tmp, file);
  return { delay, starts };
}

const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

if (isMain()) {
  const [cmd, file] = process.argv.slice(2);
  if (cmd !== "record" || !file) {
    process.stderr.write("usage: service-backoff.mjs record <state file>\n");
    process.exit(2);
  }
  const { delay, starts } = record(file);
  process.stdout.write(`${delay}\n${JSON.stringify(starts)}\n`);
}
