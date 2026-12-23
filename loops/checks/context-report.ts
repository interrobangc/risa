// context-report.ts: the imports that cross contexts (RISA-1901), read from the map
// in docs/context-map.json (loops/context-map.ts). Each mapped .mjs or .ts module (and
// each in a folder entry: backlog/, ci/, release/, types/) has its relative imports resolved
// and both ends given their context; an import between two contexts is a crossing,
// one into `shared` is not, and one leaving `shared` is listed on its own and judged
// as the pair `shared -> <context>`. Shell
// calls (a .sh running a module) aren't read.
//   node loops/checks/context-report.ts     pairs by count (ten), problems (fifteen)
//   node loops/checks/context-report.ts --all  every pair with its imports, every problem
// loops/checks/context-pairs.json gives each allowed pair its number of crossing imports.
// A crossing in a pair not listed there fails, and so does a listed pair with no crossing,
// or with more or fewer than its number (judgePairs); imports into `shared` stay exempt.
// A context with one door is sealed by a file in its own folder, `loops/<context>/seal.json` or, for
// a context mapped by one of FOLDERS, `<folder>seal.json` (RISA-4773, RISA-4780, RISA-4799):
// `{ "door": <path>, "imports": [<context or module>, …], "leaving": { <module>: <the part it goes with> }, "entering": { <its own module>: <part> } }`,
// and what else its own tests keep there. An import from it into a context or module not in `imports` fails
// but for a module in `leaving` (optional; one nothing there imports any more fails too), and so
// does one into it past its door, but for one of its own modules in `entering` (optional, the same way:
// one others don't take by its path any more fails too), whatever `allowed` says; `shared` is always open to it. A
// require() counts for a seal, though not for a pair's number. A test's helper (`test-*` or
// `*-fixture`, or one of the context `test-support`) stands with the tests, which no seal judges.
// It exits 0 on crossings alone and 1 on a problem: a module the map leaves out, a
// listed path with no file (each a `contexts:` line, last), a map that can't be read,
// a path listed twice, a context the map doesn't define, or a route in
// loops/commands/routes.ts naming a context the map doesn't define (RISA-2460).
// A usage error exits 2.
// The root is the current folder.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import {
  FOLDERS,
  MAP_PATH,
  contextFolder,
  contextOf,
  isCodeModule,
  loadMap,
  mapProblems,
  moduleFiles,
  routeContextProblems,
} from "../context-map.ts";
import type { ContextMap } from "../context-map.ts";
import { isMain } from "../shared/is-main.mjs";
import { relativeImports } from "../test-support/test-backlog-files.mjs";

/** Pair lines shown without --all. */
const PAIR_CAP = 10;
/** Problem lines shown without --all. */
const PROBLEM_CAP = 15;

/** The allowed pairs' list, from the root. */
export const PAIRS_PATH = "loops/checks/context-pairs.json";

