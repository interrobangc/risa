// Whether a slice's tip is in its topic's branch, as the inventory and tidy ask it (./slice-merged.ts).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { removeTemp, runShort, tempDir } from "../test-support/test-temp.mjs";
import { sliceMerged } from "./slice-merged.ts";

describe("sliceMerged", () => {
  let repo = "";
  const git = (/** @type {string[]} */ ...args) => {
    const who = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
    const r = runShort("git", [...who, "-C", repo, ...args], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  };
  const commit = (/** @type {string} */ m) => git("commit", "-q", "--allow-empty", "-m", m);
  const merge = (/** @type {string} */ b) => git("merge", "-q", "--no-ff", "-m", `merge ${b}`, b);
  /** Whether BRANCH, checked out, is merged into PARENT. */
  const merged = (/** @type {string} */ branch, parent = "prd/shelf") => {
    git("switch", "-q", branch);
    return sliceMerged(repo, parent);
  };
  beforeAll(() => {
    repo = tempDir("slice-merged-");
    git("init", "-q", "-b", "dev");
    commit("seed");
    git("branch", "prd/shelf");
    for (const n of ["1", "2", "3", "4"]) {
      git("switch", "-q", "-c", `slice/shelf/${n}`, "dev");
      if (n !== "4") commit(n);
    }
    // 1 by a merge; 2 through a branch that merged it; 3 not at all; 4 never left the trunk.
    git("switch", "-q", "-c", "side", "dev");
    merge("slice/shelf/2");
    git("switch", "-q", "prd/shelf");
    merge("slice/shelf/1");
    merge("side");
  });

  afterAll(() => removeTemp(repo));

  it("is yes for a merge's second parent, one that came in through another branch's merge too", () => {
    expect([merged("slice/shelf/1"), merged("slice/shelf/2")]).toEqual([true, true]);
  });
  it("is no for an unmerged tip, and for one with no commit of its own", () => {
    expect([merged("slice/shelf/3"), merged("slice/shelf/4")]).toEqual([false, false]);
  });
  it("is no once it has a commit past its merge", () => {
    git("switch", "-q", "-c", "slice/shelf/5", "slice/shelf/1");
    commit("a fix");
    expect(merged("slice/shelf/5")).toBe(false);
  });
  it("is a plain no for a parent or a folder git can't read", () => {
    expect(merged("slice/shelf/1", "prd/gone")).toBe(false);
    expect(sliceMerged(`${repo}/gone`, "prd/shelf")).toBe(false);
  });
});
