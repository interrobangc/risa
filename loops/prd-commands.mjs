// prd-commands.mjs: the commands a diff of loops/prd.sh touches, for the slice check
// to narrow prd.sh's tests to those naming them (RISA-1515, RISA-1570): its help
// lines (the usage text) and its dispatch's case arms, and of the help-text module
// (loops/usage.ts, ddd-command-router-1-2), whose text holds those lines once moved
// out of prd.sh's heredoc. check-tooling.mjs's tooling
// step (diffTests) and check-plan.mjs's --script-tests (check-hook.sh's `named`)
// read it the same way; check-plan.mjs's prdTests picks the tests. And the command
// modules the route table names whose options or usage lines a diff changed
// (optionChange, RISA-2393), for check-plan.mjs's helpTests.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";

/** The script whose help lines and case arms narrow its tests. */
export const PRD_SH = "loops/prd.sh";
/**
 * The route table and its lookup (ddd-command-router-1): a change to either counts as
 * prd.sh changed outside any arm, so every test running prd.sh is selected.
 */
export const ROUTE_FILES = [
  "loops/routes.ts",
  "loops/route.ts",
  // what bin/risa runs (ddd-shell-tools-6b)
  "loops/commands/launch.ts",
  // the front door, the facts it reads and the map of converted commands (ddd-command-router-1-2)
  "loops/cli.ts",
  "loops/here.ts",
  "loops/commands.ts",
  // the converted commands' module (ddd-command-router-1-3)
  "loops/arms.ts",
  // the glue's shared base and the checkout commands' module (ddd-command-router-1-3-2)
  "loops/arms-base.ts",
  "loops/arms-checkout.ts",
  // the session-start commands' modules (ddd-command-router-1-3-3)
  "loops/sessions/start-arms.ts",
  "loops/sessions/hotfix-arm.ts",
];
/**
 * The help-text module (ddd-command-router-1-2): prd.sh's usage text, word for word, as
 * one template literal. A change confined to that text narrows prd.sh's tests as a
 * change to the heredoc's lines does (usageChange); any other change selects them all.
 */
export const USAGE_TS = "loops/usage.ts";
/** A test file. */
const TEST_FILE = /\.(test|spec)\.[^/]*$/;

/** @typedef {{ oldStart: number, oldCount: number, newStart: number, newCount: number }} Hunk */
/**
 * What a prd.sh diff touched: `help`, the commands whose help lines it changed (null:
 * no help line changed), and `cases`, the commands whose dispatch case arms it changed.
 * @typedef {{ help: string[] | null, cases: string[] }} PrdChange
 */

/**
 * The hunks of a `git diff -U0` text: each one's old and new start line and count.
 * @param {string} text
 * @returns {Hunk[]}
 */
export function diffHunks(text) {
  return [...text.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].map((m) => ({
    oldStart: +(m[1] ?? 0),
    oldCount: m[2] === undefined ? 1 : +m[2],
    newStart: +(m[3] ?? 0),
    newCount: m[4] === undefined ? 1 : +m[4],
  }));
}

/**
 * The 1-based line range of prd.sh's usage text (inside `cat <<USAGE` … `USAGE`), or null.
 * @param {string[]} lines
 */
function usageRange(lines) {
  const open = lines.findIndex((l) => /cat <<-?["']?USAGE["']?\s*$/.test(l));
  if (open < 0) return null;
  const close = lines.findIndex((l, i) => i > open && l === "USAGE");
  return close < 0 ? null : { first: open + 2, last: close };
}

/** A line holding a backtick no backslash escapes. */
const BACKTICK = /(^|[^\\])(\\\\)*`/;

/**
 * The 1-based line range of the help-text module's usage text: the lines after the one
 * opening its template literal (whose text starts with the prd command's name and
 * ` <command>`, as the heredoc's does) up to the line closing it, or null.
 * @param {string[]} lines
 */
function moduleUsageRange(lines) {
  const open = lines.findIndex((l) => /`\$\{[^}]+\} <command>\s*$/.test(l));
  if (open < 0) return null;
  const close = lines.findIndex((l, i) => i > open && BACKTICK.test(l));
  return close < 0 ? null : { first: open + 2, last: close };
}

