// The order of a start on literal facts (./new-start.ts): every refusal alone, two at once giving the first of
// loops/commands/new.sh's order, and what was read by then. No repository, stack or session is on disk.
import { describe, expect, it } from "vitest";
import { newFirst, newLast } from "./new-start.ts";

const prefixes = { prd: "prd/", slice: "slice/", plan: "plan/", hotfix: "hotfix/" };
/** What every kind's last refusals read: nothing in the way, with what was read in `read`. @param {string[]} read */
const last = (read) => {
  const late = (/** @type {string} */ name, /** @type {any} */ value) => (/** @type {string} */ at) => (
    read.push(`${name} ${at}`),
    value
  );
  return {
    loops: "/r/.loops",
    hasStackUp: true,
    planning: false,
    exists: late("exists", false),
    refThere: late("refThere", true),
    branchThere: late("branchThere", false),
    inRepo: late("inRepo", true),
    say: (/** @type {string} */ line) => void read.push(`say ${line}`),
  };
};

/** newFirst's facts for `new prd shelf`. @param {Partial<import("./new-start.ts").FirstFacts>} over */
const first = (over = {}) => {
  /** @type {string[]} */
  const read = [];
  /** @type {import("./new-start.ts").FirstFacts} */
  const f = {
    ...last(read),
    kind: "prd",
    topic: "shelf",
    rest: [],
    restart: false,
    continuing: false,
    base: "",
    stack: "",
    trunk: "dev",
    prefixes,
    prdCmd: "risa",
    crossHome: "",
    prds: () => (read.push("prds"), { count: 1, max: 4, from: "default" }),
    enabled: () => (read.push("enabled"), true),
    ...over,
  };
  return { f, read };
};

describe("every kind's first refusals, in the script's order", () => {
  it("makes a topic's worktree from the trunk with a stack, reading the cap, the folder and the base", () => {
    const { f, read } = first();
    expect(newFirst(f)).toEqual({
      does: "make",
      name: "shelf",
      branch: "prd/shelf",
      base: "dev",
      stack: "1",
      detached: "no",
    });
    expect(read).toEqual(["prds", "exists /r/.loops/shelf", "exists /r/.loops/shelf", "refThere dev"]);
  });

  it("refuses a bad topic before anything else, reading nothing", () => {
    const { f, read } = first({ topic: "Shelf", restart: true, kind: "nope" });
    expect(newFirst(f)).toEqual({
      refuse: [
        'refused: topic "Shelf": lowercase letters, digits and dashes, starting with a letter or digit',
      ],
    });
    expect(read).toEqual([]);
  });

  it("refuses --restart on another kind before the kind is looked at", () => {
    expect(newFirst(first({ kind: "nope", continuing: true }).f)).toEqual({
      refuse: ["--restart and --continue are a slice's"],
    });
  });

  it("refuses a kind that is none", () => {
    expect(newFirst(first({ kind: "nope" }).f)).toEqual({
      refuse: ["kind must be prd, slice, plan, hotfix or review"],
    });
  });

  it("refuses a topic's worktree at the cap before its folder or base is judged", () => {
    const { f } = first({ prds: () => ({ count: 4, max: 4, from: "default" }), refThere: () => false });
    expect(newFirst(f)).toEqual({
      refuse: ["already 4 PRD worktrees (cap 4; from default: risa dispatch --cap <n> changes it)"],
    });
  });

  it("refuses a topic's folder that is there, the cap not counting against it", () => {
    const { f } = first({ prds: () => ({ count: 4, max: 4, from: "default" }), exists: () => true });
    expect(newFirst(f)).toEqual({ refuse: ["/r/.loops/shelf already exists"] });
  });

  it("asks the cap of a topic only", () => {
    for (const kind of ["plan", "hotfix", "review"]) {
      const { f, read } = first({ kind });
      expect(newFirst(f)).toMatchObject({ does: "make", stack: "0" });
      expect(read).not.toContain("prds");
    }
  });

  it("refuses a review with a stack before its folder is looked at", () => {
    const { f, read } = first({ kind: "review", stack: "1" });
    expect(newFirst(f)).toEqual({ refuse: ["refused: a review worktree is stackless: no --stack"] });
    expect(read).toEqual([]);
  });

  it("gives a repo with no stack hooks no stack, saying so before the folder and the base are judged", () => {
    const { f, read } = first({ hasStackUp: false, refThere: () => false });
    expect(newFirst(f)).toEqual({ refuse: ["no branch dev"] });
    expect(read).toContain("say no stack hooks in the config: shelf gets no stack");
    expect(newFirst(first({ hasStackUp: false }).f)).toMatchObject({ does: "make", stack: "0" });
  });

  it("refuses a folder that is there before a base git doesn't know", () => {
    const { f } = first({ kind: "hotfix", exists: () => true, refThere: () => false });
    expect(newFirst(f)).toEqual({ refuse: ["/r/.loops/hotfix-shelf already exists"] });
  });

  it("takes --base, and refuses one git doesn't know", () => {
    expect(newFirst(first({ base: "release/1" }).f)).toMatchObject({ base: "release/1" });
    expect(newFirst(first({ base: "release/1", refThere: () => false }).f)).toEqual({
      refuse: ["no branch release/1"],
    });
  });

  it("detaches a planner's checkout for a store topic the repo holds nothing of, and asks the home of one it holds", () => {
    const store = first({ kind: "plan", planning: true, inRepo: () => false });
    expect(newFirst(store.f)).toMatchObject({ does: "make", name: "plan-shelf", detached: "yes" });
    expect(store.read).toContain("branchThere plan/shelf");
    expect(newFirst(first({ kind: "plan", planning: true }).f)).toMatchObject({ detached: "ask" });
    expect(newFirst(first({ kind: "plan", planning: true, branchThere: () => true }).f)).toMatchObject({
      detached: "no",
    });
    const repo = first({ kind: "plan" });
    expect(newFirst(repo.f)).toMatchObject({ detached: "no" });
    expect(repo.read).toEqual(["exists /r/.loops/plan-shelf", "refThere dev"]);
  });
});

