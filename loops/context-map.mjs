// context-map.mjs: the one reader of docs/context-map.json, the map of Risa's contexts
// (RISA-1901). Each context has a name, a one-line purpose and its modules: a
// repo-relative path, or a folder ending in `/` (backlog/, ci/, release/, types/) mapped whole.
// A module in a context's own folder, `loops/<name>/`, needs no entry: only a module
// outside one, or an exception another context lists exactly, is listed (RISA-2881).
// Every loops/ module (a non-test .mjs, .ts or .sh, loops/prompts/ included, fixture
// folders, role docs and declaration files not) sits in exactly one context; a test
// file follows the module it is named after and is never mapped.
//
// Run as a script:
//   node loops/context-map.mjs --draft   prints a map drafted from names and imports
//   node loops/context-map.mjs --check   prints the map's problems, exit 1 on any; a
//                                        route (loops/commands/routes.ts) naming a context the map
//                                        doesn't define is one (RISA-2444: the map is docs
//                                        to the test gates, so this check, not routes.test.mjs,
//                                        catches a bad merge of it)
// The draft is a starting point, corrected by hand: it places a module by its name's
// first word, then by the context most of its imports and importers have, then shared.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { MAP_PATH } from "./config/config.mjs";
import { isMain } from "./shared/is-main.mjs";
import { relativeImports } from "./test-support/test-backlog-files.mjs";

/** The map's path from a checkout's root: config.mjs's, re-exported for this module's importers. */
export { MAP_PATH };

/** The folders mapped whole, by folder entry. */
export const FOLDERS = ["backlog/", "ci/", "release/", "types/"];

/** loops/ folders that hold no modules: role docs and fixture projects. */
const NOT_MODULES = [
  "loops/docs/",
  "loops/sample-project/",
  "loops/fixture-project/",
  "loops/codex-review.fixtures/",
];

/** A map that can't be read, or isn't a map. */
export class ContextMapError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "ContextMapError";
  }
}

/**
 * @typedef {{ name: string, purpose: string, modules: string[] }} Context
 * @typedef {{ contexts: Context[] }} ContextMap
 */

/**
 * The map in ROOT (its MAP_PATH); throws ContextMapError when it can't be read,
 * isn't JSON or isn't the shape `{ contexts: [{ name, purpose, modules: [] }] }`.
 * @param {string} root
 * @returns {ContextMap}
 */
export function loadMap(root) {
  const path = join(root, MAP_PATH);
  let data;
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new ContextMapError(`${MAP_PATH}: can't read it: ${/** @type {Error} */ (err).message}`);
  }
  const contexts = data?.contexts;
  if (!Array.isArray(contexts)) throw new ContextMapError(`${MAP_PATH}: no "contexts" list`);
  contexts.forEach((c, i) => {
    const ok =
      c &&
      typeof c.name === "string" &&
      c.name &&
      typeof c.purpose === "string" &&
      Array.isArray(c.modules) &&
      c.modules.every((/** @type {unknown} */ m) => typeof m === "string" && m);
    if (!ok)
      throw new ContextMapError(
        `${MAP_PATH}: context ${i + 1} needs a name, a purpose and a modules list of paths`,
      );
  });
  return { contexts };
}

/** True for a test file (never a module). @param {string} path */
const isTest = (path) => /\.test\.(mjs|ts)$/.test(path);

/** True for a declaration file, `.d.ts` or `.d.mts` (never a module). @param {string} path */
const isDeclaration = (path) => /\.d\.m?ts$/.test(path);

/**
 * True for a module whose imports are read: a .mjs or .ts file that is neither a test
 * nor a declaration file.
 * @param {string} path
 */
export const isCodeModule = (path) => /\.(mjs|ts)$/.test(path) && !isTest(path) && !isDeclaration(path);

/**
 * The module files of the checkout at ROOT, repo-relative and sorted: non-test .mjs,
 * .ts and .sh files under loops/ (loops/prompts/ too), not a declaration file, the
 * role docs or a fixture folder; tracked, or new and not ignored; a tracked file deleted from the working
 * tree is not one.
 * @param {string} root
 * @returns {string[]}
 */
