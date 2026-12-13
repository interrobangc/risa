// loops/checks/rule-checks.ts: the rules on Risa's own tree as checks (RISA-2332): no runtime
// dependencies, every test file beside something it names, (RISA-3662) tests starting child
// processes through runGroup, a ratchet against the merge base with main, (RISA-3592) no
// module a project runs from node_modules reaching a .ts file, and (RISA-2822) no require()d
// module whose import graph holds a top-level await (require-async.ts). Each check returns its failures.
//   node loops/checks/rule-checks.ts
//     All five on the current checkout (its tracked files), one `<check>: <path>: <why>`
//     line per failure; with neither origin/main nor main the ratchet is skipped, said on
//     its own line. Exit 1 on a failure, 2 when the repo can't be read.
//   node loops/checks/rule-checks.ts --project   (`risa rules`)
//     The current directory's configured project (RISA-2328): both checks (no exceptions
//     list), the line limit (checks.lineLimit, against branches.trunk) and the swallowed-catch
//     rule through the project's own ESLint (checks/rule-lint.ts), each skipped when checks.off names it,
//     a skip said on its own line. Exit 1 on a failure, 2 on a config problem or a git one.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, posix, relative } from "node:path";
import { configIn, lineLimit, loadConfigOrExit } from "../config/config.mjs";
import { isMain } from "../shared/is-main.mjs";
import { reachable } from "../test-support/test-backlog-files.mjs";
import { firstRef } from "./git-refs.ts";
import { checkRepo } from "./line-limit.ts";
import { requireAsync } from "./require-async.ts";
import { projectLint, type LintOptions } from "./rule-lint.ts";

export type Failure = {
  check:
    | "runtime-deps"
    | "tests-beside"
    | "line-limit"
    | "silent-catch"
    | "raw-child"
    | "node-modules-ts"
    | "require-async";
  path: string;
  why: string;
};

/** What projectChecks reads of a valid config. */
type ProjectConfig = {
  branches: { trunk: string };
  checks?: { off?: readonly string[]; lineLimit?: number };
};

/** A project check that didn't run, and why. */
export type Skip = { check: Failure["check"]; why: string };

type Package = {
  exports?: Record<string, string>;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
};

/** Test files Risa's own run skips: each names nothing of its own folder. */
export const RISA_EXCEPTIONS: readonly string[] = [
  "backlog/origin.test.mjs",
  "loops/commands/arms-hotfix.test.mjs",
  "loops/backlog-lock.test.mjs",
  "loops/commands/bin-risa.test.mjs",
  "loops/card-switches.test.mjs",
  "loops/context-headless.test.mjs",
  "loops/dev-sync.test.mjs",
  "loops/dispatch/dispatch-home.test.mjs",
  "loops/dispatch/dispatch-items-landed.test.mjs",
  "loops/dispatch/dispatch-published.test.mjs",
  "loops/dispatch/dispatch-release.test.mjs",
  "loops/dispatch/dispatch-restart.test.mjs",
  "loops/dispatch/dispatch-wake.test.mjs",
  "loops/headless-hooks.test.mjs",
  "loops/heartbeat-ask.test.mjs",
  "loops/json-types-fleet.test.mjs",
  "loops/land-install-log.test.mjs",
  "loops/shared/is-main-guards.test.mjs",
  "loops/land-causes.test.mjs",
  "loops/land-queue-finish.test.mjs",
  "loops/land-queue-hot.test.mjs",
  "loops/land-rerun.test.mjs",
  "loops/land-resume.test.mjs",
  "loops/land-services.test.mjs",
  "loops/land-store.test.mjs",
  "loops/land-to-test.test.mjs",
  "loops/land-tooling-record.test.mjs",
  "loops/land-unsynced-sync-instead.test.mjs",
  "loops/land-unsynced-sync.test.mjs",
  "loops/land-unsynced-worktree.test.mjs",
  "loops/land-unsynced.test.mjs",
  "loops/checks/line-limit-land.test.mjs",
  "loops/mktemp-template.test.mjs",
  "loops/open-session-carry.test.mjs",
  "loops/planning-readers.test.mjs",
  "loops/pr-codex-ask.test.mjs",
  "loops/pr-queue.test.mjs",
  "loops/prompt-blocked-wait.test.mjs",
  "loops/prompt-store.test.mjs",
  "loops/prompt-watches.test.mjs",
  "loops/rotate-self-sessions.test.mjs",
  "loops/rotate-self.test.mjs",
  "loops/rotate-standing.test.mjs",
  "loops/scratch-tests.test.mjs",
  "loops/serve-cwd.test.mjs",
  "loops/serve-typegen-lock.test.mjs",
  "loops/sessions-caller-adopt.test.mjs",
  "loops/shared-names.test.mjs",
  "loops/sync-plans-quiet.test.mjs",
  "loops/sync-plans-trunk-config.test.mjs",
  "loops/sync-plans.test.mjs",
  "loops/sessions/tend.test.mjs",
  "loops/silent-catches.test.mjs",
  "loops/slice-config-env.test.mjs",
  "loops/watch-handback.test.mjs",
  "loops/watch-headless.test.mjs",
  "loops/watch-lost-handoff.test.mjs",
  "loops/watch-noop-handoff.test.mjs",
];

