#!/usr/bin/env node
// `pnpm check:prompts`, the check by hand of a change to prompts' words (RISA-6000, the user's pick of
// 2026-12-30): the docs checks, then this, the tests that read the words, in place of the whole `pnpm check`.
// A landing still runs the whole suite on GitHub, beside its reviews, where it costs no time.
//
//   node checks/prompt-run.ts [<base>]
//       runs them on the checkout's changes since <base> (the trunk), uncommitted ones too; exit 2 on a diff that
//       is more than prompts' words and docs
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

import { GUARD_TESTS, guardTests, isDocsFile, pinTests } from "../check-plan.ts";
import { loadConfig } from "../config/config.ts";
import { importerTests } from "../importer-tests.ts";
import { isPromptText } from "../package-diff.ts";
import { isMain } from "../shared/is-main.mjs";

type Source = { file: string; text: string };

const TEST_FILE = /\.test\.mjs$/;
const MODULE = /\.(ts|mjs)$/;
/** A test named for what is composed from the words, and one of a brief, which reads those of its own folder. */
const OF_PROMPTS = /(prompt|persona)/;
const OF_BRIEFS = /brief/;
/** The guards of a file the change touches: the rest scan code, whatever a diff is. */
const GUARDS = GUARD_TESTS.filter((guard) => !guard.always);
/** The test helpers that render every prompt and brief, for the tests that judge their words. */
const RENDERS = /^loops\/test-support\/[^/]*render[^/]*$/;
/** The Markdown a module names beside itself, which is how every reader of a prompt's words finds them. */
const BESIDE = /new URL\("([^"]+\.md)", import\.meta\.url\)/g;

const reads = ({ file, text }: Source, words: string[]) =>
  [...text.matchAll(BESIDE)].some((m) => words.includes(posix.join(posix.dirname(file), m[1]!)));

/** The tests, of TESTS, that CHANGED needs where it is prompts' words and docs: MODULES are the code that may read them. */
export function promptTests(changed: string[], tests: Source[], modules: Source[]): string[] {
  const words = changed.filter(isPromptText);
  if (!words.length) return [];
  const files = tests.map((t) => t.file);
  const folders = new Set(words.map((file) => posix.dirname(file)));
  const named = (file: string) => {
    const name = posix.basename(file);
    return OF_PROMPTS.test(name) || (OF_BRIEFS.test(name) && folders.has(posix.dirname(file)));
  };
  const readers = modules.filter((m) => RENDERS.test(m.file) || reads(m, words)).map((m) => m.file);
  const picked = [
    ...guardTests(changed, files, GUARDS),
    ...pinTests(changed, tests),
    ...importerTests(readers, tests, false),
    ...files.filter(named),
  ];
  return [...new Set(picked)].sort();
}

/** git ARGS in DIR, its output's NUL-separated parts; null where it fails, git's own words then on stderr. */
function parts(dir: string, ...args: string[]): string[] | null {
  const r = spawnSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    maxBuffer: 64 << 20,
    stdio: ["ignore", "pipe", "inherit"],
  });
  if (r.error) console.error(`prompt-run: git couldn't run: ${r.error.message}`);
  return r.status === 0 ? r.stdout.split("\0").filter(Boolean) : null;
}

/** promptTests of CHANGED in the checkout at DIR; null where it is more than prompts' words and docs, or git can't say. */
export function promptRun(changed: string[], dir: string): string[] | null {
  if (!changed.some(isPromptText) || !changed.every((file) => isPromptText(file) || isDocsFile(file)))
    return null;
  const sources = parts(dir, "ls-files", "-z")
    ?.filter((file) => MODULE.test(file) && existsSync(join(dir, file)))
    .map((file) => ({ file, text: readFileSync(join(dir, file), "utf8") }));
  if (!sources) return null;
  const isTest = (s: Source) => TEST_FILE.test(s.file);
  return promptTests(
    changed,
    sources.filter(isTest),
    sources.filter((s) => !isTest(s)),
  );
}

if (isMain(import.meta.url)) {
  const dir = process.cwd();
  const from = process.argv[2] ?? `origin/${loadConfig().config.branches.trunk}`;
  const changed = parts(dir, "diff", "--name-only", "--no-renames", "-z", "--merge-base", from);
  const added = parts(dir, "ls-files", "-z", "--others", "--exclude-standard");
  const tests = changed && added ? promptRun([...changed, ...added], dir) : null;
  if (tests?.length) {
    const r = spawnSync("pnpm", ["exec", "vitest", "run", ...tests], { stdio: "inherit" });
    if (r.error) console.error(`prompt-run: pnpm couldn't run the tests: ${r.error.message}`);
    process.exit(r.status ?? 1);
  }
  console.error("prompt-run: not a change of prompts' words and docs alone: run the whole check");
  process.exit(2);
}
