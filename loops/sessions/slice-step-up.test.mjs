// The step-up (slice-step-up.ts) in a throwaway repo: a plan with a Sonnet and an Opus slice,
// and their slice worktrees.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";
import { isFinal } from "./slice-handoff.mjs";
import { recordRedo, redoBriefPath, redoPath } from "./slice-redo.ts";
import { stepUp, StepUpRefusal } from "./slice-step-up.ts";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });

const PLAN = `# Plan: T

## Slice 1: First

Stack: no · Reads: none · Tests: unit · Model: sonnet

## Slice 2: Second

Stack: no · Reads: none · Tests: unit

## Slice 3: Third

Stack: no · Reads: none · Tests: unit · Model: sonnet
`;

describe("stepUp", () => {
  /** @type {string} */ let main;
  /** @type {NodeJS.ProcessEnv} */ let env;
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...a) => {
    const r = runGroup("git", ["-C", cwd, ...a], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  };
  const worktree = (/** @type {string} */ n) => join(main, ".loops", `t-${n}`);

  beforeAll(() => {
    main = join(realpathSync(tempDir("slice-step-up-")), "repo");
    mkdirSync(main);
    env = { ...process.env, RISA_MAIN: main, RISA_WATCH_DIR: "" };
    git(main, "init", "-q", "-b", "dev");
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git(main, "config", k, v);
    mkdirSync(join(main, "plans"));
    writeFileSync(join(main, "plans/t-plan.md"), PLAN);
    writeFileSync(join(main, ".gitignore"), ".loops/\n");
    git(main, "add", ".");
    git(main, "commit", "-q", "-m", "docs(t): plan");
    for (const n of ["1", "2", "3"]) git(main, "worktree", "add", "-q", "-b", `slice/t/${n}`, worktree(n));
  });

  it("writes the reason as the rerun's brief and returns the hand-off lines", () => {
    const out = stepUp({ worktree: worktree("1"), why: "the lock is a no-go area", env });
    const [first, second] = out.split("\n");
    expect(first).toBe("Hand-off: slice 1");
    expect(second).toBe("rerun on opus (stepped-up)");
    expect(isFinal(out, 1)).toBe(true);
    expect(readFileSync(redoBriefPath(main, "t", 1, env), "utf8")).toContain("the lock is a no-go area");
  });

  it("refuses off a slice branch, with no reason, on an Opus slice and after a rerun, writing no brief", async () => {
    await recordRedo(main, "t", 3, "check-failed-twice", { env, rows: [] });
    for (const [at, why, says] of [
      [main, "stuck", /not on a slice branch/],
      [worktree("1"), "  ", /empty reason/],
      [worktree("2"), "stuck", /runs on opus/],
      [worktree("3"), "stuck", /already rerun/],
    ]) {
      const brief = redoBriefPath(main, "t", Number(String(at).at(-1)) || 1, env);
      const before = existsSync(brief) ? readFileSync(brief, "utf8") : null;
      const call = () => stepUp({ worktree: String(at), why: String(why), env });
      expect(call).toThrow(StepUpRefusal);
      expect(call).toThrow(/** @type {RegExp} */ (says));
      expect(existsSync(brief) ? readFileSync(brief, "utf8") : null).toBe(before);
    }
  });

  it("in a folder that isn't a git repo, refuses with git's own message, not 'no branch' (RISA-3443)", () => {
    const bare = realpathSync(tempDir("step-up-no-repo-"));
    const call = () => stepUp({ worktree: bare, why: "stuck", env });
    expect(call).toThrow(StepUpRefusal);
    expect(call).toThrow(/not a git repository/);
  });

  it("the rerun log takes stepped-up", async () => {
    await recordRedo(main, "t", 4, "stepped-up", { env, rows: [] });
    const last = readFileSync(redoPath(main, "t", env), "utf8")
      .trim()
      .split("\n")
      .at(-1);
    expect(JSON.parse(String(last))).toMatchObject({ slice: 4, why: "stepped-up" });
  });
});
