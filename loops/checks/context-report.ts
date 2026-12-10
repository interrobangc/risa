// context-report.ts: the imports that cross contexts (RISA-1901), read from the map
// in docs/context-map.json (loops/context-map.mjs). Each mapped .mjs or .ts module (and
// each in a folder entry: backlog/, ci/, release/, types/) has its relative imports resolved
// and both ends given their context; an import between two contexts is a crossing,
// one into `shared` is not, and one leaving `shared` is listed on its own and judged
// as the pair `shared -> <context>`. Shell
// calls (a .sh running a module) aren't read.
//   node loops/checks/context-report.ts     pairs by count (ten), problems (fifteen)
//   node loops/checks/context-report.ts --all  every pair with its imports, every problem
// A crossing in a pair not listed in loops/checks/context-pairs.json fails, and so does a
// listed pair with no crossing (judgePairs); imports into `shared` stay exempt.
// It exits 0 on crossings alone and 1 on a problem: a module the map leaves out, a
// listed path with no file (each a `contexts:` line, last), a map that can't be read,
// a path listed twice or a context the map doesn't define. A usage error exits 2.
// The root is the current folder.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import {
  FOLDERS,
  MAP_PATH,
  contextOf,
  isCodeModule,
  loadMap,
  mapProblems,
  moduleFiles,
} from "../context-map.mjs";
import type { ContextMap } from "../context-map.mjs";
import { isMain } from "../is-main.mjs";
import { relativeImports } from "../test-backlog-files.mjs";

/** Pair lines shown without --all. */
const PAIR_CAP = 10;
/** Problem lines shown without --all. */
const PROBLEM_CAP = 15;

/** The allowed pairs' list, from the root. */
export const PAIRS_PATH = "loops/checks/context-pairs.json";

/** True for a test file. */
const isTest = (path: string) => /\.test\.(mjs|ts)$/.test(path);

export type Edge = { from: string; to: string; fromContext: string; toContext: string };
export type CrossResult = {
  edges: Edge[];
  fromShared: Edge[];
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
 * module into another context; `unmapped` and `missing`, mapProblems' lists (an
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
  for (const from of [...sources].sort()) {
    const fromContext = contextOf(map, from);
    if (fromContext === undefined) continue;
    const targets = new Set(relativeImports(join(root, from)).map((s) => posix.join(posix.dirname(from), s)));
    for (const to of [...targets].sort()) {
      if (isTest(to) || to.startsWith("../") || !existsSync(join(root, to))) continue;
      const toContext = contextOf(map, to);
      if (toContext === undefined || toContext === fromContext || toContext === "shared") continue;
      const edge = { from, to, fromContext, toContext };
      (fromContext === "shared" ? fromShared : edges).push(edge);
    }
  }
  return { edges, fromShared, ...problems };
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

/**
 * RESULT's crossing pairs, those leaving `shared` included, judged against ALLOWED (`from -> to` names): `unlisted`, each pair
 * not allowed with one import of it; `empty`, each allowed pair with no crossing. Sorted.
 */
export function judgePairs(
  result: CrossResult,
  allowed: string[],
): { unlisted: { pair: string; example: string }[]; empty: string[] } {
  const seen = new Map<string, string>();
  for (const e of [...result.edges, ...result.fromShared]) {
    const pair = `${e.fromContext} -> ${e.toContext}`;
    if (!seen.has(pair)) seen.set(pair, `${e.from} -> ${e.to}`);
  }
  const listed = new Set(allowed);
  return {
    unlisted: [...seen]
      .filter(([pair]) => !listed.has(pair))
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([pair, example]) => ({ pair, example })),
    empty: [...listed].filter((p) => !seen.has(p)).sort(),
  };
}

/** The allowed pairs in ROOT's list; throws a message naming the file when it can't be read. */
function loadPairs(root: string): string[] {
  try {
    const parsed = JSON.parse(readFileSync(join(root, PAIRS_PATH), "utf8"));
    if (!Array.isArray(parsed?.allowed) || parsed.allowed.some((p: unknown) => typeof p !== "string"))
      throw new Error('expected { "allowed": ["<from> -> <to>", …] }');
    return parsed.allowed;
  } catch (err) {
    throw new Error(`contexts: can't read ${PAIRS_PATH}: ${(err as Error).message}`, { cause: err });
  }
}

/**
 * The command in ROOT: its lines and exit code.
 */
export function main(argv: string[], root: string): { lines: string[]; code: number } {
  if (argv.some((a) => a !== "--all"))
    return { lines: ["usage: node loops/checks/context-report.ts [--all]"], code: 2 };
  let map;
  try {
    map = loadMap(root);
  } catch (err) {
    return { lines: [(err as Error).message], code: 1 };
  }
  let allowed;
  try {
    allowed = loadPairs(root);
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
  const { unlisted, empty } = judgePairs(result, allowed);
  lines.push(
    ...unlisted.map(
      (u) =>
        `contexts: unlisted pair ${u.pair} (${u.example}): rework the import or add the pair to ${PAIRS_PATH}`,
    ),
    ...empty.map((p) => `contexts: empty pair ${p}: remove it from ${PAIRS_PATH}`),
  );
  const failed = result.unmapped.length || result.missing.length || unlisted.length || empty.length;
  return { lines, code: failed ? 1 : 0 };
}

if (isMain(import.meta.url)) {
  const { lines, code } = main(process.argv.slice(2), process.cwd());
  for (const line of lines) (code === 2 ? console.error : console.log)(line);
  process.exit(code);
}
