// The wave's landing by code (fix-lander slice 6): the work after a landing. Set-up in
// lander-land-fixture.ts.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scaledWait } from "../test-support/test-limits.mjs";
import { fixture, git, gitOut } from "./lander-land-fixture.ts";
import { doJob, stepWave } from "./lander.ts";

describe("after the landing", () => {
  /** A fixture landed: prd/crust merged into main, the land job ended 0, the after-land job started. */
  async function landed(/** @type {Parameters<typeof fixture>[0]} */ o = {}) {
    const f = fixture(o);
    await f.throughPr();
    f.end(f.last().id, 0);
    await stepWave("crust", f.deps);
    git(f.main, ["merge", "-q", "--no-ff", "-m", "Land prd/crust", "prd/crust"]);
    f.end(f.last().id, 0);
    await stepWave("crust", f.deps);
    expect(f.cmdOf(f.last())).toBe("risa lander do crust after-land");
    return { f, sha: gitOut(f.main, ["rev-parse", f.trunk]) };
  }

  /** Each part's effect, checked once the job ended 0 and the tick recorded it. */
  async function finished(/** @type {ReturnType<typeof fixture>} */ f, /** @type {string} */ sha) {
    f.end(f.last().id, 0);
    await stepWave("crust", f.deps);
    expect(f.read().state).toBe("landed");
    expect(f.asks).toHaveLength(1);
    const text = f.asks[0].text;
    for (const want of ["BAKE-1 loaf 1", "BAKE-2 loaf 2", "PR #7", sha]) expect(text).toContain(want);
    expect(existsSync(f.sliceDir(1)) || existsSync(f.sliceDir(2))).toBe(false);
    const plan = readFileSync(join(f.topicDir, f.plans, "crust-plan.md"), "utf8");
    expect(plan).toMatch(/\| 1 +\| 1 +\| landed +\| `[0-9a-f]{7}` +\|/);
    expect(plan).toContain(`**Wave 1:** landed in ${f.trunk} as \`${sha.slice(0, 7)}\``);
    expect(gitOut(f.topicDir, ["status", "--porcelain"])).toBe("");
    expect(gitOut(f.topicDir, ["log", "-1", "--format=%s"])).toBe(
      "docs(crust): wave 1 landed (BAKE-1, BAKE-2)",
    );
    const ev = f.events().filter((e) => e.kind === "lander");
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ topic: "crust", wave: 1, slices: 2, wakes: 0 });
    expect(typeof ev[0].seconds).toBe("number");
  }

  it(
    "files one report, removes the slice worktrees, saves Status, appends one event, and the record is landed",
    async () => {
      const { f, sha } = await landed();
      expect(await doJob("crust", "after-land", f.deps)).toBe(0);
      await finished(f, sha);
    },
    scaledWait(60_000),
  );

  it(
    "a crash after the report is filed, before its line: the rerun finds it among the asks and files no second",
    async () => {
      const { f, sha } = await landed();
      f.inject.crash = "report";
      expect(await doJob("crust", "after-land", f.deps)).toBe(1);
      expect(f.asks).toHaveLength(1);
      expect(await doJob("crust", "after-land", f.deps)).toBe(0);
      await finished(f, sha);
    },
    scaledWait(60_000),
  );

  it(
    "a crash after the event's append: the rerun adds no second lander event",
    async () => {
      const { f, sha } = await landed();
      f.inject.crash = "event";
      expect(await doJob("crust", "after-land", f.deps)).toBe(1);
      expect(await doJob("crust", "after-land", f.deps)).toBe(0);
      await finished(f, sha);
    },
    scaledWait(60_000),
  );

  it(
    "a store topic's plan is saved with risa backlog plans save, not committed (RISA-2066)",
    async () => {
      const { f } = await landed({ store: true });
      const before = gitOut(f.topicDir, ["rev-parse", "HEAD"]);
      expect(await doJob("crust", "after-land", f.deps)).toBe(0);
      const saves = f.runs
        .filter((a) => a.slice(0, 3).join(" ") === "backlog plans save")
        .map((a) => a.slice(3));
      expect(saves).toEqual([
        ["crust", "-m", "docs(crust): wave 1 landed (BAKE-1, BAKE-2)", "--dir", f.topicDir],
      ]);
      expect(gitOut(f.topicDir, ["rev-parse", "HEAD"])).toBe(before);
    },
    scaledWait(60_000),
  );

  it(
    "a status of no plan (a repo plan not yet committed) commits the plan; a failed status fails the part (RISA-3911)",
    async () => {
      const { f, sha } = await landed({ store: "none" });
      expect(await doJob("crust", "after-land", f.deps)).toBe(0);
      expect(f.runs.filter((a) => a.slice(0, 3).join(" ") === "backlog plans save")).toEqual([]);
      await finished(f, sha);
      const g = (await landed({ store: "fail" })).f;
      expect(await doJob("crust", "after-land", g.deps)).toBe(1);
      expect(g.runs.filter((a) => a.slice(0, 3).join(" ") === "backlog plans save")).toEqual([]);
    },
    scaledWait(60_000),
  );

  it(
    "reads the trunk and the plans folder from the config RISA_CONFIG names (RISA-2062)",
    async () => {
      const { f, sha } = await landed({ trunk: "bake", plans: "notes/plans" });
      expect(await doJob("crust", "after-land", f.deps)).toBe(0);
      await finished(f, sha);
    },
    scaledWait(60_000),
  );
});
