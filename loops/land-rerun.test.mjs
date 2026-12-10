// landing/land.sh's one rerun for a flake in the branch's own files, on test-support/land-fixture.mjs's
// throwaway repo, with no queue. The stubbed CI is wrapped: a read of the requested
// run's verdict (run 902) is logged as a request, and the verdict it returns becomes
// the tip's newest, as a finished run's would.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { root, repo, git, commit, branch, GH_CI, useLandRepo } from "./test-support/land-fixture.mjs";

useLandRepo();

const WRAP = `import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const r = spawnSync(process.execPath, [process.env.GH_CI_REAL, ...args], { stdio: "inherit" });
if (r.status === 0 && args[0] === "run" && args[1] === "download" && args[2] === "902") {
  appendFileSync(process.env.GH_REQUEST_LOG, "902\\n");
  const path = process.env.GH_CI_FIXTURE;
  const f = JSON.parse(readFileSync(path, "utf8"));
  const sha = readFileSync(path + ".902", "utf8");
  f.byCommit[sha] = [{ id: 12, tier: f.requested.tier, verdict: { ...f.requested, commit: sha, runId: "12" } }];
  writeFileSync(path, JSON.stringify(f));
}
process.exit(r.status ?? 1);
`;

describe("landing/land.sh's one rerun for a flake", () => {
  const TEST = "web/x.test.ts";
  const requests = () => {
    const log = join(root, "requests.log");
    return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  };
  const merged = () =>
    spawnSync("git", ["-C", repo, "merge-base", "--is-ancestor", "prd/throwaway-x", "dev"]).status === 0;
  let tip;
  const verdict = (kind, over = {}) => ({
    version: 1,
    commit: tip,
    runId: "11",
    tier: "components",
    ranTier: "components",
    kind,
    flaky: [],
    brake: { jobs: [], tests: [], files: [] },
    failed: { tests: [], files: [], jobs: [] },
    ...over,
  });
  const own = { flaky: [{ job: "unit", file: "web/b.ts", name: "wobbles", brake: false }] };
  const land = (first, requested) => {
    const fixture = { byCommit: { [tip]: [{ id: 11, tier: first.tier, verdict: first }] }, requested };
    writeFileSync(join(root, "fixture.json"), JSON.stringify(fixture));
    return spawnSync(
      "bash",
      ["loops/landing/land.sh", "throwaway-x", "-m", "feat(throwaway-x): t", "--no-review", "--by-user"],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${join(root, "bin")}:${process.env.PATH}`,
          PR_HEAD: tip,
          GH_CI: join(root, "gh-ci-wrap.mjs"),
          GH_CI_REAL: join(root, "gh-ci.mjs"),
          GH_CI_FIXTURE: join(root, "fixture.json"),
          GH_REQUEST_LOG: join(root, "requests.log"),
          CI_FILE_LOG: join(root, "ci-file.log"),
          RISA_CI_POLL: "0",
          RISA_LAND_WATCH: "off",
          RISA_NOTICES_DIR: join(root, "notices"),
          RISA_RUN_LOG: join(root, "run-log.jsonl"),
        },
      },
    );
  };
  const landEnd = () =>
    readFileSync(join(root, "run-log.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((e) => e.kind === "land-end")
      .pop();
  const out = (r) => r.stdout + r.stderr;

  beforeEach(() => {
    writeFileSync(join(root, "gh-ci.mjs"), GH_CI);
    writeFileSync(join(root, "gh-ci-wrap.mjs"), WRAP);
    writeFileSync(join(repo, ".git", "info", "exclude"), ".loops/\nto-test/\n");
    commit({ [TEST]: "t" }, "a test");
    git("push", "-q", "origin", "dev");
    branch({ "web/b.ts": "2" });
    tip = git("rev-parse", "prd/throwaway-x");
  });

  it("a flake in the branch's own files requests one fresh run and lands on its green", () => {
    const r = land(verdict("flake", own), verdict("green", { runId: "902" }));
    expect(r.status, out(r)).toBe(0);
    expect(requests()).toEqual(["902"]);
    expect(merged()).toBe(true);
    expect(landEnd().reruns).toBe(1);
    expect(r.stdout).toContain("on a flake in its own files (run 11): requesting one fresh run");
    expect(r.stdout).toMatch(/Landed after one rerun for a flake: CI reran \w{7} once at components/);
  });

  it("a second flake refuses with today's text, after exactly one requested run", () => {
    const r = land(verdict("flake", own), verdict("flake", { ...own, runId: "902" }));
    expect(r.status).toBe(2);
    expect(requests()).toEqual(["902"]);
    expect(out(r)).toContain("web/b.ts: wobbles");
    expect(r.stderr).toContain("the components gate refused prd/throwaway-x: nothing landed");
    expect(merged()).toBe(false);
  });

  it("a landing with no rerun writes land-end with reruns 0", () => {
    const r = land(verdict("green"), verdict("green"));
    expect(r.status, out(r)).toBe(0);
    expect(landEnd().reruns).toBe(0);
  });

  it("a red verdict on the branch's own change refuses with no run requested", () => {
    const failing = { job: "unit", file: "web/b.ts", name: "fails" };
    const failed = { tests: [failing], files: ["web/b.ts"], jobs: ["unit"], unnamedJobs: [] };
    const r = land(verdict("file", { failed }), verdict("green"));
    expect(r.status).toBe(2);
    expect(out(r)).toContain("web/b.ts: fails");
    expect(out(r)).not.toContain("requesting one fresh run");
    expect(requests()).toEqual([]);
    expect(merged()).toBe(false);
  });

  it("an infra verdict refuses as today with no run requested by the landing", () => {
    const r = land(verdict("infra"), verdict("green"));
    expect(r.status).toBe(4);
    expect(out(r)).toContain("Retry: pnpm prd ci run components --ref prd/throwaway-x --wait");
    expect(out(r)).not.toContain("requesting one fresh run");
    expect(requests()).toEqual([]);
    expect(merged()).toBe(false);
  });
});
