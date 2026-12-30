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
import { basename, dirname, join } from "node:path";

import { GUARD_TESTS, guardTests, pinTests } from "../check-plan.ts";
import { loadConfig } from "../config/config.ts";
import { isPromptText, promptsAlone } from "../package-diff.ts";
import { isMain } from "../shared/is-main.mjs";
import { exitOf, gitIn } from "./phase-run.ts";

const TEST_FILE = /\.test\.mjs$/;
/** A test named for what is composed from the words, and one of a brief, which reads those of its own folder. */
const OF_PROMPTS = /(prompt|persona)/;
const OF_BRIEFS = /brief/;
/** The guards of a file the change touches: the rest scan code, whatever a diff is. */
const GUARDS = GUARD_TESTS.filter((guard) => !guard.always);

/** The tests, of TESTS, that a change to the prompts' words among CHANGED needs. */
export function promptTests(changed: string[], tests: { file: string; text: string }[]): string[] {
  const words = changed.filter(isPromptText);
  if (!words.length) return [];
  const files = tests.map((t) => t.file);
  const folders = new Set(words.map((file) => dirname(file)));
  const named = files.filter(
    (file) =>
      OF_PROMPTS.test(basename(file)) || (OF_BRIEFS.test(basename(file)) && folders.has(dirname(file))),
  );
  return [...new Set([...guardTests(words, files, GUARDS), ...pinTests(words, tests), ...named])].sort();
}

/**
 * The command that runs promptTests in the checkout at DIR, TESTFILE the project's `commands.testFile`; null where
 * CHANGED is more than prompts' words and docs, the project names no such command, or no test reads them: the whole
 * tests run then.
 */
export function promptRun(changed: string[], dir: string, testFile: string | undefined): string | null {
  if (!testFile || !promptsAlone(changed)) return null;
  const tracked = gitIn(dir)("ls-files", "-z")?.split("\0") ?? [];
  const tests = tracked
    .filter((file) => TEST_FILE.test(file) && existsSync(join(dir, file)))
    .map((file) => ({ file, text: readFileSync(join(dir, file), "utf8") }));
  const picked = promptTests(changed, tests);
  return picked.length ? `${testFile} ${picked.join(" ")}` : null;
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
