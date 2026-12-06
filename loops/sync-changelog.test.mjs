// sync-changelog.mjs: risa sync's merge keeps a branch's Unreleased CHANGELOG lines
// under Unreleased and the trunk's released sections as the trunk has them (RISA-1339).
// A throwaway git repo in the OS temp dir; the changelog is fictional.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { applyInMerge, rebuildChangelog, resolvesInMerge } from "./sync-changelog.mjs";
import { testTempDir } from "./test-temp.mjs";

const HEAD = "# Changelog\n\nEach release's changes.\n\n";
const ACT = "### Changes a project may need to act on";
const OTHER = "### Other changes";
const V1 = "## v1.0.0\n\n### Changes a project may need to act on\n\n- **First release** (T-1).\n";

/** The fork point: main's Unreleased holds one line the branch already has. */
const BASE = `${HEAD}## Unreleased\n\n${ACT}\n\n- **Main's early line** (T-2).\n\n${V1}`;
/** Main released v1.1.0 with its early line and a line it added since. */
const V11 = `## v1.1.0\n\n${ACT}\n\n- **Main's early line** (T-2).\n- **Main's later line** (T-3).\n  Its install line: \`risa install 1.1.0\`.\n\n`;
const MAIN = `${HEAD}## Unreleased\n\n${V11}${V1}`;
/** The branch added its own lines under Unreleased, one in a new subsection. */
const BRANCH = `${HEAD}## Unreleased\n\n${ACT}\n\n- **Main's early line** (T-2).\n- **The branch's line** (T-4).\n\n${OTHER}\n\n- The branch's fix (T-5).\n\n${V1}`;

const EXPECTED = `${HEAD}## Unreleased\n\n${ACT}\n\n- **The branch's line** (T-4).\n\n${OTHER}\n\n- The branch's fix (T-5).\n\n${V11}${V1}`;

describe("rebuildChangelog", () => {
  it("keeps the branch's own lines under Unreleased and main's released sections byte for byte", () => {
    const out = rebuildChangelog({ branch: BRANCH, trunk: MAIN, base: BASE });
    expect(out).toBe(EXPECTED);
    expect(out?.slice(out.indexOf("## v1.1.0"))).toBe(MAIN.slice(MAIN.indexOf("## v1.1.0")));
  });

  it("doesn't duplicate a line main released, even without a merge base", () => {
    const out = rebuildChangelog({ branch: BRANCH, trunk: MAIN }) ?? "";
    expect(out.split("- **Main's early line** (T-2).").length).toBe(2);
    expect(out.indexOf("(T-4)")).toBeLessThan(out.indexOf("## v1.1.0"));
  });

  it("adds the branch's lines after main's own Unreleased lines", () => {
    const trunk = MAIN.replace(
      "## Unreleased\n\n",
      `## Unreleased\n\n${ACT}\n\n- Main's next line (T-6).\n\n`,
    );
    const out = rebuildChangelog({ branch: BRANCH, trunk, base: BASE }) ?? "";
    expect(out).toContain(`${ACT}\n\n- Main's next line (T-6).\n- **The branch's line** (T-4).\n\n${OTHER}`);
  });

  it("leaves a file without an Unreleased heading to git", () => {
    expect(rebuildChangelog({ branch: "# Changelog\n", trunk: MAIN })).toBeNull();
  });
});

describe("applyInMerge", () => {
  const run = (/** @type {string} */ dir, /** @type {string[]} */ ...args) =>
    execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "T",
        GIT_AUTHOR_EMAIL: "t@example.com",
        GIT_COMMITTER_NAME: "T",
        GIT_COMMITTER_EMAIL: "t@example.com",
      },
    });
  const save = (/** @type {string} */ dir, /** @type {string} */ text, /** @type {string} */ msg) => {
    writeFileSync(join(dir, "CHANGELOG.md"), text);
    run(dir, "add", "CHANGELOG.md");
    run(dir, "commit", "-qm", msg);
  };

  it("rebuilds the CHANGELOG mid-merge, staged, so the merge commits it", () => {
    const dir = testTempDir("sync-changelog-");
    run(dir, "init", "-q", "-b", "main");
    save(dir, BASE, "base");
    run(dir, "checkout", "-qb", "prd/x");
    save(dir, BRANCH, "branch lines");
    run(dir, "checkout", "-q", "main");
    save(dir, MAIN, "release v1.1.0");
    run(dir, "checkout", "-q", "prd/x");
    try {
      run(dir, "merge", "--no-ff", "--no-commit", "main");
    } catch {
      /* a conflict leaves the merge started, as sync_merge expects */
    }
    expect(applyInMerge(dir)).toBe(true);
    expect(run(dir, "diff", "--name-only", "--diff-filter=U")).toBe("");
    run(dir, "commit", "-q", "--no-edit");
    expect(readFileSync(join(dir, "CHANGELOG.md"), "utf8")).toBe(EXPECTED);
    expect(run(dir, "show", "HEAD:CHANGELOG.md")).toBe(EXPECTED);
  });

  it("does nothing when main didn't change the CHANGELOG", () => {
    const dir = testTempDir("sync-changelog-");
    run(dir, "init", "-q", "-b", "main");
    save(dir, BASE, "base");
    run(dir, "checkout", "-qb", "prd/x");
    save(dir, BRANCH, "branch lines");
    run(dir, "checkout", "-q", "main");
    writeFileSync(join(dir, "other.txt"), "x\n");
    run(dir, "add", "other.txt");
    run(dir, "commit", "-qm", "other");
    run(dir, "checkout", "-q", "prd/x");
    run(dir, "merge", "--no-ff", "--no-commit", "main");
    expect(applyInMerge(dir)).toBe(false);
    expect(readFileSync(join(dir, "CHANGELOG.md"), "utf8")).toBe(BRANCH);
  });

  it("resolves a branch that only added Unreleased lines, and refuses one that edited a line", () => {
    const dir = testTempDir("sync-changelog-");
    run(dir, "init", "-q", "-b", "main");
    save(dir, BASE, "base");
    run(dir, "checkout", "-qb", "prd/x");
    save(dir, BRANCH, "branch lines");
    run(dir, "checkout", "-qb", "prd/y", "main");
    save(dir, BASE.replace("- **Main's early line** (T-2).", "- **Main's corrected line** (T-2)."), "edit");
    run(dir, "checkout", "-q", "main");
    save(dir, MAIN, "release v1.1.0");
    expect(resolvesInMerge(dir, "main", "prd/x")).toBe(true);
    expect(resolvesInMerge(dir, "main", "prd/y")).toBe(false);
  });
});
