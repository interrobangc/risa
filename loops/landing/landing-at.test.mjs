// The commit a landing is started on (landing-at.ts), read as `risa job` is called: on a real git repo.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, it } from "vitest";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { atCommit } from "./landing-at.ts";

/** @type {string} */ let dir;
const git = (/** @type {string[]} */ ...a) => {
  const who = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
  const r = runGroup("git", ["-C", dir, ...who, ...a], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};
const LAND = ["risa", "check-and-land", "lamp", "-m", "feat: a lamp"];

beforeEach(() => {
  dir = testTempDir("landing-at-");
  git("init", "-q", "-b", "prd/lamp");
  git("commit", "-q", "--allow-empty", "-m", "a lamp");
});

it("a landing is given the commit the worktree is at; one that names its own, and any other command, are left", () => {
  expect(atCommit(LAND, dir)).toEqual([...LAND, "--at", git("rev-parse", "HEAD")]);
  for (const cmd of [
    [...LAND, "--at", "x"],
    ["risa", "land", "lamp"],
    ["bash", "-c", LAND.join(" ")],
  ])
    expect(atCommit(cmd, dir)).toBe(null);
});

it("the landing's own branch is made at the call, and one an earlier landing left stays", () => {
  const ref = () => git("for-each-ref", "--format=%(objectname)", "refs/heads/landing/");
  atCommit(["risa", "check-and-land", "other", "-m", "x"], dir);
  expect(ref()).toBe("");
  atCommit(LAND, dir);
  const first = git("rev-parse", "HEAD");
  expect(ref()).toBe(first);
  git("commit", "-q", "--allow-empty", "-m", "more");
  atCommit(LAND, dir);
  expect(ref()).toBe(first);
});

it("over uncommitted work it refuses at the call", () => {
  writeFileSync(join(dir, "lamp.txt"), "on\n");
  expect(() => atCommit(LAND, dir)).toThrow("commit your work first");
});
