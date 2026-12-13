// loops/checks/node-modules-ts.ts: the node_modules guard of rule-checks.ts (RISA-1938,
// RISA-3592): no module a project runs from node_modules (package.json's exports, the tooling
// lint and tests, the modules Risa's shell scripts start) reaching a .ts file, through its
// imports or a module it starts by a built path (RISA-2654). A door (new-modules.ts DOORS)
// that loads the ts hook ends the walk (mjs-to-ts).
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { relativeImports } from "../test-support/test-backlog-files.mjs";
import { DOORS } from "./new-modules.ts";
import type { Failure } from "./rule-checks.ts";

/** The shell scripts a project may run from node_modules, and the folder variable each starts modules through. */
export const NODE_MODULES_SCRIPTS: readonly (readonly [string, string])[] = [
  ["loops/shared/lib.sh", "loops_lib_dir"],
  ["loops/lease.sh", "loops_lib_dir"],
  ["loops/check-hook.sh", "here"],
];

/**
 * The modules TEXT starts through $VARIABLE (the loops folder), as "./"-led paths from the
 * root, a "../" resolved from loops/; sorted, each once.
 */
export function scriptStarts(text: string, variable: string): string[] {
  const v = String.raw`\$\{?${variable}\}?`;
  // `$var/x.mjs`, or `$(cd "$var" && pwd)/x.mjs`, quoted or not (RISA-2654).
  const re = new RegExp(
    String.raw`(?:${v}|\$\(\s*cd\s+"?${v}"?\s*&&\s*pwd\s*\)"?)/([\w./-]+\.(?:mjs|ts))(?![\w.])`,
    "g",
  );
  return [...new Set([...text.matchAll(re)].map((m) => `./${posix.normalize(`loops/${m[1]}`)}`))].sort();
}

const BUILT_PATH = /\b(?:join|resolve|new\s+URL)\(([^()]*)\)/g;
const HOOK = /TS_HOOK|ts-hook\.mjs/;

/** CODE's statement (the text between `;`s) around [AT, END). */
const statementAt = (code: string, at: number, end = at): { text: string; from: number } => {
  const from = code.lastIndexOf(";", at - 1) + 1;
  const to = code.indexOf(";", end);
  return { text: code.slice(from, to < 0 ? code.length : to), from };
};

/**
 * Whether the start built at [AT, END) in CODE runs after the ts-hook preload (RISA-2854,
 * RISA-3602, RISA-3723): its statement, or its own line (a trailing comment), names TS_HOOK or
 * ts-hook.mjs; or it sets a `const NAME` whose every other statement naming NAME names the
 * hook; or the statement right before it is an `import(` of ts-hook.mjs.
 */
