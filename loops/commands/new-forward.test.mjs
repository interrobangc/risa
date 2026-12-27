// commands/new.sh brings a branch behind the trunk up to it before a start: a prd branch behind
// trunk with commits of its own says so in one line, never with --base (RISA-1471); one with
// nothing ahead is fast-forwarded first, in its clean worktree if one has it, a dirty one left
// as it stands with the line (RISA-2036); a reused hotfix branch likewise (RISA-2197); the
// plan's fields and section are read after that forward (RISA-3860). Apart from new.test.mjs,
// so the two run side by side (RISA-5599).
// Tests ./new.sh
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { useCompileCache } from "../test-support/compile-cache.ts";
import { git, makeRepo, newShEnv, runNewSh } from "../test-support/new-sh-fixture.ts";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";

// The cases' node starts share one compile cache (CI's own where it set one): a start is a dozen of
// them, half of each one's CPU spent compiling (RISA-5599).
const compileCache = process.env.NODE_COMPILE_CACHE ? () => ({}) : useCompileCache();

const PLAN = `# Plan: T

## Slice 1: First

Stack: no · Reads: none · Tests: unit
`;
const SLICE_2 = `
## Slice 2: Second

Stack: no · Reads: none · Tests: unit · Check: loops/x.test.mjs
`;