describe("a slice's first refusals", () => {
  /** @param {Partial<import("./new-start.ts").FirstFacts>} over */
  const slice = (over = {}) => first({ kind: "slice", rest: ["2"], ...over });

  it("goes on to the slice's own start, with its words read", () => {
    const { f, read } = slice({ rest: ["2", "--redo", "code-blocker"] });
    expect(newFirst(f)).toEqual({
      does: "slice",
      n: "2",
      restart: false,
      continuing: false,
      redo: "code-blocker",
    });
    expect(read).toEqual(["exists /r/.loops/shelf-2"]);
  });

  it("leaves a missing or empty number to the shell's own words", () => {
    expect(newFirst(slice({ rest: [] }).f)).toEqual({ missing: "n" });
    expect(newFirst(slice({ rest: ["", "--nope"] }).f)).toEqual({ missing: "n" });
  });

  it("refuses a number that isn't digits before its other words are read", () => {
    expect(newFirst(slice({ rest: ["two", "--nope"] }).f)).toEqual({ refuse: ["slice number: digits"] });
  });

  it("refuses a word it doesn't take, and leaves a --redo with no reason to the shell", () => {
    expect(newFirst(slice({ rest: ["2", "--nope"] }).f)).toEqual({
      refuse: ["slice takes --restart, --continue or --redo <why>, not --nope"],
    });
    expect(newFirst(slice({ rest: ["2", "--redo"] }).f)).toEqual({ missing: "redo" });
  });

  it("refuses a rerun with a restart given before the kind or after the number", () => {
    const line = { refuse: ["--redo continues the slice itself: not with --restart or --continue"] };
    expect(newFirst(slice({ restart: true, rest: ["2", "--redo", "code-blocker"] }).f)).toEqual(line);
    expect(newFirst(slice({ rest: ["2", "--continue", "--redo", "code-blocker"] }).f)).toEqual(line);
  });

  it("restarts the session of a worktree that is there, and refuses with none", () => {
    expect(newFirst(slice({ rest: ["2", "--restart"], exists: () => true }).f)).toEqual({
      does: "restart",
      n: "2",
      restart: true,
      continuing: false,
      redo: "",
    });
    expect(newFirst(slice({ restart: true }).f)).toEqual({
      refuse: ["--restart: no worktree /r/.loops/shelf-2"],
    });
  });

  it("starts a --continue session on a worktree that is there, where slices start headless and not in a side", () => {
    const here = slice({ continuing: true, exists: () => true });
    expect(newFirst(here.f)).toMatchObject({ does: "continue", continuing: true });
    expect(here.read).toEqual(["enabled"]);
    expect(newFirst(slice({ continuing: true, exists: () => true, enabled: () => false }).f)).toMatchObject({
      does: "slice",
    });
    const side = slice({ continuing: true, exists: () => true, crossHome: "/h/.loops/t" });
    expect(newFirst(side.f)).toMatchObject({ does: "slice" });
    expect(side.read).toEqual([]);
    expect(newFirst(slice({ continuing: true }).f)).toMatchObject({ does: "slice", continuing: true });
  });
});

describe("the last refusals alone", () => {
  it("never asks the drain of another kind", () => {
    /** @type {string[]} */
    const read = [];
    const named = { name: "hotfix-leak", branch: "hotfix/leak", base: "dev", stack: "0" };
    expect(
      newLast({ ...last(read), kind: "hotfix", topic: "leak" }, named, {
        n: "",
        redo: "",
        cliFailed: "x",
        drain: "y",
      }),
    ).toEqual({ does: "make", ...named, detached: "no" });
  });
});
