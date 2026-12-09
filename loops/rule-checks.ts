// rule-checks.ts: two of Risa's rules as checks (RISA-2332): no runtime dependencies,
// and every test file beside something it names. Each check returns its failures.
//   node loops/rule-checks.ts
//     Both on the current checkout (its tracked files), one `<check>: <path>: <why>`
//     line per failure. Exit 1 on a failure, 2 when the repo can't be read.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { isMain } from "./is-main.mjs";

export type Failure = { check: "runtime-deps" | "tests-beside"; path: string; why: string };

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
    code = runCheck();
  } catch (e) {
    console.error(`rules check: could not run: ${(e as Error).message}`);
    code = 2;
  }
  process.exit(code);
}
