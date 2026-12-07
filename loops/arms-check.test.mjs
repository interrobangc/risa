// The record of what check starts and prints (ddd-command-router-1-3-2 slice 1, US 7): written
// from prd.sh's check arm before it moved to TypeScript, and compared byte for byte from then on
// (sample-project/arm-check-golden.txt). The harness, its temp project, stubs and markers are
// arms-record.ts's; a block adds the record file check writes, its commits named.
//
// A deliberate change to what check starts or prints updates this record in the same change
// (`pnpm exec vitest run loops/arms-check.test.mjs -u`).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SAMPLE, TRUNK, git, gitDir, installed, local, nvmrc, record } from "./arms-record.ts";

const GOLDEN = fileURLToPath(new URL("./sample-project/arm-check-golden.txt", import.meta.url));

/** @typedef {import("./arms-record.ts").Project} Project */
/** @typedef {import("./arms-record.ts").Case} Case */

/** The record file check writes in the checkout at REL. */
const checked = (/** @type {string} */ rel) => (/** @type {Project} */ f) => {
  const file = join(gitDir(join(f.repo, rel)), `${SAMPLE.name}-checked`);
  return `record ${rel}: ${existsSync(file) ? readFileSync(file, "utf8") : "(none)\n"}`;
};

const inWt = checked(".loops/t");
const inSlice = checked(".loops/t-1");
const failing = () => ({ STUB_LEASE: "3" });

/** @type {Case[]} */
const CHECK = [
  { name: "--times", args: ["check", "--times"] },
  {
    name: "--times with --since, in a worktree",
    args: ["check", "--since", "2026-01-01", "--times"],
    at: "wt",
  },
  {
    name: "--times with RISA_CHECK_LOG set",
    args: ["check", "--times"],
    at: "wt",
    env: (f) => ({ RISA_CHECK_LOG: join(f.root, "times.log") }),
  },
  { name: "--times, --since with no date", args: ["check", "--times", "--since"], at: "wt" },
  { name: "--times with another flag", args: ["check", "--times", "--quick", "x"], at: "wt" },
  { name: "outside a worktree", args: ["check"] },
  { name: "outside any repo", args: ["check"], at: "outside" },
  { name: "an unknown argument", args: ["check", "--bogus"], at: "wt" },
  { name: "--quick with no why", args: ["check", "--quick"], at: "wt" },
  { name: "--quick with a flag for a why", args: ["check", "--quick", "--force"], at: "wt" },
  {
    name: "a dirty tree",
    args: ["check"],
    at: "wt",
    setup: (f) => writeFileSync(join(f.wt, "scratch.txt"), "x\n"),
    after: inWt,
  },
  { name: "full, passing", args: ["check"], at: "wt", after: inWt },
  { name: "full, failing", args: ["check"], at: "wt", env: failing, after: inWt },
  {
    name: "full, passing, a record there before",
    args: ["check"],
    at: "wt",
    setup: (f) => writeFileSync(join(gitDir(f.wt), `${SAMPLE.name}-checked`), "0000000 full\n"),
    after: inWt,
  },
  {
    name: "full, failing, a record there before",
    args: ["check"],
    at: "wt",
    env: failing,
    setup: (f) => writeFileSync(join(gitDir(f.wt), `${SAMPLE.name}-checked`), "0000000 full\n"),
    after: inWt,
  },
  { name: "full, capped", args: ["check"], at: "wt", env: () => ({ STUB_LEASE: "capped" }), after: inWt },
  {
    name: "full, the tooling joining",
    args: ["check"],
    at: "wt",
    env: () => ({ STUB_PLAN: "tooling" }),
    after: inWt,
  },
  { name: "full, from a subfolder", args: ["check"], at: ".loops/t/sub", after: inWt },
  { name: "quick, passing", args: ["check", "--quick", "a why"], at: "wt", after: inWt },
  { name: "quick, failing", args: ["check", "--quick", "a why"], at: "wt", env: failing, after: inWt },
  {
    name: "quick, capped",
    args: ["check", "--quick", "a why"],
    at: "wt",
    env: () => ({ STUB_LEASE: "capped" }),
    after: inWt,
  },
  {
    name: "quick after a full pass on an earlier commit",
    args: ["check", "--quick", "again"],
    at: "wt",
    setup: (f) => {
      const was = git(f.wt, "rev-parse", "HEAD");
      writeFileSync(join(gitDir(f.wt), `${SAMPLE.name}-checked`), `${was} full\n`);
      writeFileSync(join(f.wt, "u.txt"), "u\n");
      git(f.wt, "add", "-A");
      git(f.wt, "commit", "-qm", "feat: more");
    },
    after: inWt,
  },
  { name: "slice, passing", args: ["check", "--quick", "slice hand-off"], at: "slice", after: inSlice },
  {
    name: "slice, failing",
    args: ["check", "--quick", "slice hand-off"],
    at: "slice",
    env: failing,
    after: inSlice,
  },
  {
    name: "slice, having merged the trunk past its base",
    args: ["check", "--quick", "slice hand-off"],
    at: "slice",
    setup: (f) => {
      local(f, "m.txt", "m\n");
      git(f.slice, "merge", "-q", "--no-ff", "-m", "chore: merge the trunk", TRUNK);
    },
    after: inSlice,
  },
  { name: "full in a slice's worktree", args: ["check"], at: "slice", after: inSlice },
  { name: "the plan failing", args: ["check"], at: "wt", env: () => ({ STUB_PLAN: "fail" }), after: inWt },
  {
    name: "the plan giving no mode",
    args: ["check"],
    at: "wt",
    env: () => ({ STUB_PLAN: "empty" }),
    after: inWt,
  },
  { name: "an installed copy", args: ["check", "--quick", "a why"], at: "wt", ...installed, after: inWt },
  {
    name: "an .nvmrc naming a Node not installed",
    args: ["check"],
    at: "wt",
    setup: nvmrc("19"),
    after: inWt,
  },
];

describe("the record of check", () => {
  it("starts and prints as the record says, through both doors", async () => {
    const { blocks, differ } = await record(CHECK.map((c) => /** @type {[string, Case]} */ (["check", c])));
    expect(differ).toEqual([]);
    await expect(blocks.join("\n")).toMatchFileSnapshot(GOLDEN);
  }, 150_000);
});

// A slice that merged the trunk past its base with no file of its own changed: the library's
// slice_own_changes finds nothing (its grep fails under pipefail), which the arm read with
// errexit off, so the slice check ran on an empty list rather than refusing (s581).
describe("a slice check with no changes of its own", () => {
  it("reaches the check after merging the trunk", async () => {
    const c = {
      name: "slice, only the trunk's changes merged",
      args: ["check", "--quick", "slice hand-off"],
      at: "slice",
      setup: (/** @type {Project} */ f) => {
        git(f.slice, "reset", "-q", "--hard", "HEAD~1");
        local(f, "m.txt", "m\n");
        git(f.slice, "merge", "-q", "--no-ff", "-m", "chore: merge the trunk", TRUNK);
      },
    };
    const { blocks, differ } = await record([["check", /** @type {Case} */ (c)]]);
    expect(differ).toEqual([]);
    expect(blocks[0]).toContain("·  exit 0\n");
    expect(blocks[0]).toContain("quick check passed on");
  }, 60_000);
});
