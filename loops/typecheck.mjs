// typecheck.mjs: the TypeScript checker over the JS as it stands (RISA-1901). tsconfig.json
// checks the modules of loops/, backlog/, ci/ and release/ (checkJs, loose: strict off)
// against a stand-in for Node's types (types/node-shim.d.ts); its root key checkJsSkip
// lists, by repo-relative path, the files that don't pass yet. A file with an error
// fails the check unless it is on the list; a listed file that passes (or is gone) is
// a warning to remove it: the list only shrinks, each context's conversion taking its
// files off.
//   node loops/typecheck.mjs                  the check: exit 1 on any failing file
//   node loops/typecheck.mjs --failing        every file with an error, sorted, list or not
//   node loops/typecheck.mjs --tsc <path>     another tsc (a test runs this checkout's
//                                              on a temp folder with no node_modules)
// The strict pass (RISA-1908): the contexts on tsconfig.json's strictContexts key also
// type-check their .ts files under --strict --noImplicitAny, a second tsc run; a context
// whose .ts files all pass and isn't listed is named to add, so the list only grows.
// The root is the current folder; tsc runs there as `tsc -p tsconfig.json --pretty false`.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MAP_PATH, contextOf, loadMap } from "./context-map.mjs";
import { isMain } from "./shared/is-main.mjs";

/** One tsc error line: `path(line,col): error TSnnnn: message`. */
const ERROR = /^(.+?)\(\d+,\d+\): error TS\d+:/;

/**
 * tsc's output (--pretty false) grouped by file: each error line under its path, an
 * indented continuation line kept with the error it follows. Other lines are dropped.
 * @param {string} output
 * @returns {Map<string, string[]>} path -> its error lines, in tsc's order
 */
export function parseErrors(output) {
  /** @type {Map<string, string[]>} */
  const errors = new Map();
  /** @type {string[] | null} */
  let last = null;
  for (const line of output.split(/\r?\n/)) {
    const m = ERROR.exec(line);
    if (m) {
      const path = m[1] ?? "";
      const lines = errors.get(path) ?? [];
      errors.set(path, lines);
      lines.push(line);
      last = lines;
    } else if (last && /^\s+\S/.test(line)) last.push(line);
    else last = null;
  }
  return errors;
}

/**
 * The check's verdict: `failing`, the files with errors that checkJsSkip doesn't list;
 * `stale`, the listed files with no error or that no longer exist. Both sorted.
 * @param {Map<string, string[]>} errors parseErrors' result
 * @param {string[]} skip checkJsSkip
 * @param {(path: string) => boolean} exists
 * @returns {{ failing: string[], stale: string[] }}
 */
export function judge(errors, skip, exists) {
  const listed = new Set(skip);
  const failing = [...errors.keys()].filter((p) => !listed.has(p)).sort();
  const stale = [...listed].filter((p) => !errors.has(p) || !exists(p)).sort();
  return { failing, stale };
}

/**
 * The strict pass's verdict. `failing`: the .ts files in a listed context with a strict
 * error; `unmarked`: contexts not listed with no strict error in any of their .ts files
 * (add them to strictContexts); `unknown`: listed names the map doesn't define. Sorted.
 * @param {Map<string, string[]>} errors parseErrors' result of the strict run
 * @param {string[]} strict strictContexts
 * @param {(path: string) => string | undefined} contextOfFile
 * @param {string[]} contexts every context name in the map
 * @returns {{ failing: string[], unmarked: string[], unknown: string[] }}
 */
export function judgeStrict(errors, strict, contextOfFile, contexts) {
  const listed = new Set(strict);
  const known = new Set(contexts);
  const failedContexts = new Set();
  /** @type {string[]} */
  const failing = [];
  for (const path of errors.keys()) {
    if (!path.endsWith(".ts")) continue;
    const c = contextOfFile(path);
    if (c === undefined) continue;
    failedContexts.add(c);
    if (listed.has(c)) failing.push(path);
  }
  const unmarked = contexts.filter((c) => !listed.has(c) && !failedContexts.has(c)).sort();
  const unknown = [...listed].filter((c) => !known.has(c)).sort();
  return { failing: failing.sort(), unmarked, unknown };
}

