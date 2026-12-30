// ./land.sh on an unsynced tip, on CI's verdicts and dev's brakes (test-support/land-unsynced-fixture.mjs).
// The cases run concurrently, each on its own copy of the prepared repo (RISA-2812).
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, vi } from "vitest";

import { brakeNotice } from "../../ci/brake-notice.mjs";
import { createNotice, withdrawNotice } from "../attention/door.ts";
import { OWN, useUnsyncedCases } from "../test-support/land-unsynced-fixture.mjs";
import { lineWith } from "../test-support/line-with.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";

// A landing's limit: a case that lands runs near the default even on an idle machine.
vi.setConfig({ testTimeout: scaledWait(3 * BASE.testTimeout) });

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
    it("a brake that is all dev's still refuses the unsynced landing", async (context) => {
      const { expect } = context;
      const c = unsynced(context);
      c.toDev({ [TEST]: "t" });
      c.started({ "web/b.ts": "2" });
      c.toDev({ "web/dev.ts": "d" });
      const tip = c.git("rev-parse", "prd/throwaway-x");
      fixture(c, {
        byCommit: { [tip]: [{ id: 11, tier: "components", verdict: verdict(tip, "brake") }] },
        devFails: [failing],
      });
      const r = await c.go();
      expect(r.status, r.stdout + r.stderr).not.toBe(0);
      expect(r.stderr).toContain("reads a brake");
      expect(c.steps()).toEqual([]);
    });

    // One landing past what is no brake (RISA-3862): a failure that is all dev's, a red verdict on dev's own tip
    // and notices that aren't dev-brake ones; and over a file both changed, in different places (RISA-5785).
    it("lands on the merge's type check alone past dev's own failure, with landing.skipRetest over a file both changed", async (context) => {
      const { expect } = context;
      const both = (first, last) => `${[first, ...Array(9).fill("kept"), last].join("\n")}\n`;
      const c = unsynced(context);
      c.toDev({ [TEST]: "t", "web/a.ts": both("a", "z") });
      c.started({ "web/a.ts": both("b", "z") });
      c.toDev({ "web/a.ts": both("a", "y") });
      const at = (sha, id) => ({ [sha]: [{ id, tier: "components", verdict: verdict(sha, "file") }] });
      const [tip, dev] = c.git("rev-parse", "prd/throwaway-x", "origin/dev").split("\n");
      fixture(c, { byCommit: { ...at(tip, 11), ...at(dev, 21) }, devFails: [failing] });
      createNotice(board(c), { text: "landed prd/x in dev as abc1234: dev brake talk", session: "s" });
      createNotice(board(c), { text: "dev brake B-9 without its key", session: "s" });
      const config = join(c.root, "config", "risa.json");
      const raw = JSON.parse(readFileSync(config, "utf8"));
      writeFileSync(config, JSON.stringify({ ...raw, landing: { skipRetest: true } }));
      const r = await c.go();
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toEqual(lineWith("landed", "unsynced tip"));
      expect(r.stdout).toEqual(lineWith("no second test", "origin/dev", "web/a.ts"));
      expect(c.steps()).toContain("typecheck");
      // The merge's body says it too: what a count of such landings reads in the trunk's log.
      expect(r.stdout).toEqual(lineWith("gh pr merge ", "--body ", "no\\ second\\ test"));
    });
  });

  describe("on a known dev brake", () => {
    const failure = { key: "k1", job: "unit", file: "web/x.test.ts", name: "fails" };
    const drifted = (c) => {
      c.started();
      c.toDev({ "web/dev.ts": "d" });
    };

    it("refuses when a brake appears during the typecheck", async (context) => {
      const { expect } = context;
      const c = unsynced(context);
      drifted(c);
      const later = join(c.root, "later.json");
      const { id } = createNotice(board(c), { text: brakeNotice("B-9", failure), session: "ci" });
      cpSync(join(board(c), `${id}.json`), later);
      withdrawNotice(board(c), id);
      const r = await c.go({ PNPM_ON_TYPECHECK: `cp "${later}" "${join(board(c), `${id}.json`)}"` });
      expect(r.status, r.stdout + r.stderr).not.toBe(0);
      expect(r.stderr).toEqual(lineWith("moved", "dev-brake notice", "dev brake B-9"));
      expect(r.stdout).not.toContain("unsynced tip");
      expect(c.steps()).toEqual(["typegen", "typecheck"]);
      c.atTip(expect);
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
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toEqual(lineWith("landed", "unsynced tip"));
      expect(r.stderr).toEqual(lineWith("brake state", "GitHub"));
      expect(r.stderr).toEqual(lineWith("couldn't read", "dev-brake notices"));
    });

    // RISA-2757: the brake's fix landed and dev moved again (a test-only commit)
    // before any trunk run cleared the notice: land syncs, as with no brake.
    describe("a live notice whose item has a commit", () => {
      const green = {
        ...{ version: 1, commit: "", runId: "902", tier: "components", ranTier: "components", kind: "green" },
        ...{ flaky: [], brake: { jobs: [], tests: [], files: [] } },
        failed: { tests: [], files: [], jobs: [], unnamedJobs: [] },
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
        expect(r.stdout).not.toContain("unsynced tip");
        expect(c.steps()).toEqual([]);
        expect(c.git("merge-base", "--is-ancestor", "dev", "prd/throwaway-x")).toBe("");
      });

      // What a landing reads of the trunk's brake (dev-brake.ts); a live one it can't call fixed refuses, as above.
      const READS = `
import { brakeFacts, devBrake } from "./loops/landing/dev-brake.ts";
const [main, sha] = process.argv.slice(1);
const facts = brakeFacts({ main, loops: main + "/.loops", trunk: "dev", branch: "prd/throwaway-x", base: "dev" });
console.log(JSON.stringify(devBrake(sha, facts, "notices")));`;

      it("a field of SHAs none on the tip isn't fixed: the brake stands", async (context) => {
        const { expect } = context;
        const c = unsynced(context);
        const fix = braked(c, { "web/b.ts": "2", [OWN]: "own" }, { "web/x.test.ts": "t" });
        const off = c.git("rev-parse", "prd/throwaway-x");
        const read = async (field) => {
          const args = ["--input-type=module", "-e", READS, c.repo, c.git("rev-parse", "dev")];
          const r = await c.run("node", args, { env: c.env(item(field)) });
          expect(r.status, r.stderr).toBe(0);
          return JSON.parse(r.stdout);
        };
        const why = lineWith("dev-brake notice", "dev brake B-9");
        expect(await read(`${off} deadbeef`)).toMatchObject({ why, fixed: false });
        expect(await read(`${off} ${fix}`)).toMatchObject({ why, fixed: true });
      });
    });
  });
});
