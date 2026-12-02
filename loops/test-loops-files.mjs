// The loops/ modules a test's temp repo needs, found, not listed (RISA-1472), as
// test-backlog-files.mjs finds backlog/'s. The dispatcher fixtures once copied loops/
// files by hand, each its own list, so a new import in dispatch.mjs (or anything it
// imports) broke them with ERR_MODULE_NOT_FOUND (fixes-bug-later slice 24: 10
// dispatch-restart tests; agent-roles-tender slice 1: 224 tests in 26 files).
//
// - loopsFiles(opts): the loops/ files (names, sorted) reachable from opts.roots (paths
//   from the repo root) through relative imports, the same walk as backlogFiles
//   (reachable), plus opts.extra: the files no import reaches that a fixture names
//   itself (shell scripts, JSON, a module a command spawns).
// - copyLoops(repo, opts): copies them into REPO/loops/ (made if missing). A fixture
//   that stubs a file (open-session.sh, prd.sh) writes its stub after.
import { copyFileSync, mkdirSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { ROOT, reachable } from "./test-backlog-files.mjs";

/**
 * The dispatcher's entry points: dispatch.mjs, ask.mjs (which it spawns) and bye.mjs
 * (which its fixtures run).
 */
export const DISPATCH_ROOTS = ["loops/dispatch.mjs", "loops/ask.mjs", "loops/bye.mjs"];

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

/**
 * The loops/ files (names, sorted) reachable from opts.roots, with opts.extra.
 * @param {{ roots?: string[], extra?: string[], root?: string }} [opts]
 * @returns {string[]}
 */
export function loopsFiles({ roots = DISPATCH_ROOTS, extra = [], root = ROOT } = {}) {
  const loops = join(root, "loops") + sep;
  const found = [...reachable(roots, root)]
    .filter((f) => f.startsWith(loops) && !f.slice(loops.length).includes(sep))
    .map((f) => relative(loops, f));
  return [...new Set([...found, ...extra])].sort();
}

/**
 * Copies loopsFiles(opts) into REPO/loops/.
 * @param {string} repo
 * @param {{ roots?: string[], extra?: string[], root?: string }} [opts]
 * @returns {string[]} the names copied
 */
export function copyLoops(repo, opts = {}) {
  const from = join(opts.root ?? ROOT, "loops");
  mkdirSync(join(repo, "loops"), { recursive: true });
  const files = loopsFiles(opts);
  for (const f of files) copyFileSync(join(from, f), join(repo, "loops", f));
  return files;
}
