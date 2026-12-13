// prd-commands.mjs: the commands a diff of the help-text module (loops/commands/usage.ts,
// ddd-command-router-1-2) touches, for the slice check to narrow the tests that start
// a command to those naming them (RISA-1515, RISA-1570). check-tooling.mjs's tooling
// step (diffTests) and check-plan.mjs's --script-tests (check-hook.sh's `named`)
// read it the same way; check-plan.mjs's prdTests picks the tests. And the command
// modules the route table names whose options or usage lines a diff changed
// (optionChange, RISA-2393), for check-plan.mjs's helpTests.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";

/**
 * The route table, its lookup and the front door's parts (ddd-command-router-1): a
 * change to one selects every test starting a command by the front door.
 */
export const ROUTE_FILES = [
  "loops/commands/routes.ts",
  "loops/commands/route.ts",
  // what bin/risa runs (ddd-shell-tools-6b)
  "loops/commands/launch.ts",
  // the front door, the facts it reads and the map of converted commands (ddd-command-router-1-2)
  "loops/commands/cli.ts",
  "loops/commands/here.ts",
  "loops/commands/commands.ts",
  // the converted commands' module (ddd-command-router-1-3)
  "loops/commands/arms.ts",
  // the glue's shared base and the checkout commands' module (ddd-command-router-1-3-2)
  "loops/commands/arms-base.ts",
  "loops/commands/arms-checkout.ts",
  // the session-start commands' modules (ddd-command-router-1-3-3)
  "loops/sessions/start-arms.ts",
  "loops/sessions/hotfix-arm.ts",
];
/**
 * The help-text module (ddd-command-router-1-2): the usage text, word for word, as one
 * template literal. A change confined to that text narrows the tests starting a command
 * to those naming the commands whose lines changed (usageChange); any other change
 * selects them all.
 */
export const USAGE_TS = "loops/commands/usage.ts";
/** A test file. */
const TEST_FILE = /\.(test|spec)\.[^/]*$/;

/** @typedef {{ oldStart: number, oldCount: number, newStart: number, newCount: number }} Hunk */
/**
 * What a help-text diff touched: `help`, the commands whose help lines it changed.
 * @typedef {{ help: string[] | null }} PrdChange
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
 * The commands whose help lines a diff changed, when every changed line lies in
 * its usage text (a command's own line or its continuation lines below it), each as its
 * words (`db reader`); null when any change lies outside it or the usage can't be found.
 * @param {string} before the help-text module at the base
 * @param {string} after the help-text module at the head
 * @param {Hunk[]} hunks
 * @param {(lines: string[]) => { first: number, last: number } | null} [range] where the
 *   usage text lies (default: the help-text module's template literal)
 * @returns {string[] | null}
 */
export function helpCommands(before, after, hunks, range = moduleUsageRange) {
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
 * What a diff of the help-text module (USAGE_TS) touched: `help` the commands whose
 * lines changed. Null when any changed line lies
 * outside its usage text (its functions, its imports) or there's no hunk.
 * @param {string} before the module at the base
 * @param {string} after the module at the head
 * @param {Hunk[]} hunks
 * @returns {PrdChange | null}
 */
export function usageChange(before, after, hunks) {
  const help = helpCommands(before, after, hunks);
  return help ? { help } : null;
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
export const ROUTES_TS = "loops/commands/routes.ts";

/**
 * The command files the route table's text names (its front, node, script and ts
 * entries' third argument), each with the command words its entries name (their first),
 * less ROUTE_FILES, whose changes select every test starting a command already
 * (RISA-3697). One pass, which commandFiles reads too.
 * @param {string} text the route table's text
 * @returns {Map<string, string[]>}
 */
export function commandRoutes(text) {
  /** @type {Map<string, string[]>} */
  const routes = new Map();
  for (const m of text.matchAll(/^\s*(?:front|node|script|ts)\(\s*"([^"]+)",\s*"[^"]+",\s*"([^"]+)"/gm)) {
    const [, word = "", file = ""] = m;
    if (ROUTE_FILES.includes(file)) continue;
    const words = routes.get(file) ?? [];
    if (!words.includes(word)) words.push(word);
    routes.set(file, words);
  }
  return routes;
}

/**
 * The command files the route table's text names (commandRoutes' files), sorted.
 * @param {string} text the route table's text
 * @returns {string[]}
 */
export const commandFiles = (text) => [...commandRoutes(text).keys()].sort();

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
