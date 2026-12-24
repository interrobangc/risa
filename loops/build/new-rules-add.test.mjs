// What new decides once a slice's plan is read (./new-rules.ts): each kind's names, the last refusals, a
// planner's detached checkout, the worktree's adding and a row's flags, on facts handed in.
import { describe, expect, it } from "vitest";
import * as rules from "./new-rules.ts";

const prefixes = { prd: "prd/", slice: "slice/", plan: "plan/", hotfix: "hotfix/" };

describe("what a kind's worktree is called and cut from", () => {
  const of = (/** @type {string} */ kind, over = {}) =>
    rules.kindNames({ kind, topic: "shelf", n: "2", base: "", stack: "", trunk: "dev", prefixes, ...over });

  it("names each kind, a topic's from the trunk with a stack, a slice's from its topic's branch", () => {
    expect(of("prd")).toEqual({ name: "shelf", branch: "prd/shelf", base: "dev", stack: "1" });
    expect(of("slice")).toEqual({ name: "shelf-2", branch: "slice/shelf/2", base: "prd/shelf", stack: "0" });
    expect(of("plan")).toEqual({ name: "plan-shelf", branch: "plan/shelf", base: "dev", stack: "0" });
    expect(of("hotfix")).toEqual({ name: "hotfix-shelf", branch: "hotfix/shelf", base: "dev", stack: "0" });
    expect(of("review")).toEqual({ name: "review-shelf", branch: "review/shelf", base: "dev", stack: "0" });
  });

  it("takes --base and --stack or --no-stack over the kind's own", () => {
    expect(of("prd", { base: "release/1", stack: "0" })).toMatchObject({ base: "release/1", stack: "0" });
    expect(of("slice", { base: "dev", stack: "1" })).toMatchObject({ base: "dev", stack: "1" });
    expect(of("hotfix", { stack: "1" })).toMatchObject({ stack: "1" });
  });

  it("uses the configured prefixes, but a review's, which is fixed", () => {
    const own = { prd: "topic/", slice: "part/", plan: "draft/", hotfix: "fix/" };
    expect(of("prd", { prefixes: own })).toMatchObject({ branch: "topic/shelf" });
    expect(of("slice", { prefixes: own })).toMatchObject({ branch: "part/shelf/2", base: "topic/shelf" });
    expect(of("review", { prefixes: own })).toMatchObject({ branch: "review/shelf" });
  });

  it("refuses a review with a stack, and a kind that is none", () => {
    expect(of("review", { stack: "1" })).toEqual({
      refuse: "refused: a review worktree is stackless: no --stack",
    });
    expect(of("topic")).toEqual({ refuse: "kind must be prd, slice, plan, hotfix or review" });
  });
});

describe("the last refusals", () => {
  it("says a stack asked of a repo with no stack hooks gets none", () => {
    expect(rules.stacklessChoice({ stack: "1", hasStackUp: false, name: "shelf" })).toBe(
      "no stack hooks in the config: shelf gets no stack",
    );
    expect(rules.stacklessChoice({ stack: "1", hasStackUp: true, name: "shelf" })).toBe("");
    expect(rules.stacklessChoice({ stack: "0", hasStackUp: false, name: "shelf" })).toBe("");
  });

  it("refuses a folder that is there, but a rerun's own", () => {
    const at = { dir: "/r/.loops/shelf-2", exists: true, redo: "" };
    expect(rules.existsRefusal(at)).toBe("/r/.loops/shelf-2 already exists");
    expect(rules.existsRefusal({ ...at, redo: "code-blocker" })).toBe("");
    expect(rules.existsRefusal({ ...at, exists: false })).toBe("");
  });

  it("refuses a base git doesn't know", () => {
    expect(rules.baseRefusal("prd/shelf", false)).toBe("no branch prd/shelf");
    expect(rules.baseRefusal("prd/shelf", true)).toBe("");
  });

  it("refuses a slice whose CLI is unknown, its reason first, before the drain is looked at", () => {
    expect(
      rules.drainRefusal({ topic: "shelf", n: "2", cliFailed: "machine.json: bad", drain: "draining" }),
    ).toEqual(["machine.json: bad", "refused: slice shelf-2: its CLI is unknown"]);
  });

  it("refuses a slice the drain holds, and passes one it doesn't", () => {
    expect(rules.drainRefusal({ topic: "shelf", n: "2", cliFailed: "", drain: "usage is at 96%" })).toEqual([
      "refused: slice shelf-2: usage is at 96%",
    ]);
    expect(rules.drainRefusal({ topic: "shelf", n: "2", cliFailed: "", drain: "" })).toEqual([]);
  });
});

describe("a planner's detached checkout", () => {
  it("is asked for a plan worktree with a store's plans and no plan/ branch to resume", () => {
    const never = () => {
      throw new Error("read");
    };
    expect(rules.detachAsked({ kind: "plan", planning: true, branchExists: () => false })).toBe(true);
    expect(rules.detachAsked({ kind: "plan", planning: true, branchExists: () => true })).toBe(false);
    expect(rules.detachAsked({ kind: "plan", planning: false, branchExists: never })).toBe(false);
    expect(rules.detachAsked({ kind: "prd", planning: true, branchExists: never })).toBe(false);
  });

  it("is made for a topic the repo holds no plan or PRD of, and else asked of the plans' home", () => {
    expect(rules.detachedWithout(false)).toBe("yes");
    expect(rules.detachedWithout(true)).toBe("ask");
    expect(rules.homeDetaches("store")).toBe(true);
    expect(rules.homeDetaches("repo")).toBe(false);
    expect(rules.homeDetaches("")).toBe(false);
  });
});