/**
 * The strict run in ROOT: its failing lines (empty when it passes).
 * @param {string} root
 * @param {string} tsc
 * @param {string[]} strict strictContexts
 * @returns {string[]}
 */
function strictPass(root, tsc, strict) {
  /** @type {import("./context-map.mjs").ContextMap} */
  let map;
  try {
    map = loadMap(root);
  } catch (e) {
    return [`typecheck: ${/** @type {Error} */ (e).message}`];
  }
  const r = spawnSync(tsc, ["-p", "tsconfig.json", "--pretty", "false", "--strict", "--noImplicitAny"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const output = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  const errors = parseErrors(output);
  if (r.status !== 0 && !errors.size) return [`typecheck: the strict tsc run exited ${r.status}`];
  const { failing, unmarked, unknown } = judgeStrict(
    errors,
    strict,
    (p) => contextOf(map, p),
    map.contexts.map((c) => c.name),
  );
  const lines = failing.flatMap((p) => errors.get(p) ?? []);
  for (const p of failing)
    lines.push(`typecheck: ${p} fails --strict --noImplicitAny in a strict context: fix the types`);
  for (const c of unmarked)
    lines.push(`typecheck: context ${c} passes strict: add it to strictContexts in tsconfig.json`);
  for (const c of unknown)
    lines.push(`typecheck: strictContexts names ${c}, which the context map doesn't define`);
  return lines;
}

/**
 * The command in ROOT: its lines and exit code.
 * @param {string} root
 * @param {{ tsc?: string, failingOnly?: boolean }} [opts]
 * @returns {{ lines: string[], code: number }}
 */
export function typecheck(
  root,
  { tsc = join(root, "node_modules", ".bin", "tsc"), failingOnly = false } = {},
) {
  if (!existsSync(tsc)) return { lines: ["typecheck: tsc is not installed: run pnpm install"], code: 1 };
  let skip;
  /** @type {string[] | undefined} */
  let strict;
  try {
    const config = JSON.parse(readFileSync(join(root, "tsconfig.json"), "utf8"));
    skip = Array.isArray(config.checkJsSkip) ? config.checkJsSkip.map(String) : [];
    if (config.strictContexts !== undefined)
      strict = Array.isArray(config.strictContexts) ? config.strictContexts.map(String) : [];
  } catch (e) {
    return { lines: [`typecheck: can't read tsconfig.json: ${/** @type {Error} */ (e).message}`], code: 1 };
  }
  const r = spawnSync(tsc, ["-p", "tsconfig.json", "--pretty", "false"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const output = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  const errors = parseErrors(output);
  if (r.status !== 0 && !errors.size) {
    const why = r.error
      ? `typecheck: tsc didn't run: ${r.error.message}`
      : `typecheck: tsc exited ${r.status}`;
    return { lines: [...output.trimEnd().split("\n").filter(Boolean), why], code: 1 };
  }
  if (failingOnly) return { lines: [...errors.keys()].sort(), code: 0 };
  const { failing, stale } = judge(errors, skip, (p) => existsSync(join(root, p)));
  const lines = failing.flatMap((p) => errors.get(p) ?? []);
  for (const p of stale) lines.push(`typecheck: ${p} is on checkJsSkip and passes: remove it`);
  const strictFailed =
    strict !== undefined || existsSync(join(root, MAP_PATH)) ? strictPass(root, tsc, strict ?? []) : null;
  if (strictFailed) lines.push(...strictFailed);
  if (failing.length) {
    const n = failing.length;
    lines.push(
      `typecheck: ${n} file${n === 1 ? "" : "s"} fail: fix the types (checkJsSkip only shrinks; see AGENTS.md, Checks)`,
    );
    return { lines, code: 1 };
  }
  if (strictFailed?.length) return { lines, code: 1 };
  lines.push(`typecheck: no file fails (${skip.length} on checkJsSkip)`);
  return { lines, code: 0 };
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--tsc");
  const tsc = at >= 0 ? args[at + 1] : undefined;
  if (at >= 0 && !tsc) {
    console.error("usage: typecheck.mjs [--failing] [--tsc <path>]");
    process.exit(2);
  }
  const { lines, code } = typecheck(process.cwd(), { tsc, failingOnly: args.includes("--failing") });
  for (const line of lines) console.log(line);
  process.exit(code);
}
