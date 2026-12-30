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
      refuse: expect.stringMatching(/(?=.*review)(?=.*--stack)/),
    });
    expect(of("topic")).toEqual({
      refuse: expect.stringMatching(
        /(?=.*\bprd\b)(?=.*\bslice\b)(?=.*\bplan\b)(?=.*\bhotfix\b)(?=.*\breview\b)/,
      ),
    });
  });
});

describe("the last refusals", () => {
  it("says a stack asked of a repo with no stack hooks gets none", () => {
    expect(rules.stacklessChoice({ stack: "1", hasStackUp: false, name: "shelf" })).toMatch(
      /(?=.*\bshelf\b)(?=.*no stack)/,
    );
    expect(rules.stacklessChoice({ stack: "1", hasStackUp: true, name: "shelf" })).toBe("");
    expect(rules.stacklessChoice({ stack: "0", hasStackUp: false, name: "shelf" })).toBe("");
  });

  it("refuses a folder that is there, but a rerun's own", () => {
    const at = { dir: "/r/.loops/shelf-2", exists: true, redo: "" };
    expect(rules.existsRefusal(at)).toContain("/r/.loops/shelf-2");
    expect(rules.existsRefusal({ ...at, redo: "code-blocker" })).toBe("");
    expect(rules.existsRefusal({ ...at, exists: false })).toBe("");
  });

  it("refuses a base git doesn't know", () => {
    expect(rules.baseRefusal("prd/shelf", false)).toContain("prd/shelf");
    expect(rules.baseRefusal("prd/shelf", true)).toBe("");
  });

  it("refuses a slice whose CLI is unknown, its reason first, before the drain is looked at", () => {
    expect(
      rules.drainRefusal({ topic: "shelf", n: "2", cliFailed: "machine.json: bad", drain: "draining" }),
    ).toEqual(["machine.json: bad", expect.stringMatching(/(?=.*shelf-2)(?=.*CLI)/)]);
  });

  it("refuses a slice the drain holds, and passes one it doesn't", () => {
    expect(rules.drainRefusal({ topic: "shelf", n: "2", cliFailed: "", drain: "usage is at 96%" })).toEqual([
      expect.stringMatching(/(?=.*shelf-2)(?=.*usage is at 96%)/),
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

describe("the worktree's adding", () => {
  /** @param {Partial<import("./new-rules.ts").AddFacts>} over */
  const facts = (over = {}) => {
    /** @type {string[]} */
    const did = [];
    const late = (/** @type {string} */ name, /** @type {any} */ value) => () => (did.push(name), value);
    /** @type {import("./new-rules.ts").AddFacts} */
    const f = {
      kind: "prd",
      dir: "/r/.loops/shelf",
      branch: "prd/shelf",
      base: "dev",
      detached: false,
      planFile: "",
      branchExists: late("branchExists", false),
      onOrigin: late("onOrigin", false),
      ahead: late("ahead", 0),
      behind: late("behind", 0),
      moveBranch: late("moveBranch", true),
      forward: late("forward", undefined),
      say: (line) => void did.push(`say ${line}`),
      ...over,
    };
    return { f, did };
  };

  it("cuts a new branch from its base", () => {
    const { f, did } = facts();
    expect(rules.worktreeAdd(f)).toEqual({
      add: ["--no-track", "-b", "prd/shelf", "/r/.loops/shelf", "dev"],
    });
    expect(did).toEqual(["branchExists", "onOrigin"]);
  });

  it("cuts a prd or slice branch that origin has from origin's branch, following it; never a plan's or a hotfix's", () => {
    for (const [kind, branch] of [
      ["prd", "prd/shelf"],
      ["slice", "slice/shelf/1"],
    ]) {
      const { f, did } = facts({ kind, branch, onOrigin: () => true });
      expect(rules.worktreeAdd(f)).toEqual({
        add: ["--track", "-b", branch, "/r/.loops/shelf", `origin/${branch}`],
      });
      expect(did.some((d) => d.startsWith("say ") && d.includes("origin"))).toBe(true);
    }
    for (const kind of ["plan", "hotfix"]) {
      const { f, did } = facts({ kind });
      expect(rules.worktreeAdd(f)).toEqual({
        add: ["--no-track", "-b", "prd/shelf", "/r/.loops/shelf", "dev"],
      });
      expect(did).toEqual(["branchExists"]);
    }
  });

  it("cuts nothing while origin can't say whether it has the branch (RISA-5471)", () => {
    for (const kind of ["prd", "slice"]) {
      const { f, did } = facts({ kind, onOrigin: () => ({ unread: "no route to host" }) });
      const how = rules.worktreeAdd(f);
      expect(how).toEqual({ refuse: expect.stringMatching(/(?=.*prd\/shelf)(?=.*no route to host)/) });
      expect(did).toEqual(["branchExists"]);
    }
  });

  it("detaches a store topic's planner at its base, reading no branch", () => {
    const { f, did } = facts({ kind: "plan", detached: true });
    expect(rules.worktreeAdd(f)).toEqual({ add: ["--detach", "/r/.loops/shelf", "dev"] });
    expect(did).toEqual([]);
  });

  it("forwards the behind base of a side's new slice just before it is cut, and no other's", () => {
    const side = facts({ kind: "slice", planFile: "/tmp/plan.md" });
    rules.worktreeAdd(side.f);
    expect(side.did).toEqual(["branchExists", "onOrigin", "forward"]);
    const home = facts({ kind: "slice" });
    rules.worktreeAdd(home.f);
    expect(home.did).toEqual(["branchExists", "onOrigin"]);
    const resumed = facts({ kind: "slice", planFile: "/tmp/plan.md", branchExists: () => true });
    rules.worktreeAdd(resumed.f);
    expect(resumed.did).toEqual([expect.stringMatching(/^say (?=.*prd\/shelf)(?=.*\bdev ignored)/)]);
  });

  it("checks out a branch that is there, saying its base is ignored", () => {
    const { f, did } = facts({ branchExists: () => true });
    expect(rules.worktreeAdd(f)).toEqual({ add: ["/r/.loops/shelf", "prd/shelf"] });
    expect(did).toEqual([expect.stringMatching(/^say (?=.*prd\/shelf)(?=.*\bdev ignored)/)]);
  });

  const hotfix = {
    kind: "hotfix",
    branch: "hotfix/leak",
    dir: "/r/.loops/hotfix-leak",
    branchExists: () => true,
  };

  it("moves an old hotfix branch with nothing of its own to the base, and says only that", () => {
    const { f, did } = facts({ ...hotfix, behind: () => 3 });
    expect(rules.worktreeAdd(f)).toEqual({ add: ["/r/.loops/hotfix-leak", "hotfix/leak"] });
    expect(did).toEqual([
      "ahead",
      "moveBranch",
      expect.stringMatching(/^say (?=.*hotfix\/leak)(?=.*\b3 commit)(?=.*moved to dev)/),
    ]);
  });

  it("refuses when git won't move it", () => {
    const { f, did } = facts({ ...hotfix, behind: () => 3, moveBranch: () => false });
    expect(rules.worktreeAdd(f)).toEqual({
      refuse: expect.stringMatching(/(?=.*hotfix\/leak)(?=.*\bdev\b)/),
    });
    expect(did).toEqual(["ahead"]);
  });

  it("keeps a hotfix branch with commits of its own, saying how far behind it is, then that it is checked out", () => {
    const { f, did } = facts({ ...hotfix, ahead: () => 2, behind: () => 3 });
    expect(rules.worktreeAdd(f)).toEqual({ add: ["/r/.loops/hotfix-leak", "hotfix/leak"] });
    expect(did).toEqual([
      expect.stringMatching(/^say (?=.*hotfix\/leak)(?=.*\b2 commit)(?=.*\b3 commit)(?=.*\bdev\b)(?=.*kept)/),
      expect.stringMatching(/^say (?=.*hotfix\/leak)(?=.*\bdev ignored)/),
    ]);
  });

  it("checks out a hotfix branch that isn't behind as any other", () => {
    const { f, did } = facts({ ...hotfix, ahead: () => 2 });
    rules.worktreeAdd(f);
    expect(did).toEqual(["behind", expect.stringMatching(/^say (?=.*hotfix\/leak)(?=.*\bdev ignored)/)]);
    // With nothing of its own either, it is level: nothing to move.
    const level = facts(hotfix);
    rules.worktreeAdd(level.f);
    expect(level.did).toEqual([
      "ahead",
      "behind",
      expect.stringMatching(/^say (?=.*hotfix\/leak)(?=.*\bdev ignored)/),
    ]);
  });
});

describe("a row's flags", () => {
  it("are its flags by commas, a dash for none", () => {
    expect(rules.rowFlags('{"flags":["standing","builder"]}')).toBe("standing,builder");
    expect(rules.rowFlags('{"flags":[]}')).toBe("-");
  });

  it("throw on what isn't a row", () => {
    expect(() => rules.rowFlags("not json")).toThrow();
    expect(() => rules.rowFlags("{}")).toThrow(/join/);
  });
});
