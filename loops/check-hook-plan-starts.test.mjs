// check-hook.sh's check-plan.mjs starts (RISA-4617): a slice run asks whether its diff is docs,
// which tests run its changed scripts and which guard tests it selects in one start, whose
// answers are the separate calls'.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { sampleData } from "./sample-project/repo.mjs";
import { hookBox, makeRepo } from "./test-support/check-hook-fixture.ts";
import { childEnv } from "./test-support/test-env.mjs";
import { runShort } from "./test-support/test-temp.mjs";

const { root, hook } = hookBox("check-hook.sh");
const repo = join(root, "repo");
const log = join(root, "starts");
const bin = join(root, "bin");

const PLAN =
  "# T plan\n\n## Slice 3: a Check file\n\nStack: no · Reads: a · Tests: unit · Check: src/c.test.mjs\n\n" +
  "## Slice 4: no field\n\nStack: no · Reads: a · Tests: unit\n\n" +
  "## Slice 5: docs\n\nStack: no · Reads: a · Tests: unit\n";
// Stands in for `vitest related`: a list names the files it is given, a run echoes them.
const RELATED = [
  "#!/bin/sh",
  'if [ "$2" = list ] && [ "$4" != --changed ]; then shift 2; for f; do echo "[tools:unit] $f > a test"; done; exit 0; fi',
  'if [ "$2" = list ]; then echo "[tools:unit] src/c.test.mjs"; exit 0; fi',
  "shift 3",
  'echo "affected: $*"',
  "",
].join("\n");
// The node the hook starts: logs check-plan.mjs's starts, or fails them with $PLAN_FAILS set.
const NODE = [
  "#!/bin/sh",
  'case "$1" in */check-plan.mjs)',
  '  echo "$*" >> "$PLAN_STARTS"',
  '  [ -z "$PLAN_FAILS" ] || exit 1 ;;',
  "esac",
  `exec "${process.execPath}" "$@"`,
  "",
].join("\n");

const git = (/** @type {string[]} */ ...a) => runShort("git", ["-C", repo, ...a], { encoding: "utf8" });

beforeAll(() => {
  mkdirSync(bin);
  writeFileSync(join(bin, "node"), NODE);
  chmodSync(join(bin, "node"), 0o755);
  makeRepo(repo, {
    files: {
      ...sampleData(),
      "work/plans/t-plan.md": PLAN,
      "related.sh": RELATED,
      "src/c.test.mjs": "// the Check file\n",
      "src/hub.mjs": "export const hub = 1;\n",
      "loops/tool.sh": "echo tool\n",
      "loops/tool.test.mjs": 'spawnSync("bash", [join(HERE, "tool.sh")]);\n',
      "loops/pin.test.mjs": 'const text = readFileSync(join(HERE, "tool.sh"), "utf8");\n',
      "loops/mention.test.mjs": "// tool.sh, by name only\n",
      "loops/roles/prompt.test.mjs": "// a guard test of the role docs\n",
    },
  });
  const cfg = JSON.parse(readFileSync(join(repo, "risa.json"), "utf8"));
  Object.assign(cfg.commands, {
    staticCheck: "true",
    testFile: "echo test file:",
    affectedTests: "sh related.sh vitest related --run",
  });
  writeFileSync(join(repo, "risa.json"), JSON.stringify(cfg));
  git("add", "-A");
  git("commit", "-qm", "config");
  git("branch", "base");
  git("checkout", "-q", "-B", "part/t/4");
  writeFileSync(join(repo, "loops/tool.sh"), "echo changed\n");
  git("commit", "-qam", "a script");
  git("branch", "part/t/3");
  git("checkout", "-q", "-B", "part/t/5", "base");
  writeFileSync(join(repo, "GUIDE.md"), "# Guide, changed\n");
  git("commit", "-qam", "docs");
});

/** The hook's slice check on slice N, with check-plan.mjs's starts counted. */
const slice = (/** @type {number} */ n, extra = {}) => {
  git("checkout", "-q", `part/t/${n}`);
  rmSync(log, { force: true });
  const env = childEnv({ PATH: `${bin}:${process.env.PATH}`, PLAN_STARTS: log, PLAN_FAILS: "", ...extra });
  const r = hook(["slice", "base", "0"], env);
  const starts = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  return { ...r, starts };
};

describe("a slice check's one check-plan.mjs start (RISA-4617)", () => {
  it.each([
    [4, "no Check field"],
    [3, "a Check file"],
  ])("slice %i, %s: one start, its changed script's tests run and its mention said once", (n) => {
    const r = slice(n);
    expect(r.status, r.err).toBe(0);
    expect(r.starts).toHaveLength(1);
    expect(r.affected).toEqual(expect.arrayContaining(["loops/tool.test.mjs", "loops/pin.test.mjs"]));
    expect(r.affected).not.toContain("loops/mention.test.mjs");
    expect(r.err.split("\n").filter((l) => l.includes("loops/tool.sh"))).toHaveLength(1);
  });

  it("a docs-only slice runs no test from one start; that start failing reads as not docs-only and stops the check with exit 2", () => {
    const docs = slice(5);
    expect(docs.status, docs.err).toBe(0);
    expect(docs.starts).toHaveLength(1);
    expect(docs.affected).toBeNull();
    const failed = slice(5, { PLAN_FAILS: "1" });
    expect(failed.status).toBe(2);
    expect(failed.affected).toBeNull();
  });

  it.each([
    ["docs-only", ["GUIDE.md", "loops/docs/planner.md"], "docs"],
    ["script", ["loops/tool.sh", "loops/docs/planner.md"], "code"],
    ["plain", ["src/hub.mjs"], "code"],
  ])("a %s diff: the one start's picks are the separate calls'", (_, files, kind) => {
    const plan = (/** @type {string[]} */ ...flags) => {
      const argv = [join(repo, "loops/check-plan.mjs"), ...flags];
      const r = runShort("node", argv, { cwd: repo, input: `${files.join("\n")}\n`, encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
      return { out: r.stdout.replace(/\n$/, ""), err: r.stderr.trim() };
    };
    const at = ["--repo", repo, "--base", "base"];
    const scripts = plan("--script-tests", ...at, "--script-cap", "12");
    const guards = plan("--guard-tests", "--repo", repo);
    const picks = plan("--script-tests", "--guard-tests", ...at, "--script-cap", "12").out;
    expect(picks).toBe([scripts.out, guards.out, scripts.err].filter((t, i) => i < 2 || t).join("\n"));
    const asked = plan("--not-docs", "--script-tests", "--guard-tests", ...at, "--script-cap", "12").out;
    expect(asked).toBe(kind === "docs" ? "docs" : `code\n${picks}`);
    expect(plan("--not-docs").out === "").toBe(kind === "docs");
  });
});