function hookedStart(code: string, at: number, end: number): boolean {
  const { text, from } = statementAt(code, at, end);
  const lineEnd = code.indexOf("\n", at);
  const line = code.slice(code.lastIndexOf("\n", at - 1) + 1, lineEnd < 0 ? code.length : lineEnd);
  if (HOOK.test(text) || HOOK.test(line)) return true;
  const name = /\bconst\s+([A-Za-z_$][\w$]*)\s*=/.exec(text)?.[1];
  if (name) {
    const named = new RegExp(String.raw`(?<![\w$])${name.replace(/\$/g, "\\$")}(?![\w$])`);
    const uses: string[] = [];
    let pos = 0;
    for (const s of code.split(";")) {
      if (pos !== from && named.test(s)) uses.push(s);
      pos += s.length + 1;
    }
    if (uses.length && uses.every((s) => HOOK.test(s))) return true;
  }
  const before = from > 0 ? statementAt(code, from - 1).text : "";
  return /\bimport\(/.test(before) && before.includes("ts-hook.mjs");
}

/** FILE's text without its comment lines: those are prose. */
const codeOf = (file: string): string =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter((line: string) => !/^\s*(?:\/\/|\/?\*)/.test(line))
    .join("\n");

/** Whether FILE (absolute) loads the ts hook by an `import(` or `require(`, as a door does. */
const loadsHook = (file: string): boolean =>
  /\b(?:import|require)\(\s*["']\.\/commands\/ts-hook\.mjs["']/.test(codeOf(file));

/** The files in REPO reached from START by import, none past a node_modules door that loads the hook. */
function importReach(start: string, repo: string): Set<string> {
  const seen = new Set<string>();
  const todo = [start];
  while (todo.length) {
    const file = todo.pop()!;
    if (seen.has(file) || !existsSync(file)) continue;
    seen.add(file);
    if (DOORS[relative(repo, file)]?.kind === "node_modules" && loadsHook(file)) continue;
    for (const spec of relativeImports(file)) {
      const next = resolve(dirname(file), spec);
      if (next.startsWith(resolve(repo) + sep)) todo.push(next);
    }
  }
  return seen;
}

/**
 * The modules FILE (absolute) starts by a path it builds (RISA-2654): a `join(`, `resolve(` or
 * `new URL(` call whose last string literal is a .mjs or .ts file, its literals joined from
 * FILE's folder; absolute paths, sorted, each once, only files in REPO. None for a start after
 * the ts-hook preload (hookedStart): Node strips its types.
 */
export function spawnedModules(file: string, repo: string): string[] {
  const code = codeOf(file);
  const found = new Set<string>();
  for (const m of code.matchAll(BUILT_PATH)) {
    const parts = [...m[1]!.matchAll(/(["'])([^"'\n]*)\1/g)].map((p) => p[2]!);
    if (!/\.(?:mjs|ts)$/.test(parts.at(-1) ?? "")) continue;
    if (hookedStart(code, m.index, m.index + m[0].length)) continue;
    const path = join(dirname(file), ...parts);
    if (path.startsWith(join(repo, "/")) && existsSync(path) && statSync(path).isFile()) found.add(path);
  }
  return [...found].sort();
}

/**
 * The files ROOT (a path from REPO) reaches by import or by a start (spawnedModules), each
 * followed once: absolute path to the chain of starts on the way ("" for an import of ROOT's own).
 */
export function startReach(root: string, repo: string): Map<string, string> {
  const out = new Map<string, string>();
  const todo: [string, string][] = [[join(repo, root), ""]];
  while (todo.length) {
    const [start, chain] = todo.shift()!;
    const files = [...importReach(start, repo)].filter((f) => !out.has(f));
    for (const f of files) out.set(f, chain);
    for (const f of files)
      for (const next of spawnedModules(f, repo))
        if (!out.has(next)) todo.push([next, `${chain}starts ${relative(repo, next)}, which `]);
  }
  return out;
}

const NO_STRIP = "Node won't strip its types under node_modules";

/** The guard's roots in REPO: package.json's exports without `*`, the tooling lint and tests. */
const packageRoots = (repo: string): string[] => {
  const pkgPath = join(repo, "package.json");
  const pkg = (existsSync(pkgPath) ? JSON.parse(readFileSync(pkgPath, "utf8")) : {}) as {
    exports?: Record<string, string>;
  };
  return [
    ...Object.values(pkg.exports ?? {})
      .map(String)
      .filter((p) => !p.includes("*")),
    "./loops/tooling-lint.mjs",
    "./loops/tooling-tests.mjs",
  ];
};

/** The modules SCRIPTS in REPO start (sorted), and the scripts missing. */
function shellStarts(repo: string, scripts = NODE_MODULES_SCRIPTS): { starts: string[]; missing: string[] } {
  const starts = new Set<string>();
  const missing: string[] = [];
  for (const [script, variable] of scripts) {
    const path = join(repo, script);
    if (!existsSync(path)) missing.push(script);
    else for (const s of scriptStarts(readFileSync(path, "utf8"), variable)) starts.add(s);
  }
  return { starts: [...starts].sort(), missing };
}

/**
 * A failure per root in REPO that a missing file or a reach into a .ts file breaks under
 * node_modules (RISA-1938, RISA-3592): package.json's exports without `*`, the tooling lint and
 * tests, and the modules SCRIPTS start, read from their text so the list can't go stale; a
 * missing script, or scripts that start nothing (a stale pattern), fail too. A module a root
 * starts by path is followed too (startReach), the failure naming the root (RISA-2654). While
 * loops/shared/lib.sh holds the hook block (it names NODE_OPTIONS and ts-hook.mjs), the
 * scripts' starts preload the hook, so only their being missing is checked (RISA-2615).
 * A node_modules door beside its .ts fails when it loads no hook.
 */
export function nodeModulesTs(repo: string, scripts = NODE_MODULES_SCRIPTS): Failure[] {
  const fail = (path: string, why: string): Failure => ({ check: "node-modules-ts", path, why });
  const { starts, missing } = shellStarts(repo, scripts);
  const failures = missing.map((script) => fail(script, "is missing"));
  if (!starts.length && !missing.length)
    failures.push(fail(scripts.map(([s]) => s).join(" "), "name no module: the pattern is stale"));
  const lib = join(repo, "loops", "shared", "lib.sh");
  const libText = existsSync(lib) ? readFileSync(lib, "utf8") : "";
  const hooked = libText.includes("NODE_OPTIONS") && libText.includes("ts-hook.mjs");
  const roots = packageRoots(repo);
  for (const root of new Set([...roots, ...starts])) {
    if (!existsSync(join(repo, root))) {
      failures.push(fail(root, "is missing"));
      continue;
    }
    if (hooked && !roots.includes(root)) continue;
    for (const [file, chain] of startReach(root, repo))
      if (file.endsWith(".ts"))
        failures.push(fail(root, `${chain}reaches ${relative(repo, file)}: ${NO_STRIP}`));
  }
  for (const [door, { kind }] of Object.entries(DOORS)) {
    const path = join(repo, door);
    if (kind !== "node_modules" || !existsSync(path) || !existsSync(path.replace(/\.mjs$/, ".ts"))) continue;
    if (!loadsHook(path))
      failures.push(
        fail(door, "is a door with no ts hook: Node won't strip its .ts's types under node_modules"),
      );
  }
  return failures;
}
