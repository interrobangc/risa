// The core's copy of the CI lists parser: the quarantine (the project's
// paths.quarantine), as filing and blame read it. The project keeps its own copy
// (lists.mjs, for its jobs and its Vitest setup); a small pure module is copied,
// not shared, so neither side imports the other. Its item ids are the project's
// backlog ids (backlog.idPrefix).
import { backlogIds } from "../loops/config/config.ts";

const COMMENT = /^\s*(#|$)/;

/**
 * @typedef {{ file: string, name: string, item: string }} QuarantineEntry
 * @param {string} text
 * @param {{ prefix: string, pattern: string, lookupPattern?: string, normalize?: (s: string) => string }} [ids]
 *   the project's backlog ids; a former id (backlog.formerIdPrefix) is read as its own
 * @returns {QuarantineEntry[]}
 */
export function parseQuarantine(text, ids = backlogIds()) {
  const item = new RegExp(`^${ids.lookupPattern ?? ids.pattern}$`);
  return text
    .split("\n")
    .filter((line) => !COMMENT.test(line))
    .map((line) => {
      const fields = line.split("\t");
      const [file, name, id] = fields;
      if (fields.length !== 3 || !file || !name || !item.test(id ?? ""))
        throw new Error(`quarantine: a line needs <file><TAB><test name><TAB><${ids.prefix}n>: ${line}`);
      return { file, name, item: ids.normalize?.(/** @type {string} */ (id)) ?? /** @type {string} */ (id) };
    });
}

/**
 * @param {QuarantineEntry[]} entries
 * @param {string} file repo-relative, or an absolute path ending in it
 * @param {string} name the test's full name
 */
export const isQuarantined = (entries, file, name) =>
  entries.some((e) => e.name === name && (file === e.file || file.endsWith(`/${e.file}`)));

/**
 * The list's entries read leniently, as tidy, filing's prune and land's drop read
 * them: every line but a comment or a blank one, split at its tabs, a missing field
 * empty (parseQuarantine is the strict reader, which throws on such a line).
 * @param {string} text
 * @returns {(QuarantineEntry & { line: string })[]}
 */
export function quarantineLines(text) {
  return text
    .split("\n")
    .filter((line) => !COMMENT.test(line))
    .map((line) => {
      const [file = "", name = "", item = ""] = line.split("\t");
      return { line, file, name, item };
    });
}

/**
 * TEXT without the entries DROP picks, by item or whole; comments, blank lines and every
 * other line stay where they were.
 * @param {string} text
 * @param {(item: string, entry: QuarantineEntry) => boolean} drop
 * @returns {{ text: string, removed: string[] }}
 */
export function dropQuarantine(text, drop) {
  /** @type {string[]} */ const removed = [];
  const kept = text.split("\n").filter((line) => {
    if (COMMENT.test(line)) return true;
    const [entry] = quarantineLines(line);
    const e = /** @type {NonNullable<typeof entry>} */ (entry);
    if (!drop(e.item, e)) return true;
    removed.push(line);
    return false;
  });
  return { text: kept.join("\n"), removed };
}

/**
 * A quarantined test's outcome over CI's runs of the quarantined files (RISA-3608), from
 * its status in each run (vitest's: passed, failed, skipped, …): `broken` when it failed
 * every run it ran in, `flaky` when it failed some, `passed` when it passed every one,
 * and `skipped` when no run ran it. Reported only: it never fails a run.
 * @param {string[]} statuses
 * @returns {"broken" | "flaky" | "passed" | "skipped"}
 */
export function quarantineOutcome(statuses) {
  const ran = statuses.filter((s) => s === "passed" || s === "failed");
  if (!ran.length) return "skipped";
  const failed = ran.filter((s) => s === "failed").length;
  return failed === ran.length ? "broken" : failed ? "flaky" : "passed";
}