/** Whether a hunk side (START, COUNT) lies within R; an empty side does. */
const within = (
  /** @type {number} */ start,
  /** @type {number} */ count,
  /** @type {{ first: number, last: number } | null} */ r,
) => !count || (!!r && start >= r.first && start + count - 1 <= r.last);

/**
 * The commands whose help lines a prd.sh diff changed, when every changed line lies in
 * its usage text (a command's own line or its continuation lines below it), each as its
 * words (`db reader`); null when any change lies outside it or the usage can't be found.
 * @param {string} before prd.sh at the base
 * @param {string} after prd.sh at the head
 * @param {Hunk[]} hunks
 * @param {(lines: string[]) => { first: number, last: number } | null} [range] where the
 *   usage text lies (default: prd.sh's heredoc)
 * @returns {string[] | null}
 */
export function helpCommands(before, after, hunks, range = usageRange) {
  const old = before.split("\n");
  const now = after.split("\n");
  const was = range(old);
  const is = range(now);
  if (!was || !is || !hunks.length) return null;
  if (!hunks.every((h) => within(h.oldStart, h.oldCount, was) && within(h.newStart, h.newCount, is)))
    return null;
  /** The command a line of LINES (1-based AT) belongs to: its own or the nearest above it. */
  const commandAt = (
    /** @type {string[]} */ lines,
    /** @type {number} */ at,
    /** @type {number} */ first,
  ) => {
    for (let i = at; i >= first; i--) {
      const m = /^ {4}(\S.*)$/.exec(lines[i - 1] ?? "");
      if (!m) continue;
      const words = [];
      for (const w of (m[1] ?? "").split(/ {2,}/)[0]?.split(" ") ?? []) {
        if (!/^[a-z][a-z0-9-]*$/.test(w) || words.length === 3) break;
        words.push(w);
      }
      return words.join(" ");
    }
    return "";
  };
  const found = new Set();
  for (const h of hunks) {
    for (let i = 0; i < h.newCount; i++) found.add(commandAt(now, h.newStart + i, is.first));
    for (let i = 0; i < h.oldCount; i++) found.add(commandAt(old, h.oldStart + i, was.first));
  }
  found.delete("");
  return [...found].sort();
}

/**
 * The commands of the case arm holding line AT (1-based) of LINES: an arm of a `case …
 * in` at the script's top level (its labels two spaces in, `  status | ls)`), its label
 * line or a line below it before the next label or the `esac`. Null for a line outside
 * any such arm (a function, the `case` line, a line before the first label) or an arm
 * whose labels aren't commands (`*)`); a label's flags (`-h`) are dropped.
 * @param {string[]} lines
 * @param {number} at
 * @returns {string[] | null}
 */
