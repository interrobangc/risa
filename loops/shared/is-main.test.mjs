// The entry points' main guard (is-main.mjs, RISA-1048): a script run through a
// symlink (as pnpm links a project's node_modules to the real .pnpm path) is
// still the main module, and an entry point run that way does its work.
import { spawnSync } from "node:child_process";
import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gitMissingPath, headOf, isMain } from "./is-main.mjs";

const HELPER = fileURLToPath(new URL("./is-main.mjs", import.meta.url));
const HELPER_URL = new URL("./is-main.mjs", import.meta.url).href;
const BUDGET = fileURLToPath(new URL("../check-budget.mjs", import.meta.url));

let dir = "";
beforeAll(() => {
  dir = tempDir("is-main-");
  symlinkSync(HELPER, join(dir, "is-main.mjs"));
  symlinkSync(BUDGET, join(dir, "check-budget.mjs"));
});
afterAll(() => removeTemp(dir));

describe("isMain", () => {
  it("is true for the module's real path", () => {
    expect(isMain(HELPER_URL, HELPER)).toBe(true);
  });

  it("is true for a symlink to the module", () => {
    expect(isMain(HELPER_URL, join(dir, "is-main.mjs"))).toBe(true);
  });

  it("is false for another script", () => {
    expect(isMain(HELPER_URL, BUDGET)).toBe(false);
  });

  it("is false with no script argument, or one that doesn't exist", () => {
    expect(isMain(HELPER_URL, undefined)).toBe(false);
    expect(isMain(HELPER_URL, "")).toBe(false);
    expect(isMain(HELPER_URL, join(dir, "missing.mjs"))).toBe(false);
  });
});

describe("an entry point run through a symlink", () => {
  it("does its work instead of exiting 0 silently", () => {
    const r = spawnSync(
      process.execPath,
      [join(dir, "check-budget.mjs"), "--mode", "slice", "--branch", "slice/sample/1"],
      { encoding: "utf8" },
    );
    expect(r.status).toBe(0);
    const [first, second] = r.stdout.split("\n");
    expect(first).toMatch(/^\d+ \d+$/);
    expect(second).toMatch(/^Check budget /);
  });
});

describe("headOf", () => {
  it("cuts before an emoji its limit falls inside, and keeps one that fits", () => {
    const text = "tarts \u{1f967} are done";
    expect(headOf(text, 7)).toBe("tarts ");
    expect(headOf(text, 8)).toBe("tarts \u{1f967}");
  });
});

describe("gitMissingPath", () => {
  it("matches git's missing-path errors, not an unknown rev", () => {
    const repo = testTempDir("git-missing-path-");
    const git = (...args) => runGroup("git", ["-C", repo, ...args], { encoding: "utf8" });
    git("init", "-q");
    git("-c", "user.name=Ada", "-c", "user.email=ada@example.test", "commit", "--allow-empty", "-qm", "one");
    writeFileSync(join(repo, "untracked.txt"), "x\n");

    expect(gitMissingPath(git("show", "HEAD:absent.txt").stderr)).toBe(true);
    expect(gitMissingPath(git("show", "HEAD:untracked.txt").stderr)).toBe(true);
    const unknown = git("show", "nope:absent.txt").stderr;
    expect(unknown).toContain("fatal:");
    expect(gitMissingPath(unknown)).toBe(false);
  });
});
