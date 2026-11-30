// format-check.mjs, the format step, in a throwaway repo's worktree: an unformatted store
// plan copy, untracked and listed in the repo's info/exclude, passes the check; a tracked
// unformatted Markdown file still fails it (RISA-1246).
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { formatTargets } from "./format-check.mjs";

const SCRIPT = fileURLToPath(new URL("./format-check.mjs", import.meta.url));
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "format-check-")));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const UNFORMATTED = "# Plan\n\n\n\n-   one\n-   two\n";
const git = (/** @type {string} */ dir, /** @type {string[]} */ args) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** A repo with one formatted tracked file, and a worktree of it holding an excluded, unformatted plan copy. */
function worktree() {
  const main = mkdtempSync(join(tmp, "repo-"));
  git(main, ["init", "-q", "-b", "main"]);
  writeFileSync(join(main, "README.md"), "# Readme\n");
  git(main, ["add", "."]);
  git(main, ["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-qm", "init"]);
  const wt = join(tmp, `${main.split("/").pop()}-wt`);
  git(main, ["worktree", "add", "-q", "-b", "slice", wt]);
  mkdirSync(join(wt, "plans"));
  writeFileSync(join(wt, "plans", "topic-plan.md"), UNFORMATTED);
  appendFileSync(join(main, ".git", "info", "exclude"), "/plans/topic-plan.md\n");
  return wt;
}
const check = (/** @type {string} */ dir) =>
  spawnSync(process.execPath, [SCRIPT, "--check"], { cwd: dir, encoding: "utf8" });

describe("the format check", () => {
  it("skips an excluded plan copy, unformatted", () => {
    const wt = worktree();
    expect(formatTargets(wt)).toEqual(["README.md"]);
    const res = check(wt);
    expect(res.stdout + res.stderr).not.toContain("topic-plan.md");
    expect(res.status).toBe(0);
  });

  it("still fails a tracked unformatted Markdown file", () => {
    const wt = worktree();
    writeFileSync(join(wt, "notes.md"), UNFORMATTED);
    git(wt, ["add", "notes.md"]);
    const res = check(wt);
    expect(res.status).toBe(1);
    expect(res.stdout + res.stderr).toContain("notes.md");
    expect(res.stdout + res.stderr).not.toContain("topic-plan.md");
  });

  it("checks an untracked file git doesn't ignore", () => {
    const wt = worktree();
    writeFileSync(join(wt, "draft.md"), UNFORMATTED);
    expect(formatTargets(wt)?.sort()).toEqual(["README.md", "draft.md"]);
    expect(check(wt).status).toBe(1);
  });
});