function armAt(lines, at) {
  let open = -1;
  for (let i = at - 1; i >= 0; i--) {
    if (/^esac\b/.test(lines[i] ?? "") && i !== at - 1) return null;
    if (/^case\s.*\sin\s*$/.test(lines[i] ?? "")) {
      open = i;
      break;
    }
  }
  if (open < 0 || open === at - 1 || /^esac\b/.test(lines[at - 1] ?? "")) return null;
  for (let i = at - 1; i > open; i--) {
    const m = /^ {2}([^\s#)][^)]*)\)/.exec(lines[i] ?? "");
    if (!m) continue;
    const labels = (m[1] ?? "").split("|").map((l) => l.trim());
    if (labels.some((l) => !/^-*[a-z][a-z0-9-]*$/.test(l))) return null;
    const words = labels.filter((l) => !l.startsWith("-"));
    return words.length ? words : null;
  }
  return null;
}

/**
 * What a prd.sh diff touched (RISA-1570): the hunks within its usage text read as
 * helpCommands does, the others as the commands of the case arms their lines lie in (an
 * arm of the dispatch, `  lease) exec …`, or of the flag or notice checks before it).
 * Null when any changed line lies outside both (a shared function, the top of the
 * script, a `*)` arm) or there's no hunk: the change can't be narrowed.
 * @param {string} before prd.sh at the base
 * @param {string} after prd.sh at the head
 * @param {Hunk[]} hunks
 * @returns {PrdChange | null}
 */
export function prdChange(before, after, hunks) {
  if (!hunks.length) return null;
  const old = before.split("\n");
  const now = after.split("\n");
  const was = usageRange(old);
  const is = usageRange(now);
  const inUsage = (/** @type {Hunk} */ h) =>
    within(h.oldStart, h.oldCount, was) && within(h.newStart, h.newCount, is);
  const usage = hunks.filter(inUsage);
  const help = usage.length ? helpCommands(before, after, usage) : null;
  if (usage.length && !help) return null;
  /** @type {Set<string>} */
  const cases = new Set();
  for (const h of hunks.filter((x) => !inUsage(x))) {
    const sides = /** @type {const} */ ([
      [now, h.newStart, h.newCount],
      [old, h.oldStart, h.oldCount],
    ]);
    for (const [lines, start, count] of sides)
      for (let i = 0; i < count; i++) {
        const arm = armAt(lines, start + i);
        if (!arm) return null;
        for (const c of arm) cases.add(c);
      }
  }
  return { help, cases: [...cases].sort() };
}

/**
 * What a diff of the help-text module (USAGE_TS) touched, as prdChange reads the heredoc:
 * `help` the commands whose lines changed, no cases. Null when any changed line lies
 * outside its usage text (its functions, its imports) or there's no hunk.
 * @param {string} before the module at the base
 * @param {string} after the module at the head
 * @param {Hunk[]} hunks
 * @returns {PrdChange | null}
 */
export function usageChange(before, after, hunks) {
  const help = helpCommands(before, after, hunks, moduleUsageRange);
  return help ? { help, cases: [] } : null;
}

/**
 * FILE of ROOT at the merge base with BASE and at HEAD, and the hunks between; null when
 * git can't tell (FILE new or gone).
 * @param {string} root
 * @param {string} base
 * @param {string} file
 * @returns {{ before: string, after: string, hunks: Hunk[] } | null}
 */
function repoSides(root, base, file) {
  const git = (/** @type {string[]} */ ...args) =>
    spawnSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 64 << 20 });
  const since = git("merge-base", base, "HEAD").stdout.trim();
  if (!since) return null;
  const before = git("show", `${since}:${file}`);
  const after = git("show", `HEAD:${file}`);
  const hunks = git("diff", "-U0", "--no-renames", since, "HEAD", "--", file);
  if (before.status !== 0 || after.status !== 0 || hunks.status !== 0) return null;
  return { before: before.stdout, after: after.stdout, hunks: diffHunks(hunks.stdout) };
}

/**
 * READ on FILE of ROOT between the merge base with BASE and HEAD; null when git can't
 * tell (FILE new or gone) or the change can't be narrowed.
 * @param {string} root
 * @param {string} base
 * @param {string} file
 * @param {(before: string, after: string, hunks: Hunk[]) => PrdChange | null} read
 * @returns {PrdChange | null}
 */
function repoChange(root, base, file, read) {
  const sides = repoSides(root, base, file);
  return sides && read(sides.before, sides.after, sides.hunks);
}

/** The route table: the file each command runs (ddd-command-router-1). */
export const ROUTES_TS = "loops/routes.ts";

/**
 * The command files the route table's text names (its front, node, script and ts
 * entries' third argument), less prd.sh and ROUTE_FILES, whose changes select every
 * test running prd.sh already.
 * @param {string} text the route table's text
 * @returns {string[]}
 */