describe("commands/new.sh start and a branch behind the trunk", () => {
  let root, main, loops, env;
  const newSh = (...args) => runNewSh(main, env, args);
  const newSlice = (topic, n) => newSh("slice", topic, String(n));

  beforeAll(() => {
    root = realpathSync(tempDir("new-sh-forward-"));
    main = join(root, "repo");
    loops = join(main, ".loops");
    env = newShEnv(root, { ...compileCache(root), TRUNK: "dev" });
    env.RISA_CONFIG = makeRepo(main, { tool: true, files: { "plans/t-plan.md": PLAN } });
    git(main, "branch", "prd/t");
    git(main, "checkout", "-q", "prd/t");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  // Moves dev on by one commit writing FILE: one git process and no checkout of the tool's
  // repo (no worktree has dev out), so a busy machine's cases keep their time (RISA-3884).
  const advanceDev = (file, text) => {
    const data = (s) => `data ${Buffer.byteLength(s)}\n${s}\n`;
    const r = runGroup("git", ["-C", main, "fast-import", "--quiet", "--date-format=now"], {
      input: `commit refs/heads/dev
committer Test <test@example.com> now
${data(`feat: ${file}`)}from refs/heads/dev^0
M 100644 inline ${file}
${data(text)}`,
      encoding: "utf8",
    });
    expect(r.status, r.stderr).toBe(0);
  };
  const forwarded = /fast-forwarded to dev/g;

  it("fast-forwards a new slice's prd branch behind trunk with nothing ahead (RISA-2036)", () => {
    git(main, "branch", "prd/b", "dev");
    advanceDev("one.txt", "one\n");
    advanceDev("two.txt", "two\n");

    const r = newSlice("b", 1);
    expect(r.status, r.out).toBe(0);
    expect(r.out.match(forwarded), r.out).toHaveLength(1);
    expect(r.out).not.toMatch(/needs .*sync/);
    const dev = git(main, "rev-parse", "dev");
    expect(git(main, "rev-parse", "prd/b")).toBe(dev);
    expect(git(main, "rev-parse", "slice/b/1")).toBe(dev);
  });

  it("leaves a prd branch behind trunk as it stands with --base (RISA-2036)", () => {
    git(main, "branch", "prd/d", "prd/t");
    const d = git(main, "rev-parse", "prd/d");
    advanceDev("three.txt", "three\n");
    const r = newSh("--base", "dev", "slice", "d", "1");
    expect(r.status, r.out).toBe(0);
    expect(r.out).not.toMatch(/behind dev|fast-forwarded/);
    expect(git(main, "rev-parse", "prd/d")).toBe(d);
  });

  it("keeps a prd branch with commits of its own, warning and cutting it as it stands (RISA-1471)", () => {
    git(main, "branch", "prd/e", "dev");
    const own = git(main, "commit-tree", "prd/e^{tree}", "-p", "prd/e", "-m", "feat: own");
    git(main, "update-ref", "refs/heads/prd/e", own);
    advanceDev("e.txt", "e\n");

    const r = newSlice("e", 1);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("prd/e is 1 commit behind dev:");
    expect(r.out).toContain("sync --force mid-wave");
    expect(r.out).not.toMatch(forwarded);
    expect(git(main, "rev-parse", "prd/e")).toBe(own);
    expect(git(main, "rev-parse", "slice/e/1")).toBe(own);
  });

  /** prd/NAME checked out in a worktree of its own, a commit behind dev, which changed g.txt since; EDIT: its own g.txt. */
  const behind = (name, edit = "") => {
    const wt = join(root, `prd-${name}`);
    advanceDev("g.txt", `g for ${name}\n`);
    git(main, "branch", `prd/${name}`, "dev");
    git(main, "worktree", "add", "-q", wt, `prd/${name}`);
    if (edit) writeFileSync(join(wt, "g.txt"), edit);
    advanceDev("g.txt", `g again for ${name}\n`);
    return wt;
  };

  it("fast-forwards a clean prd worktree in place (RISA-2036)", () => {
    const wt = behind("ff");
    const dev = git(main, "rev-parse", "dev");
    const r = newSlice("ff", 1);
    expect(r.status, r.out).toBe(0);
    expect(r.out.match(forwarded), r.out).toHaveLength(1);
    expect(git(wt, "rev-parse", "HEAD")).toBe(dev);
    expect(readFileSync(join(wt, "g.txt"), "utf8")).toBe("g again for ff\n");
    expect(git(main, "rev-parse", "slice/ff/1")).toBe(dev);
  });

  it("leaves a dirty prd worktree as it stands (RISA-2036)", () => {
    const wt = behind("fg", "mine\n");
    const g = git(main, "rev-parse", "prd/fg");
    const r = newSlice("fg", 1);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("prd/fg is 1 commit behind dev:");
    expect(r.out).not.toMatch(forwarded);
    expect(git(wt, "rev-parse", "HEAD")).toBe(g);
    expect(readFileSync(join(wt, "g.txt"), "utf8")).toBe("mine\n");
    expect(git(main, "rev-parse", "slice/fg/1")).toBe(g);
    expect(existsSync(join(loops, "fg-1"))).toBe(true);
  });

  // A one-slice plan, its Slice 1 saying Stack: STACK.
  const plan1 = (stack) => `# Plan\n\n## Slice 1: One\n\nStack: ${stack} · Reads: none · Tests: unit\n`;
  const stackLine = /plan: slice \d+ says Stack: (\w+)/;

  it("brings a reused hotfix branch with nothing of its own up to the trunk, keeping one with commits (RISA-2197)", () => {
    const wt = join(loops, "hotfix-h");
    const reuse = () => git(main, "worktree", "remove", "--force", wt);
    // Cut on an older trunk, no commits of its own, no worktree; then the trunk moves on.
    git(main, "branch", "hotfix/h", "dev");
    advanceDev("hf-1.txt", "one\n");
    let r = newSh("hotfix", "h");
    expect(r.status, r.out).toBe(0);
    const dev = git(main, "rev-parse", "dev");
    expect(r.out).toContain("hotfix/h was 1 commit(s) behind dev with nothing of its own: moved to dev");
    expect(git(main, "rev-parse", "hotfix/h")).toBe(dev);
    expect(git(wt, "rev-parse", "HEAD")).toBe(dev);

    // Level with the trunk: resumes as before, no moved line.
    reuse();
    r = newSh("hotfix", "h");
    expect(r.status, r.out).toBe(0);
    expect(r.out).not.toContain("moved to");
    expect(r.out).not.toMatch(/behind dev/);
    expect(git(main, "rev-parse", "hotfix/h")).toBe(dev);

    // A commit of its own, then the trunk moves on: kept, the line says how far behind.
    git(wt, "commit", "-q", "--allow-empty", "-m", "fix: by hand");
    const own = git(wt, "rev-parse", "HEAD");
    reuse();
    advanceDev("hf-2.txt", "two\n");
    r = newSh("hotfix", "h");
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("is 1 commit(s) behind dev: kept as is; its land will merge dev");
    expect(r.out).not.toContain("moved to");
    expect(git(main, "rev-parse", "hotfix/h")).toBe(own);
    expect(git(wt, "rev-parse", "HEAD")).toBe(own);
  });

  // Two cases, so neither holds two slice starts under the limit of a busy machine (RISA-3884).
  it("reads a new slice's Stack after its prd branch is fast-forwarded: the trunk plan's (RISA-3860)", () => {
    advanceDev("plans/h-plan.md", plan1("no"));
    git(main, "branch", "prd/h", "dev");
    advanceDev("plans/h-plan.md", plan1("yes") + SLICE_2);
    const dev = git(main, "rev-parse", "dev");

    const r = newSh("--no-stack", "slice", "h", "1");
    expect(r.status, r.out).toBe(0);
    expect(r.out.match(stackLine)?.[1], r.out).toBe("yes");
    expect(r.out.match(forwarded), r.out).toHaveLength(1);
    expect(git(main, "rev-parse", "slice/h/1")).toBe(dev);
  });

  it("finds a new slice's section after its prd branch is fast-forwarded: only the trunk's plan has it (RISA-3860)", () => {
    advanceDev("plans/i-plan.md", plan1("no"));
    git(main, "branch", "prd/i", "dev");
    advanceDev("plans/i-plan.md", plan1("no") + SLICE_2);
    const r = newSlice("i", 2);
    expect(r.status, r.out).toBe(0);
    expect(r.out).not.toContain("refused");
    expect(git(main, "rev-parse", "slice/i/2")).toBe(git(main, "rev-parse", "dev"));
  });

  it("reads the plan from a prd branch that isn't forwarded: commits ahead, or a dirty worktree (RISA-3860)", () => {
    advanceDev("plans/j-plan.md", plan1("no"));
    advanceDev("plans/k-plan.md", plan1("no"));
    git(main, "branch", "prd/j", "dev");
    const own = git(main, "commit-tree", "prd/j^{tree}", "-p", "prd/j", "-m", "feat: own");
    git(main, "update-ref", "refs/heads/prd/j", own);
    const wt = join(root, "prd-k");
    git(main, "branch", "prd/k", "dev");
    git(main, "worktree", "add", "-q", wt, "prd/k");
    const k = git(main, "rev-parse", "prd/k");
    writeFileSync(join(wt, "plans/k-plan.md"), "mine\n");
    advanceDev("plans/j-plan.md", plan1("yes"));
    advanceDev("plans/k-plan.md", plan1("yes"));

    let r = newSh("--no-stack", "slice", "j", "1");
    expect(r.status, r.out).toBe(0);
    expect(r.out.match(stackLine)?.[1], r.out).toBe("no");
    expect(git(main, "rev-parse", "prd/j")).toBe(own);

    r = newSh("--no-stack", "slice", "k", "1");
    expect(r.status, r.out).toBe(0);
    expect(r.out.match(stackLine)?.[1], r.out).toBe("no");
    expect(git(wt, "rev-parse", "HEAD")).toBe(k);
    expect(readFileSync(join(wt, "plans/k-plan.md"), "utf8")).toBe("mine\n");
  });
});
