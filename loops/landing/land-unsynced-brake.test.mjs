// ./land.sh on an unsynced tip, on CI's verdicts and dev's brakes (test-support/land-unsynced-fixture.mjs).
// The cases run concurrently, each on its own copy of the prepared repo (RISA-2812).
import { cpSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "vitest";

import { brakeNotice } from "../../ci/blame.mjs";
import { createNotice, withdrawNotice } from "../asks/notices.mjs";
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

    it("an unknown verdict refuses, and no typecheck runs", async (context) => {
      const { expect } = context;
      const c = withVerdict(context, "something-new");
      const r = await c.go();
      expect(r.status).not.toBe(0);
      expect(c.steps()).toEqual([]);
    });

    it("a failure that is all dev's lands unsynced", async (context) => {
      const { expect } = context;
      const c = withVerdict(context, "file");
      const r = await c.go();
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain("landed on an unsynced tip");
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

    it("refuses a tier none branch when dev's tip reads brake", async (context) => {
      const { expect } = context;
      const c = unsynced(context);
      runs(c, [[drifted(c), "brake"]]);
      refused(expect, await c.go(), "CI reads a brake on dev's tip");
      expect(c.steps()).toEqual([]);
    });

    it("refuses a Markdown-only branch when dev's tip reads brake", async (context) => {
      const { expect } = context;
      const c = unsynced(context);
      runs(c, [[drifted(c, { "docs/own.md": "own" }), "brake"]]);
      refused(expect, await c.go(), "CI reads a brake on dev's tip");
    });

    it("refuses a tier none branch on a live dev-brake notice with no verdict on the tip", async (context) => {
      const { expect } = context;
      const c = unsynced(context);
      drifted(c);
      createNotice(board(c), { text: brakeNotice("B-9", failure), session: "ci", minutes: 60 });
      refused(expect, await c.go(), "a dev-brake notice is live: dev brake B-9");
      expect(c.steps()).toEqual([]);
    });

    it("refuses a gated branch with a clean verdict of its own when dev reads brake", async (context) => {
      const { expect } = context;
      const c = unsynced(context);
      const dev = drifted(c, { "web/b.ts": "2" });
      runs(c, [
        [c.git("rev-parse", "prd/throwaway-x"), "green"],
        [dev, "brake"],
      ]);
      refused(expect, await c.go(), "CI reads a brake on dev's tip");
      expect(c.steps()).toEqual([]);
    });

    it("reads the tip land measures against, not a local dev ahead of it", async (context) => {
      const { expect } = context;
      const c = unsynced(context);
      const measured = drifted(c);
      c.commit({ "web/local.ts": "l" }, "unpushed dev work");
      runs(c, [[measured, "brake"]]);
      refused(expect, await c.go(), `CI reads a brake on dev's tip ${measured.slice(0, 8)}`);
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

    it("lands with no verdict on dev", async (context) => {
      const { expect } = context;
      const c = unsynced(context);
      drifted(c);
      landed(expect, await c.go());
    });

    // A green verdict is no brake as "lands with no verdict on dev" is: "file" (a failing
    // verdict that isn't a brake) and an unknown kind are the ones a looser read would take.
    it.for(["file", "something-new"])("lands when dev's tip reads %s", async (kind, context) => {
      const { expect } = context;
      const c = unsynced(context);
      runs(c, [[drifted(c), kind]]);
      landed(expect, await c.go());
    });

    it("lands when GitHub can't be reached, and says so", async (context) => {
      const { expect } = context;
      const c = unsynced(context);
      drifted(c);
      const r = await c.go({ GH_CI: join(c.root, "no-such-stub.mjs") });
      landed(expect, r);
      expect(r.stderr).toContain("dev's brake state couldn't all be read (GitHub couldn't be read for");
    });

    it("lands on an unreadable board, and says so", async (context) => {
      const { expect } = context;
      const c = unsynced(context);
      drifted(c);
      writeFileSync(join(c.root, "a-file"), "x");
      const r = await c.go({ RISA_NOTICES_DIR: join(c.root, "a-file", "notices") });
      landed(expect, r);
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

      it("on the trunk, with a clean drift, syncs and lands", async (context) => {
        const { expect } = context;
        const c = unsynced(context);
        const fix = braked(c, { "web/b.ts": "2", [OWN]: "own" }, { "web/x.test.ts": "t" });
        const r = await c.go({ PR_HEAD_REMOTE: "1", ...item(fix) });
        expect(r.status, r.stdout + r.stderr).toBe(0);
        expect(r.stdout).toContain("land syncs prd/throwaway-x");
        expect(r.stdout).not.toContain("landed on an unsynced tip");
        expect(c.steps()).toEqual([]);
        expect(c.git("merge-base", "--is-ancestor", "dev", "prd/throwaway-x")).toBe("");
      });

      it("off the trunk still refuses", async (context) => {
        const { expect } = context;
        const c = unsynced(context);
        braked(c, { "web/b.ts": "2", [OWN]: "own" }, { "web/x.test.ts": "t" });
        refused(
          expect,
          await c.go(item(c.git("rev-parse", "prd/throwaway-x"))),
          "a dev-brake notice is live: dev brake B-9",
        );
        expect(c.steps()).toEqual([]);
        c.atTip(expect);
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

      // RISA-2777: a drift whose verdict is sync (a file both changed, merging
      // cleanly) reads the brake too: unfixed refuses, fixed syncs.
      const shared = (c) => {
        c.toDev({ "web/s.ts": "1\n2\n3\n4\n5\n" });
        return braked(c, { "web/s.ts": "x\n2\n3\n4\n5\n", [OWN]: "own" }, { "web/s.ts": "1\n2\n3\n4\ny\n" });
      };

      it("off the trunk, with a drift that syncs, refuses naming the brake", async (context) => {
        const { expect } = context;
        const c = unsynced(context);
        shared(c);
        const r = await c.go({ PR_HEAD_REMOTE: "1", ...item(c.git("rev-parse", "prd/throwaway-x")) });
        refused(expect, r, "a dev-brake notice is live: dev brake B-9");
        expect(r.stdout).not.toContain("land syncs");
        c.atTip(expect);
      });

      it("on the trunk, with a drift that syncs, syncs and lands", async (context) => {
        const { expect } = context;
        const c = unsynced(context);
        const fix = shared(c);
        const r = await c.go({ PR_HEAD_REMOTE: "1", ...item(fix) });
        expect(r.status, r.stdout + r.stderr).toBe(0);
        expect(r.stdout).toContain("land syncs prd/throwaway-x");
        expect(c.git("merge-base", "--is-ancestor", "dev", "prd/throwaway-x")).toBe("");
      });

      it("on the trunk, with a drift that conflicts, still refuses", async (context) => {
        const { expect } = context;
        const c = unsynced(context);
        const fix = braked(
          c,
          { "docs/n.md": "mine", "web/b.ts": "2", [OWN]: "own" },
          { "docs/n.md": "theirs" },
        );
        const r = await c.go(item(fix));
        expect(r.status, r.stdout + r.stderr).not.toBe(0);
        expect(r.stderr).toContain("conflicts");
        expect(r.stdout).not.toContain("land syncs");
        c.atTip(expect);
      });
    });

    it("a notice that isn't a brake notice doesn't refuse", async (context) => {
      const { expect } = context;
      const c = unsynced(context);
      drifted(c);
      createNotice(board(c), { text: "landed prd/x in dev as abc1234: dev brake talk", session: "s" });
      createNotice(board(c), { text: "dev brake B-9 without its key", session: "s" });
      landed(expect, await c.go());
    });
  });
});