/** A require() of a relative path, which relativeImports doesn't read. */
const REQUIRED = /\brequire\(\s*(["'`])(\.\.?\/[^"'`]+)\1\s*\)/g;

/** True for a test file. */
const isTest = (path: string) => /\.test\.(mjs|ts)$/.test(path);

export type Edge = { from: string; to: string; fromContext: string; toContext: string };
export type CrossResult = {
  edges: Edge[];
  fromShared: Edge[];
  required: Edge[];
  unmapped: string[];
  missing: string[];
  twice: string[];
  unknownContext: string[];
};

/**
 * The .mjs and .ts modules (isCodeModule) in ROOT's folder entries DIRS: tracked, or new and not
 * ignored, and present.
 */
function folderModules(root: string, dirs: string[]): string[] {
  if (!dirs.length) return [];
  const out = execFileSync(
    "git",
    ["-C", root, "ls-files", "--cached", "--others", "--exclude-standard", "--", ...dirs],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  return out.split("\n").filter((f: string) => isCodeModule(f) && existsSync(join(root, f)));
}

/**
 * The imports among ROOT's mapped modules that cross contexts. `edges`, those whose
 * two contexts differ, neither being `shared`; `fromShared`, those from a `shared`
 * module into another context; `required`, those of either kind made by a require() alone; `unmapped` and `missing`, mapProblems' lists (an
 * unmapped module's imports aren't read); `twice` and `unknownContext` too. An import
 * of a test file, of a path no context holds or of a file that isn't there is skipped.
 * Each list sorted by from, then to.
 */
export function crossImports(map: ContextMap, root: string): CrossResult {
  const folders = FOLDERS.filter((d) => existsSync(join(root, d)));
  const files = moduleFiles(root);
  const problems = mapProblems(map, files, { folders });
  const entries = map.contexts.flatMap((c) => c.modules);
  const sources = new Set([
    ...entries.filter((m) => isCodeModule(m) && existsSync(join(root, m))),
    ...files.filter(isCodeModule),
    ...folderModules(
      root,
      entries.filter((m) => m.endsWith("/") && folders.includes(m)),
    ),
  ]);
  const edges: Edge[] = [];
  const fromShared: Edge[] = [];
  const required: Edge[] = [];
  for (const from of [...sources].sort()) {
    const fromContext = contextOf(map, from);
    if (fromContext === undefined) continue;
    const at = (s: string) => posix.join(posix.dirname(from), s);
    const imported = new Set(relativeImports(join(root, from)).map(at));
    const requires = [...readFileSync(join(root, from), "utf8").matchAll(REQUIRED)].map((m) => at(m[2]));
    for (const to of [...new Set([...imported, ...requires])].sort()) {
      if (isTest(to) || to.startsWith("../") || !existsSync(join(root, to))) continue;
      const toContext = contextOf(map, to);
      if (toContext === undefined || toContext === fromContext || toContext === "shared") continue;
      const edge = { from, to, fromContext, toContext };
      if (!imported.has(to)) required.push(edge);
      else (fromContext === "shared" ? fromShared : edges).push(edge);
    }
  }
  return { edges, fromShared, required, ...problems };
}

/**
 * The report's lines: a line per context pair with its count, largest first (at most
 * ten unless ALL, which lists each pair's imports under it); a `shared imports` block
 * when any; the total line; then the problem lines, last (at most fifteen unless ALL).
 */
export function reportLines(result: CrossResult, { all = false }: { all?: boolean } = {}): string[] {
  const pairs = new Map<string, Edge[]>();
  for (const e of result.edges) {
    const key = `${e.fromContext} -> ${e.toContext}`;
    pairs.set(key, [...(pairs.get(key) ?? []), e]);
  }
  const sorted = [...pairs].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const lines = [];
  for (const [key, edges] of all ? sorted : sorted.slice(0, PAIR_CAP)) {
    lines.push(`${key}: ${edges.length}`);
    if (all) for (const e of edges) lines.push(`  ${e.from} -> ${e.to}`);
  }
  if (!all && sorted.length > PAIR_CAP)
    lines.push(`and ${sorted.length - PAIR_CAP} more pairs (--all lists them)`);
  if (result.fromShared.length) {
    lines.push("shared imports (a shared module importing another context):");
    for (const e of result.fromShared) lines.push(`  ${e.from} -> ${e.to} (${e.toContext})`);
  }
  const n = result.edges.length;
  lines.push(
    `contexts: ${n} crossing import${n === 1 ? "" : "s"} between ${pairs.size} pair${pairs.size === 1 ? "" : "s"}; shell calls not read`,
  );
  const problems = [
    ...result.unmapped.map((p) => `contexts: unmapped ${p} (add it to ${MAP_PATH})`),
    ...result.missing.map((p) => `contexts: missing ${p} (remove it from ${MAP_PATH})`),
  ];
  lines.push(...(all ? problems : problems.slice(0, PROBLEM_CAP)));
  if (!all && problems.length > PROBLEM_CAP)
    lines.push(`contexts: and ${problems.length - PROBLEM_CAP} more (--all lists them)`);
  return lines;
}

/** A listed pair's crossing imports, off its number. */
type Count = { pair: string; count: number; ceiling: number };

/**
 * RESULT's crossing pairs, those leaving `shared` included, judged against ALLOWED (`from -> to` name to its
 * number of imports): `unlisted`, each pair not allowed with one import of it; `empty`, each allowed pair with
 * no crossing; `over` and `under`, each with more or fewer crossings than its number. Sorted.
 */
export function judgePairs(
  result: CrossResult,
  allowed: Record<string, number>,
): { unlisted: { pair: string; example: string }[]; empty: string[]; over: Count[]; under: Count[] } {
  const seen = new Map<string, Edge[]>();
  for (const e of [...result.edges, ...result.fromShared]) {
    const pair = `${e.fromContext} -> ${e.toContext}`;
    seen.set(pair, [...(seen.get(pair) ?? []), e]);
  }
  const listed = new Map(Object.entries(allowed));
  const counted = [...listed]
    .map(([pair, ceiling]) => ({ pair, count: seen.get(pair)?.length ?? 0, ceiling }))
    .sort((a, b) => a.pair.localeCompare(b.pair));
  return {
    unlisted: [...seen]
      .filter(([pair]) => !listed.has(pair))
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([pair, [e]]) => ({ pair, example: `${e.from} -> ${e.to}` })),
    empty: counted.filter((c) => !c.count).map((c) => c.pair),
    over: counted.filter((c) => c.count > c.ceiling),
    under: counted.filter((c) => c.count && c.count < c.ceiling),
  };
}

/** A context with one door: the module others import, and the contexts, or single modules, it may import itself. */
export type Seal = {
  door: string;
  imports: string[];
  leaving?: Record<string, string>;
  entering?: Record<string, string>;
};

/** Whether PATH, of CONTEXT, is a test's helper, judged by no seal. */
const isTestHelper = (path: string, context: string) =>
  context === "test-support" || /(^|\/)test-[^/]*$|-fixture\.(mjs|ts)$/.test(path);

/** RESULT's imports that break a seal in SEALED: out of one into a context not listed, or into one past its door. */
export function brokenSeals(result: CrossResult, sealed: Record<string, Seal>): string[] {
  const own = (name: string) => (Object.hasOwn(sealed, name) ? sealed[name] : null);
  const listed = (key: "leaving" | "entering") =>
    new Set(
      Object.entries(sealed).flatMap(([name, s]) => Object.keys(s[key] ?? {}).map((m) => `${name} ${m}`)),
    );
  const left = listed("leaving");
  const inner = listed("entering");
  const broken = [...result.edges, ...result.fromShared, ...result.required].flatMap((e) => {
    if (isTestHelper(e.from, e.fromContext)) return [];
    const [from, to] = [own(e.fromContext), own(e.toContext)];
    const lines = [];
    const leaving = !!from?.leaving && Object.hasOwn(from.leaving, e.to);
    if (leaving) left.delete(`${e.fromContext} ${e.to}`);
    if (from && !leaving && !from.imports.includes(e.toContext) && !from.imports.includes(e.to))
      lines.push(
        `contexts: ${e.from} -> ${e.to}: ${e.fromContext} is sealed and may import only ${["shared", ...from.imports].join(", ")}: take what it needs as an argument or a command`,
      );
    const entering = !!to?.entering && Object.hasOwn(to.entering, e.to);
    if (entering) inner.delete(`${e.toContext} ${e.to}`);
    if (to && !entering && e.to !== to.door)
      lines.push(`contexts: ${e.from} -> ${e.to}: ${e.toContext} is sealed: import its door, ${to.door}`);
    return lines;
  });
  const gone = [...left].map((l) => {
    const [name, module] = l.split(" ");
    return `contexts: ${name} no longer imports ${module}: take it off its seal's "leaving"`;
  });
  const closed = [...inner].map((l) => {
    const [name, module] = l.split(" ");
    return `contexts: nothing imports ${name}'s ${module} past its door: take it off its seal's "entering"`;
  });
  return [...broken, ...gone, ...closed];
}

/** The allowed pairs' numbers in ROOT's list; throws a message naming the file when it can't be read. */
function loadPairs(root: string): Record<string, number> {
  try {
    const allowed = JSON.parse(readFileSync(join(root, PAIRS_PATH), "utf8"))?.allowed;
    if (
      typeof allowed !== "object" ||
      allowed === null ||
      Array.isArray(allowed) ||
      Object.values(allowed).some((n) => !Number.isInteger(n) || (n as number) < 1)
    )
      throw new Error('expected { "allowed": { "<from> -> <to>": <count>, … } }');
    return allowed;
  } catch (err) {
    throw new Error(`contexts: can't read ${PAIRS_PATH}: ${(err as Error).message}`, { cause: err });
  }
}

/** Each of MAP's contexts sealed in ROOT, by the seal.json in its own folder; throws a message naming a file that can't be read. */
function loadSeals(map: ContextMap, root: string): Record<string, Seal> {
  const sealed: Record<string, Seal> = {};
  for (const { name, modules } of map.contexts) {
    const path = [contextFolder(name), ...modules.filter((m) => FOLDERS.includes(m))]
      .map((folder) => `${folder}seal.json`)
      .find((p) => existsSync(join(root, p)));
    if (!path) continue;
    try {
      const {
        door,
        imports,
        leaving = {},
        entering = {},
      } = JSON.parse(readFileSync(join(root, path), "utf8"));
      if (
        typeof door !== "string" ||
        !existsSync(join(root, door)) ||
        !Array.isArray(imports) ||
        !imports.every((c: unknown) => typeof c === "string") ||
        [leaving, entering].some(
          (l) =>
            typeof l !== "object" ||
            l === null ||
            !Object.values(l).every((part) => typeof part === "string"),
        )
      )
        throw new Error(
          'expected { "door": <a file there>, "imports": [<context or module>, …], "leaving"?: { <module>: <part> }, "entering"?: { <module>: <part> } }',
        );
      sealed[name] = { door, imports, leaving, entering };
    } catch (err) {
      throw new Error(`contexts: can't read ${path}: ${(err as Error).message}`, { cause: err });
    }
  }
  return sealed;
}

/**
 * The command in ROOT: its lines and exit code. ROUTES, the command routes (routes.ts's), each
 * naming a context the map must define.
 */
export function main(
  argv: string[],
  root: string,
  routes: { name: string; context: string }[] = [],
): { lines: string[]; code: number } {
  if (argv.some((a) => a !== "--all"))
    return { lines: ["usage: node loops/checks/context-report.ts [--all]"], code: 2 };
  let map;
  try {
    map = loadMap(root);
  } catch (err) {
    return { lines: [(err as Error).message], code: 1 };
  }
  let allowed;
  let sealed;
  try {
    allowed = loadPairs(root);
    sealed = loadSeals(map, root);
  } catch (err) {
    return { lines: [(err as Error).message], code: 1 };
  }
  const result = crossImports(map, root);
  const broken = [
    ...result.twice.map((p) => `contexts: ${p} is listed more than once in ${MAP_PATH}: keep one entry`),
    ...result.unknownContext.map(
      (c) => `contexts: ${c} is a context ${MAP_PATH} doesn't define (no purpose line, or two of that name)`,
    ),
  ];
  if (broken.length) return { lines: broken, code: 1 };
  const lines = reportLines(result, { all: argv.includes("--all") });
  const badRoutes = routeContextProblems(map, routes);
  lines.push(...badRoutes);
  const { unlisted, empty, over, under } = judgePairs(result, allowed);
  const seals = brokenSeals(result, sealed);
  lines.push(
    ...seals,
    ...unlisted.map(
      (u) =>
        `contexts: unlisted pair ${u.pair} (${u.example}): rework the import or add the pair to ${PAIRS_PATH}`,
    ),
    ...empty.map((p) => `contexts: empty pair ${p}: remove it from ${PAIRS_PATH}`),
    ...over.map(
      (c) =>
        `contexts: pair ${c.pair} has ${c.count} crossing imports, over its number ${c.ceiling}: rework an import or raise it in ${PAIRS_PATH}`,
    ),
    ...under.map(
      (c) =>
        `contexts: pair ${c.pair} has ${c.count} crossing imports, under its number ${c.ceiling}: lower it to ${c.count} in ${PAIRS_PATH}`,
    ),
  );
  const failed = [result.unmapped, result.missing, badRoutes, unlisted, empty, over, under, seals].some(
    (l) => l.length,
  );
  return { lines, code: failed ? 1 : 0 };
}

if (isMain(import.meta.url)) {
  const root = process.cwd();
  const routesFile = join(root, "loops", "commands", "routes.ts");
  const routes = existsSync(routesFile) ? (await import(pathToFileURL(routesFile).href)).routes : [];
  const { lines, code } = main(process.argv.slice(2), root, routes);
  for (const line of lines) (code === 2 ? console.error : console.log)(line);
  process.exit(code);
}
