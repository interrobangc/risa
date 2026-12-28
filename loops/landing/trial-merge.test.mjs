// trial-merge.ts: which of the files a merge stops on need a hand, and which a sync settles itself
// (RISA-5209). A throwaway git repo in the OS temp dir; the changelog and the source are fictional.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { gitIn } from "./phase-run.ts";
import { conflictedFiles, syncClash, trialMerge } from "./trial-merge.ts";

const HEAD = "# Changelog\n\n## Unreleased\n\n- An early line (T-1).\n";
const V1 = "\n## v1.0.0\n\n- The first release (T-0).\n";

const git = (/** @type {string} */ dir, /** @type {string[]} */ ...args) => {
  const r = runGroup("git", ["-C", dir, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
};
/** FILES (path to text) committed in DIR. */
const save = (/** @type {string} */ dir, /** @type {Record<string, string>} */ files) => {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "change");
};

/** A repo whose branch added a changelog line, and whose trunk released since; each side then saves its own. */
const repo = (/** @type {Record<string, string>} */ branch, /** @type {Record<string, string>} */ trunk) => {
  const dir = testTempDir("trial-merge-");
  git(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    git(dir, "config", k, v);
  save(dir, { "CHANGELOG.md": `${HEAD}${V1}`, "src/one.txt": "one\n" });
  git(dir, "checkout", "-qb", "prd/x");
  save(dir, { "CHANGELOG.md": `${HEAD}- The branch's line (T-2).\n${V1}`, ...branch });
  git(dir, "checkout", "-q", "main");
  save(dir, {
    "CHANGELOG.md": `# Changelog\n\n## Unreleased\n\n## v1.1.0\n\n- An early line (T-1).\n- The trunk's later line (T-3).\n${V1}`,
    ...trunk,
  });
  return dir;
};

describe("the files a merge stops on", () => {
  const settles = { settles: true };

  it("a changelog a sync settles is no conflict, and no file is named", () => {
    const dir = repo({}, {});
    expect(trialMerge(dir, "main", "prd/x", [], settles)).toEqual({
      conflicts: false,
      taken: ["CHANGELOG.md"],
    });
    expect(conflictedFiles(dir, "main", "prd/x", [], settles)).toEqual([]);
    // Unsettled, it is the conflict, and named.
    expect(trialMerge(dir, "main", "prd/x", [], { settles: false }).conflicts).toBe(true);
    expect(conflictedFiles(dir, "main", "prd/x", [], { settles: false })).toEqual(["CHANGELOG.md"]);
  });

  it("beside a real conflict, only the file that needs resolving is named (RISA-5209)", () => {
    const dir = repo({ "src/one.txt": "the branch's\n" }, { "src/one.txt": "the trunk's\n" });
    expect(trialMerge(dir, "main", "prd/x", [], settles).conflicts).toBe(true);
    expect(conflictedFiles(dir, "main", "prd/x", [], settles)).toEqual(["src/one.txt"]);
  });

  it("a merge that doesn't stop names none", () => {
    const dir = repo({ "src/two.txt": "two\n" }, { "src/three.txt": "three\n" });
    git(dir, "checkout", "-q", "prd/x");
    save(dir, { "CHANGELOG.md": `${HEAD}${V1}` });
    expect(conflictedFiles(dir, "main", "prd/x", [], settles)).toEqual([]);
    // Nor does a stopped sync whose conflicted files can't be read name a commit.
    expect(syncClash(gitIn(dir), dir, "prd/x..main", "hotfix/")).toBe("");
  });
});