export function commandFiles(text) {
  const files = new Set();
  for (const m of text.matchAll(/^\s*(?:front|node|script|ts)\(\s*"[^"]+",\s*"[^"]+",\s*"([^"]+)"/gm))
    files.add(m[1]);
  files.delete(PRD_SH);
  for (const f of ROUTE_FILES) files.delete(f);
  return [...files].sort();
}

/** A line of option parsing or usage text: a `--flag`, the USAGE constant, a `usage:` line. */
const OPTION_LINE = /--[a-z][\w-]*|\bUSAGE\b|\busage:/;
/** A comment line (JS, TS or shell). */
const COMMENT_LINE = /^\s*(\/\/|\/?\*|#)/;

/**
 * Whether a diff of a command file changed its option parsing or usage text (RISA-2393):
 * a changed line, on either side, not a comment, naming a `--flag`, its USAGE constant or
 * a `usage:` line. Any other change to the module (its logic, its comments) doesn't.
 * @param {string} before the file at the base
 * @param {string} after the file at the head
 * @param {Hunk[]} hunks
 */
export function optionChange(before, after, hunks) {
  const old = before.split("\n");
  const now = after.split("\n");
  const lines = (/** @type {string[]} */ all, /** @type {number} */ start, /** @type {number} */ count) =>
    count ? all.slice(start - 1, start - 1 + count) : [];
  return hunks.some((h) =>
    [...lines(now, h.newStart, h.newCount), ...lines(old, h.oldStart, h.oldCount)].some(
      (l) => !COMMENT_LINE.test(l) && OPTION_LINE.test(l),
    ),
  );
}

/**
 * The CHANGED command files (commandFiles of ROOT's route table) whose options or usage
 * lines changed since the merge base with BASE (optionChange); one git can't read (new
 * or gone) counts as changed. None when the route table can't be read.
 * @param {string} root
 * @param {string} base
 * @param {string[]} changed
 * @returns {string[]}
 */
export function repoOptionChanges(root, base, changed) {
  let text;
  try {
    text = readFileSync(join(root, ROUTES_TS), "utf8");
  } catch {
    return [];
  }
  const commands = new Set(commandFiles(text));
  return changed.filter((f) => {
    if (!commands.has(f)) return false;
    const sides = repoSides(root, base, f);
    return !sides || optionChange(sides.before, sides.after, sides.hunks);
  });
}

/**
 * prdChange on ROOT's prd.sh between the merge base with BASE and HEAD; null when git
 * can't tell or the change can't be narrowed.
 * @param {string} root
 * @param {string} base
 * @returns {PrdChange | null}
 */
export const repoPrdChange = (root, base) => repoChange(root, base, PRD_SH, prdChange);

/**
 * usageChange on ROOT's help-text module between the merge base with BASE and HEAD;
 * null when git can't tell or the change can't be narrowed.
 * @param {string} root
 * @param {string} base
 * @returns {PrdChange | null}
 */
export const repoUsageChange = (root, base) => repoChange(root, base, USAGE_TS, usageChange);

/** @param {string} s */
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether TEST names COMMAND (`db reader`): its file is named for it (the command's words
 * joined, alone or before a `-`: `db-reader-status.test.mjs`), or its text holds the command's
 * words in a row, in one string or as an argument list's (`"db", "reader"`); a one-word command, as a string of its own.
 * @param {{ file: string, text: string }} test
 * @param {string} command
 */
export function namesCommand(test, command) {
  const words = command.split(" ");
  const stem = basename(test.file).replace(TEST_FILE, "");
  const joined = words.join("-");
  if (stem === joined || stem.startsWith(`${joined}-`)) return true;
  if (words.length === 1) return new RegExp(`["'\`]${escapeRe(command)}["'\`]`).test(test.text);
  const gap = `(?:\\s+|["'\`]\\s*,\\s*["'\`])`;
  return new RegExp(`(?<![\\w-])${words.map(escapeRe).join(gap)}(?![\\w-])`).test(test.text);
}
