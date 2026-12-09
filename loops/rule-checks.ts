// rule-checks.ts: two of Risa's rules as checks (RISA-2332): no runtime dependencies,
// and every test file beside something it names. Each check returns its failures.
//   node loops/rule-checks.ts
//     Both on the current checkout (its tracked files), one `<check>: <path>: <why>`
//     line per failure. Exit 1 on a failure, 2 when the repo can't be read.
//   node loops/rule-checks.ts --project   (`risa rules`)
//     The current directory's configured project (RISA-2328): both checks (no exceptions
//     list), the line limit (checks.lineLimit, against branches.trunk) and the swallowed-catch
//     rule through the project's own ESLint (rule-lint.ts), each skipped when checks.off names it,
//     a skip said on its own line. Exit 1 on a failure, 2 on a config problem or a git one.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { configIn, lineLimit, loadConfigOrExit } from "./config.mjs";
import { isMain } from "./is-main.mjs";
import { checkRepo } from "./line-limit.mjs";
import { projectLint, type LintOptions } from "./rule-lint.ts";

export type Failure = {
  check: "runtime-deps" | "tests-beside" | "line-limit" | "silent-catch";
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
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
};

/** Test files Risa's own run skips: each names nothing of its own folder. */
export const RISA_EXCEPTIONS: readonly string[] = [
  "backlog/origin.test.mjs",
  "loops/dispatch/dispatch-backlog-outage.test.mjs",
  "loops/dispatch/dispatch-code.test.mjs",
  "loops/dispatch/dispatch-drain.test.mjs",
  "loops/dispatch/dispatch-headless.test.mjs",
  "loops/dispatch/dispatch-home.test.mjs",
  "loops/dispatch/dispatch-items-landed.test.mjs",
  "loops/dispatch/dispatch-lock.test.mjs",
  "loops/dispatch/dispatch-no-row.test.mjs",
  "loops/dispatch/dispatch-outage-check.test.mjs",
  "loops/dispatch/dispatch-outside-repo.test.mjs",
  "loops/dispatch/dispatch-published.test.mjs",
  "loops/dispatch/dispatch-release.test.mjs",
  "loops/dispatch/dispatch-requests.test.mjs",
  "loops/dispatch/dispatch-restart.test.mjs",
  "loops/dispatch/dispatch-superseded.test.mjs",
  "loops/dispatch/dispatch-unblock.test.mjs",
  "loops/dispatch/dispatch-wake.test.mjs",
  "loops/dispatch/dispatch-watcher.test.mjs",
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
    .filter((file: string) => file && !RISA_EXCEPTIONS.includes(file) && existsSync(join(repo, file)));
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
    code = process.argv.slice(2).includes("--project") ? await runProject() : runCheck();
  } catch (e) {
    console.error(`rules check: could not run: ${(e as Error).message}`);
    code = 2;
  }
  process.exit(code);
}
