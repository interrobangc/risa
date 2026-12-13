// loops/checks/node-modules-ts.ts: the node_modules guard of rule-checks.ts (RISA-1938,
// RISA-3592): no module a project runs from node_modules (package.json's exports, the tooling
// lint and tests, the modules Risa's shell scripts start) reaching a .ts file, through its
// imports or a module it starts by a built path (RISA-2654); and what those shell starts
// reach, which modules:check keeps as plain JS (RISA-2615).
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, posix, relative } from "node:path";
import { reachable } from "../test-support/test-backlog-files.mjs";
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

/**
 * The modules FILE (absolute) starts by a path it builds (RISA-2654): a `join(`, `resolve(` or
 * `new URL(` call whose last string literal is a .mjs or .ts file, its literals joined from
 * FILE's folder; absolute paths, sorted, each once, only files in REPO. None when FILE names
 * ts-hook.mjs: it preloads the hook for what it starts (RISA-2854, RISA-3602).
 */
export function spawnedModules(file: string, repo: string): string[] {
  const text = readFileSync(file, "utf8");
  if (text.includes("ts-hook.mjs")) return [];
  // A comment's line is prose, not a start.
  const code = text
    .split("\n")
    .filter((line: string) => !/^\s*(?:\/\/|\/?\*)/.test(line))
    .join("\n");
  const found = new Set<string>();
  for (const [, args] of code.matchAll(BUILT_PATH)) {
    const parts = [...args!.matchAll(/(["'])([^"'\n]*)\1/g)].map((m) => m[2]!);
    if (!/\.(?:mjs|ts)$/.test(parts.at(-1) ?? "")) continue;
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
    const files = [...reachable([start], repo)].filter((f) => !out.has(f));
    for (const f of files) out.set(f, chain);
    for (const f of files)
      for (const next of spawnedModules(f, repo))
        if (!out.has(next)) todo.push([next, `${chain}starts ${relative(repo, next)}, which `]);
  }
  return out;
}

const NO_STRIP = "Node won't strip its types under node_modules";

/**
 * The files (paths from REPO) the modules SCRIPTS start reach or start in turn, each to the
 * first such start (a "./"-led root) reaching it: plain JS a shell script needs (RISA-2615).
 */
export function shellReached(repo: string, scripts = NODE_MODULES_SCRIPTS): Map<string, string> {
  const out = new Map<string, string>();
  for (const root of shellStarts(repo, scripts).starts)
    if (existsSync(join(repo, root)))
      for (const file of startReach(root, repo).keys())
        if (!out.has(relative(repo, file))) out.set(relative(repo, file), root);
  return out;
}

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
export function shellStarts(
  repo: string,
  scripts = NODE_MODULES_SCRIPTS,
): { starts: string[]; missing: string[] } {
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
 * starts by path is followed too (startReach), the failure naming the root (RISA-2654).
 */
export function nodeModulesTs(repo: string, scripts = NODE_MODULES_SCRIPTS): Failure[] {
  const fail = (path: string, why: string): Failure => ({ check: "node-modules-ts", path, why });
  const { starts, missing } = shellStarts(repo, scripts);
  const failures = missing.map((script) => fail(script, "is missing"));
  if (!starts.length && !missing.length)
    failures.push(fail(scripts.map(([s]) => s).join(" "), "name no module: the pattern is stale"));
  for (const root of new Set([...packageRoots(repo), ...starts])) {
    if (!existsSync(join(repo, root))) {
      failures.push(fail(root, "is missing"));
      continue;
    }
    for (const [file, chain] of startReach(root, repo))
      if (file.endsWith(".ts"))
        failures.push(fail(root, `${chain}reaches ${relative(repo, file)}: ${NO_STRIP}`));
  }
  return failures;
}
