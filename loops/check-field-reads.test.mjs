// check-hook.sh reads its slice's Check field once (RISA-3774): each of its readers ran in a
// subshell and started slice-fields.mjs of its own. On the sample project, a stub `node` on
// the PATH counts the starts.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { makeRepo, sampleData } from "./sample-project/repo.mjs";
import { copyBacklog } from "./test-support/test-backlog-files.mjs";
import { runGroup, testTempDir } from "./test-support/test-temp.mjs";

const PLAN =
  "# T plan\n\n## Slice 3: one file\n\nStack: no · Reads: a · Tests: unit · Check: loops/a.test.mjs\n";

// One check in MODE on slice branch part/t/3, its TMPDIR a fresh one: its result, and the
// times it started `slice-fields.mjs … --get check`.
const check = (/** @type {string} */ mode) => {
  const tmp = testTempDir("check-field-reads-");
  const repo = join(tmp, "repo");
  copyBacklog(repo, { roots: ["loops/check-plan-format.mjs"] });
  makeRepo(repo, { files: { ...sampleData(), "work/plans/t-plan.md": PLAN, "loops/a.test.mjs": "" } });
  const cfg = JSON.parse(readFileSync(join(repo, "risa.json"), "utf8"));
  Object.assign(cfg.commands, { staticCheck: "true", testFile: "echo test file:" });
  writeFileSync(join(repo, "risa.json"), JSON.stringify(cfg));
  spawnSync("git", ["-C", repo, "checkout", "-q", "-B", "part/t/3"]);
  const bin = join(tmp, "bin");
  const log = join(tmp, "starts");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "node"),
    `#!/bin/sh\ncase "$*" in *slice-fields.mjs*"--get check") echo start >>"${log}" ;; esac\nexec "${process.execPath}" "$@"\n`,
  );
  chmodSync(join(bin, "node"), 0o755);
  const { RISA_CONFIG: _, ...env } = process.env;
  const r = runGroup("bash", [join(repo, "loops/check-hook.sh"), mode, "abc123", "0"], {
    cwd: repo,
    encoding: "utf8",
    env: { ...env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: tmp, RISA_CHECK_STATE: "" },
  });
  const starts = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").length : 0;
  return { status: r.status, out: String(r.stdout), err: String(r.stderr), starts };
};

it("starts slice-fields.mjs --get check once in a slice check (RISA-3774)", () => {
  const r = check("slice");
  expect(r.status, r.err).toBe(0);
  // the field was read: its file ran through commands.testFile, not the project's check
  expect(r.out).toMatch(/^test file: loops\/a\.test\.mjs$/m);
  expect(r.starts).toBe(1);
});

it("starts it not at all in a full check, on a slice branch too", () => {
  const r = check("full");
  expect(r.status, r.err).toBe(0);
  expect(r.starts).toBe(0);
});
