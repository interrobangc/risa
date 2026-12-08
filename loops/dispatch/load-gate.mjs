// The load gate: is the machine too busy to start more work? Busy is the
// 5-minute load above RISA_LOAD_BUSY (default twice the core count, or
// LIGHT_BUSY with RISA_LOAD_LANE=light: quick and slice checks, slice starts);
// RISA_LOAD_GATE=off is never busy, and a load that can't be read isn't
// busy either. A check (check-run.sh, inside its lease) and a slice worktree's
// creation (new.sh) wait while it's busy, for at most RISA_LOAD_WAIT
// seconds (load_gate_wait in lib.sh); `start` only warns; the
// dispatcher starts nothing new; `status` prints it.
//
// A small check never waits (RISA-2714): with RISA_LOAD_CHECK_LIST naming the
// check's test files (check-run.sh passes check-hook.sh's list), their seconds
// in the checkout's ci/test-times.json (TABLE_FILE) summed at most RISA_LOAD_SMALL_SECS
// (SMALL_CHECK_SECS) leave the gate open whatever the load: a one-file check
// runs in seconds, so waiting minutes for a load built for long runs costs more
// than it spares. A file the table lacks, no table, or an empty list (a check
// with no test files still runs eslint and the type check, RISA-2762) gives no
// estimate: the gate as before.
//
//   node load-gate.mjs          one line for scripts: "<busy|ok|off|unread> <load or -> <threshold> <cores>"
//   node load-gate.mjs --say    one line for people (status)
//   node load-gate.mjs --json   the whole result
//
// RISA_LOAD_FILE stands in for the reading (tests): the file's numbers are
// the 1, 5 and 15 minute loads (one number alone is the 5-minute load).
import { readFileSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";
import { join } from "node:path";
import { isMain } from "../is-main.mjs";

/** @typedef {{ busy: boolean, off: boolean, load: number | null, threshold: number, cores: number,
 *   setting: boolean, estimate: number | null, small: boolean }} Gate */

/**
 * The durations table, relative to the checkout: its one name (RISA-2781). ci/test-times.mjs and
 * codex-review.mjs import it from here: this module, started from shell (lib.sh) and copied
 * into fixtures with loops/ alone, stays a light .mjs reaching no .ts file and no CI tooling.
 */
export const TABLE_FILE = "ci/test-times.json";

/** The load quick and slice checks and slice starts wait above: they are short. */
export const LIGHT_BUSY = 30;

/** A check whose test files' seconds (ci/test-times.json) sum to at most this passes at once. */
export const SMALL_CHECK_SECS = 60;

const positive = (s) =>
  s !== undefined && s !== "" && Number.isFinite(Number(s)) && Number(s) > 0 ? Number(s) : null;

/**
 * @param {{ load: number | null, cores: number, env?: Record<string, string | undefined>,
 *   estimate?: number | null }} facts
 *   load: the 5-minute load (null when unreadable); env: the settings; estimate: the check's
 *   test seconds (estimateSeconds), null when unknown or not a check
 * @returns {Gate}
 */
export function loadGate({ load, cores, env = {}, estimate = null }) {
  const off = env.RISA_LOAD_GATE === "off";
  const set = positive(env.RISA_LOAD_BUSY);
  const threshold = set ?? (env.RISA_LOAD_LANE === "light" ? LIGHT_BUSY : 2 * cores);
  const readable = typeof load === "number" && Number.isFinite(load);
  const known = typeof estimate === "number" && Number.isFinite(estimate) && estimate >= 0;
  const small = known && estimate <= (positive(env.RISA_LOAD_SMALL_SECS) ?? SMALL_CHECK_SECS);
  return {
    busy: !off && readable && load > threshold && !small,
    off,
    load: readable ? load : null,
    threshold,
    cores,
    setting: set !== null,
    estimate: known ? estimate : null,
    small,
  };
}

/**
 * The seconds PATHS (test files, relative to the checkout) take by TABLE (ci/test-times.json's
 * files), summed; null when one is missing from it, and null for no paths: a check with no
 * test files still runs its static steps (eslint, the type check), which the table doesn't
 * time, so it is unknown, never small (RISA-2762).
 * @param {string[]} paths @param {Record<string, unknown> | null | undefined} table
 * @returns {number | null}
 */
export function estimateSeconds(paths, table) {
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
 * @param {string} dir @returns {Record<string, unknown>}
 */
export function readTableFiles(dir) {
  const files = JSON.parse(readFileSync(join(dir, TABLE_FILE), "utf8")).files;
  if (!files || typeof files !== "object") throw new Error(`${TABLE_FILE} has no files map`);
  return files;
}

/** The check's estimate: RISA_LOAD_CHECK_LIST's files against DIR's ci/test-times.json, or null. */
function checkEstimate(env, dir) {
  if (!env.RISA_LOAD_CHECK_LIST) return null;
  try {
    const paths = readFileSync(env.RISA_LOAD_CHECK_LIST, "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    return estimateSeconds(paths, readTableFiles(dir));
  } catch {
    return null;
  }
}

/** The 5-minute load from a loadavg-style text ("1m 5m 15m", or one number), or null. */
export function parseLoad(text) {
  const nums = String(text).replace(/[{},]/g, " ").trim().split(/\s+/).filter(Boolean).map(Number);
  if (!nums.length || nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return nums.length >= 2 ? nums[1] : nums[0];
}

/** The gate on this machine: the load from RISA_LOAD_FILE, else the OS; DIR: the checkout a check runs in. */
export function readLoadGate(env = process.env, dir = process.cwd()) {
  let load;
  if (env.RISA_LOAD_FILE) {
    try {
      load = parseLoad(readFileSync(env.RISA_LOAD_FILE, "utf8"));
    } catch {
      load = null;
    }
  } else {
    const l = loadavg()[1];
    load = Number.isFinite(l) ? l : null;
  }
  return loadGate({ load, cores: availableParallelism(), env, estimate: checkEstimate(env, dir) });
}

const fmt = (n) => (n === null ? "-" : String(Math.round(n * 100) / 100));

/** @param {Gate} g */
export function stateOf(g) {
  return g.off ? "off" : g.load === null ? "unread" : g.busy ? "busy" : "ok";
}

/** @param {Gate} g @param {Record<string, string | undefined>} [env] */
export function sayGate(g, env = {}) {
  const against = g.setting
    ? `${fmt(g.threshold)} (RISA_LOAD_BUSY)`
    : `${fmt(g.threshold)} (twice ${g.cores} cores)`;
  if (g.off) return "load gate: off (RISA_LOAD_GATE=off)";
  if (g.load === null) return `load gate: can't read the load; not busy (threshold ${against})`;
  const wait = positive(env.RISA_LOAD_WAIT) ?? 600;
  const waiting = g.setting
    ? "checks and slice starts wait"
    : `full checks wait (quick checks and slices above ${LIGHT_BUSY})`;
  if (g.small && g.load !== null && g.load > g.threshold)
    return `load gate: 5-minute load ${fmt(g.load)} over ${against}, but the check's tests take about ${fmt(g.estimate)}s: no wait`;
  return g.busy
    ? `load gate: 5-minute load ${fmt(g.load)} over ${against}: BUSY, ${waiting} up to ${wait}s`
    : `load gate: 5-minute load ${fmt(g.load)} against ${against}: not busy`;
}

if (isMain(import.meta.url)) {
  const arg = process.argv[2];
  const g = readLoadGate();
  if (arg === "--json") console.log(JSON.stringify({ state: stateOf(g), ...g }));
  else if (arg === "--say") console.log(sayGate(g, process.env));
  else if (arg === undefined) console.log(`${stateOf(g)} ${fmt(g.load)} ${fmt(g.threshold)} ${g.cores}`);
  else {
    console.error(`load-gate.mjs: unknown argument ${arg} (--say, --json)`);
    process.exit(2);
  }
}
