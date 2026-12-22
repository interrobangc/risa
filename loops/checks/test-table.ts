// The durations table (ci/test-times.json) as a check reads it: its path, its files' seconds, what a
// list of test files takes by it, and whether a check is small enough to pass a busy load gate.
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The durations table, relative to the checkout: its one name (RISA-2781). ci/test-times.mjs and
 * landing/codex-review.ts import it from here: this module, which a check's gate loads and
 * fixtures copy with loops/ alone, stays light, reaching no CI tooling.
 */
export const TABLE_FILE = "ci/test-times.json";

/** A check whose test files' seconds (ci/test-times.json) sum to at most this passes at once. */
export const SMALL_CHECK_SECS = 60;

/**
 * The seconds PATHS (test files, relative to the checkout) take by TABLE (ci/test-times.json's
 * files), summed; null when one is missing from it, and null for no paths: a check with no
 * test files still runs its static steps (eslint, the type check), which the table doesn't
 * time, so it is unknown, never small (RISA-2762).
 */
export function estimateSeconds(
  paths: string[],
  table: Record<string, unknown> | null | undefined,
): number | null {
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
 */
export function readTableFiles(dir: string): Record<string, unknown> {
  const files = JSON.parse(readFileSync(join(dir, TABLE_FILE), "utf8")).files;
  if (!files || typeof files !== "object") throw new Error(`${TABLE_FILE} has no files map`);
  return files;
}

/**
 * Whether a check is small, so a busy machine never holds it (RISA-2714): a one-file check runs in
 * seconds, so waiting minutes for a load built for long runs costs more than it spares. By its
 * ESTIMATE (estimateSeconds), at most SMALLSECS; with none, by the seconds it is EXPECTED to take,
 * under SHORTSECS, a short take's bound (RISA-3322: a project with no table). Neither known: not small.
 */
export function smallCheck({
  estimate,
  expected,
  smallSecs = SMALL_CHECK_SECS,
  shortSecs = 0,
}: {
  estimate: number | null;
  expected: number | null;
  smallSecs?: number;
  shortSecs?: number;
}): boolean {
  return estimate !== null ? estimate <= smallSecs : expected !== null && expected < shortSecs;
}
