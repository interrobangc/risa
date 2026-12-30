// The words a hotfix was opened with (hotfix-opening.ts), in the git folder of a real worktree of a temp repo.
// That the start which holds the claim writes them before it launches: session-headless-resume.test.mjs.
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, it } from "vitest";
import { runShort, testTempDir } from "../test-support/test-temp.mjs";
import { keepOpening, openingIn, takeBackOpening } from "./hotfix-opening.ts";

/** @type {string} */ let root;
const git = (/** @type {string} */ at, /** @type {string[]} */ ...a) => {
  const r = runShort("git", ["-C", at, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a]);
  expect(r.status, String(r.stderr)).toBe(0);
};
const lamp = (at = "repo") => join(root, at, ".loops", "hotfix-lamp");

beforeEach(() => {
  root = testTempDir("hotfix-opening-");
  git(root, "init", "-q", "-b", "dev", "repo");
  git(join(root, "repo"), "commit", "-q", "--allow-empty", "-m", "init");
  git(join(root, "repo"), "worktree", "add", "-q", "-b", "hotfix/lamp", lamp());
});

it("are kept as given; other ones go below them, the same ones once", () => {
  expect(openingIn(lamp())).toBe("");
  for (const words of ["", "Fix the lamp\nnot the legal pages", "And the shade", "And the shade"])
    keepOpening(lamp(), words);
  expect(openingIn(lamp())).toBe("Fix the lamp\nnot the legal pages\n\nOpened again with:\n\nAnd the shade");
});

it("are taken back, those before them left; ones that aren't the last stay", () => {
  keepOpening(lamp(), "Only the lamp");
  expect(keepOpening(lamp(), "And the shade")).toBe(true);
  expect(keepOpening(lamp(), "Only the lamp")).toBe(false);
  takeBackOpening(lamp(), "Only the lamp");
  takeBackOpening(lamp(), "And the shade");
  expect(openingIn(lamp())).toBe("Only the lamp");
  takeBackOpening(lamp(), "Only the lamp");
  expect(openingIn(lamp())).toBe("");
});

it("that git can't look up are a fault, never none", () => {
  writeFileSync(join(lamp(), ".git"), "gitdir: /nowhere/at/all\n");
  expect(() => openingIn(lamp())).toThrow(lamp());
});

it("stay when the checkout moves and its worktrees are repaired", () => {
  keepOpening(lamp(), "Only the lamp");
  renameSync(join(root, "repo"), join(root, "moved"));
  git(join(root, "moved"), "worktree", "repair", lamp("moved"));
  expect(openingIn(lamp("moved"))).toBe("Only the lamp");
});

it("go with their worktree: a new one under the name has none", () => {
  keepOpening(lamp(), "Only the lamp");
  git(join(root, "repo"), "worktree", "remove", "--force", lamp());
  expect(openingIn(lamp())).toBe("");
  git(join(root, "repo"), "worktree", "add", "-q", lamp(), "hotfix/lamp");
  expect(openingIn(lamp())).toBe("");
});

it("are refused in a folder that is no worktree of its own", () => {
  const plain = join(root, "repo", ".loops", "plain");
  mkdirSync(plain);
  expect(() => keepOpening(plain, "x")).toThrow(plain);
  expect(openingIn(plain)).toBe("");
});
