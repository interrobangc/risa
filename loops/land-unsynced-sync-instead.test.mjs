// landing/land.sh on an unsynced tip, syncing instead of refusing (land-unsynced-sync has its other
// syncs; test-support/land-unsynced-fixture.mjs).
// The cases run concurrently, each on its own copy of the prepared repo (RISA-3867): the first is
// two CI gates and a sync, which under load ran past the limit of a file's one-at-a-time cases.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "vitest";

import { runShort } from "./test-support/test-temp.mjs";
import { scaledWait } from "./test-support/test-limits.mjs";
import { OWN, useUnsyncedCases } from "./test-support/land-unsynced-fixture.mjs";

const unsynced = useUnsyncedCases();

describe.concurrent("landing/land.sh on an unsynced tip", () => {
  // landing-ci-only: where a sync fixes the drift and a CI tier runs, land syncs the
  // branch itself and the gate tests the synced tip; no local check runs.
  describe("syncing instead of refusing", () => {
    const green = (tip = "") => ({
      version: 1,
      commit: tip,
      runId: "902",
      tier: "components",
      ranTier: "components",
      kind: "green",
      flaky: [],
      brake: { jobs: [], tests: [], files: [] },
      failed: { tests: [], files: [], jobs: [], unnamedJobs: [] },
    });
    const ciGreen = (c) =>
      writeFileSync(join(c.root, "fixture.json"), JSON.stringify({ byCommit: {}, requested: green() }));
    const synced = (expect, c) => {
      expect(c.inWt("rev-parse", "HEAD")).toBe(c.git("rev-parse", "prd/throwaway-x"));
      // Throws unless dev is in the branch.
      expect(c.git("merge-base", "--is-ancestor", "dev", "prd/throwaway-x")).toBe("");
    };

    it("syncs and reruns CI when the merged result doesn't typecheck", async (context) => {
      const { expect } = context;
      const c = unsynced(context);
      c.started({ "web/b.ts": "2", [OWN]: "own" });
      c.toDev({ "web/dev.ts": "d" });
      ciGreen(c);
      const r = await c.go({ PR_HEAD_REMOTE: "1", PNPM_FAIL: "1" });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(c.steps()).toEqual(["typegen", "typecheck"]);
      expect(r.stdout).toContain("the merged result doesn't typecheck): land syncs");
      expect(r.stdout).not.toContain("landed on an unsynced tip");
      synced(expect, c);
    });

    it("refuses after RISA_LAND_SYNC_MAX syncs", async (context) => {
      const { expect } = context;
      const c = unsynced(context);
      c.started({ "web/b.ts": "2", [OWN]: "own" });
      c.toDev({ "web/package.json": "x" });
      ciGreen(c);
      const r = await c.go({ PR_HEAD_REMOTE: "1", RISA_LAND_SYNC_MAX: "0" });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("land synced it 0 times already");
      c.atTip(expect);
    });

    // What sync's own rebuild settles (landing/sync-changelog.ts), land syncs over in its turn: CHANGELOG.md's
    // Unreleased lines (RISA-1765), raises of adjacent docs' BUDGETS (RISA-2250) and the context pairs'
    // counts, added up (RISA-4819).
    const LOG = "# Changelog\n\n## Unreleased\n\n### Fixes\n\n- base\n\n## v0.1.0\n\n- old\n";
    const logWith = (/** @type {string} */ line) => LOG.replace("- base\n", `- base\n${line}\n`);

    it("syncs over conflicts only in what a sync settles, and lands", async (context) => {
      const { expect } = context;
      const c = unsynced(context);
      const BUDGETS = "loops/docs-budget.ts";
      const budgets = readFileSync(join(c.repo, BUDGETS), "utf8");
      const raise = (/** @type {string} */ doc) =>
        budgets.replace(new RegExp(`"${doc}": [^,]+,`), `"${doc}": 1 * 99999,`);
      const PAIRS = "loops/checks/context-pairs.json";
      const pairs = (/** @type {number} */ n) => `${JSON.stringify({ allowed: { "a -> b": n } }, null, 2)}\n`;
      c.commit({ "CHANGELOG.md": LOG, [PAIRS]: pairs(5) }, "changelog and pairs");
      c.git("push", "-q", "origin", "dev");
      c.started({
        "CHANGELOG.md": logWith("- mine"),
        [BUDGETS]: raise("backlog.md"),
        [PAIRS]: pairs(6),
        "web/b.ts": "2",
        [OWN]: "own",
      });
      c.toDev({ "CHANGELOG.md": logWith("- theirs"), [BUDGETS]: raise("hotfix.md"), [PAIRS]: pairs(8) });
      ciGreen(c);
      const r = await c.go({ PR_HEAD_REMOTE: "1" });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain("land syncs prd/throwaway-x");
      const landed = (/** @type {string} */ file) => c.git("show", `prd/throwaway-x:${file}`);
      expect(landed("CHANGELOG.md")).toContain("- mine");
      expect(landed("CHANGELOG.md")).toContain("- theirs");
      expect(landed("CHANGELOG.md")).not.toContain("<<<<<<<");
      expect(landed(BUDGETS)).toContain('"backlog.md": 1 * 99999,');
      expect(landed(BUDGETS)).toContain('"hotfix.md": 1 * 99999,');
      expect(landed(PAIRS)).toBe(pairs(9).trim());
      synced(expect, c);
    });

    it("stops the gate when dev moves onto a shared file under it, cancels the run, syncs and lands", async (context) => {
      const { expect } = context;
      const c = unsynced(context);
      c.started({ "web/b.ts": "2", [OWN]: "own" });
      ciGreen(c);
      const pending = join(c.root, "pending");
      const cancels = join(c.root, "cancels.log");
      writeFileSync(pending, "");
      const first = c.git("rev-parse", "prd/throwaway-x");
      const landing = c.go({
        PR_HEAD_REMOTE: "1",
        RISA_LAND_WATCH: "1",
        GH_RUN_PENDING: pending,
        GH_CANCEL_LOG: cancels,
      });
      const live = join(c.root, "fixture.json.902");
      await expect
        .poll(() => existsSync(live) && readFileSync(live, "utf8") === first, { timeout: scaledWait(30_000) })
        .toBe(true);
      // A shared file from elsewhere, pushed to origin while the run is in progress.
      const other = join(c.root, "other");
      const gitIn = (/** @type {string} */ dir, /** @type {string[]} */ ...a) => {
        const g = runShort("git", ["-C", dir, ...a], { encoding: "utf8", limit: 60 });
        expect(g.status, g.stderr).toBe(0);
      };
      gitIn(c.root, "clone", "-q", "-b", "dev", join(c.root, "origin.git"), other);
      mkdirSync(join(other, "web"), { recursive: true });
      writeFileSync(join(other, "web", "b.ts"), "2");
      writeFileSync(join(other, "web", "c.ts"), "c");
      gitIn(other, "add", "-A");
      gitIn(other, "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-qm", "moved");
      gitIn(other, "push", "-q", "origin", "dev");
      // Local dev takes the move (land's sync merges it) without touching
      // origin/dev: land's watcher alone fetches that ref, and a fetch of it here
      // raced the watcher's ("cannot lock ref", RISA-1509). By path, not by the
      // remote's name, so git updates no remote-tracking ref; into a ref of the
      // test's own, not FETCH_HEAD, which the watcher's fetch rewrites.
      const moved = "refs/test/moved";
      c.git("fetch", "-q", "--no-write-fetch-head", join(c.root, "origin.git"), `dev:${moved}`);
      c.git("merge", "-q", "--ff-only", moved);
      const r = await landing;
      const out = r.stdout + r.stderr;
      expect(r.status, out).toBe(0);
      expect(out).toContain("moved under the gate");
      expect(out).toContain("cancelled run 902 on ci/components/prd-throwaway-x");
      expect(out).not.toContain("could not delete");
      expect(readFileSync(cancels, "utf8").trim()).toBe("902");
      expect(out).toContain("land syncs prd/throwaway-x");
      expect(readFileSync(live, "utf8")).not.toBe(first);
      synced(expect, c);
    });
  });
});
