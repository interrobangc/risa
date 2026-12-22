// A backlog commit that has landed while another git process holds the main
// checkout's .git/index.lock (RISA-1206): the index refresh waits the lock out a
// short while, and past that the command still succeeds and names the stale
// entries and their repair. A throwaway repo in the OS temp dir. Tests ./trunk-home.ts
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, tempDir } from "../../loops/test-support/test-temp.mjs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CLI = new URL("../backlog.mjs", import.meta.url).pathname;
const env = {
  ...process.env,
  BACKLOG_BY: "",
  BACKLOG_BRANCH: "main",
  GIT_AUTHOR_NAME: "Test",
  GIT_COMMITTER_NAME: "Test",
};
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8" }).trim();

let root, repo, lock;
beforeEach(() => {
  root = realpathSync(tempDir("backlog-index-lock-"));
  repo = join(root, "repo");
  lock = join(repo, ".git", "index.lock");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "commit.gpgsign", "false");
  mkdirSync(join(repo, "plans"));
  writeFileSync(join(repo, "plans/backlog.md"), "# Backlog\n\n## Items\n");
  writeFileSync(join(repo, "other.txt"), "x\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "init");
});
afterEach(() => removeTemp(root));

/**
 * `backlog add …` in the repo with `lock` held from the start: throughout, or
 * (`releaseMs`) until that long after the commit lands on HEAD, so the refresh
 * meets it.
 */
const addWithLockHeld = (releaseMs) =>
  new Promise((resolve) => {
    writeFileSync(lock, "");
    const head = git(repo, "rev-parse", "HEAD");
    let timer = null;
    const watch =
      releaseMs === undefined
        ? null
        : setInterval(() => {
            if (timer || git(repo, "rev-parse", "HEAD") === head) return;
            timer = setTimeout(() => rmSync(lock, { force: true }), releaseMs);
          }, 20);
    const child = spawn("node", [CLI, "add", "bug", "Timeline", "jumps"], { cwd: repo, env });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (status) => {
      clearInterval(watch ?? undefined);
      clearTimeout(timer ?? undefined);
      rmSync(lock, { force: true });
      resolve({ status, out, err });
    });
  });

describe("the index refresh after a landed backlog commit", () => {
  it("waits out an index.lock released within the retry window, leaving the file clean", async () => {
    const r = await addWithLockHeld(300);
    expect(r).toMatchObject({ status: 0, err: "" });
    expect(r.out).toMatch(/added [A-Z]+-1$/m);
    expect(git(repo, "log", "-1", "--format=%s")).toMatch(/^chore\(backlog\): add [A-Z]+-1 /);
    expect(git(repo, "show", "HEAD:plans/backlog.md")).toContain("Timeline jumps");
    expect(git(repo, "status", "--short")).toBe("");
  });

  it("past the retry window, still exits 0 with the commit on HEAD and names the stale entry and its repair", async () => {
    // The dev keeper's own staged and unstaged work, which must not move.
    writeFileSync(join(repo, "other.txt"), "staged\n");
    git(repo, "add", "other.txt");
    writeFileSync(join(repo, "other.txt"), "unstaged\n");
    const indexBefore = git(repo, "ls-files", "-s");

    const r = await addWithLockHeld();
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/added [A-Z]+-1$/m);
    expect(git(repo, "show", "HEAD:plans/backlog.md")).toContain("Timeline jumps");
    const blob = git(repo, "rev-parse", "HEAD:plans/backlog.md");
    const repair = `git -C ${repo} update-index --add --cacheinfo 100644,${blob},plans/backlog.md`;
    expect(r.err.trim().split("\n")).toHaveLength(1);
    expect(r.err).toContain("plans/backlog.md");
    expect(r.err).toContain(repair);
    expect(git(repo, "ls-files", "-s")).toBe(indexBefore); // nothing in the index changed

    // The printed command repairs it, and only it.
    execFileSync("sh", ["-c", repair]);
    expect(git(repo, "status", "--short")).toBe("MM other.txt");
  });
});
