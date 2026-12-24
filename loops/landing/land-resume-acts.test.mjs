// The resume's program (land-resume-acts.ts) where it can't read what it decides by: it asks the user and
// keeps the journal. What it does with a landing it can read is loops/land-resume.test.mjs's.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const RECORD = { branch: "prd/lamp", path: "local", step: "merge", tip: "a".repeat(40) };

/** The program on a checkout that is no repository, CONFIG its config: its run, its answer and its journal's file. */
function resumed(config) {
  const main = testTempDir("land-resume-acts-");
  const [out, landing] = [join(main, "out"), join(main, "landing")];
  mkdirSync(landing);
  const file = join(landing, "prd-lamp.json");
  writeFileSync(file, JSON.stringify(RECORD));
  const words = [
    "--branch",
    "prd/lamp",
    "--main",
    main,
    "--loops",
    main,
    "--trunk",
    "dev",
    "--path",
    "local",
  ];
  const r = runGroup(
    process.execPath,
    [join(import.meta.dirname, "land-resume-acts.ts"), "--out", out, ...words, "--land-pid", "1"],
    {
      cwd: main,
      encoding: "utf8",
      env: {
        ...process.env,
        RISA_CONFIG: config ?? FIXTURE_CONFIG,
        RISA_LANDING_DIR: landing,
        GIT_CEILING_DIRECTORIES: join(main, ".."),
      },
    },
  );
  return {
    stderr: r.stderr,
    answer: existsSync(out) ? readFileSync(out, "utf8") : "",
    kept: existsSync(file),
  };
}

it("a checkout git can't read asks the user, and the journal stays", () => {
  const r = resumed();
  expect(r.stderr).toContain("ask: git can't read");
  expect(r.answer).toContain("ended=3");
  expect(r.kept).toBe(true);
});

it("a config that doesn't load asks the user, and the journal stays", () => {
  const broken = join(testTempDir("land-resume-config-"), "risa.json");
  writeFileSync(broken, "{");
  const r = resumed(broken);
  expect(r.stderr).toContain("can't be read");
  expect(r.answer).toContain("ended=3");
  expect(r.kept).toBe(true);
});
