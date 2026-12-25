// The wave's landing by code (fix-lander slice 6): a retry of a review-finding pushes the topic
// branch first. Set-up in lander-land-fixture.ts.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { T0, fixture, git, gitOut } from "./lander-land-fixture.ts";
import { applyResult } from "./lander-plan.ts";
import { writeWave } from "./lander-store.ts";
import { doJob, stepWave } from "./lander.ts";

describe("a review-finding retry pushes the topic branch first (RISA-2233)", () => {
  /** A fixture whose prd/crust is on an origin, its `risa pr` pushing for real, at an open review-finding. */
  async function toFinding() {
    const f = fixture();
    const bare = join(testTempDir("lander-origin-"), "origin.git");
    git(f.main, ["init", "-q", "--bare", bare]);
    git(f.main, ["remote", "add", "origin", bare]);
    git(f.main, ["push", "-q", "origin", "prd/crust"]);
    const run = f.deps.run;
    f.deps.run = (/** @type {string[]} */ args, /** @type {any} */ o) => {
      if (args[0] === "pr") {
        const r = git(f.main, ["push", "-q", "origin", "refs/heads/prd/crust:refs/heads/prd/crust"]);
        if (r.status !== 0) return { status: 1, stdout: "", stderr: r.stderr };
      }
      return run(args, o);
    };
    await f.throughPr();
    f.end(f.last().id, 1);
    await stepWave("crust", f.deps);
    const ex = f.read().exceptions.find((/** @type {any} */ e) => e.state === "open");
    expect(ex.case).toBe("review-finding");
    const retry = () =>
      writeWave(
        applyResult(f.read(), { kind: "resolve", exception: ex.id, by: "retry" }, {}, T0 + 3_600_000),
        f.deps.hub,
      );
    const originHead = () => gitOut(bare, ["rev-parse", "prd/crust"]);
    const commit = (/** @type {string} */ dir, /** @type {string} */ name) => {
      writeFileSync(join(dir, name), `${name}\n`);
      git(dir, ["add", "-A"]);
      git(dir, ["commit", "-q", "-m", name]);
      return gitOut(dir, ["rev-parse", "HEAD"]);
    };
    const prJobs = () => f.started.filter((j) => f.cmdOf(j) === "risa lander do crust pr").length;
    return { f, bare, retry, originHead, commit, prJobs };
  }

  it(
    "a branch one commit ahead of origin is pushed before Codex's wait runs again, which sees the new head",
    async () => {
      const { f, retry, originHead, commit, prJobs } = await toFinding();
      const fix = commit(f.topicDir, "fix.txt");
      retry();
      await stepWave("crust", f.deps);
      expect(f.cmdOf(f.last())).toBe("risa lander do crust pr");
      expect(originHead()).not.toBe(fix);
      expect(await doJob("crust", "pr", f.deps)).toBe(0);
      f.end(f.last().id, 0);
      await stepWave("crust", f.deps);
      expect(f.cmdOf(f.last())).toBe("risa review crust --wait");
      expect(originHead()).toBe(fix);
      expect(prJobs()).toBe(2);
    },
    scaledWait(60_000),
  );

  it(
    "a branch level with origin pushes nothing; a diverged one raises naming both heads and pushes nothing",
    async () => {
      const level = await toFinding();
      level.retry();
      await stepWave("crust", level.f.deps);
      expect(level.f.cmdOf(level.f.last())).toBe("risa review crust --wait");
      expect(level.prJobs()).toBe(1);

      const { f, bare, retry, originHead, commit, prJobs } = await toFinding();
      const other = join(testTempDir("lander-clone-"), "clone");
      git(f.main, ["clone", "-q", "-b", "prd/crust", bare, other]);
      const theirs = commit(other, "theirs.txt");
      git(other, ["push", "-q", "origin", "prd/crust"]);
      const ours = commit(f.topicDir, "ours.txt");
      retry();
      await stepWave("crust", f.deps);
      const ex = f.read().exceptions.find((/** @type {any} */ e) => e.state === "open");
      expect(ex.case).toBe("unrecognised");
      expect(String(ex.evidence)).toContain(ours.slice(0, 7));
      expect(String(ex.evidence)).toContain(theirs.slice(0, 7));
      expect(originHead()).toBe(theirs);
      expect(prJobs()).toBe(1);
      expect(f.started.filter((j) => f.cmdOf(j).startsWith("risa review"))).toHaveLength(1);
    },
    scaledWait(60_000),
  );
});
