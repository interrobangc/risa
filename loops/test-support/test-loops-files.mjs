// The loops/ modules a test's temp repo needs, found, not listed (RISA-1472), as
// test-backlog-files.mjs finds backlog/'s. The dispatcher fixtures once copied loops/
// files by hand, each its own list, so a new import in dispatch.mjs (or anything it
// imports) broke them with ERR_MODULE_NOT_FOUND (fixes-bug-later slice 24: 10
// dispatch-restart tests; agent-roles-tender slice 1: 224 tests in 26 files).
//
// - loopsFiles(opts): the loops/ files (paths from loops/, sorted) reachable from opts.roots (paths
//   from the repo root) through relative imports, the same walk as backlogFiles
//   (reachable), plus opts.extra: the files no import reaches that a fixture names
//   itself (shell scripts, JSON, a module a command spawns). An extra naming prd.sh
//   brings the front door (cli.ts) it starts, the launch bin/risa runs (commands/launch.ts)
//   and what they import (RISA-1902, RISA-1939). A file
//   in a subfolder keeps its path (dispatch/base.ts); one under node_modules never counts.
//   A shell script in the set is followed too (RISA-2875): a module it runs or a script it
//   sources by a loops/ path (`node "$(dirname "$0")/sessions/slice-redo.ts"`,
//   `source "$loops_lib_dir/shared/lib.sh"`) joins, and that module's imports follow, so a new
//   module new.sh spawns no longer breaks the fixtures that copy new.sh (stack.test.mjs:
//   17 tests). A name in a comment, or one built from a variable alone, never counts.
//   opts.shell false skips this, for a fixture that keeps a script's modules out on
//   purpose (ls.test.mjs: the Node status parts print nothing when missing).
// - loopsCopyFilter(name): the one rule for a fixture that copies loops/ by listing it:
//   a non-test module (JavaScript or TypeScript) or a shell script, never a test or a
//   declaration file, so a .ts module prd.sh needs is never dropped.
// - copyLoopsFolders(dest, root): for the flat copies that list loops/ with loopsCopyFilter: the
//   code subfolders (dispatch/), each a folder with a module loopsCopyFilter takes that is
//   TypeScript, and shared/, copied beside them into DEST (the loops folder the site copies into).
// - copyLoops(repo, opts): copies them into REPO/loops/ (each folder made if missing). A fixture
//   that stubs a file (sessions/open-session.sh, prd.sh) writes its stub after.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { ROOT, reachable, underDir } from "./test-backlog-files.mjs";

/**
 * The dispatcher's entry points: dispatch.mjs, ask.mjs and dispatch/lander.ts (which it spawns) and
 * sessions/bye.ts (which its fixtures run).
 */
export const DISPATCH_ROOTS = [
  "loops/dispatch.mjs",
  "loops/ask.mjs",
  "loops/dispatch/lander.ts",
  "loops/sessions/bye.ts",
];

/**
 * session.sh's entry points: the modules it runs (their imports follow) as roots, and
 * its shell and settings files as extra, for a fixture that starts a session through it.
 */
export const SESSION_SH = {
  roots: [
    "sessions/sessions.mjs",
    "sessions/session-names.mjs",
    "sessions/captain.mjs",
    "host.mjs",
    "machine.mjs",
    "config.mjs",
    "skeptic-agents.ts",
  ].map((f) => `loops/${f}`),
  extra: ["shared/lib.sh", "sessions/session.sh", "inbox-settings.json", "context-settings.json"],
};

/**
 * The front door prd.sh starts on every command, and the launch bin/risa runs first (RISA-1939);
 * their imports (the lookup, the table, the help text) follow.
 */
const PRD_SH_ROOTS = ["loops/cli.ts", "loops/commands/launch.ts"];

/**
 * Whether a fixture copying loops/ by listing it keeps NAME: a non-test module
 * (JavaScript or TypeScript) or a shell script; never a test or a declaration file.
 * @param {string} name
 * @returns {boolean}
 */
export function loopsCopyFilter(name) {
  if (name.includes(".test.") || name.endsWith(".d.ts")) return false;
  return /\.(mjs|js|ts|sh)$/.test(name);
}

