#!/usr/bin/env node
// The short run of a change to prompts' words (RISA-6000, the user's pick of 2026-12-30): the tests that read
// them, in place of the whole suite. A break outside those files shows at the next full run.
//
//   node landing/prompt-run.ts [<base>]
//       runs them on the checkout's changes since <base> (the trunk): `pnpm check:prompts`; exit 2 on a diff that
//       is more than prompts' words and docs
//
// The landing's tooling gate (tip-checks.ts) runs the same tests of a diff that is prompts' words alone.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

import { GUARD_TESTS, guardTests, pinTests, promptsAlone } from "../check-plan.ts";
import { loadConfig } from "../config/config.ts";
import { importerTests } from "../importer-tests.ts";
import { isPromptText } from "../package-diff.ts";
import { isMain } from "../shared/is-main.mjs";
import { shellWord } from "../shared/rerun-words.ts";
import { exitOf, gitIn } from "./phase-run.ts";

type Source = { file: string; text: string };

const TEST_FILE = /\.test\.mjs$/;
const MODULE = /\.(ts|mjs)$/;
/** A test named for what is composed from the words, and one of a brief, which reads those of its own folder. */
const OF_PROMPTS = /(prompt|persona)/;
const OF_BRIEFS = /brief/;
/** The guards of a file the change touches: the rest scan code, whatever a diff is. */
const GUARDS = GUARD_TESTS.filter((guard) => !guard.always);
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
  const readers = modules.filter((m) => reads(m, words)).map((m) => m.file);
  const picked = [
    ...guardTests(changed, files, GUARDS),
    ...pinTests(changed, tests),
    ...importerTests(readers, tests, false),
    ...files.filter(named),
  ];
  return [...new Set(picked)].sort();
}

/**
 * The command that runs promptTests in the checkout at DIR, TESTFILE the project's `commands.testFile`; null where
 * CHANGED is more than prompts' words and docs, the project names no such command, or no test reads them: the whole
 * tests run then.
 */
export function promptRun(changed: string[], dir: string, testFile: string | undefined): string | null {
  if (!testFile || !promptsAlone(changed)) return null;
  const tracked = gitIn(dir)("ls-files", "-z")?.split("\0") ?? [];
  const sources = tracked
    .filter((file) => MODULE.test(file) && existsSync(join(dir, file)))
    .map((file) => ({ file, text: readFileSync(join(dir, file), "utf8") }));
  const isTest = (s: Source) => TEST_FILE.test(s.file);
  const picked = promptTests(
    changed,
    sources.filter(isTest),
    sources.filter((s) => !isTest(s)),
  );
  return picked.length ? `${testFile} ${picked.map(shellWord).join(" ")}` : null;
}

if (isMain(import.meta.url)) {
  const { config } = loadConfig();
  const dir = process.cwd();
  const git = gitIn(dir);
  const from = git("merge-base", process.argv[2] ?? `origin/${config.branches.trunk}`, "HEAD");
  const changed = from && git("diff", "--name-only", "--no-renames", from);
  const command = changed ? promptRun(changed.split("\n"), dir, config.commands.testFile) : null;
  if (!command) {
    console.error("prompt-run: not a change of prompts' words and docs alone: run the whole check");
    process.exit(2);
  }
  console.log(command);
  process.exit(exitOf(spawnSync("bash", ["-c", command], { stdio: "inherit" })));
}
