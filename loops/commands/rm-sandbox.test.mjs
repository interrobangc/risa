// `rm` where it can't write the worktree's git admin folder (RISA-4378): a sandboxed planner's own
// close-out deleted the files, then failed on `.git/worktrees/<name>`, leaving a half-removed
// worktree. rm now refuses before removing anything. test-support/rotate-fixture.mjs's throwaway repo.
// Tests ./rm.sh
import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { git, loops, main, run, useRotateRepo } from "../test-support/rotate-fixture.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();

describe("rm with the worktree's admin folder read-only", () => {
  it("refuses and leaves every tracked file and the worktree in place; writable, it removes", () => {
    git(main, "branch", "prd/rs", "dev");
    const dir = join(loops, "rs-1");
    git(main, "worktree", "add", "-q", "-b", "slice/rs/1", dir, "prd/rs");
    const tracked = git(dir, "ls-files").split("\n").filter(Boolean);
    expect(tracked.length).toBeGreaterThan(0);
    const admin = git(dir, "rev-parse", "--absolute-git-dir");
    chmodSync(admin, 0o555);
    let r;
    try {
      r = run("commands/rm.sh", ["rs-1"]);
    } finally {
      chmodSync(admin, 0o755);
    }
    expect(r.status).not.toBe(0);
    for (const f of tracked) expect(existsSync(join(dir, f)), f).toBe(true);
    expect(git(main, "worktree", "list", "--porcelain")).toContain(`worktree ${dir}`);
    expect(git(dir, "status", "--porcelain")).toBe("");

    const again = run("commands/rm.sh", ["rs-1"]);
    expect(again.status, again.stderr).toBe(0);
    expect(existsSync(dir)).toBe(false);
  });
});