/** A failure per package PKG makes a project install: any but an optional peer. */
export function runtimeDeps(pkg: Package): Failure[] {
  const fail = (field: string, name: string): Failure => ({
    check: "runtime-deps",
    path: "package.json",
    why: `${field} names ${name}`,
  });
  return [
    ...Object.keys(pkg.dependencies ?? {}).map((name) => fail("dependencies", name)),
    ...Object.keys(pkg.optionalDependencies ?? {}).map((name) => fail("optionalDependencies", name)),
    ...Object.keys(pkg.peerDependencies ?? {})
      .filter((name) => pkg.peerDependenciesMeta?.[name]?.optional !== true)
      .map((name) => fail("peerDependencies (not optional)", name)),
  ];
}

const TEST_FILE = /\.test\.(mjs|ts|js)$/;
// A `./name` path (not the tail of `../name`, nor a folder on the way to a deeper file),
// or a quoted `name.ext`.
const NAMED = [/(?<![.\w])\.\/([\w.-]+)(?![\w./-])/g, /["'`]([\w.-]+\.\w+)["'`]/g];

/** Whether TEXT names a file of DIR other than SELF. */
const namesSibling = (text: string, dir: string, self: string): boolean =>
  NAMED.some((pattern) =>
    [...text.matchAll(pattern)].some(([, name]) => {
      if (name === undefined || name === self) return false;
      const path = join(dir, name);
      return existsSync(path) && statSync(path).isFile();
    }),
  );

/** A failure per test file of FILES (paths in REPO) naming no other file of its folder. */
export function testsBeside(repo: string, files: readonly string[]): Failure[] {
  return files
    .filter((file) => TEST_FILE.test(file))
    .filter(
      (file) =>
        !namesSibling(readFileSync(join(repo, file), "utf8"), join(repo, dirname(file)), basename(file)),
    )
    .map((path) => ({ check: "tests-beside", path, why: "names no other file of its own folder" }));
}

const STARTERS = ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"];
const STARTER = STARTERS.join("|");
const CP = String.raw`["'](?:node:)?child_process["']`;
const MARKER = /\/\/\s*raw-child:\s*\S/;
const escape = (name: string): string => name.replace(/\$/g, "\\$");
const KEEP_STRING = /^(?:node:)?child_process$/;
const BEFORE_REGEX = new Set([
  "return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw",
  "instanceof", "yield", "await",
]); // prettier-ignore

/**
 * TEXT with the contents of its string literals (but a bare child_process specifier), its
 * template literals' text (not their `${}` expressions), its regex literals and its comments
 * (but a `// raw-child:` marker) blanked to spaces, newlines kept, so a launch written as
 * fixture text or prose isn't read as code and each line keeps its number (RISA-3667).
 */
export function stripLiterals(text: string): string {
  const out = text.split("");
  const n = text.length;
  const blank = (from: number, to: number) => {
    for (let k = from; k < Math.min(to, n); k++) if (out[k] !== "\n") out[k] = " ";
  };
  // The last significant index before I in the stripped text, and the word ending there.
  const back = (i: number): number => {
    let j = i - 1;
    while (j >= 0 && /\s/.test(out[j]!)) j--;
    return j;
  };
  const wordAt = (j: number): { word: string; from: number } => {
    let k = j;
    while (k >= 0 && /[\w$]/.test(out[k]!)) k--;
    return { word: out.slice(k + 1, j + 1).join(""), from: k + 1 };
  };
  // Whether the `)` at J closes an `if`, `while`, `for` or `with` head (so a statement follows).
  const closesHead = (j: number): boolean => {
    let depth = 0;
    let k = j;
    for (; k >= 0; k--) {
      if (out[k] === ")") depth++;
      else if (out[k] === "(" && --depth === 0) break;
    }
    const w = back(k);
    if (k < 0 || w < 0 || !/[\w$]/.test(out[w]!)) return false;
    const { word, from } = wordAt(w);
    if (word === "await") {
      const f = back(from);
      return f >= 0 && wordAt(f).word === "for";
    }
    return ["if", "while", "for", "with"].includes(word);
  };
  // Whether a `/` at I starts a regex: after an operator, a punctuator, a keyword or a `)`
  // closing a statement head; not after a value (a name, a number, `x++`, a `)` or a `]`).
  const regexAt = (i: number): boolean => {
    const j = back(i);
    if (j < 0) return true;
    const c = out[j]!;
    if (/[\w$]/.test(c)) return BEFORE_REGEX.has(wordAt(j).word);
    if ((c === "+" || c === "-") && out[j - 1] === c) return false;
    if (c === ")") return closesHead(j);
    return !/[\]"'`]/.test(c);
  };
  // Scans template text from I; the index after its closing backtick or its `${`, and which.
  const template = (i: number): { at: number; expr: boolean } => {
    const start = i;
    while (i < n) {
      const c = text[i];
      if (c === "\\") i += 2;
      else if (c === "`") return (blank(start, i), { at: i + 1, expr: false });
      else if (c === "$" && text[i + 1] === "{") return (blank(start, i), { at: i + 2, expr: true });
      else i++;
    }
    blank(start, n);
    return { at: n, expr: false };
  };
  const depths: number[] = []; // open braces inside each enclosing template's `${}`
  let i = 0;
  const enter = (from: number) => {
    const t = template(from);
    i = t.at;
    if (t.expr) depths.push(0);
  };
  while (i < n) {
    const c = text[i]!;
    const next = text[i + 1];
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && text[j] !== c && text[j] !== "\n") j += text[j] === "\\" ? 2 : 1;
      if (!KEEP_STRING.test(text.slice(i + 1, j))) blank(i + 1, j);
      i = j + 1;
    } else if (c === "`") enter(i + 1);
    else if (c === "/" && next === "/") {
      let j = text.indexOf("\n", i);
      if (j < 0) j = n;
      if (!MARKER.test(text.slice(i, j))) blank(i, j);
      i = j;
    } else if (c === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      const j = end < 0 ? n : end + 2;
      blank(i, j);
      i = j;
    } else if (c === "/" && regexAt(i)) {
      let j = i + 1;
      let inClass = false;
      while (j < n && text[j] !== "\n" && (inClass || text[j] !== "/")) {
        if (text[j] === "\\") j++;
        else if (text[j] === "[") inClass = true;
        else if (text[j] === "]") inClass = false;
        j++;
      }
      // Unclosed on its line, it isn't a regex: leave it as code rather than blank a guess.
      if (j < n && text[j] === "/") {
        blank(i + 1, j);
        i = j + 1;
      } else i++;
    } else if (c === "{" && depths.length) {
      depths[depths.length - 1]!++;
      i++;
    } else if (c === "}" && depths.length) {
      if (depths[depths.length - 1] === 0) {
        depths.pop();
        enter(i + 1);
      } else {
        depths[depths.length - 1]!--;
        i++;
      }
    } else i++;
  }
  return out.join("");
}

