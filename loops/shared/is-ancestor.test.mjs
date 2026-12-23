// isAncestor on a repo of three commits, one of them on a branch of its own.
import { expect, it } from "vitest";

import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { isAncestor } from "./is-main.mjs";

it("a commit is in itself and what follows it; not in what came before, a sibling or an unknown one", () => {
  const repo = testTempDir("is-ancestor-");
  const git = (...args) => runGroup("git", ["-C", repo, ...args], { encoding: "utf8" }).stdout.trim();
  const commit = (subject) => {
    git(
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      subject,
    );
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  const first = commit("first");
  const second = commit("second");
  git("checkout", "-q", "-b", "other", first);
  const sibling = commit("sibling");

  expect(isAncestor(repo, first, first)).toBe(true);
  expect(isAncestor(repo, first, second)).toBe(true);
  expect(isAncestor(repo, second, first)).toBe(false);
  expect(isAncestor(repo, sibling, second)).toBe(false);
  expect(isAncestor(repo, "f".repeat(40), second)).toBe(false);
  expect(isAncestor(repo, null, second)).toBe(false);
  expect(isAncestor(repo, first, null)).toBe(false);
});
