// prd.sh sync on a branch that still tracks plan files the trunk moved to the store
// (backlog to-store; loops/planning/plan-sync.ts, RISA-1229). test-support/land-fixture.mjs's throwaway repo,
// with `inbox.planning` on a temp bare store and the clones folders under the test's root.
// Tests ./commands/cli.ts sync (through ./commands/arms-checkout.ts).
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { BRANCH } from "./store/private-store-read.ts";
import { storeFor } from "./store/private-store-write.ts";
import { root, repo, git, commit, branch, useLandRepo } from "./test-support/land-fixture.mjs";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { copyBacklog } from "./test-support/test-backlog-files.mjs";
import { runGroup } from "./test-support/test-temp.mjs";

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

describe("prd.sh sync and plans moved to the store", () => {
  /** @type {string} */ let store;
  const wt = () => join(repo, ".loops", "throwaway-x");
  const inWt = (...a) => execFileSync("git", ["-C", wt(), ...a], { encoding: "utf8", stdio: "pipe" }).trim();
  const storeAt = () => storeFor(store, { env: { RISA_INBOX_STORE: join(root, "clones-other") } });
  const storeCommits = () =>
    Number(execFileSync("git", ["-C", store, "rev-list", "--count", BRANCH]).toString());
  const syncWith = (/** @type {Record<string, string>} */ extra, /** @type {string[]} */ ...args) =>
    runGroup(process.execPath, [join(wt(), "loops/commands/cli.ts"), "sync", ...args], {
      cwd: wt(),
      encoding: "utf8",
      env: {
        ...process.env,
        ...extra,
        ...IDENTITY,
        RISA_INBOX_STORE: join(root, "clones"),
        RISA_MACHINE_CONFIG: join(root, "machine.json"),
        RISA_LEASE_ROOT: join(root, "leases"),
        RISA_NOTICES_DIR: join(root, "notices"),
        RISA_LOAD_GATE: "off",
      },
    });
  const syncIt = (/** @type {string[]} */ ...args) => syncWith({}, ...args);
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
    copyBacklog(repo, { cli: false });
    commit({ [PLAN]: OLD, [PRD]: PRD_TEXT }, "plans and modules");
  });

  it("keeps the branch's unlanded hand-over and saves it over the store's older copy", () => {
    // The standing branch, with no worktree, changes its plan's Status.
    branch({ [PLAN]: NEW, "web/own.ts": "own" });
    toStore();
    git("worktree", "add", "-q", wt(), "prd/throwaway-x");
    const before = storeCommits();
    const r = syncIt("--force");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain("throwaway-x's plan left git for the store's pulled copy");
    expect(r.stdout).toContain("Merged dev into prd/throwaway-x");
    expect(readFileSync(join(wt(), PLAN), "utf8")).toBe(NEW);
    expect(readFileSync(join(wt(), PRD), "utf8")).toBe(PRD_TEXT);
    expect(inWt("ls-files", "plans")).toBe("");
    expect(inWt("status", "--porcelain")).toBe("");
    expect(inWt("rev-list", "--parents", "-n", "1", "HEAD").split(" ")).toHaveLength(3);
    expect(storeAt().read("fixture/throwaway-x-plan.md")).toBe(NEW);
    expect(storeAt().read("fixture/throwaway-x-prd.md")).toBe(PRD_TEXT);
    expect(storeCommits()).toBe(before + 1);
  });

  it("takes the store's copy of a plan the branch never changed, saving nothing", () => {
    branch({ "web/own.ts": "own" });
    toStore();
    git("worktree", "add", "-q", wt(), "prd/throwaway-x");
    const before = storeCommits();
    const r = syncIt("--force");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain("nothing to save");
    expect(readFileSync(join(wt(), PLAN), "utf8")).toBe(OLD);
    expect(inWt("ls-files", "plans")).toBe("");
    expect(storeCommits()).toBe(before);
  });

  it("finishes the merge when the store can't be read at restore, keeping the branch's copy", () => {
    branch({ [PLAN]: NEW, "web/own.ts": "own" });
    toStore();
    git("worktree", "add", "-q", wt(), "prd/throwaway-x");
    // A `node` first on PATH that, for the restore, takes the store and its clone away.
    const bin = join(root, "bin-broken-store");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "node"),
      [
        "#!/bin/sh",
        `case "$*" in *"plan-sync.ts restore"*) rm -rf '${store}' '${join(root, "clones")}' ;; esac`,
        `exec '${process.execPath}' "$@"`,
        "",
      ].join("\n"),
    );
    chmodSync(join(bin, "node"), 0o755);
    const r = syncWith({ PATH: `${bin}:${process.env.PATH}` }, "--force");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(existsSync(store)).toBe(false);
    expect(r.stdout).toContain("plans pull throwaway-x --keep, then plans save throwaway-x");
    expect(r.stdout).toContain("Merged dev into prd/throwaway-x");
    expect(existsSync(join(wt(), inWt("rev-parse", "--git-path", "MERGE_HEAD")))).toBe(false);
    expect(inWt("rev-list", "--parents", "-n", "1", "HEAD").split(" ")).toHaveLength(3);
    expect(readFileSync(join(wt(), PLAN), "utf8")).toBe(NEW);
    expect(inWt("ls-files", "plans")).toBe("");
    expect(inWt("status", "--short")).toBe("");
    expect(existsSync(join(wt(), inWt("rev-parse", "--git-path", "risa-plans/throwaway-x.aside")))).toBe(
      false,
    );
  });

  it("stops before merging, on one line, when the store is down with no cached clone at aside", () => {
    branch({ [PLAN]: NEW, "web/own.ts": "own" });
    toStore();
    git("worktree", "add", "-q", wt(), "prd/throwaway-x");
    rmSync(store, { recursive: true, force: true });
    rmSync(join(root, "clones"), { recursive: true, force: true });
    const tip = inWt("rev-parse", "HEAD");
    const r = syncIt("--force");
    expect(r.status, r.stdout + r.stderr).not.toBe(0);
    const line = r.stderr.split("\n").find((l) => l.startsWith("plan-sync: aside throwaway-x: "));
    expect(line, r.stderr).toBeDefined();
    expect(line).toContain("the sync stopped before merging");
    expect(r.stderr).not.toMatch(/^\s+at /m);
    expect(existsSync(join(wt(), inWt("rev-parse", "--git-path", "MERGE_HEAD")))).toBe(false);
    expect(inWt("rev-parse", "HEAD")).toBe(tip);
    expect(existsSync(join(wt(), inWt("rev-parse", "--git-path", "risa-plans/throwaway-x.aside")))).toBe(
      false,
    );
    expect(readFileSync(join(wt(), PLAN), "utf8")).toBe(NEW);
  });

  // RISA-1846: the fast-forward of a fully landed branch (RISA-1592) took the trunk's
  // deletion and left the worktree with no plan.
  it("fast-forwards a fully landed branch and pulls the plan files the trunk moved", () => {
    branch({ "web/own.ts": "own" });
    git("merge", "-q", "--no-ff", "-m", "land", "prd/throwaway-x");
    toStore();
    git("worktree", "add", "-q", wt(), "prd/throwaway-x");
    const r = syncIt();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain("fast-forwarded it to dev");
    expect(r.stdout).toContain("throwaway-x's plan left git for the store's pulled copy");
    expect(inWt("rev-parse", "HEAD")).toBe(git("rev-parse", "dev"));
    expect(readFileSync(join(wt(), PLAN), "utf8")).toBe(OLD);
    expect(readFileSync(join(wt(), PRD), "utf8")).toBe(PRD_TEXT);
    expect(inWt("ls-files", "plans")).toBe("");
    expect(inWt("status", "--porcelain")).toBe("");
  });

  it("fast-forwards as before when the trunk moved no plan", () => {
    branch({ "web/own.ts": "own" });
    git("merge", "-q", "--no-ff", "-m", "land", "prd/throwaway-x");
    commit({ "web/dev.ts": "d" }, "dev work");
    git("worktree", "add", "-q", wt(), "prd/throwaway-x");
    const r = syncIt();
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain("fast-forwarded it to dev");
    expect(r.stdout).not.toContain("left git");
    expect(inWt("rev-parse", "HEAD")).toBe(git("rev-parse", "dev"));
    expect(inWt("ls-files", "plans")).toBe(`${PLAN}\n${PRD}`.split("\n").sort().join("\n"));
  });

  it("merges as before when the trunk changed nothing in plans/", () => {
    branch({ [PLAN]: NEW });
    commit({ "web/dev.ts": "d" }, "dev work");
    git("worktree", "add", "-q", wt(), "prd/throwaway-x");
    const r = syncIt("--force");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).not.toContain("left git");
    expect(r.stdout).toContain("Merged dev into prd/throwaway-x");
    expect(inWt("ls-files", "plans")).toBe(`${PLAN}\n${PRD}`.split("\n").sort().join("\n"));
    expect(existsSync(join(wt(), "web/dev.ts"))).toBe(true);
  });
});