/**
 * The loops/ files (paths from loops/, sorted, a subfolder's kept) reachable from
 * opts.roots, with opts.extra (and, when it names prd.sh, the front door and its imports), and
 * what the shell scripts among them run or source (unless opts.shell is false).
 * @param {{ roots?: string[], extra?: string[], root?: string, shell?: boolean }} [opts]
 * @returns {string[]}
 */
export function loopsFiles({ roots = DISPATCH_ROOTS, extra = [], root = ROOT, shell: follow = true } = {}) {
  const shell = follow ? shellReach(extra, root) : [];
  const spawned = shell.filter((f) => !f.endsWith(".sh")).map((f) => `loops/${f}`);
  const all = [...roots, ...spawned, ...(extra.includes("prd.sh") ? PRD_SH_ROOTS : [])];
  const found = underDir(reachable(all, root), join(root, "loops"));
  return [...new Set([...found, ...extra, ...shell])].sort();
}

/** A loops/ path a shell line names after a `$var/`, `${var}/` or `$(dirname …)/` prefix. */
const SHELL_PATH = /\$(?:\{?\w+\}?|\(dirname "\$(?:0|\{BASH_SOURCE\[0\]\})"\))\/([\w./-]+\.(?:mjs|ts|sh))\b/g;

/**
 * The loops/ files (paths from loops/) the shell scripts among EXTRA run or source, and
 * theirs in turn: each path a non-comment line names after a variable prefix, taken from
 * loops/ or else the script's own folder, when the file is there.
 * @param {string[]} extra
 * @param {string} root
 * @returns {string[]}
 */
function shellReach(extra, root) {
  const loops = join(root, "loops");
  const seen = new Set();
  const todo = extra.filter((f) => f.endsWith(".sh"));
  while (todo.length) {
    const script = /** @type {string} */ (todo.pop());
    const file = join(loops, script);
    if (!existsSync(file)) continue;
    const code = readFileSync(file, "utf8")
      .split("\n")
      .filter((l) => !/^\s*#/.test(l))
      .join("\n");
    for (const [, name] of code.matchAll(SHELL_PATH)) {
      const hit = [name, join(dirname(script), name)].find(
        (f) => !f.startsWith("..") && existsSync(join(loops, f)),
      );
      if (!hit || seen.has(hit) || extra.includes(hit)) continue;
      seen.add(hit);
      if (hit.endsWith(".sh")) todo.push(hit);
    }
  }
  return [...seen];
}

/**
 * Copies loopsFiles(opts) into REPO/loops/.
 * @param {string} repo
 * @param {{ roots?: string[], extra?: string[], root?: string, shell?: boolean }} [opts]
 * @returns {string[]} the paths (from loops/) copied
 */
export function copyLoops(repo, opts = {}) {
  const from = join(opts.root ?? ROOT, "loops");
  mkdirSync(join(repo, "loops"), { recursive: true });
  const files = loopsFiles(opts);
  for (const f of files) {
    mkdirSync(dirname(join(repo, "loops", f)), { recursive: true });
    copyFileSync(join(from, f), join(repo, "loops", f));
  }
  return files;
}

/**
 * Copies the code subfolders of ROOT/loops (a folder, never node_modules, holding at least
 * one TypeScript file loopsCopyFilter takes, or shared/) into DEST/<folder>, each file loopsCopyFilter
 * takes. The flat copies call it beside what they copy; with no such folder it does nothing.
 * @param {string} dest the loops folder the site copies into
 * @param {string} [root]
 * @returns {string[]} the folder names copied
 */
export function copyLoopsFolders(dest, root = ROOT) {
  const from = join(root, "loops");
  const done = [];
  for (const e of readdirSync(from, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name === "node_modules") continue;
    const files = readdirSync(join(from, e.name), { withFileTypes: true })
      .filter((f) => f.isFile() && loopsCopyFilter(f.name))
      .map((f) => f.name);
    if (e.name !== "shared" && !files.some((f) => f.endsWith(".ts"))) continue;
    mkdirSync(join(dest, e.name), { recursive: true });
    for (const f of files) copyFileSync(join(from, e.name, f), join(dest, e.name, f));
    done.push(e.name);
  }
  return done;
}
