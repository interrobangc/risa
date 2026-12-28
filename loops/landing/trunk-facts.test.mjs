// The trunk's history the landing search reads (trunk-facts.ts), shared by a tick's topics.
import { chmodSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withTickMemo } from "../shared/tick-memo.ts";
import { gitInit } from "../test-support/git-init.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { gitWithin, localBranches, trunkFactsAt } from "./trunk-facts.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("trunkFactsAt", () => {
  it("keeps a read for the tick, but never one git failed in: the next topic reads it again (RISA-5585)", () => {
    const root = realpathSync(testTempDir("trunk-facts"));
    const repo = join(root, "repo");
    gitInit(["-q", "-b", "main", repo]);
    const git = (/** @type {string[]} */ ...args) => {
      const who = ["-c", "user.name=T", "-c", "user.email=t@example.com"];
      const r = runGroup("git", ["-C", repo, ...who, ...args]);
      expect(r.status, String(r.stderr)).toBe(0);
    };
    git("commit", "-q", "--allow-empty", "-m", "chore: init");
    git("checkout", "-q", "-b", "prd/bread");
    git("commit", "-q", "--allow-empty", "-m", "feat: rye");
    git("checkout", "-q", "main");
    git("merge", "-q", "--no-ff", "-m", "feat(bread): rye", "prd/bread");

    const real = String(runGroup("sh", ["-c", "command -v git"]).stdout).trim();
    writeFileSync(
      join(root, "git"),
      `#!/bin/sh\ncase " $* " in *" --merges "*) exit 128;; esac\nexec '${real}' "$@"\n`,
    );
    chmodSync(join(root, "git"), 0o755);
    const failing = () => vi.stubEnv("PATH", `${root}${delimiter}${process.env.PATH}`);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const subjects = () => trunkFactsAt(repo, "main", localBranches(repo)).subjects;

    withTickMemo(() => {
      failing();
      expect(() => gitWithin(20_000, subjects)).toThrow("git rev-list failed");
      vi.unstubAllEnvs();
      expect(subjects()).toEqual(["feat(bread): rye"]);
      failing();
      expect(subjects()).toEqual(["feat(bread): rye"]);
    });
  });
});