/** The names TEXT binds child_process's starters to, and the names it binds the module to. */
const bindings = (text: string): { calls: string[]; spaces: string[] } => {
  const calls: string[] = [];
  const spaces: string[] = [];
  // `{ spawn, execFileSync as run }` (import) or `{ spawn, execFileSync: run }` (destructure).
  const named = (list: string) => {
    for (const part of list.split(",")) {
      const [from, to] = part
        .trim()
        .split(/\s+as\s+|\s*:\s*/)
        .map((s) => s.trim());
      if (from && STARTERS.includes(from)) calls.push(to || from);
    }
  };
  for (const [, clause] of text.matchAll(
    new RegExp(String.raw`import\s+(?!type\b)([^;]*?)\s+from\s*${CP}`, "g"),
  )) {
    const braces = /\{([^}]*)\}/.exec(clause!);
    if (braces) named(braces[1]!);
    const star = /\*\s*as\s+([\w$]+)/.exec(clause!);
    if (star) spaces.push(star[1]!);
    const def = /^\s*([\w$]+)\s*(?:,|$)/.exec(clause!);
    if (def) spaces.push(def[1]!);
  }
  const bound = new RegExp(
    String.raw`(?:const|let|var)\s+(\{[^}]*\}|[\w$]+)\s*=\s*(?:await\s+)?(?:require|import|process\.getBuiltinModule)\(\s*${CP}\s*\)`,
    "g",
  );
  for (const [, target] of text.matchAll(bound))
    if (target!.startsWith("{")) named(target!.slice(1, -1));
    else spaces.push(target!);
  return { calls, spaces };
};

