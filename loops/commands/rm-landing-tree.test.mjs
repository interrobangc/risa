// `rm` and a landing's own worktree (landing/landing-tree.ts): one that runs refuses the removal, one a
// killed landing left goes with the builder's, and commits only its branch holds are never lost.
// Tests ./rm.sh
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { nameWriter } from "../shared/processes.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { git, loops, main, run, useRotateRepo } from "../test-support/rotate-fixture.mjs";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });
useRotateRepo();

const at = (/** @type {string} */ ref) =>
  git(main, "for-each-ref", "--format=%(objectname)", `refs/heads/${ref}`);

/** A hotfix's worktree NAME, merged, and a landing's left beside it, with a commit of its own if AHEAD. */
function left(/** @type {string} */ name, ahead = false) {
  const branch = `hotfix/${name}`;
  const home = join(loops, `hotfix-${name}`);
  const tree = join(loops, `.land-hotfix-${name}`);
  git(main, "worktree", "add", "-q", "-b", branch, home, "dev");
  git(main, "worktree", "add", "-q", "-b", `landing/${branch}`, tree, branch);
  if (ahead) git(tree, "commit", "-q", "--allow-empty", "-m", "chore: what the landing added");
  // What a killed landing leaves is never clean.
  writeFileSync(join(tree, "half.txt"), "half\n");
  return { branch, home, tree, name: `hotfix-${name}` };
}

describe("rm of a worktree a landing was started from", () => {
  it("takes the landing's leftover worktree and its branch with it", () => {
    const t = left("one");
    const r = run("commands/rm.sh", [t.name]);
    expect(r.status, r.stderr).toBe(0);
    expect([existsSync(t.home), existsSync(t.tree)]).toEqual([false, false]);
    expect([at(t.branch), at(`landing/${t.branch}`)]).toEqual(["", ""]);
    expect(git(main, "worktree", "list")).not.toContain(".land-");
    expect(readdirSync(join(loops, ".landing-trees")).filter((f) => f.startsWith(t.name))).toEqual([]);
  });

  it("holds the landings' tree from before its first act on, though none was left", () => {
    const [home, name] = [join(loops, "hotfix-four"), "hotfix-four"];
    git(main, "worktree", "add", "-q", "-b", "hotfix/four", home, "dev");
    // Asked while the worktree goes: git runs the main checkout's hooks at a branch's deletion.
    const seen = join(loops, "seen");
    const hook = join(main, ".git/hooks/reference-transaction");
    mkdirSync(join(main, ".git/hooks"), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\nls "${loops}/.landing-trees" >> "${seen}" 2>/dev/null || true\n`, {
      mode: 0o755,
    });
    const r = run("commands/rm.sh", [name]);
    rmSync(hook);
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(seen, "utf8")).toMatch(/^hotfix-four\.\d+$/m);
    expect(readdirSync(join(loops, ".landing-trees")).filter((f) => f.startsWith(name))).toEqual([]);
  });

  it("refuses beside a landing that runs, forced too, and removes nothing", () => {
    const t = left("two");
    mkdirSync(join(loops, ".landing-trees"), { recursive: true });
    nameWriter(join(loops, `.landing-trees/${t.name}.${process.pid}`));
    const r = run("commands/rm.sh", [t.name, "--force"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(String(process.pid));
    expect([existsSync(t.home), existsSync(t.tree)]).toEqual([true, true]);
  });

  it("refuses over commits only the landing's branch holds; forced, that branch is kept", () => {
    const t = left("three", true);
    const made = at(`landing/${t.branch}`);
    const r = run("commands/rm.sh", [t.name]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`landing/${t.branch}`);
    expect([existsSync(t.home), existsSync(t.tree)]).toEqual([true, true]);

    const forced = run("commands/rm.sh", [t.name, "--force"]);
    expect(forced.status, forced.stderr).toBe(0);
    expect([existsSync(t.home), existsSync(t.tree)]).toEqual([false, false]);
    expect([at(t.branch), at(`landing/${t.branch}`)]).toEqual(["", made]);
  });
});
