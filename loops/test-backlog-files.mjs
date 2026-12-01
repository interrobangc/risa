// The backlog/ modules a test's temp repo needs, found, not listed (RISA-1304). Fixtures
// once copied backlog/ files by hand, each its own list, so a new import inside
// backlog/ broke every fixture that missed it (fixes-perf wave 9: a static import of
// lock.mjs failed about 40 test files).
//
// - backlogFiles(opts): the backlog/ files reachable from opts.roots (paths from the
//   repo root; default the two entry points, backlog/backlog.mjs and the plan sync
//   prd.sh runs) through relative imports: static, side-effect and dynamic ones with a
//   string literal, followed through loops/ too, since a loops/ module the backlog
//   imports may import another backlog/ module. A file named in a comment's
//   `import("./x.mjs")` type counts too: one more file copied, never one missed.
// - copyBacklog(repo, opts): copies them into REPO/backlog/ (made if missing).
//   opts.cli false leaves REPO's backlog/backlog.mjs alone: a fixture that stubs the
//   command writes its own before or after.
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

/** This checkout's root. */
export const ROOT = resolve(import.meta.dirname, "..");
/** The entry points: the backlog command and the plan sync prd.sh runs. */
export const ENTRY_POINTS = ["backlog/backlog.mjs", "backlog/plan-sync.mjs"];

const SPECIFIER = /\b(?:from|import)\s*\(?\s*(["'])(\.{1,2}\/[^"'\s]+\.mjs)\1/g;

/** The relative .mjs specifiers FILE's source names. @param {string} file */
export const relativeImports = (file) => [...readFileSync(file, "utf8").matchAll(SPECIFIER)].map((m) => m[2]);

/**
 * Every file under ROOT (absolute paths) reachable from ROOTS (paths from ROOT) through
 * relative imports; test-loops-files.mjs walks the same graph for loops/.
 * @param {string[]} roots
 * @param {string} [root]
 * @returns {Set<string>}
 */
export function reachable(roots, root = ROOT) {
  const seen = new Set();
  const todo = roots.map((r) => resolve(root, r));
  while (todo.length) {
    const file = /** @type {string} */ (todo.pop());
    if (seen.has(file) || !existsSync(file)) continue;
    seen.add(file);
    for (const spec of relativeImports(file)) {
      const next = resolve(dirname(file), spec);
      if (next.startsWith(root + sep)) todo.push(next);
    }
  }
  return seen;
}

/**
 * The backlog/ files (names, sorted) reachable from opts.roots, paths from opts.root (this checkout).
 * @param {{ roots?: string[], root?: string }} [opts]
 * @returns {string[]}
 */
export function backlogFiles({ roots = ENTRY_POINTS, root = ROOT } = {}) {
  const backlog = join(root, "backlog") + sep;
  return [...reachable(roots, root)]
    .filter((f) => f.startsWith(backlog) && !f.slice(backlog.length).includes(sep))
    .map((f) => relative(backlog, f))
    .sort();
}

/**
 * Copies backlogFiles(opts) into REPO/backlog/; with opts.cli false, all but backlog.mjs.
 * @param {string} repo
 * @param {{ roots?: string[], root?: string, cli?: boolean }} [opts]
 * @returns {string[]} the names copied
 */
export function copyBacklog(repo, { cli = true, ...opts } = {}) {
  const from = join(opts.root ?? ROOT, "backlog");
  mkdirSync(join(repo, "backlog"), { recursive: true });
  const files = backlogFiles(opts).filter((f) => cli || f !== "backlog.mjs");
  for (const f of files) copyFileSync(join(from, f), join(repo, "backlog", f));
  return files;
}