/**
 * How many calls in TEXT (a test file) start a process through child_process itself, whatever
 * its import binds the starters to: a named or aliased import, a destructured require, dynamic
 * import or getBuiltinModule, a namespace or default import, or a call on one of those. A line
 * marked `// raw-child: <why>` isn't counted, nor anything in a string, template text, a regex
 * or a comment (stripLiterals).
 */
export function rawChildCount(source: string): number {
  const text = stripLiterals(source);
  const { calls, spaces } = bindings(text);
  const patterns = [
    ...calls.map((name) => new RegExp(String.raw`(?<![\w$.])${escape(name)}\s*\(`, "g")),
    ...spaces.map(
      (name) => new RegExp(String.raw`(?<![\w$.])${escape(name)}\s*\.\s*(?:${STARTER})\s*\(`, "g"),
    ),
    new RegExp(
      String.raw`(?:require|import|process\.getBuiltinModule)\(\s*${CP}\s*\)\s*\)?\s*\.\s*(?:${STARTER})\s*\(`,
      "g",
    ),
  ];
  let count = 0;
  for (const line of text.split("\n")) {
    if (MARKER.test(line)) continue;
    for (const pattern of patterns) count += [...line.matchAll(pattern)].length;
  }
  return count;
}

const SUPPORT = "loops/test-support/";
const gitOut = (repo: string, args: string[]): string =>
  execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/**
 * A failure per test file of FILES (paths in REPO, outside the test-support folder) starting
 * more child processes raw than it did at HEAD's merge base with origin/TRUNK, else TRUNK: a
 * new file with any, a changed one over its base count. `skipped` with neither ref.
 */
export function rawChild(
  repo: string,
  files: readonly string[],
  trunk = "main",
): { failures: Failure[]; skipped: boolean } {
  const ref = firstRef(repo, [`origin/${trunk}`, trunk]);
  if (!ref) return { failures: [], skipped: true };
  const base = gitOut(repo, ["merge-base", ref, "HEAD"]).trim();
  const atBase = new Set(gitOut(repo, ["ls-tree", "-r", "-z", "--name-only", base]).split("\0"));
  // The working tree against the base: a file the branch never touched keeps its count.
  const changed = new Set(gitOut(repo, ["diff", "--name-only", "-z", base, "--"]).split("\0"));
  const failures: Failure[] = [];
  for (const path of files) {
    if (!TEST_FILE.test(path) || path.startsWith(SUPPORT)) continue;
    if (atBase.has(path) && !changed.has(path)) continue;
    const count = rawChildCount(readFileSync(join(repo, path), "utf8"));
    if (!count) continue;
    const was = atBase.has(path) ? rawChildCount(gitOut(repo, ["show", `${base}:${path}`])) : 0;
    if (count <= was) continue;
    failures.push({
      check: "raw-child",
      path,
      why:
        `${count} raw child_process call(s), ${was} at the merge base with ${trunk}` +
        `${atBase.has(path) ? "" : " (a new file)"}: start it through runGroup ` +
        "(loops/test-support/test-temp.mjs), or mark a call kept with `// raw-child: <why>`",
    });
  }
  return { failures, skipped: false };
}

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
    .filter((line) => !/^\s*(?:\/\/|\/?\*)/.test(line))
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
  const pkg = (existsSync(pkgPath) ? JSON.parse(readFileSync(pkgPath, "utf8")) : {}) as Package;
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

