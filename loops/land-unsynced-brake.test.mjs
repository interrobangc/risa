// land.sh on an unsynced tip, on CI's verdicts and dev's brakes (test-support/land-unsynced-fixture.mjs).
import { cpSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { brakeNotice } from "../ci/blame.mjs";
import { createNotice, withdrawNotice } from "./notices.mjs";
import { root, git, commit } from "./land-fixture.mjs";
import {
  OWN,
  steps,
  go,
  toDev,
  started,
  atTip,
  useUnsyncedRepo,
} from "./test-support/land-unsynced-fixture.mjs";

useUnsyncedRepo();

describe("land.sh on an unsynced tip", () => {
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
    const withVerdict = (kind) => {
      toDev({ [TEST]: "t" });
      started({ "web/b.ts": "2" });
      toDev({ "web/dev.ts": "d" });
      const tip = git("rev-parse", "prd/throwaway-x");
      writeFileSync(
        join(root, "fixture.json"),
        JSON.stringify({
          byCommit: { [tip]: [{ id: 11, tier: "components", verdict: verdict(tip, kind) }] },
          devFails: [failing],
        }),
      );
    };

    it("a brake that is all dev's still refuses the unsynced landing", () => {
      withVerdict("brake");
      const r = go();
      expect(r.status, r.stdout + r.stderr).not.toBe(0);
      expect(r.stderr).toContain("CI reads a brake");
      expect(steps()).toEqual([]);
    });

    it("an unknown verdict refuses, and no typecheck runs", () => {
      withVerdict("something-new");
      const r = go();
      expect(r.status).not.toBe(0);
      expect(steps()).toEqual([]);
    });

    it("a failure that is all dev's lands unsynced", () => {
      withVerdict("file");
      const r = go();
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain("landed on an unsynced tip");
    });
  });

  describe("on a known dev brake", () => {
    const board = () => join(root, "notices");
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
    const runs = (verdicts) =>
      writeFileSync(
        join(root, "fixture.json"),
        JSON.stringify({
          byCommit: Object.fromEntries(
            verdicts.map(([sha, kind], i) => [
              sha,
              [{ id: 21 + i, tier: "components", verdict: ciVerdict(sha, kind) }],
            ]),
          ),
        }),
      );
    const drifted = (files) => {
      started(files);
      toDev({ "web/dev.ts": "d" });
      return git("rev-parse", "origin/dev");
    };
    const refused = (r, why) => {
      expect(r.status, r.stdout + r.stderr).not.toBe(0);
      expect(r.stderr).toContain("has moved since");
      expect(r.stderr).toContain(why);
      expect(r.stdout).not.toContain("landed on an unsynced tip");
    };
    const landed = (r) => {
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain("landed on an unsynced tip");
    };

    it("refuses a tier none branch when dev's tip reads brake", () => {
      runs([[drifted(), "brake"]]);
      refused(go(), "CI reads a brake on dev's tip");
      expect(steps()).toEqual([]);
    });

    it("refuses a Markdown-only branch when dev's tip reads brake", () => {
      runs([[drifted({ "docs/own.md": "own" }), "brake"]]);
      refused(go(), "CI reads a brake on dev's tip");
    });

    it("refuses a tier none branch on a live dev-brake notice with no verdict on the tip", () => {
      drifted();
      createNotice(board(), { text: brakeNotice("B-9", failure), session: "ci", minutes: 60 });
      refused(go(), "a dev-brake notice is live: dev brake B-9");
      expect(steps()).toEqual([]);
    });

    it("refuses a gated branch with a clean verdict of its own when dev reads brake", () => {
      const dev = drifted({ "web/b.ts": "2" });
      runs([
        [git("rev-parse", "prd/throwaway-x"), "green"],
        [dev, "brake"],
      ]);
      refused(go(), "CI reads a brake on dev's tip");
      expect(steps()).toEqual([]);
    });

    it("reads the tip land measures against, not a local dev ahead of it", () => {
      const measured = drifted();
      commit({ "web/local.ts": "l" }, "unpushed dev work");
      runs([[measured, "brake"]]);
      refused(go(), `CI reads a brake on dev's tip ${measured.slice(0, 8)}`);
    });

    it("refuses when a brake appears during the typecheck", () => {
      drifted();
      const later = join(root, "later.json");
      const { id } = createNotice(board(), { text: brakeNotice("B-9", failure), session: "ci" });
      cpSync(join(board(), `${id}.json`), later);
      withdrawNotice(board(), id);
      const r = go({ PNPM_ON_TYPECHECK: `cp "${later}" "${join(board(), `${id}.json`)}"` });
      refused(r, "a dev-brake notice is live");
      expect(steps()).toEqual(["typegen", "typecheck"]);
      atTip();
    });

    it("lands with no verdict on dev", () => {
      drifted();
      landed(go());
    });

    it.each(["green", "file", "something-new"])("lands when dev's tip reads %s", (kind) => {
      runs([[drifted(), kind]]);
      landed(go());
    });

    it("lands when GitHub can't be reached, and says so", () => {
      drifted();
      const r = go({ GH_CI: join(root, "no-such-stub.mjs") });
      landed(r);
      expect(r.stderr).toContain("dev's brake state couldn't all be read (GitHub couldn't be read for");
    });

    it("lands on an unreadable board, and says so", () => {
      drifted();
      writeFileSync(join(root, "a-file"), "x");
      const r = go({ RISA_NOTICES_DIR: join(root, "a-file", "notices") });
      landed(r);
      expect(r.stderr).toContain("couldn't read the dev-brake notices");
    });

    it("an expired brake notice doesn't refuse", () => {
      drifted();
      createNotice(board(), {
        text: brakeNotice("B-9", failure),
        session: "ci",
        minutes: 60,
        now: Date.now() - 2 * 3600_000,
      });
      landed(go());
    });

    it("a withdrawn brake notice doesn't refuse", () => {
      drifted();
      const { id } = createNotice(board(), { text: brakeNotice("B-9", failure), session: "ci" });
      withdrawNotice(board(), id);
      landed(go());
    });

    // RISA-2757: the brake's fix landed and dev moved again (a test-only commit)
    // before any trunk run cleared the notice: land syncs, as with no brake.
    describe("a live notice whose item has a commit", () => {
      const green = {
        ...ciVerdict("", "green"),
        runId: "902",
      };
      const braked = (files, after) => {
        started(files);
        toDev({ "web/fix.ts": "f" });
        const fix = git("rev-parse", "dev");
        toDev(after);
        createNotice(board(), { text: brakeNotice("B-9", failure), session: "ci", minutes: 60 });
        writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit: {}, requested: green }));
        return fix;
      };
      const item = (commit) => ({
        BACKLOG_EXTRA: JSON.stringify([{ id: "B-9", type: "bug", status: "landed", title: "t", commit }]),
      });

      it("on the trunk, with a clean drift, syncs and lands", () => {
        const fix = braked({ "web/b.ts": "2", [OWN]: "own" }, { "web/x.test.ts": "t" });
        const r = go({ PR_HEAD_REMOTE: "1", ...item(fix) });
        expect(r.status, r.stdout + r.stderr).toBe(0);
        expect(r.stdout).toContain("land syncs prd/throwaway-x");
        expect(r.stdout).not.toContain("landed on an unsynced tip");
        expect(steps()).toEqual([]);
        expect(git("merge-base", "--is-ancestor", "dev", "prd/throwaway-x")).toBe("");
      });

      it("off the trunk still refuses", () => {
        braked({ "web/b.ts": "2", [OWN]: "own" }, { "web/x.test.ts": "t" });
        refused(go(item(git("rev-parse", "prd/throwaway-x"))), "a dev-brake notice is live: dev brake B-9");
        expect(steps()).toEqual([]);
        atTip();
      });

      // RISA-2790: a commit field naming several SHAs (a fix in more than one
      // commit) reads fixed when any one of them is on the tip.
      it("on the trunk, a field of two SHAs with one on the tip, syncs and lands", () => {
        const fix = braked({ "web/b.ts": "2", [OWN]: "own" }, { "web/x.test.ts": "t" });
        const off = git("rev-parse", "--short", "prd/throwaway-x");
        const r = go({ PR_HEAD_REMOTE: "1", ...item(`${off}, ${fix.slice(0, 7)}`) });
        expect(r.status, r.stdout + r.stderr).toBe(0);
        expect(r.stdout).toContain("land syncs prd/throwaway-x");
        expect(git("merge-base", "--is-ancestor", "dev", "prd/throwaway-x")).toBe("");
      });

      it("a field of SHAs none on the tip still refuses", () => {
        braked({ "web/b.ts": "2", [OWN]: "own" }, { "web/x.test.ts": "t" });
        const off = git("rev-parse", "prd/throwaway-x");
        const r = go(item(`${off} deadbeef`));
        refused(r, "a dev-brake notice is live: dev brake B-9");
        expect(steps()).toEqual([]);
        atTip();
      });

      // RISA-2777: a drift whose verdict is sync (a file both changed, merging
      // cleanly) reads the brake too: unfixed refuses, fixed syncs.
      const shared = () => {
        toDev({ "web/s.ts": "1\n2\n3\n4\n5\n" });
        return braked({ "web/s.ts": "x\n2\n3\n4\n5\n", [OWN]: "own" }, { "web/s.ts": "1\n2\n3\n4\ny\n" });
      };

      it("off the trunk, with a drift that syncs, refuses naming the brake", () => {
        shared();
        const r = go({ PR_HEAD_REMOTE: "1", ...item(git("rev-parse", "prd/throwaway-x")) });
        refused(r, "a dev-brake notice is live: dev brake B-9");
        expect(r.stdout).not.toContain("land syncs");
        atTip();
      });

      it("on the trunk, with a drift that syncs, syncs and lands", () => {
        const fix = shared();
        const r = go({ PR_HEAD_REMOTE: "1", ...item(fix) });
        expect(r.status, r.stdout + r.stderr).toBe(0);
        expect(r.stdout).toContain("land syncs prd/throwaway-x");
        expect(git("merge-base", "--is-ancestor", "dev", "prd/throwaway-x")).toBe("");
      });

      it("on the trunk, with a drift that conflicts, still refuses", () => {
        const fix = braked({ "docs/n.md": "mine", "web/b.ts": "2", [OWN]: "own" }, { "docs/n.md": "theirs" });
        const r = go(item(fix));
        expect(r.status, r.stdout + r.stderr).not.toBe(0);
        expect(r.stderr).toContain("conflicts");
        expect(r.stdout).not.toContain("land syncs");
        atTip();
      });
    });

    it("a notice that isn't a brake notice doesn't refuse", () => {
      drifted();
      createNotice(board(), { text: "landed prd/x in dev as abc1234: dev brake talk", session: "s" });
      createNotice(board(), { text: "dev brake B-9 without its key", session: "s" });
      landed(go());
    });
  });
});
