// ./prototype.ts: `prototype <name>` (RISA-3776) through the front door, in a throwaway repo with new.sh's
// fixture: the review worktree and branch, the opening prompt with its placeholders filled, a
// reused worktree keeping its commits, and the refusals, which make nothing.
import { existsSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { git, makeRepo, newShEnv, runNewSh } from "../test-support/new-sh-fixture.ts";
import { tempDir } from "../test-support/test-temp.mjs";

describe("risa prototype", () => {
  let root, main, loops, env;
  const run = (...args) => runNewSh(main, env, ["prototype", ...args], "loops/commands/cli.ts");
  const heads = () => git(main, "for-each-ref", "--format=%(refname:short)", "refs/heads/");
  const loopsDirs = () => (existsSync(loops) ? readdirSync(loops).sort() : []);

  beforeAll(() => {
    root = realpathSync(tempDir("prototype-"));
    main = join(root, "repo");
    loops = join(main, ".loops");
    env = newShEnv(root, { TRUNK: "dev" });
    // The fixture copies no role doc but the planner's; the command reads this one.
    const doc = readFileSync(new URL("../docs/prototype.md", import.meta.url), "utf8");
    env.RISA_CONFIG = makeRepo(main, { tool: true, files: { "loops/docs/prototype.md": doc } });
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("makes the review worktree and prints the filled prompt, then reuses both", () => {
    const wt = join(loops, "review-demo");
    const prompted = (r) => {
      expect(r.status, r.out).toBe(0);
      expect(r.stdout).toContain(`Work only in ${wt}, on the branch review/demo.`);
      expect(r.stdout).not.toMatch(/<(name|worktree|branch|trunk)>/);
    };
    prompted(run("demo"));
    expect(git(wt, "branch", "--show-current")).toBe("review/demo");

    git(wt, "commit", "-q", "--allow-empty", "-m", "feat: by hand");
    const kept = git(wt, "rev-parse", "HEAD");
    prompted(run("demo"));
    expect(git(wt, "rev-parse", "HEAD")).toBe(kept);
  });

  it("refuses a folder on another branch, a bad name and a reserved word, making nothing", () => {
    git(main, "worktree", "add", "-q", "-b", "other", join(loops, "review-taken"));
    const before = { heads: heads(), dirs: loopsDirs() };
    let r = run("taken");
    expect(r.status, r.out).not.toBe(0);
    expect(r.err).toContain(join(loops, "review-taken"));
    expect(r.err).toContain("on other");
    for (const name of ["Bad_Name", "list"]) {
      r = run(name);
      expect(r.status, r.out).not.toBe(0);
      expect(r.err).toContain(`refused "${name}"`);
    }
    expect(heads()).toBe(before.heads);
    expect(loopsDirs()).toEqual(before.dirs);
  });
});
