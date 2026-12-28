// The backlog/ modules a test's temp repo needs, found, not listed (RISA-1304). Fixtures
// once copied backlog/ files by hand, each its own list, so a new import inside
// backlog/ broke every fixture that missed it (fixes-perf wave 9: a static import of
// lock.ts failed about 40 test files).
//
// - backlogFiles(opts): the backlog/ files reachable from opts.roots (paths from the
//   repo root; default the entry points, the backlog command, the plan sync
//   prd.sh runs, the dispatcher tick's read and a slice start's) through relative imports (of a .mjs or a .ts file, `import type`
//   too): static, side-effect and dynamic ones with a string literal, followed through loops/ too, since a loops/ module the backlog
//   imports may import another backlog/ module. A file named in a comment's
//   `import("./x.mjs")` type counts too: one more file copied, never one missed.
// - copyBacklog(repo, opts): copies them into REPO/backlog/ (made if missing), and the
//   loops/ modules the same walk passes through into REPO/loops/ (RISA-1491: a backlog/
//   module importing loops/store/hub.ts failed about 11 fixtures), a subfolder's file into
//   the same subfolder (loops/dispatch/state.ts), each only where REPO has no file of
//   that path, so a loops/ stub a fixture wrote first stays.
//   opts.cli false copies no loops/commands/backlog-front.ts, the command: a fixture that
//   stubs it writes its own before or after.
// - sayModules(repo): marks REPO's code folders as ES modules; each copier here and in
//   test-loops-files.mjs calls it.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

/** This checkout's root. */
export const ROOT = resolve(import.meta.dirname, "../..");

/**
 * Says of each of REPO's code FOLDERS that is there what Risa's own package.json says of them: its files are ES
 * modules. With no word on it Node parses each module twice to tell what it is, close to half of a short
 * command's start (RISA-5657). A folder with a package.json keeps its own.
 * @param {string} repo
 * @param {string[]} [folders]
 */
export function sayModules(repo, folders = ["loops", "backlog", "ci"]) {
  for (const d of folders) {
    const file = join(repo, d, "package.json");
    if (existsSync(join(repo, d)) && !existsSync(file)) writeFileSync(file, '{ "type": "module" }\n');
  }
}

/** What `risa backlog` runs. */
const COMMAND = "loops/commands/backlog-front.ts";
/** The entry points: the backlog command, the plan sync prd.sh runs, the tick's read and a slice start's. */
export const ENTRY_POINTS = [
  COMMAND,
  "backlog/backlog.mjs",
  "loops/planning/plan-sync.ts",
  "backlog/tick-read.ts",
  "loops/commands/start-read.ts",
];

const SPECIFIER = /\b(?:from|import)\s*\(?\s*(["'])(\.{1,2}\/[^"'\s]+\.(?:mjs|ts))\1/g;

/** The relative .mjs and .ts specifiers FILE's source names. @param {string} file */
export const relativeImports = (file) => [...readFileSync(file, "utf8").matchAll(SPECIFIER)].map((m) => m[2]);

/** The module that reads each area's names.json by listing the folders, so no import names one. */
const NAMES = "loops/config/names.ts";
const namesFiles = (/** @type {string} */ root) =>
  readdirSync(join(root, "loops")).map((d) => join(root, "loops", d, "names.json"));

/** The module that loads each agent program's file from the folder beside it, naming none. */
const REGISTRY = join("loops", "providers", "registry.ts");

/** The modules in the folder REGISTRY loads from, when FILE is it. @param {string} file */
const loadedByFolder = (file) => {
  if (!file.endsWith(sep + REGISTRY)) return [];
  const dir = join(dirname(file), "adapters");
  return readdirSync(dir)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => join(dir, f));
};

/**
 * Every file under ROOT (absolute paths) reachable from ROOTS (paths from ROOT) through
 * relative imports, and the programs' files the providers' registry loads by folder; test-loops-files.mjs walks
 * the same graph for loops/. IMPORTS gives a
 * file's specifiers to follow.
 * @param {string[]} roots
 * @param {string} [root]
 * @param {(file: string) => string[]} [imports]
 * @returns {Set<string>}
 */
export function reachable(roots, root = ROOT, imports = relativeImports) {
  const seen = new Set();
  const todo = roots.map((r) => resolve(root, r));
  while (todo.length) {
    const file = /** @type {string} */ (todo.pop());
    if (seen.has(file) || !existsSync(file)) continue;
    seen.add(file);
    if (file === resolve(root, NAMES)) todo.push(...namesFiles(root));
    todo.push(...loadedByFolder(file));
    for (const spec of imports(file)) {
      const next = resolve(dirname(file), spec);
      if (next.startsWith(root + sep)) todo.push(next);
    }
  }
  return seen;
}

/**
 * The backlog/ files (paths from backlog/, sorted) reachable from opts.roots, paths from opts.root (this checkout).
 * @param {{ roots?: string[], root?: string }} [opts]
 * @returns {string[]}
 */
export function backlogFiles({ roots = ENTRY_POINTS, root = ROOT } = {}) {
  return underDir(reachable(roots, root), join(root, "backlog"));
}

/**
 * The paths (from DIR, sorted) of FILES (absolute paths) in DIR or any subfolder of it,
 * but never under a node_modules folder.
 * @param {Iterable<string>} files
 * @param {string} dir
 * @returns {string[]}
 */
export const underDir = (files, dir) =>
  [...files]
    .filter(
      (f) =>
        f.startsWith(dir + sep) &&
        !f
          .slice(dir.length + 1)
          .split(sep)
          .includes("node_modules"),
    )
    .map((f) => relative(dir, f))
    .sort();

/**
 * Copies backlogFiles(opts) into REPO/backlog/; and the
 * loops/ modules the walk reaches into REPO/loops/, each only if REPO lacks it (the command always); with opts.cli false, all
 * but the command's file.
 * @param {string} repo
 * @param {{ roots?: string[], root?: string, cli?: boolean }} [opts]
 * @returns {string[]} the backlog/ files copied, paths from backlog/
 */
export function copyBacklog(repo, { cli = true, roots = ENTRY_POINTS, root = ROOT } = {}) {
  const reached = reachable(roots, root);
  mkdirSync(join(repo, "backlog"), { recursive: true });
  const files = underDir(reached, join(root, "backlog"));
  for (const f of files) {
    mkdirSync(dirname(join(repo, "backlog", f)), { recursive: true });
    copyFileSync(join(root, "backlog", f), join(repo, "backlog", f));
  }
  const loops = underDir(reached, join(root, "loops")).filter((f) =>
    join("loops", f) === COMMAND ? cli : !existsSync(join(repo, "loops", f)),
  );
  for (const f of loops) {
    mkdirSync(dirname(join(repo, "loops", f)), { recursive: true });
    copyFileSync(join(root, "loops", f), join(repo, "loops", f));
  }
  sayModules(repo);
  return files;
}
