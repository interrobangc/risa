// What tidy reads of git and does (./tidy-sources-work.ts, ./tidy-sources-rows.ts, ./tidy-acts.ts), on throwaway repos: a dead record marked ended, branches
// collected and deleted, planning files found. What it decides is build's (../build/tidy.test.mjs).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEAD_RECORD_SECS } from "../build/tidy-facts.ts";
import { tidy } from "../build/tidy.ts";
import { act } from "./tidy-acts.ts";
import { collectPlanningLeaks } from "./tidy-sources-rows.ts";
import { collectBranches, sessionFacts } from "./tidy-sources-work.ts";
import { branchKinds } from "../config/config.ts";
import { tempDir, testTempDir } from "../test-support/test-temp.mjs";

describe("sessions", () => {
  it("tidy --yes marks a dead headless record ended, and leaves one whose pid changed since the read", () => {
    const root = tempDir("tidy-ended-");
    const dir = join(root, ".loops", ".sessions");
    mkdirSync(dir, { recursive: true });
    // A pid that ran and is gone; no bgId, so no daemon is asked.
    const pid = /** @type {number} */ (spawnSync("true").pid);
    const started = new Date(Date.now() - 2 * DEAD_RECORD_SECS * 1000).toISOString();
    const write = (/** @type {string} */ name, /** @type {object} */ r) =>
      writeFileSync(join(dir, `${name}.json`), JSON.stringify(r));
    const read = (/** @type {string} */ name) => JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8"));
    try {
      write("gone", { pid, started, headless: "true" });
      write("retaken", { pid: pid + 1, started, headless: "true" });
      const finding = (/** @type {string} */ name) => ({
        kind: "ended",
        target: name,
        why: "",
        pid,
      });
      expect(act([finding("gone"), finding("retaken")], root)).toBe(0);
      expect(typeof read("gone").ended).toBe("string");
      expect(read("retaken").ended).toBeUndefined();
      expect(act([{ kind: "record", target: "gone", why: "" }], root)).toBe(0);
      expect(existsSync(join(dir, "gone.json"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("branches", () => {
  it("tidy --yes's acts in a repo whose trunk is main, TRUNK unset: deletes a landed slice/ branch, counts one gone as done, keeps and asks about one -d refuses", () => {
    const repo = tempDir("tidy-branches-");
    const git = (/** @type {string[]} */ ...args) =>
      execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    const has = (/** @type {string} */ b) => git("branch", "--list", b).trim() !== "";
    const commit = (/** @type {string} */ f) => {
      writeFileSync(join(repo, f), `${f}\n`);
      git("add", ".");
      git("commit", "-q", "-m", f);
    };
    // The config's trunk is main; the fixture's own is another name.
    const kinds = branchKinds({ branches: { prefixes: branchKinds().prefixes, trunk: "main" } });
    try {
      git("init", "-q", "-b", "main");
      for (const [k, v] of [
        ["user.email", "test@example.com"],
        ["user.name", "Test"],
        ["commit.gpgsign", "false"],
      ])
        git("config", k, v);
      commit("base");
      git("branch", "elsewhere");
      git("branch", "prd/t");
      // slice/t/1 lands in main through prd/t; slice/t/2 is merged into prd/t only.
      for (const n of ["1", "2"]) {
        git("checkout", "-q", "-b", `slice/t/${n}`, "prd/t");
        commit(`work-${n}`);
        git("checkout", "-q", "prd/t");
        git("merge", "-q", "--no-ff", "-m", `merge ${n}`, `slice/t/${n}`);
        if (n === "1") {
          git("checkout", "-q", "main");
          git("merge", "-q", "--no-ff", "-m", "land", "prd/t");
        }
      }
      git("checkout", "-q", "main");
      const branches = collectBranches({ main: repo, env: {}, checkedOut: new Set(["main"]), kinds });
      const lists = tidy({ branches });
      expect(lists.safe.map((f) => f.target)).toEqual(["slice/t/1"]);
      expect(lists.ask.map((f) => f.target)).toContain("slice/t/2");

      // Deleted; then, already gone, done.
      expect(act(lists.safe, repo, lists.ask)).toBe(0);
      expect(has("slice/t/1")).toBe(false);
      expect(act(lists.safe, repo, lists.ask)).toBe(0);

      // In main but not where the main checkout stands: -d refuses; kept and asked, no failure.
      git("branch", "slice/t/3", "main^2");
      git("checkout", "-q", "elsewhere");
      /** @type {import("../build/tidy-facts.ts").Finding[]} */ const ask = [];
      expect(act([{ kind: "branch", target: "slice/t/3", why: "" }], repo, ask)).toBe(0);
      expect(has("slice/t/3")).toBe(true);
      expect(ask.map((f) => [f.kind, f.target])).toEqual([["branch", "slice/t/3"]]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe("review worktrees and branches", () => {
  it("an unmerged review branch is untouched with its worktree, and kept without one", () => {
    const repo = tempDir("tidy-review-");
    const git = (/** @type {string[]} */ ...args) =>
      execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" }); // raw-child: a synchronous git on a temp repo
    try {
      git("init", "-q", "-b", "main");
      for (const [k, v] of [
        ["user.email", "test@example.com"],
        ["user.name", "Test"],
        ["commit.gpgsign", "false"],
      ])
        git("config", k, v);
      git("commit", "-q", "--allow-empty", "-m", "base");
      git("checkout", "-q", "-b", "review/demo");
      git("commit", "-q", "--allow-empty", "-m", "prototype");
      git("checkout", "-q", "main");
      const lists = (/** @type {string[]} */ ...checkedOut) =>
        tidy({
          branches: collectBranches({ main: repo, env: { TRUNK: "main" }, checkedOut: new Set(checkedOut) }),
        });
      expect(lists("main", "review/demo")).toEqual({ safe: [], ask: [], kept: [] });
      const gone = lists("main");
      expect(gone.safe).toEqual([]);
      expect(gone.ask.map((f) => [f.target, f.why])).toEqual([
        ["review/demo", "no worktree, not merged into main: kept, never deleted"],
      ]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe("branches still carrying planning files (RISA-1236)", () => {
  it("gathers them from a throwaway repo: a branch with a plan file, not the trunk or its own plans/ files", () => {
    const repo = tempDir("tidy-leaks-");
    const git = (/** @type {string[]} */ ...args) =>
      execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    try {
      git("init", "-q", "-b", "main");
      for (const [k, v] of [
        ["user.email", "test@example.com"],
        ["user.name", "Test"],
        ["commit.gpgsign", "false"],
      ])
        git("config", k, v);
      mkdirSync(join(repo, "plans"));
      writeFileSync(join(repo, "plans/fixes-rules.md"), "kept by design\n");
      git("add", ".");
      git("commit", "-q", "-m", "trunk");
      git("branch", "slice/y/1");
      git("checkout", "-q", "-b", "prd/x");
      writeFileSync(join(repo, "plans/x-plan.md"), "a plan\n");
      git("add", ".");
      git("commit", "-q", "-m", "plan");
      git("update-ref", "refs/remotes/origin/plan/x", "prd/x");
      git("update-ref", "refs/remotes/origin/ci/unit/x", "prd/x");
      git("update-ref", "refs/remotes/origin/main", "main");
      git("checkout", "-q", "main");
      expect(collectPlanningLeaks(repo, "main")).toEqual([
        { ref: "prd/x", remote: false, files: ["plans/x-plan.md"] },
        { ref: "origin/plan/x", remote: true, files: ["plans/x-plan.md"] },
      ]);
      // Only the folder paths.plans names holds planning files.
      git("checkout", "-q", "-b", "prd/z");
      mkdirSync(join(repo, "work/plans"), { recursive: true });
      writeFileSync(join(repo, "work/plans/z-plan.md"), "a plan\n");
      git("add", ".");
      git("commit", "-q", "-m", "plan elsewhere");
      git("checkout", "-q", "main");
      expect(collectPlanningLeaks(repo, "main", [], "work/plans")).toEqual([
        { ref: "prd/z", remote: false, files: ["work/plans/z-plan.md"] },
      ]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe("an ended session's record with no worktree", () => {
  it("goes, but for a researcher's from before they had names of their own, which mail goes by (RISA-5749)", () => {
    const dir = testTempDir("tidy-records-");
    const ended = { kind: "backlog", ended: "2026-12-01T09:00:00.000Z" };
    const records = [
      { name: "backlog-rye", record: { ...ended, role: "researcher" } },
      { name: "researcher-rye", record: { ...ended, role: "researcher" } },
      { name: "backlog-oats", record: ended },
    ];
    const given = /** @type {any} */ ({ sessionsDir: dir, records });
    const facts = sessionFacts(given, [], { loops: dir, now: Date.parse("2026-12-02T09:00:00.000Z") });
    expect(facts.filter((f) => f.worktreeless).map((f) => f.name)).toEqual([
      "researcher-rye",
      "backlog-oats",
    ]);
  });
});
