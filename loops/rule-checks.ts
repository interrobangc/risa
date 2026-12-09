// rule-checks.ts: two of Risa's rules as checks (RISA-2332): no runtime dependencies,
// and every test file beside something it names. Each check returns its failures.
//   node loops/rule-checks.ts
//     Both on the current checkout (its tracked files), one `<check>: <path>: <why>`
//     line per failure. Exit 1 on a failure, 2 when the repo can't be read.
//   node loops/rule-checks.ts --project
//     The current directory's configured project: both checks (no exceptions) and the
//     line limit, each skipped when its name is in checks.off. Exit 2 on a config problem.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { configIn, lineLimit, loadConfigOrExit } from "./config.mjs";
import { isMain } from "./is-main.mjs";
import { checkRepo } from "./line-limit.mjs";

export type Failure = {
  check: "runtime-deps" | "tests-beside" | "line-limit";
  path: string;
  why: string;
};

type Package = {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
};

/** Test files Risa's own run skips: each names nothing of its own folder. */
export const RISA_EXCEPTIONS: readonly string[] = [
  "backlog/origin.test.mjs",
  "loops/dispatch/lander-model-callers.test.mjs",
  "loops/mktemp-template.test.mjs",
  "loops/sessions/tend.test.mjs",
  "loops/silent-catches.test.mjs",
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

/** The files of REPO git tracks or could add (untracked, not ignored), those on disk. */
const projectFiles = (repo: string): string[] =>
  execFileSync("git", ["-C", repo, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((file) => file && existsSync(join(repo, file)));

/** Risa's file checks on the configured project REPO, each skipped when `checks.off` names it. */
export function projectChecks(
  repo: string,
  config: { checks?: { off?: string[]; lineLimit?: number } } & Record<string, unknown>,
): Failure[] {
  const off = new Set(config.checks?.off ?? []);
  const found: Failure[] = [];
  if (!off.has("runtime-deps")) {
    const file = join(repo, "package.json");
    if (existsSync(file)) found.push(...runtimeDeps(JSON.parse(readFileSync(file, "utf8")) as Package));
  }
  if (!off.has("tests-beside")) found.push(...testsBeside(repo, projectFiles(repo)));
  if (!off.has("line-limit")) {
    const limit = lineLimit(config);
    for (const f of checkRepo(repo, limit).pushed)
      found.push({
        check: "line-limit",
        path: f.path,
        why: `${f.lines} lines, past the ${limit}-line limit`,
      });
  }
  return found;
}

/** The project checks on the current directory's configured project. */
const runProject = (): number => {
  const repo = process.cwd();
  const { config } = loadConfigOrExit("rules check", { path: configIn(repo) ?? undefined });
  const found = projectChecks(repo, config);
  for (const { check, path, why } of found) console.log(`${check}: ${path}: ${why}`);
  if (!found.length) console.log("rules check: no failure");
  return found.length ? 1 : 0;
};

/** Both checks on the current checkout, Risa's exceptions skipped. */
const runCheck = (): number => {
  const repo = process.cwd();
  const tracked = execFileSync("git", ["-C", repo, "ls-files", "-z"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  // A tracked file deleted in the working tree is no test any more.
  const files = tracked
    .split("\0")
    .filter((file) => file && !RISA_EXCEPTIONS.includes(file) && existsSync(join(repo, file)));
  const found = [
    ...runtimeDeps(JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as Package),
    ...testsBeside(repo, files),
  ];
  for (const { check, path, why } of found) console.log(`${check}: ${path}: ${why}`);
  if (!found.length) console.log("rules check: no failure");
  return found.length ? 1 : 0;
};

if (isMain(import.meta.url)) {
  let code;
  try {
    code = process.argv.includes("--project") ? runProject() : runCheck();
  } catch (e) {
    console.error(`rules check: could not run: ${(e as Error).message}`);
    code = 2;
  }
  process.exit(code);
}
