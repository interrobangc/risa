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
//   brings the front door (cli.ts) it starts and what that imports (RISA-1902). A file
//   in a subfolder keeps its path (dispatch/base.ts); one under node_modules never counts.
// - loopsCopyFilter(name): the one rule for a fixture that copies loops/ by listing it:
//   a non-test module (JavaScript or TypeScript) or a shell script, never a test or a
//   declaration file, so a .ts module prd.sh needs is never dropped.
// - copyLoopsFolders(dest, root): for the flat copies that list loops/ with loopsCopyFilter: the
//   code subfolders (dispatch/), each a folder with a module loopsCopyFilter takes that is
//   TypeScript, copied beside them into DEST (the loops folder the site copies into).
// - copyLoops(repo, opts): copies them into REPO/loops/ (each folder made if missing). A fixture
//   that stubs a file (open-session.sh, prd.sh) writes its stub after.
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { ROOT, reachable, underDir } from "./test-backlog-files.mjs";

/**
 * The dispatcher's entry points: dispatch.mjs, ask.mjs and dispatch/lander.ts (which it spawns) and
 * bye.mjs (which its fixtures run).
 */
export const DISPATCH_ROOTS = [
  "loops/dispatch.mjs",
  "loops/ask.mjs",
  "loops/dispatch/lander.ts",
  "loops/bye.mjs",
];

/**
 * session.sh's entry points: the modules it runs (their imports follow) as roots, and
 * its shell and settings files as extra, for a fixture that starts a session through it.
 */
export const SESSION_SH = {
  roots: ["sessions.mjs", "session-names.mjs", "captain.mjs", "host.mjs", "machine.mjs", "config.mjs"].map(
    (f) => `loops/${f}`,
  ),
  extra: ["lib.sh", "session.sh", "inbox-settings.json", "context-settings.json"],
};

/** The front door prd.sh starts on every command; its imports (the lookup, the table, the help text) follow. */
const PRD_SH_ROOTS = ["loops/cli.ts"];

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
 * opts.roots, with opts.extra (and, when it names prd.sh, the front door and its imports).
 * @param {{ roots?: string[], extra?: string[], root?: string }} [opts]
 * @returns {string[]}
 */
export function loopsFiles({ roots = DISPATCH_ROOTS, extra = [], root = ROOT } = {}) {
  const all = extra.includes("prd.sh") ? [...roots, ...PRD_SH_ROOTS] : roots;
  const found = underDir(reachable(all, root), join(root, "loops"));
  return [...new Set([...found, ...extra])].sort();
}

/**
 * Copies loopsFiles(opts) into REPO/loops/.
 * @param {string} repo
 * @param {{ roots?: string[], extra?: string[], root?: string }} [opts]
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
 * one TypeScript file loopsCopyFilter takes) into DEST/<folder>, each file loopsCopyFilter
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
    if (!files.some((f) => f.endsWith(".ts"))) continue;
    mkdirSync(join(dest, e.name), { recursive: true });
    for (const f of files) copyFileSync(join(from, e.name, f), join(dest, e.name, f));
    done.push(e.name);
  }
  return done;
}