export function moduleFiles(root) {
  const out = execFileSync(
    "git",
    ["-C", root, "ls-files", "--cached", "--others", "--exclude-standard", "loops"],
    {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  const files = new Set(
    out
      .split("\n")
      .filter((f) => (isCodeModule(f) || /\.sh$/.test(f)) && !NOT_MODULES.some((d) => f.startsWith(d)))
      .filter((f) => existsSync(join(root, f))),
  );
  return [...files].sort();
}

/**
 * A context's own folder, `loops/<name>/`: a module there belongs to it with no entry
 * (RISA-2881). @param {string} name
 */
export const contextFolder = (name) => `loops/${name}/`;

/**
 * The context PATH belongs to: the context listing it exactly (an exception, even in
 * another context's folder), else the one with the longest folder entry or own folder
 * (contextFolder) it sits under, else undefined.
 * @param {ContextMap} map
 * @param {string} path
 * @returns {string | undefined}
 */
export function contextOf(map, path) {
  let best;
  let bestLength = -1;
  for (const c of map.contexts)
    for (const m of [...c.modules, contextFolder(c.name)]) {
      if (m === path) return c.name;
      if (m.endsWith("/") && path.startsWith(m) && m.length > bestLength) {
        best = c.name;
        bestLength = m.length;
      }
    }
  return best;
}

/** A hot-list entry claiming a whole context: `context:<name>` (RISA-1908). */
const CONTEXT_CLAIM = "context:";

/** The context a hot-list entry claims, or undefined for a path. @param {string} entry */
const claimedContext = (entry) =>
  entry.startsWith(CONTEXT_CLAIM) ? entry.slice(CONTEXT_CLAIM.length) : undefined;

/** Whether HOT claims any context, so its reader needs the map. Pure. @param {string[]} hot */
export const hasContextClaim = (hot) => hot.some((e) => claimedContext(e) !== undefined);

/**
 * The map in ROOT, or null when the repo has no map (a project other than Risa); a map
 * that's there but broken still throws ContextMapError.
 * @param {string} root
 * @returns {ContextMap | null}
 */
export function loadMapOrNull(root) {
  if (!existsSync(join(root, MAP_PATH))) return null;
  return loadMap(root);
}

/**
 * A row's hot list as path prefixes (RISA-1908): each `context:<name>` the map defines
 * becomes its own folder (contextFolder) and its listed modules, the rest kept as written.
 * An unknown name, or any claim with a null map, gives nothing. A module another context
 * lists stays under its folder's prefix too: an over-claim, the safe direction. Pure.
 * @param {string[]} hot
 * @param {ContextMap | null} map
 * @returns {string[]}
 */
export function hotPrefixes(hot, map) {
  /** @type {Set<string>} */
  const out = new Set();
  for (const entry of hot) {
    const name = claimedContext(entry);
    if (name === undefined) {
      out.add(entry);
      continue;
    }
    const c = map?.contexts.find((x) => x.name === name);
    if (!c) continue;
    out.add(contextFolder(c.name));
    for (const m of c.modules) out.add(m);
  }
  return [...out];
}

/**
 * The `context:<name>` entries of HOT whose name the map doesn't define: all of them
 * with a null map. Pure.
 * @param {string[]} hot
 * @param {ContextMap | null} map
 * @returns {string[]}
 */
export function unknownAreas(hot, map) {
  const defined = new Set(map?.contexts.map((c) => c.name) ?? []);
  return hot.filter((e) => {
    const name = claimedContext(e);
    return name !== undefined && !defined.has(name);
  });
}

/**
 * The routes naming a context the map doesn't define (RISA-2444), a line each.
 * @param {ContextMap} map
 * @param {{ name: string, context: string }[]} routes
 */
export function routeContextProblems(map, routes) {
  const defined = new Set(map.contexts.map((c) => c.name));
  return routes
    .filter((r) => !defined.has(r.context))
    .map(
      (r) =>
        `loops/commands/routes.ts: ${r.name}'s context "${r.context}" isn't in ${MAP_PATH}: name a context it defines`,
    );
}

/**
 * The map's problems against FILES (the module files): `unmapped`, a module no
 * context lists or holds in its own folder; `twice`, a path listed more than once; `missing`, a listed path that
 * is neither a module nor (a folder entry) present in FOLDERS; `unknownContext`, a
 * context holding modules that the map doesn't define: one with no purpose line (as
 * a draft leaves it), or a name given to two contexts. Each list sorted.
 * @param {ContextMap} map
 * @param {string[]} files
 * @param {{ folders?: string[] }} [opts] the folder entries that exist
 * @returns {{ unmapped: string[], twice: string[], missing: string[], unknownContext: string[] }}
 */
export function mapProblems(map, files, { folders = FOLDERS } = {}) {
  const fileSet = new Set(files);
  const seen = new Set();
  const twice = new Set();
  const missing = new Set();
  const names = map.contexts.map((c) => c.name);
  const unknownContext = new Set(names.filter((n, i) => names.indexOf(n) !== i));
  for (const c of map.contexts) if (c.modules.length && !c.purpose.trim()) unknownContext.add(c.name);
  for (const c of map.contexts)
    for (const m of c.modules) {
      if (seen.has(m)) twice.add(m);
      seen.add(m);
      const exists = m.endsWith("/") ? folders.includes(m) : fileSet.has(m);
      if (!exists) missing.add(m);
    }
  const unmapped = files.filter((f) => !seen.has(f) && contextOf(map, f) === undefined);
  return {
    unmapped: unmapped.sort(),
    twice: [...twice].sort(),
    missing: [...missing].sort(),
    unknownContext: [...unknownContext].sort(),
  };
}

/** The draft's contexts, in the PRD's list. */
export const CONTEXTS = [
  "asks",
  "checks",
  "commands",
  "config",
  "cost",
  "dispatch",
  "fleet",
  "landing",
  "prompts",
  "sessions",
  "shared",
  "store",
  "test-support",
];

/** A name's first word that names a context. */
export const WORDS = {
  ask: "asks",
  asks: "asks",
  check: "checks",
  config: "config",
  cost: "cost",
  db: "store",
  dispatch: "dispatch",
  fleet: "fleet",
  hub: "store",
  land: "landing",
  prompt: "prompts",
  session: "sessions",
  sessions: "sessions",
  test: "test-support",
};

/** The draft's seed for the folders mapped whole. */
export const FOLDER_SEEDS = {
  "backlog/": "store",
  "ci/": "checks",
  "release/": "landing",
  "types/": "store",
};

/**
 * A map drafted from FILES (module paths) and IMPORTS ([from, to] repo-relative
 * paths), by three rules: a module whose name's first word names a context (WORDS)
 * goes there; then, pass after pass, an unplaced module goes to the context most of
 * its placed imports and importers have (a tie to the first name in order); the rest
 * go to shared. Pure. Purposes are left empty for the hand to write.
 * @param {string[]} files
 * @param {[string, string][]} imports
 * @param {{ words?: Record<string, string>, folders?: Record<string, string> }} [opts]
 * @returns {ContextMap}
 */
export function draftMap(files, imports, { words = WORDS, folders = FOLDER_SEEDS } = {}) {
  /** @type {Map<string, string>} */
  const placed = new Map();
  for (const f of files) {
    const word = posix.basename(f).split(/[-.]/)[0];
    const ctx = Object.hasOwn(words, word) ? words[word] : undefined;
    if (ctx) placed.set(f, ctx);
  }
  const folderOf = (/** @type {string} */ path) =>
    Object.entries(folders).find(([dir]) => path.startsWith(dir))?.[1];
  const contextFor = (/** @type {string} */ path) => placed.get(path) ?? folderOf(path);
  /** @type {Map<string, string[]>} */
  const neighbours = new Map(files.map((f) => [f, []]));
  for (const [from, to] of imports) {
    neighbours.get(from)?.push(to);
    neighbours.get(to)?.push(from);
  }
  for (;;) {
    /** @type {[string, string][]} */
    const next = [];
    for (const f of files) {
      if (placed.has(f)) continue;
      /** @type {Map<string, number>} */
      const votes = new Map();
      for (const n of neighbours.get(f) ?? []) {
        const ctx = contextFor(n);
        if (ctx) votes.set(ctx, (votes.get(ctx) ?? 0) + 1);
      }
      const top = [...votes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
      if (top) next.push([f, top[0]]);
    }
    if (!next.length) break;
    for (const [f, ctx] of next) placed.set(f, ctx);
  }
  for (const f of files) if (!placed.has(f)) placed.set(f, "shared");
  /** @type {Map<string, string[]>} */
  const byContext = new Map();
  for (const [dir, ctx] of Object.entries(folders)) byContext.set(ctx, [...(byContext.get(ctx) ?? []), dir]);
  for (const [f, ctx] of placed) byContext.set(ctx, [...(byContext.get(ctx) ?? []), f]);
  return {
    contexts: [...byContext]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([name, modules]) => ({ name, purpose: "", modules: modules.sort() })),
  };
}

/**
 * The [from, to] relative imports among ROOT's .mjs and .ts FILES (repo-relative), each
 * resolved to a repo-relative path.
 * @param {string} root
 * @param {string[]} files
 * @returns {[string, string][]}
 */
export function importEdges(root, files) {
  /** @type {[string, string][]} */
  const edges = [];
  for (const f of files.filter((x) => /\.(mjs|ts)$/.test(x) && existsSync(join(root, x))))
    for (const spec of relativeImports(join(root, f))) edges.push([f, posix.join(posix.dirname(f), spec)]);
  return edges;
}

/** The .mjs and .ts modules in the folders mapped whole, for the draft's imports. @param {string} root */
const folderFiles = (root) =>
  execFileSync("git", ["-C", root, "ls-files", ...FOLDERS], { encoding: "utf8" })
    .split("\n")
    .filter(isCodeModule);

/** @param {string[]} argv @param {string} root */
async function main(argv, root) {
  const files = moduleFiles(root);
  if (argv[0] === "--draft") {
    const map = draftMap(files, importEdges(root, [...files, ...folderFiles(root)]));
    process.stdout.write(JSON.stringify(map, null, 2) + "\n");
    return 0;
  }
  if (argv[0] === "--check") {
    let map;
    try {
      map = loadMap(root);
    } catch (err) {
      console.log(/** @type {Error} */ (err).message);
      return 1;
    }
    const folders = FOLDERS.filter((d) => existsSync(join(root, d)));
    const p = mapProblems(map, files, { folders });
    const routesFile = join(root, "loops", "commands", "routes.ts");
    const routes = existsSync(routesFile) ? (await import(pathToFileURL(routesFile).href)).routes : [];
    const lines = [
      ...routeContextProblems(map, routes),
      ...p.unmapped.map((f) => `${f}: not in ${MAP_PATH}: add it to its context`),
      ...p.twice.map((f) => `${f}: listed more than once in ${MAP_PATH}: keep one entry`),
      ...p.missing.map((f) => `${f}: listed in ${MAP_PATH} but not a module: remove or rename its entry`),
      ...p.unknownContext.map(
        (c) =>
          `${c}: a context ${MAP_PATH} doesn't define (no purpose line, or two of that name): define it once`,
      ),
    ];
    for (const line of lines) console.log(line);
    if (!lines.length) console.log(`contexts: ${files.length} modules, each in one context`);
    return lines.length ? 1 : 0;
  }
  console.error("usage: node loops/context-map.mjs --draft | --check");
  return 2;
}

if (isMain(import.meta.url))
  process.exit(await main(process.argv.slice(2), resolve(dirname(import.meta.dirname))));
