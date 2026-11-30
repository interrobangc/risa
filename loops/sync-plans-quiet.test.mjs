// The quiet variant: prd.sh sync prints git's merge output only when it fails (RISA-1243).
// Fixture copied from sync-plans.test.mjs. prd.sh sync on a branch that still tracks plan files the trunk moved to the store
// (backlog to-store; backlog/plan-sync.mjs, RISA-1229). land-fixture.mjs's throwaway repo,
// with `inbox.planning` on a temp bare store and the clones folders under the test's root.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { BRANCH, storeFor } from "../backlog/inbox-store.mjs";
import { root, repo, git, commit, branch, useLandRepo } from "./land-fixture.mjs";
import { BASE, scaledWait } from "./test-limits.mjs";

useLandRepo();
vi.setConfig({ testTimeout: scaledWait(2 * BASE.testTimeout) });

const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const PLAN = "plans/throwaway-x-plan.md";
const PRD = "plans/throwaway-x-prd.md";
const OLD = "# Plan: throwaway-x\n\n## Status\n\nwave 1 planned\n";
const NEW = `${OLD}\nwave 1 landed; hand-over: slice 3 next\n`;
const PRD_TEXT = "# PRD: throwaway-x\n";

describe("prd.sh sync keeps git's conflict noise to itself", () => {
  /** @type {string} */ let store;
  const wt = () => join(repo, ".loops", "throwaway-x");
  const inWt = (...a) => execFileSync("git", ["-C", wt(), ...a], { encoding: "utf8", stdio: "pipe" }).trim();
  const storeAt = () => storeFor(store, { env: { RISA_INBOX_STORE: join(root, "clones-other") } });
  const storeCommits = () =>
    Number(execFileSync("git", ["-C", store, "rev-list", "--count", BRANCH]).toString());
  const syncIt = (/** @type {string[]} */ ...args) =>
    spawnSync("bash", [join(wt(), "loops/prd.sh"), "sync", ...args], {
      cwd: wt(),
      encoding: "utf8",
      env: {
        ...process.env,
        ...IDENTITY,
        RISA_INBOX_STORE: join(root, "clones"),
        RISA_MACHINE_CONFIG: join(root, "machine.json"),
        RISA_LEASE_ROOT: join(root, "leases"),
        RISA_NOTICES_DIR: join(root, "notices"),
        RISA_LOAD_GATE: "off",
      },
    });
  /** The trunk's to-store: the store gets the trunk's copies, the trunk deletes them. */
  const toStore = () => {
    storeAt().writeFiles(
      ["fixture/throwaway-x-plan.md", "fixture/throwaway-x-prd.md"],
      () => ({ "fixture/throwaway-x-plan.md": OLD, "fixture/throwaway-x-prd.md": PRD_TEXT }),
      "seed",
      { log: () => {} },
    );
    git("rm", "-q", PLAN, PRD);
    git("commit", "-qm", "chore(backlog): plans to the store");
  };

  beforeEach(() => {
    Object.assign(process.env, IDENTITY);
    store = join(root, "store.git");
    execFileSync("git", ["init", "-q", "--bare", store]);
    const config = JSON.parse(readFileSync(/** @type {string} */ (process.env.RISA_CONFIG), "utf8"));
    writeFileSync(
      /** @type {string} */ (process.env.RISA_CONFIG),
      JSON.stringify({ ...config, inbox: { repo: store, planning: true } }, null, 2),
    );
    // The plan modules the sync runs (the fixture's backlog.mjs stays a stub).
    const here = new URL("../backlog/", import.meta.url).pathname;
    for (const file of ["plan-copy.mjs", "plan-sync.mjs", "format.mjs"])
      cpSync(join(here, file), join(repo, "backlog", file));
    commit({ [PLAN]: OLD, [PRD]: PRD_TEXT }, "plans and modules");
  });

  it("succeeds without printing git's conflict lines for the moved plan files", () => {
    branch({ [PLAN]: NEW, "web/own.ts": "own" });
    toStore();
    git("worktree", "add", "-q", wt(), "prd/throwaway-x");
    const r = syncIt("--force");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout + r.stderr).not.toContain("CONFLICT");
    expect(r.stdout + r.stderr).not.toContain("Automatic merge failed");
    expect(r.stdout).toContain("Merged dev into prd/throwaway-x");
  });

  it("dies on a real conflict and names that file's conflict", () => {
    commit({ "web/c.ts": "base" }, "base c");
    branch({ [PLAN]: NEW, "web/c.ts": "own" });
    commit({ "web/c.ts": "dev" }, "dev c");
    toStore();
    git("worktree", "add", "-q", wt(), "prd/throwaway-x");
    const r = syncIt("--force");
    expect(r.status).not.toBe(0);
    expect(r.stdout + r.stderr).toContain("CONFLICT (content): Merge conflict in web/c.ts");
    expect(r.stdout + r.stderr).toContain("stopped on conflicts");
  });
});
