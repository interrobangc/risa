import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { gitMissingPath } from "../shared/is-main.mjs";

test("git's missing-path errors match, an unknown rev doesn't", () => {
  const dir = testTempDir("git-missing-path-");
  const git = (...args) => runGroup("git", ["-C", dir, ...args], { encoding: "utf8" });
  git("init", "-q");
  git("-c", "user.name=Ada", "-c", "user.email=ada@example.test", "commit", "--allow-empty", "-qm", "one");
  writeFileSync(join(dir, "untracked.txt"), "x\n");

  expect(gitMissingPath(git("show", "HEAD:absent.txt").stderr)).toBe(true);
  expect(gitMissingPath(git("show", "HEAD:untracked.txt").stderr)).toBe(true);
  const unknown = git("show", "nope:absent.txt").stderr;
  expect(unknown).toContain("fatal:");
  expect(gitMissingPath(unknown)).toBe(false);
});
