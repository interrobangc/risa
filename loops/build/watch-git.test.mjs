// What git says of a topic's slices (watch-git.ts), in throwaway repositories.
import { realpathSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { gitInit } from "../test-support/git-init.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { readBranchesMerged, readTipMerged } from "./watch-git.ts";
import { formatReading } from "./watch-reading.ts";

describe("a slice's branch merged (RISA-2262)", () => {
  it("is merged once a merge commit on the PRD branch has its tip as a parent, not when only an ancestor", () => {
    const dir = realpathSync(testTempDir("watch-merged-"));
    const git = (...args) => {
      const r = runGroup(
        "git",
        ["-C", dir, "-c", "user.email=loop@example.test", "-c", "user.name=Fixture", ...args],
        { encoding: "utf8" },
      );
      if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    };
    gitInit(["-q", "-b", "prd/topic", dir]);
    git("commit", "-q", "--allow-empty", "-m", "chore: start");
    git("checkout", "-q", "-b", "slice/topic/4");
    // Freshly cut (not merged) is the RISA-2796 case below.
    const merged = () => readBranchesMerged([{ n: "4", name: "topic-4", dir }], "topic").merged;
    git("commit", "-q", "--allow-empty", "-m", "feat: work");
    expect(merged()).toEqual({ 4: false });
    git("checkout", "-q", "prd/topic");
    git("merge", "-q", "--no-ff", "-m", "merge slice 4", "slice/topic/4");
    git("checkout", "-q", "slice/topic/4");
    expect(merged()).toEqual({ 4: true });
    // A fix's new commit is past the merge.
    git("commit", "-q", "--allow-empty", "-m", "fix: more");
    expect(merged()).toEqual({ 4: false });
    // A slice cut at the PRD tip, that tip merged into another slice and that slice into
    // the PRD branch: the sync merge inside slice 5 isn't a merge of slice 6.
    git("checkout", "-q", "-b", "slice/topic/6", "prd/topic");
    git("checkout", "-q", "-b", "slice/topic/5", "prd/topic~1");
    git("commit", "-q", "--allow-empty", "-m", "feat: five");
    git("merge", "-q", "--no-ff", "-m", "merge prd/topic for a fix", "prd/topic");
    git("checkout", "-q", "prd/topic");
    git("commit", "-q", "--allow-empty", "-m", "chore: tip moves");
    git("merge", "-q", "--no-ff", "-m", "merge slice 5", "slice/topic/5");
    git("checkout", "-q", "slice/topic/6");
    expect(merged()).toEqual({ 4: false });
  });
});

describe("a slice whose merge git couldn't read (RISA-2796)", () => {
  it("names the slice and git's error, counted not merged; a clean read says nothing", () => {
    const clean = realpathSync(testTempDir("watch-merge-read-"));
    gitInit(["-q", "-b", "prd/topic", clean]);
    const git = (...args) =>
      runGroup("git", [
        "-C",
        clean,
        "-c",
        "user.email=loop@example.test",
        "-c",
        "user.name=Fixture",
        ...args,
      ]);
    git("commit", "-q", "--allow-empty", "-m", "chore: start");
    git("checkout", "-q", "-b", "slice/topic/4");
    // No prd branch at all: git can't read the merge.
    const broken = realpathSync(testTempDir("watch-merge-unread-"));
    gitInit(["-q", "-b", "slice/topic/5", broken]);
    const r = readBranchesMerged(
      [
        { n: "4", name: "topic-4", dir: clean },
        { n: "5", name: "topic-5", dir: broken },
      ],
      "topic",
    );
    expect(r.merged).toEqual({ 4: false, 5: false });
    expect(r.unread.map((u) => u.slice)).toEqual(["topic-5"]);
    const text = formatReading({ topic: "topic", gapSeconds: null, workers: [], unread: r.unread });
    const line = text.split("\n").find((l) => l.includes("topic-5"));
    expect(line).toContain(r.unread[0].error);
    expect(r.unread[0].error).not.toBe("");
  });
});

describe("a slice whose tip is already merged (RISA-4468)", () => {
  it("readTipMerged: a fast-forwarded tip is merged; a fresh branch at its fork isn't", () => {
    const dir = realpathSync(testTempDir("watch-tip-merged-"));
    const git = (...args) => {
      const r = runGroup(
        "git",
        ["-C", dir, "-c", "user.email=loop@example.test", "-c", "user.name=Fixture", ...args],
        { encoding: "utf8" },
      );
      if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
      return String(r.stdout).trim();
    };
    gitInit(["-q", "-b", "prd/topic", dir]);
    git("commit", "-q", "--allow-empty", "-m", "chore: start");
    git("checkout", "-q", "-b", "slice/topic/7");
    const tip = () => readTipMerged(dir, git("rev-parse", "HEAD"), "slice/topic/7", "prd/topic");
    expect(tip()).toBe(false);
    git("commit", "-q", "--allow-empty", "-m", "fix: work");
    expect(tip()).toBe(false);
    git("checkout", "-q", "prd/topic");
    git("merge", "-q", "--ff-only", "slice/topic/7");
    git("checkout", "-q", "slice/topic/7");
    expect(readBranchesMerged([{ n: "7", name: "topic-7", dir }], "topic").merged).toEqual({ 7: false });
    expect(tip()).toBe(true);
  });
});
