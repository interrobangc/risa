// What landing/land.sh's CI gate tests share (land-gate.test.mjs, land-gate-brake.test.mjs): the
// prepared repo's start, the stub verdicts and the landing call. The throwaway repo
// itself is land-fixture.mjs's.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { root, repo, git, commit, branch, GH_CI } from "../land-fixture.mjs";

export const TEST = "web/x.test.ts";

// Every case's start, made once per file (usePreparedLandRepo's prepare): the stub
// runs, a test on dev, and the branch with its own change.
export const prepareGateRepo = () => {
  writeFileSync(join(root, "gh-ci.mjs"), GH_CI);
  writeFileSync(join(repo, ".git", "info", "exclude"), ".loops/\nto-test/\n");
  commit({ [TEST]: "t" }, "a test");
  git("push", "-q", "origin", "dev");
  branch({ "web/b.ts": "2" });
};

// The branch's tip, read in each test file's beforeEach.
export const gateTip = () => git("rev-parse", "prd/throwaway-x");

export const failing = { job: "unit", file: TEST, name: "fails" };
export const failed = { tests: [failing], files: [TEST], jobs: ["unit"], unnamedJobs: [] };
export const fileLog = () => join(root, "ci-file.log");
export const filed = () =>
  existsSync(fileLog())
    ? readFileSync(fileLog(), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
    : [];
export const merged = () =>
  spawnSync("git", ["-C", repo, "merge-base", "--is-ancestor", "prd/throwaway-x", "dev"]).status === 0;
export const out = (r) => r.stdout + r.stderr;

// The helpers that read the test's current tip, which some tests move: `getTip` reads it.
export function gateHelpers(getTip) {
  const verdict = (kind, over = {}) => ({
    version: 1,
    commit: getTip(),
    runId: "11",
    tier: "components",
    ranTier: "components",
    kind,
    flaky: [],
    brake: { jobs: [], tests: [], files: [] },
    failed: { tests: [], files: [], jobs: [] },
    ...over,
  });
  const land = (fixture, args = [], extra = {}) => {
    writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit: {}, ...fixture }));
    return spawnSync(
      "bash",
      [
        "loops/landing/land.sh",
        "throwaway-x",
        "-m",
        "feat(throwaway-x): t",
        ...(args.includes("--local") || args.includes("--no-review") ? [] : ["--no-review", "--by-user"]),
        ...args,
      ],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${join(root, "bin")}:${process.env.PATH}`,
          PR_HEAD: getTip(),
          GH_CI: join(root, "gh-ci.mjs"),
          GH_CI_FIXTURE: join(root, "fixture.json"),
          CI_FILE_LOG: fileLog(),
          RISA_CI_POLL: "0",
          RISA_NOTICES_DIR: join(root, "notices"),
          // No trunk watcher while the gate waits: its 1 s ticks outlast the stub's
          // answer, and only the watcher's own test (RISA_LAND_WATCH=1) asks for it.
          RISA_LAND_WATCH: "off",
          ...extra,
        },
      },
    );
  };
  const on = (v, sha = getTip()) => ({ byCommit: { [sha]: [{ id: 11, tier: v.tier, verdict: v }] } });
  return { verdict, land, on };
}
