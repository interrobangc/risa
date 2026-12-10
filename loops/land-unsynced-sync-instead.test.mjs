// landing/land.sh on an unsynced tip, syncing instead of refusing (land-unsynced-sync has its other
// syncs; test-support/land-unsynced-fixture.mjs).
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { scaledWait } from "./test-support/test-limits.mjs";
import { root, repo, git, commit } from "./test-support/land-fixture.mjs";
import {
  OWN,
  inWt,
  steps,
  env,
  go,
  toDev,
  started,
  atTip,
  useUnsyncedRepo,
} from "./test-support/land-unsynced-fixture.mjs";

useUnsyncedRepo();

describe("landing/land.sh on an unsynced tip", () => {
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
    const ciGreen = () =>
      writeFileSync(join(root, "fixture.json"), JSON.stringify({ byCommit: {}, requested: green() }));
    const synced = () => {
      expect(inWt("rev-parse", "HEAD")).toBe(git("rev-parse", "prd/throwaway-x"));
      expect(
        execFileSync("git", ["-C", repo, "merge-base", "--is-ancestor", "dev", "prd/throwaway-x"]).length,
      ).toBe(0);
    };

    it("syncs when dev brings a package.json, and lands on the synced tip's CI run", () => {
      started({ "web/b.ts": "2", [OWN]: "own" });
      toDev({ "web/package.json": "x" });
      ciGreen();
      const r = go({ PR_HEAD_REMOTE: "1" });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain("web/package.json");
      expect(r.stdout).toContain("land syncs prd/throwaway-x");
      expect(r.stdout).toContain("check: CI green at components");
      expect(steps()).toEqual([]);
      synced();
    });

    it("syncs and reruns CI when the merged result doesn't typecheck", () => {
      started({ "web/b.ts": "2", [OWN]: "own" });
      toDev({ "web/dev.ts": "d" });
      ciGreen();
      const r = go({ PR_HEAD_REMOTE: "1", PNPM_FAIL: "1" });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(steps()).toEqual(["typegen", "typecheck"]);
      expect(r.stdout).toContain("the merged result doesn't typecheck): land syncs");
      expect(r.stdout).not.toContain("landed on an unsynced tip");
      synced();
    });

    it("refuses after RISA_LAND_SYNC_MAX syncs", () => {
      started({ "web/b.ts": "2", [OWN]: "own" });
      toDev({ "web/package.json": "x" });
      ciGreen();
      const r = go({ PR_HEAD_REMOTE: "1", RISA_LAND_SYNC_MAX: "0" });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain("land synced it 0 times already");
      atTip();
    });

    // RISA-1765: a conflict only in CHANGELOG.md's Unreleased lines is one sync's
    // rebuild settles (landing/sync-changelog.mjs): land syncs over it in its turn.
    const LOG = "# Changelog\n\n## Unreleased\n\n### Fixes\n\n- base\n\n## v0.1.0\n\n- old\n";
    const NOTES = "one\ntwo\nthree\nfour\nfive\n";
    const logWith = (/** @type {string} */ line) => LOG.replace("- base\n", `- base\n${line}\n`);

    it("syncs over a conflict only in CHANGELOG's Unreleased lines, and lands", () => {
      commit({ "CHANGELOG.md": LOG }, "changelog");
      git("push", "-q", "origin", "dev");
      started({ "CHANGELOG.md": logWith("- mine"), "web/b.ts": "2", [OWN]: "own" });
      toDev({ "CHANGELOG.md": logWith("- theirs") });
      ciGreen();
      const r = go({ PR_HEAD_REMOTE: "1" });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain("land syncs prd/throwaway-x");
      const landed = git("show", "prd/throwaway-x:CHANGELOG.md");
      expect(landed).toContain("- mine");
      expect(landed).toContain("- theirs");
      expect(landed).not.toContain("<<<<<<<");
      synced();
    });

    // RISA-2250: raises of adjacent docs' budgets conflict only inside BUDGETS, which
    // sync's rebuild settles with each doc's higher budget: land syncs over it too.
    it("syncs over a conflict only in docs-budget.mjs's BUDGETS, and lands", () => {
      const FILE = "loops/docs-budget.mjs";
      const budgets = readFileSync(join(repo, FILE), "utf8");
      const raise = (/** @type {string} */ doc) =>
        budgets.replace(new RegExp(`"${doc}": [^,]+,`), `"${doc}": 1 * 99999,`);
      commit({ "CHANGELOG.md": LOG }, "changelog");
      git("push", "-q", "origin", "dev");
      started({ [FILE]: raise("backlog.md"), "web/b.ts": "2", [OWN]: "own" });
      toDev({ [FILE]: raise("hotfix.md") });
      ciGreen();
      const r = go({ PR_HEAD_REMOTE: "1" });
      expect(r.status, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toContain("land syncs prd/throwaway-x");
      const landed = git("show", `prd/throwaway-x:${FILE}`);
      expect(landed).toContain('"backlog.md": 1 * 99999,');
      expect(landed).toContain('"hotfix.md": 1 * 99999,');
      synced();
    });

    it("still refuses when the merge conflicts in another file too", () => {
      commit({ "CHANGELOG.md": LOG, "docs/notes.md": NOTES }, "changelog");
      git("push", "-q", "origin", "dev");
      started({
        "CHANGELOG.md": logWith("- mine"),
        "docs/notes.md": NOTES.replace("three", "mine"),
        "web/b.ts": "2",
        [OWN]: "own",
      });
      toDev({ "CHANGELOG.md": logWith("- theirs"), "docs/notes.md": NOTES.replace("three", "theirs") });
      ciGreen();
      const r = go({ PR_HEAD_REMOTE: "1" });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(
        /has moved since prd\/throwaway-x last synced \(the merge with (origin\/)?dev conflicts\): run `.+ sync --force`/,
      );
      atTip();
    });

    it("stops the gate when dev moves onto a shared file under it, cancels the run, syncs and lands", async () => {
      started({ "web/b.ts": "2", [OWN]: "own" });
      ciGreen();
      const pending = join(root, "pending");
      const cancels = join(root, "cancels.log");
      writeFileSync(pending, "");
      const first = git("rev-parse", "prd/throwaway-x");
      let out = "";
      const child = spawn(
        "bash",
        ["loops/landing/land.sh", "throwaway-x", "-m", "docs(throwaway-x): t", "--no-review", "--by-user"],
        {
          cwd: repo,
          env: {
            ...process.env,
            ...env(),
            PATH: `${join(root, "bin")}:${process.env.PATH}`,
            RISA_PR_THROWAWAY: "1",
            PR_HEAD: first,
            PR_HEAD_REMOTE: "1",
            RISA_LAND_WATCH: "1",
            GH_RUN_PENDING: pending,
            GH_CANCEL_LOG: cancels,
          },
        },
      );
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (out += d));
      const code = new Promise((done) => child.on("exit", done));
      const live = join(root, "fixture.json.902");
      await expect
        .poll(() => existsSync(live) && readFileSync(live, "utf8") === first, { timeout: scaledWait(30_000) })
        .toBe(true);
      // A shared file from elsewhere, pushed to origin while the run is in progress.
      const other = join(root, "other");
      execFileSync("git", ["clone", "-q", "-b", "dev", join(root, "origin.git"), other]);
      mkdirSync(join(other, "web"), { recursive: true });
      writeFileSync(join(other, "web", "b.ts"), "2");
      writeFileSync(join(other, "web", "c.ts"), "c");
      execFileSync("git", ["-C", other, "add", "-A"]);
      execFileSync("git", [
        "-C",
        other,
        "-c",
        "user.email=t@example.com",
        "-c",
        "user.name=T",
        "commit",
        "-qm",
        "moved",
      ]);
      execFileSync("git", ["-C", other, "push", "-q", "origin", "dev"]);
      // Local dev takes the move (land's sync merges it) without touching
      // origin/dev: land's watcher alone fetches that ref, and a fetch of it here
      // raced the watcher's ("cannot lock ref", RISA-1509). By path, not by the
      // remote's name, so git updates no remote-tracking ref; into a ref of the
      // test's own, not FETCH_HEAD, which the watcher's fetch rewrites.
      const moved = "refs/test/moved";
      git("fetch", "-q", "--no-write-fetch-head", join(root, "origin.git"), `dev:${moved}`);
      git("merge", "-q", "--ff-only", moved);
      expect(await code, out).toBe(0);
      expect(out).toContain("moved under the gate");
      expect(out).toContain("cancelled run 902 on ci/components/prd-throwaway-x");
      expect(out).not.toContain("could not delete");
      expect(readFileSync(cancels, "utf8").trim()).toBe("902");
      expect(out).toContain("land syncs prd/throwaway-x");
      expect(readFileSync(live, "utf8")).not.toBe(first);
      synced();
    });
  });

  // RISA-1586: another process fetching origin/dev at the same moment holds its ref
  // lock, and git fails the landing's fetch with "cannot lock ref". A git on PATH
  // logs each fetch's exit code and, with FETCH_FREE set, frees the lock once a
  // fetch has failed on it (the barrier: no timing). The fetch is land_unsynced's,
  // after the typecheck, which moves origin/dev (so the fetch has a ref to lock)
  // and takes the lock.
});
