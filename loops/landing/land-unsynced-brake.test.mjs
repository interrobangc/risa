// ./land.sh on an unsynced tip, on CI's verdicts and dev's brakes (test-support/land-unsynced-fixture.mjs).
// The cases run concurrently, each on its own copy of the prepared repo (RISA-2812).
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "vitest";

import { brakeNotice } from "../../ci/brake-notice.mjs";
import { createNotice, withdrawNotice } from "../attention/door.ts";
import { OWN, useUnsyncedCases } from "../test-support/land-unsynced-fixture.mjs";

const unsynced = useUnsyncedCases();
const board = (c) => join(c.root, "notices");
const fixture = (c, f) => writeFileSync(join(c.root, "fixture.json"), JSON.stringify(f));

describe.concurrent("landing/land.sh on an unsynced tip", () => {
  describe("on the branch's CI verdict", () => {
    const TEST = "web/x.test.ts";
    const failing = { job: "unit", file: TEST, name: "fails" };
    const verdict = (tip, kind) => ({
      version: 1,
      commit: tip,
      runId: "11",
      tier: "components",
      ranTier: "components",
      kind,
      flaky: [],
      brake: { jobs: [], tests: [], files: [] },
      failed: { tests: [failing], files: [TEST], jobs: ["unit"], unnamedJobs: [] },
    });
    const withVerdict = (context, kind) => {
      const c = unsynced(context);
      c.toDev({ [TEST]: "t" });
      c.started({ "web/b.ts": "2" });
      c.toDev({ "web/dev.ts": "d" });
      const tip = c.git("rev-parse", "prd/throwaway-x");
      fixture(c, {
        byCommit: { [tip]: [{ id: 11, tier: "components", verdict: verdict(tip, kind) }] },
        devFails: [failing],
      });
      return c;
    };

    it("a brake that is all dev's still refuses the unsynced landing", async (context) => {
      const { expect } = context;
      const c = withVerdict(context, "brake");
      const r = await c.go();
      expect(r.status, r.stdout + r.stderr).not.toBe(0);
      expect(r.stderr).toContain("CI reads a brake");
      expect(c.steps()).toEqual([]);
    });

    it("a failure that is all dev's lands unsynced", async (context) => {
      const { expect } = context;
      const c = withVerdict(context, "file");
      const r = await c.go();
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain("landed on an unsynced tip");
    });

    it("a file both changed, in different places, lands on the merge's type check alone with landing.skipRetest (RISA-5785)", async (context) => {
      const { expect } = context;
      const both = (first, last) => `${[first, ...Array(9).fill("kept"), last].join("\n")}\n`;
      const c = unsynced(context);
      c.toDev({ "web/a.ts": both("a", "z") });
      c.started({ "web/a.ts": both("b", "z") });
      c.toDev({ "web/a.ts": both("a", "y") });
      const tip = c.git("rev-parse", "prd/throwaway-x");
      fixture(c, { byCommit: { [tip]: [{ id: 11, tier: "components", verdict: verdict(tip, "green") }] } });
      const config = join(c.root, "config", "risa.json");
      const set = (landing) =>
        writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), landing }));
      set({ skipRetest: true });
      const r = await c.go();
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain("no second test run though origin/dev changed web/a.ts");
      expect(c.steps()).toContain("typecheck");
      // The merge's body says it too: what a count of such landings reads in the trunk's log.
      expect(r.stdout).toMatch(/gh pr merge .*--body .*no\\ second\\ test\\ run/);
    });
  });

  describe("on a known dev brake", () => {
    const failure = { key: "k1", job: "unit", file: "web/x.test.ts", name: "fails" };
    const ciVerdict = (sha, kind) => ({
      version: 1,
      commit: sha,
      runId: "21",
      tier: "components",
      ranTier: "components",
      kind,
      flaky: [],
      brake: { jobs: [], tests: [], files: [] },
      failed: { tests: [], files: [], jobs: [], unnamedJobs: [] },
    });
    const runs = (c, verdicts) =>
      fixture(c, {
        byCommit: Object.fromEntries(
          verdicts.map(([sha, kind], i) => [
            sha,
            [{ id: 21 + i, tier: "components", verdict: ciVerdict(sha, kind) }],
          ]),
        ),
      });
    const drifted = (c, files) => {
      c.started(files);
      c.toDev({ "web/dev.ts": "d" });
      return c.git("rev-parse", "origin/dev");
    };
    const refused = (expect, r, why) => {
      expect(r.status, r.stdout + r.stderr).not.toBe(0);
      expect(r.stderr).toContain("has moved since");
      expect(r.stderr).toContain(why);
      expect(r.stdout).not.toContain("landed on an unsynced tip");
    };
    const landed = (expect, r) => {
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain("landed on an unsynced tip");
    };

    it("reads the tip land measures against, not a local dev ahead of it", async (context) => {
      const { expect } = context;
      const c = unsynced(context);
      const measured = drifted(c);
      c.commit({ "web/local.ts": "l" }, "unpushed dev work");
      runs(c, [[measured, "brake"]]);
      refused(expect, await c.go(), `CI reads a brake on dev's tip ${measured.slice(0, 8)}`);
      expect(c.steps()).toEqual([]);
    });

    it("refuses when a brake appears during the typecheck", async (context) => {
      const { expect } = context;
      const c = unsynced(context);
      drifted(c);
      const later = join(c.root, "later.json");
      const { id } = createNotice(board(c), { text: brakeNotice("B-9", failure), session: "ci" });
      cpSync(join(board(c), `${id}.json`), later);
      withdrawNotice(board(c), id);
      const r = await c.go({ PNPM_ON_TYPECHECK: `cp "${later}" "${join(board(c), `${id}.json`)}"` });
      refused(expect, r, "a dev-brake notice is live");
      expect(c.steps()).toEqual(["typegen", "typecheck"]);
      c.atTip(expect);
    });

    // The one landing proves both (RISA-3862): a failing verdict that isn't a brake on dev, and notices
    // that aren't dev-brake notices, are no brake.
    it("lands when dev's tip reads file, past a notice that isn't a brake notice", async (context) => {
      const { expect } = context;
      const c = unsynced(context);
      runs(c, [[drifted(c), "file"]]);
      createNotice(board(c), { text: "landed prd/x in dev as abc1234: dev brake talk", session: "s" });
      createNotice(board(c), { text: "dev brake B-9 without its key", session: "s" });
      landed(expect, await c.go());
    });

    it("lands when neither GitHub nor the board can be read, and says so", async (context) => {
      const { expect } = context;
      const c = unsynced(context);
      drifted(c);
      writeFileSync(join(c.root, "a-file"), "x");
      const r = await c.go({
        GH_CI: join(c.root, "no-such-stub.mjs"),
        RISA_NOTICES_DIR: join(c.root, "a-file", "notices"),
      });
      landed(expect, r);
      expect(r.stderr).toContain("dev's brake state couldn't all be read (GitHub couldn't be read for");
      expect(r.stderr).toContain("couldn't read the dev-brake notices");
    });

    // RISA-2757: the brake's fix landed and dev moved again (a test-only commit)
    // before any trunk run cleared the notice: land syncs, as with no brake.
    describe("a live notice whose item has a commit", () => {
      const green = {
        ...ciVerdict("", "green"),
        runId: "902",
      };
      const braked = (c, files, after) => {
        c.started(files);
        c.toDev({ "web/fix.ts": "f" });
        const fix = c.git("rev-parse", "dev");
        c.toDev(after);
        createNotice(board(c), { text: brakeNotice("B-9", failure), session: "ci", minutes: 60 });
        fixture(c, { byCommit: {}, requested: green });
        return fix;
      };
      const item = (commit) => ({
        BACKLOG_EXTRA: JSON.stringify([{ id: "B-9", type: "bug", status: "landed", title: "t", commit }]),
      });

      // RISA-2790: a commit field naming several SHAs (a fix in more than one
      // commit) reads fixed when any one of them is on the tip.
      it("on the trunk, a field of two SHAs with one on the tip, syncs and lands", async (context) => {
        const { expect } = context;
        const c = unsynced(context);
        const fix = braked(c, { "web/b.ts": "2", [OWN]: "own" }, { "web/x.test.ts": "t" });
        const off = c.git("rev-parse", "--short", "prd/throwaway-x");
        const r = await c.go({ PR_HEAD_REMOTE: "1", ...item(`${off}, ${fix.slice(0, 7)}`) });
        expect(r.status, r.stdout + r.stderr).toBe(0);
        expect(r.stdout).toContain("land syncs prd/throwaway-x");
        expect(r.stdout).not.toContain("landed on an unsynced tip");
        expect(c.steps()).toEqual([]);
        expect(c.git("merge-base", "--is-ancestor", "dev", "prd/throwaway-x")).toBe("");
      });

      it("a field of SHAs none on the tip still refuses", async (context) => {
        const { expect } = context;
        const c = unsynced(context);
        braked(c, { "web/b.ts": "2", [OWN]: "own" }, { "web/x.test.ts": "t" });
        const off = c.git("rev-parse", "prd/throwaway-x");
        const r = await c.go(item(`${off} deadbeef`));
        refused(expect, r, "a dev-brake notice is live: dev brake B-9");
        expect(c.steps()).toEqual([]);
        c.atTip(expect);
      });
    });
  });
});
