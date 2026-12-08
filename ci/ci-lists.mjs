// The core's copy of the CI lists parser: the quarantine (the project's
// paths.quarantine), as filing and blame read it. The project keeps its own copy
// (lists.mjs, for its jobs and its Vitest setup); a small pure module is copied,
// not shared, so neither side imports the other. Its item ids are the project's
// backlog ids (backlog.idPrefix). Its stale-entry check (staleQuarantine) is the one
// filing runs before it lists a test (RISA-2702).
import { backlogIds } from "../loops/config.mjs";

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
 * TEXT without the entries whose item DROP picks; comments, blank lines and every
 * other line stay where they were.
 * @param {string} text
 * @param {(item: string) => boolean} drop
 * @returns {{ text: string, removed: string[] }}
 */
export function dropQuarantine(text, drop) {
  /** @type {string[]} */ const removed = [];
  const kept = text.split("\n").filter((line) => {
    if (COMMENT.test(line)) return true;
    const [entry] = quarantineLines(line);
    if (!drop(/** @type {NonNullable<typeof entry>} */ (entry).item)) return true;
    removed.push(line);
    return false;
  });
  return { text: kept.join("\n"), removed };
}

// A test call's head (`describe`, `it`, `test`) and its modifiers, called ones too
// (`.skipIf(inCi)`, `.each(rows)`, `.concurrent`), before the paren its title opens.
const HEAD = String.raw`\b(?:describe|it|test)`;
const MODS = String.raw`(?:\.\w+(?:\([^()]*\))?)*`;

/**
 * The test titles a file declares (`describe`, `it`, `test`, with any modifiers), each
 * as a pattern (an `.each` table's title too, `as const` or not): a placeholder (`%s`,
 * `$name`) or a template's `${…}` matches any text. A plain text search, not a parse.
 * @param {string} source
 */
export function testTitles(source) {
  const call = new RegExp(
    String.raw`(?:${HEAD}${MODS}\(|\](?:\s+as\s+const)?\s*\)\()\s*(["'\x60])((?:\\.|(?!\1).)*?)\1`,
    "gs",
  );
  const escape = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [...source.matchAll(call)].map(([, , title = ""]) =>
    title
      .split(/(\$\{[^}]*\}|%[sdifjoO#%]|\$[\w.]+)/)
      .map((part, i) => (i % 2 ? ".+?" : escape(part.replace(/\\(.)/g, "$1"))))
      .join(""),
  );
}

/**
 * Whether a test's full name (its suites' titles and its own, space-joined) may be one
 * the file declares. It is, unless the file provably has no such test: no title in it
 * ends the name (as the test's own title would), and every title it declares is a
 * string the search reads. A title it can't read (a variable, `describe(flavor, …)`)
 * could be any text, so a file with one matches any name: only a provably stale entry
 * is refused.
 * @param {string} name
 * @param {string} source the test file's text
 */
export function namesTest(name, source) {
  // The modifiers taken whole (a lookahead's capture, not backtracked into), so
  // `.skipIf(inCi)(` is read to its title's paren, not taken as a title `inCi`.
  const unread = new RegExp(String.raw`${HEAD}(?=(${MODS}))\1\(\s*(?![\s"'\x60\[{)])`);
  if (unread.test(source)) return true;
  const titles = testTitles(source).filter(Boolean);
  if (!titles.length) return false;
  return new RegExp(`(?:^| )(?:${titles.join("|")})$`, "s").test(name);
}

/**
 * The stale-entry check: the entries that name no test, their file gone (READ gives
 * null) or declaring no such name. The project check runs it on the list, and CI's
 * filing on an entry before it commits one (RISA-2702).
 * @param {{ file: string, name: string }[]} entries
 * @param {(file: string) => string | null} read a test file's text, repo-relative
 */
export function staleQuarantine(entries, read) {
  return entries.filter((e) => {
    const source = read(e.file);
    return source === null || !namesTest(e.name, source);
  });
}
