// RISA-1416: a landing drops the quarantine lines naming the items it closes from
// the trunk (loops/landing/land-quarantine.ts, land.sh's drop_quarantine), on both paths; lines
// naming other items stay. The throwaway repo is test-support/land-fixture.mjs's: B-1 is the
// topic's done item, B-2 an open one.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { dropLanded } from "./land-quarantine.ts";
import { root, repo, git, commit, branch, useLandRepo } from "../test-support/land-fixture.mjs";
import { runGroup } from "../test-support/test-temp.mjs";

useLandRepo();
const { paths } = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
const QUARANTINE = paths.quarantine;
const LIST = [
  "# flaky tests, skipped until their item lands",
  "web/a.test.ts\ta fixed test\tB-1",
  "web/b.test.ts\tstill flaky\tB-2",
  "",
  "web/c.test.ts\tanother fixed one\tB-1",
  "",
].join("\n");
const LEFT = [
  "# flaky tests, skipped until their item lands",
  "web/b.test.ts\tstill flaky\tB-2",
  "",
  "",
].join("\n");

describe("dropLanded", () => {
  it("drops the lines naming the closing items and keeps every other line in place", () => {
    const out = dropLanded(LIST, ["B-1"]);
    expect(out.text).toBe(LEFT);
    expect(out.removed).toEqual([
      "web/a.test.ts\ta fixed test\tB-1",
      "web/c.test.ts\tanother fixed one\tB-1",
    ]);
  });

  it("reads a line's former id as its own, and changes nothing for an item with no line", () => {
    const normalize = (/** @type {string} */ id) => id.replace(/^B-/, "RISA-");
    expect(dropLanded("x\tt\tB-7\ny\tu\tRISA-8\n", ["RISA-7"], normalize).text).toBe("y\tu\tRISA-8\n");
    expect(dropLanded(LIST, ["B-9"])).toEqual({ text: LIST, removed: [] });
  });
});

describe("land.sh drops the closed items' quarantine lines", () => {
  // The list at REF, its trailing newlines trimmed (as git() trims).
  const listOn = (/** @type {string} */ ref) => git("show", `${ref}:${QUARANTINE}`);

  it("on the local path, in the merge commit itself", () => {
    commit({ [QUARANTINE]: LIST }, "chore(backlog): filed from CI");
    branch({ "web/b.ts": "2" });
    const r = spawnSync(
      "bash",
      [
        "loops/landing/land.sh",
        "throwaway-x",
        "--local",
        "--force",
        "--by-user",
        "-m",
        "feat(throwaway-x): t (B-1)",
      ],
      { cwd: repo, encoding: "utf8" },
    );
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).toContain("dropped from quarantine.txt");
    expect(listOn("dev")).toBe(LEFT.trimEnd());
    // One merge commit, with both parents and the landing's subject, carries the drop.
    expect(git("log", "-1", "--format=%P", "dev").split(" ")).toHaveLength(2);
    expect(git("log", "-1", "--format=%s", "dev")).toBe("feat(throwaway-x): t (B-1)");
    expect(git("diff", "--name-only", "dev^1", "dev")).toContain(QUARANTINE);
    expect(git("status", "--porcelain", "--", QUARANTINE)).toBe("");
  });

  // The merged tree's own reader runs between the merge and its push: broken, it only warns.
  it("a reader that breaks with the merge never stops a local landing before its push", () => {
    commit({ [QUARANTINE]: LIST }, "chore(backlog): filed from CI");
    branch({ "loops/landing/land-quarantine.ts": "throw new Error('a broken reader');\n" });
    const words = ["throwaway-x", "--local", "--force", "--by-user", "-m", "feat(throwaway-x): t (B-1)"];
    const r = runGroup("bash", ["loops/landing/land.sh", ...words], { cwd: repo, encoding: "utf8" });
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stderr).toContain("warning: the quarantine's lines for B-1 stay (ignored)");
    expect(listOn("dev")).toBe(LIST.trimEnd());
    expect(git("ls-remote", "origin", "refs/heads/dev").split(/\s+/)[0]).toBe(git("rev-parse", "dev"));
  });

  it("on the PR path, as a trunk commit after dev-sync, pushed", () => {
    commit({ [QUARANTINE]: LIST }, "chore(backlog): filed from CI");
    branch({ "web/b.ts": "2" });
    const r = spawnSync(
      "bash",
      [
        "loops/landing/land.sh",
        "throwaway-x",
        "-m",
        "feat(throwaway-x): t (B-1)",
        "--force",
        "--no-review",
        "--by-user",
      ],
      {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${join(root, "bin")}:${process.env.PATH}`,
          PR_HEAD: git("rev-parse", "prd/throwaway-x"),
        },
      },
    );
    expect(r.status, r.stderr + r.stdout).toBe(0);
    git("fetch", "-q", "origin");
    expect(listOn("origin/dev")).toBe(LEFT.trimEnd());
    expect(git("rev-parse", "dev")).toBe(git("rev-parse", "origin/dev"));
    expect(git("log", "-1", "--format=%s", "dev")).toBe(
      "chore(throwaway-x): drop the quarantine lines of B-1 (landed)",
    );
    expect(git("diff", "--name-only", "dev^", "dev")).toBe(QUARANTINE);
  });

  it("leaves a list with no line for the closed items untouched", () => {
    const other = "web/b.test.ts\tstill flaky\tB-2\n";
    commit({ [QUARANTINE]: other }, "chore(backlog): filed from CI");
    branch({ "web/b.ts": "2" });
    const r = spawnSync(
      "bash",
      [
        "loops/landing/land.sh",
        "throwaway-x",
        "--local",
        "--force",
        "--by-user",
        "-m",
        "feat(throwaway-x): t (B-1)",
      ],
      { cwd: repo, encoding: "utf8" },
    );
    expect(r.status, r.stderr + r.stdout).toBe(0);
    expect(r.stdout).not.toContain("dropped from");
    expect(listOn("dev")).toBe(other.trimEnd());
  });
});
