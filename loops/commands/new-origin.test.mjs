// commands/new.sh cuts new work from origin's trunk, and a branch on origin only at origin's
// tip (RISA-4171); refused in one line when origin can't be fetched; no slice is cut while
// origin is out of reach (RISA-5471). Apart from new.test.mjs,
// so the two run side by side (RISA-5599).
// Tests ./new.sh
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { git, makeRepo, newShEnv, runNewSh } from "../test-support/new-sh-fixture.ts";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";
import { fetchBranch } from "./new-first.ts";

// The cases' node starts share one compile cache (CI's own where it set one): a start is a dozen of
// them, half of each one's CPU spent compiling (RISA-5599).
const compileCache = useCompileCache();

describe("commands/new.sh cuts new work from origin's trunk (fleet-reconciler)", () => {
  let root, main, loops, env, origin;
  const newSh = (...args) => runNewSh(main, env, args);
  /** Another clone pushes one commit to origin's trunk; its sha. */
  const originMoves = (name) => {
    const other = join(root, `other-${name}`);
    runGroup("git", ["clone", "-q", origin, other]);
    git(other, "config", "core.hooksPath", "/dev/null");
    git(
      other,
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      name,
    );
    git(other, "push", "-q", "origin", "dev");
    return git(other, "rev-parse", "HEAD");
  };

  beforeAll(() => {
    root = realpathSync(tempDir("new-origin-"));
    main = join(root, "repo");
    loops = join(main, ".loops");
    origin = join(root, "origin.git");
    env = newShEnv(root, { ...compileCache(root), TRUNK: "dev" });
    env.RISA_CONFIG = makeRepo(main, { tool: true });
    runGroup("git", ["init", "-q", "--bare", "-b", "dev", origin]);
    git(main, "remote", "add", "origin", origin);
    git(main, "push", "-q", "origin", "dev");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("starts a prd worktree, a plan worktree and a hotfix at origin's commit, one past the local trunk", () => {
    const tip = originMoves("ahead");
    const local = git(main, "rev-parse", "dev");
    expect(local).not.toBe(tip);
    for (const [kind, topic, dir] of [
      ["prd", "kiln", "kiln"],
      ["plan", "glaze", "plan-glaze"],
      ["hotfix", "crack", "hotfix-crack"],
    ]) {
      const r = newSh("--no-stack", kind, topic);
      expect(r.status, r.out).toBe(0);
      expect(git(join(loops, dir), "rev-parse", "HEAD")).toBe(tip);
      // Its own branch, not one that follows origin's trunk.
      const on = git(join(loops, dir), "branch", "--show-current");
      if (on) expect(git(main, "for-each-ref", "--format=%(upstream)", `refs/heads/${on}`)).toBe("");
    }
    expect(git(main, "rev-parse", "dev")).toBe(local);
  });

  it("refuses in one line when origin can't be fetched, making nothing", () => {
    git(main, "remote", "set-url", "origin", join(root, "gone.git"));
    const r = newSh("--no-stack", "prd", "ash");
    git(main, "remote", "set-url", "origin", origin);
    expect(r.status, r.out).not.toBe(0);
    expect(r.out).toMatch(/origin's dev couldn't be fetched/);
    expect(existsSync(join(loops, "ash"))).toBe(false);
    expect(git(main, "branch", "--list", "prd/ash")).toBe("");
  });

  it("starts a prd and a slice worktree whose branch is on origin only at origin's tip, following it; a merged leftover is no start (RISA-4171)", () => {
    // Another machine's clone made prd/urn with its plan, cut slice 1 from it, committed on each and pushed both.
    const other = join(root, "other-urn");
    runGroup("git", ["clone", "-q", origin, other]);
    git(other, "config", "core.hooksPath", "/dev/null");
    const say = (/** @type {string} */ m) =>
      git(
        other,
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@example.com",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        m,
      );
    git(other, "checkout", "-q", "-b", "prd/urn");
    mkdirSync(join(other, "plans"), { recursive: true });
    writeFileSync(
      join(other, "plans", "urn-plan.md"),
      "# Plan\n\n## Slice 1: One\n\nStack: no · Reads: none · Tests: unit\n",
    );
    git(other, "add", "-A");
    say("the plan");
    const tip = git(other, "rev-parse", "HEAD");
    git(other, "checkout", "-q", "-b", "slice/urn/1");
    say("slice work");
    const sliceTip = git(other, "rev-parse", "HEAD");
    git(other, "push", "-q", "origin", "prd/urn", "slice/urn/1");
    expect(git(main, "branch", "--list", "prd/urn", "slice/urn/1")).toBe("");

    let r = newSh("--no-stack", "prd", "urn");
    expect(r.status, r.out).toBe(0);
    expect(git(join(loops, "urn"), "rev-parse", "HEAD")).toBe(tip);
    expect(git(main, "for-each-ref", "--format=%(upstream:short)", "refs/heads/prd/urn")).toBe(
      "origin/prd/urn",
    );
    r = newSh("--no-stack", "slice", "urn", "1");
    expect(r.status, r.out).toBe(0);
    expect(git(join(loops, "urn-1"), "rev-parse", "HEAD")).toBe(sliceTip);

    // A finished topic's leftover: origin's prd/kettle is all in origin's trunk, so the name starts from the trunk.
    git(other, "checkout", "-q", "dev");
    git(other, "pull", "-q", "origin", "dev");
    say("kettle, landed");
    git(other, "push", "-q", "origin", "dev", "dev:prd/kettle");
    say("the trunk moves on");
    git(other, "push", "-q", "origin", "dev");
    r = newSh("--no-stack", "prd", "kettle");
    expect(r.status, r.out).toBe(0);
    expect(git(join(loops, "kettle"), "rev-parse", "HEAD")).toBe(git(other, "rev-parse", "dev"));
    expect(git(main, "for-each-ref", "--format=%(upstream)", "refs/heads/prd/kettle")).toBe("");
  });

  it("cuts no slice while origin is out of reach, naming it; once back, the slice starts (RISA-5471)", () => {
    expect(newSh("--no-stack", "prd", "vat").status).toBe(0);
    const plan = join(loops, "vat", "plans", "vat-plan.md");
    mkdirSync(join(loops, "vat", "plans"), { recursive: true });
    writeFileSync(plan, "# Plan\n\n## Slice 1: One\n\nStack: no · Reads: none · Tests: unit\n");
    git(main, "remote", "set-url", "origin", join(root, "gone.git"));
    const r = newSh("--no-stack", "slice", "vat", "1");
    git(main, "remote", "set-url", "origin", origin);
    expect(r.status, r.out).not.toBe(0);
    expect(r.out).toMatch(/origin couldn't be asked for slice\/vat\/1 \(/);
    expect(existsSync(join(loops, "vat-1"))).toBe(false);
    expect(git(main, "branch", "--list", "slice/vat/1")).toBe("");
    const again = newSh("--no-stack", "slice", "vat", "1");
    expect(again.status, again.out).toBe(0);
    // Out of the cap's count again.
    for (const dir of ["vat-1", "vat"]) git(main, "worktree", "remove", "--force", join(loops, dir));
  });

  it("ends a fetch past its time, says how to get past it, and leaves nothing that stops the next (RISA-5586)", () => {
    const spec = "+refs/heads/dev:refs/remotes/origin/dev";
    // An origin that takes the call and never answers.
    git(main, "config", "remote.origin.uploadpack", "sleep 30;:");
    try {
      expect(fetchBranch(main, "dev", 1_500)).toEqual({
        unread: expect.stringMatching(/^its fetch took over 1\.5 s; .*: git -C \S+ fetch origin /),
      });
    } finally {
      git(main, "config", "--unset", "remote.origin.uploadpack");
    }
    expect(existsSync(join(main, ".git/refs/remotes/origin/dev.lock"))).toBe(false);
    git(main, "fetch", "-q", "origin", spec);
    expect(fetchBranch(main, "dev")).toBe(true);
  });

  it("cuts from the local trunk where the repository has no origin", () => {
    git(main, "remote", "remove", "origin");
    const r = newSh("--no-stack", "prd", "slip");
    expect(r.status, r.out).toBe(0);
    expect(git(join(loops, "slip"), "rev-parse", "HEAD")).toBe(git(main, "rev-parse", "dev"));
  });
});