/** REPO's files on disk that git tracks or could add (untracked, not ignored). */
const projectFiles = (repo: string): string[] =>
  execFileSync("git", ["-C", repo, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((file: string) => file && existsSync(join(repo, file)));

/**
 * Risa's file checks on the configured project REPO (CONFIG, valid): runtime dependencies,
 * tests beside their modules (no exceptions list), the line limit, the working tree counted,
 * and the swallowed-catch rule (ESLint from LINT's eslintFrom, else the project's own); each
 * skipped when `checks.off` names it, or when it has nothing to read.
 */
export async function projectChecks(
  repo: string,
  config: ProjectConfig,
  lint: Pick<LintOptions, "eslintFrom"> = {},
): Promise<{ failures: Failure[]; skipped: Skip[] }> {
  const off = new Set<string>(config.checks?.off ?? []);
  const failures: Failure[] = [];
  const skipped: Skip[] = [];
  const skip = (check: Failure["check"], why: string) => skipped.push({ check, why });
  if (off.has("runtime-deps")) skip("runtime-deps", "checks.off names it");
  else if (!existsSync(join(repo, "package.json"))) skip("runtime-deps", "no package.json");
  else failures.push(...runtimeDeps(JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as Package));
  if (off.has("tests-beside")) skip("tests-beside", "checks.off names it");
  else failures.push(...testsBeside(repo, projectFiles(repo)));
  if (off.has("line-limit")) skip("line-limit", "checks.off names it");
  else {
    const limit = lineLimit(config);
    const trunk = config.branches.trunk;
    const { pushed, skipped: noTrunk } = checkRepo(repo, limit, trunk);
    if (noTrunk) skip("line-limit", `no origin/${trunk} or ${trunk} to compare HEAD with`);
    for (const { path, lines } of pushed)
      failures.push({ check: "line-limit", path, why: `${lines} lines, past the ${limit}-line limit` });
  }
  if (off.has("silent-catch")) skip("silent-catch", "checks.off names it");
  else failures.push(...(await projectLint(repo, lint)));
  return { failures, skipped };
}

/** The project checks on the current directory's configured project. */
const runProject = async (): Promise<number> => {
  const repo = process.cwd();
  const { config } = loadConfigOrExit("rules check", { path: configIn(repo) ?? undefined })!;
  const { failures, skipped } = await projectChecks(repo, config as ProjectConfig);
  for (const { check, why } of skipped) console.log(`${check}: skipped: ${why}`);
  for (const { check, path, why } of failures) console.log(`${check}: ${path}: ${why}`);
  if (!failures.length) console.log("rules check: no failure");
  return failures.length ? 1 : 0;
};

/** The checks on the current checkout, Risa's exceptions skipped (tests-beside's only). */
const runCheck = (): number => {
  const repo = process.cwd();
  const tracked = execFileSync("git", ["-C", repo, "ls-files", "-z"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  // A tracked file deleted in the working tree is no test any more.
  const present = tracked.split("\0").filter((file: string) => file && existsSync(join(repo, file)));
  const files = present.filter((file: string) => !RISA_EXCEPTIONS.includes(file));
  const raw = rawChild(repo, present);
  if (raw.skipped) console.log("raw-child: skipped: no origin/main or main to compare HEAD with");
  const found = [
    ...runtimeDeps(JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as Package),
    ...testsBeside(repo, files),
    ...raw.failures,
    ...nodeModulesTs(repo),
    ...requireAsync(repo, present),
  ];
  for (const { check, path, why } of found) console.log(`${check}: ${path}: ${why}`);
  if (!found.length) console.log("rules check: no failure");
  return found.length ? 1 : 0;
};

if (isMain(import.meta.url)) {
  let code;
  try {
    code = process.argv.slice(2).includes("--project") ? await runProject() : runCheck();
  } catch (e) {
    console.error(`rules check: could not run: ${(e as Error).message}`);
    code = 2;
  }
  process.exit(code);
}
