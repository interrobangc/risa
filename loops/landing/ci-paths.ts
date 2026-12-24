// The files a review's carry reads apart from code (carry.ts): CI's lists and the files sync's drift test
// skips, both named by the config, the migrations folder, and the files of Risa's own that carry like docs.
import { execFileSync } from "node:child_process";
import { CI_LIST_KEYS, DRIFT_SKIP_KEYS, getValue, loadConfig } from "../config/config.ts";
import { TABLE_FILE } from "../testing/door.ts";
import { DEFAULT_MIGRATIONS } from "./land-migrations.ts";
import { PAIRS_FILE } from "./pairs-merge.ts";

/** The CI durations table (test-table.ts names it, RISA-2781): a refresh of it alone carries a review like docs (RISA-2392, RISA-2427). */
export const TEST_TIMES = TABLE_FILE;

/**
 * Risa's map of its contexts (context-map.mjs's MAP_PATH, the one the context check reads; not
 * imported: land's tests stub context-map.mjs as the check):
 * never a hot file (the user, p202: `pnpm check` catches a bad merge), so a commit or sync
 * merge changing it carries a review like docs, a conflict in it resolved included
 * (RISA-2711), in a project whose trunk has one (mapOn, RISA-2763).
 */
export const CONTEXT_MAP = "docs/context-map.json";

/**
 * Risa's allowed context pairs (context-report.ts's PAIRS_PATH, not imported, as CONTEXT_MAP isn't):
 * nearly every topic bumps a count there, which `pnpm contexts` judges (RISA-3672).
 */
export const CONTEXT_PAIRS = PAIRS_FILE;

/** The files beside docs that carry a review: the durations table and the context map. */
export const CARRIED_FILES = Object.freeze([TEST_TIMES, CONTEXT_MAP]);

const exact = (file: string): string => `^${file.replace(/[.]/g, "\\.")}$`;

/** A docs rule (a RegExp source) widened to CARRIED_FILES (without MAP, only TEST_TIMES), which aren't docs elsewhere. */
export const withTestTimes = (docs: string, map = true): string =>
  `(?:${docs})|${CARRIED_FILES.filter((f) => map || f !== CONTEXT_MAP)
    .map(exact)
    .join("|")}`;

/** Whether TRUNK in REPO has a context map: a project without one doesn't carry a change to it (RISA-2763). */
export function mapOn(repo: string, trunk: string): boolean {
  try {
    execFileSync("git", ["-C", repo, "cat-file", "-e", `${trunk}:${CONTEXT_MAP}`], { stdio: "ignore" });
    return true;
  } catch {
    // fallback: no such object, so the trunk has no context map
    return false;
  }
}

/**
 * CI's lists in CONFIG (the loaded one by default): the files a sync takes from the
 * trunk. A commit or merge taking only these (the trunk's copy), docs and the
 * durations table carries a review (RISA-2686). None when no config loads, saying
 * so on stderr (RISA-2717): no list then carries a go.
 */
export function ciListPaths(
  config?: Parameters<typeof getValue>[0],
  warn = (line: string) => process.stderr.write(`${line}\n`),
): string[] {
  let c = config;
  if (!c)
    try {
      c = loadConfig().config;
    } catch (e) {
      warn(
        `codex-review: no CI lists carry a review: the config didn't load (${e instanceof Error ? e.message : e})`,
      );
      return [];
    }
  return CI_LIST_KEYS.flatMap((key) => {
    const v = getValue(c, key).value;
    return typeof v === "string" && v ? [v] : [];
  });
}

/**
 * The files sync's drift test skips (CONFIG's DRIFT_SKIP_KEYS, the loaded config by
 * default: the backlog's files and CI's lists), the same keys landing-lib.sh's drift_skipped reads.
 * None when no config loads, saying so on stderr: no file is skipped then.
 */
export function driftSkipped(
  config?: Parameters<typeof getValue>[0],
  warn = (line: string) => process.stderr.write(`${line}\n`),
): string[] {
  let c = config;
  if (!c)
    try {
      c = loadConfig().config;
    } catch (e) {
      warn(
        `codex-review: no backlog files carry a review: the config didn't load (${e instanceof Error ? e.message : e})`,
      );
      return [];
    }
  return DRIFT_SKIP_KEYS.flatMap((key) => {
    const v = getValue(c, key).value;
    return typeof v === "string" && v ? [v] : [];
  });
}

/** The migrations folder in CONFIG (the loaded one by default), or "" when none loads: no renumbering then carries. */
export function migrationsFolder(
  config?: Parameters<typeof getValue>[0],
  warn = (line: string) => process.stderr.write(`${line}\n`),
): string {
  try {
    const c = config ?? loadConfig().config;
    return String(getValue(c, "paths.migrations").value || DEFAULT_MIGRATIONS).replace(/\/+$/, "");
  } catch (e) {
    warn(
      `codex-review: no renumbered migration carries a review: the config didn't load (${e instanceof Error ? e.message : e})`,
    );
    return "";
  }
}
