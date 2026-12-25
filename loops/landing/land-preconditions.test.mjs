// What a landing is refused for before any gate, on values: each refusal with its cause, their
// order, and what a go hands on. The program's reads are the landing suites' (land.test.mjs,
// land-force.test.mjs, land-cross.test.mjs).
import { describe, expect, it, vi } from "vitest";

import { authorize } from "./land-authorize.ts";
import { fenceAnswer, finishAnswer, firstPreconditions, lastPreconditions } from "./land-preconditions.ts";
import { CARD_EXIT, IDLE_LINE } from "./plan-finish.ts";

const landing = (over = {}) => ({
  branch: `${{ prd: "prd", plan: "plan", hotfix: "hotfix" }[over.kind ?? "prd"]}/x`,
  topic: "x",
  kind: "prd",
  trunk: "main",
  base: "main",
  worktree: "/w/x",
  hasWorktree: true,
  force: false,
  byUser: false,
  risa: "tool",
  backlog: "tool backlog",
  ...over,
});
/** Facts of a branch nothing refuses, each a spy, with OVER in place. */
const firstFacts = (over = {}) => ({
  journal: vi.fn(() => "none"),
  hasBranch: vi.fn(() => true),
  mainHead: vi.fn(() => "refs/heads/main"),
  midMerge: vi.fn(() => false),
  storePlans: false,
  planSaved: vi.fn(() => ""),
  commits: vi.fn(() => 2),
  finishPlan: vi.fn(() => ({ code: 0, out: "" })),
  budget: null,
  authorize: vi.fn(() => ({ outcome: "go", values: { verdicts: "word\n" } })),
  brake: vi.fn(() => null),
  say: vi.fn(),
  warn: vi.fn(),
  ...over,
});
const first = (l, over) => firstPreconditions(landing(l), firstFacts(over));
const budget = (code, over = {}) => ({ synced: () => true, merge: () => "", run: () => code, ...over });

describe("before the drift is judged", () => {
  it.each([
    ["a journal that can't be read", {}, { journal: () => ({ unread: "down" }) }, "fence", "can't be read"],
    ["a landing cut off midway", {}, { journal: () => "held" }, "resume", "land --resume prd/x"],
    ["no such branch", {}, { hasBranch: () => false }, "precondition", "no branch prd/x"],
    ["main off its trunk", {}, { mainHead: () => "refs/heads/other" }, "precondition", "isn't on main"],
    ["main mid-merge", {}, { midMerge: () => true }, "precondition", "middle of a merge"],
    [
      "a plan with unsaved edits",
      {},
      { storePlans: true, planSaved: () => "unsaved: x-plan.md" },
      "precondition",
      "unsaved edits (x-plan.md)",
    ],
    ["nothing to land", {}, { commits: () => 0 }, "precondition", "nothing to land"],
    [
      "no skeptic's go",
      { kind: "plan" },
      { finishPlan: () => ({ code: 1, out: "no go" }) },
      "skeptic",
      "no go",
    ],
    [
      "no card",
      { kind: "plan" },
      { finishPlan: () => ({ code: CARD_EXIT, out: "no card" }) },
      "card",
      "no card",
    ],
    ["a doc over its budget", {}, { budget: budget(1) }, "docs-budget", "prd/x grows a doc"],
    ["a budget hook that didn't run", {}, { budget: budget(3) }, "docs-budget", "failed to run (exit 3)"],
    [
      "a merge over the budget",
      {},
      { budget: budget(1, { synced: () => false, merge: () => "abcdef0123" }) },
      "docs-budget",
      "the merge of prd/x with main (abcdef01,",
    ],
    ["a known brake", { force: true }, { brake: () => ({ known: "red" }) }, "brake", "cover a brake (red)"],
    [
      "a brake state unread",
      { force: true },
      { brake: () => ({ unread: "no GitHub" }) },
      "brake",
      "couldn't be read (no GitHub)",
    ],
  ])("refuses %s", (_, l, facts, cause, why) => {
    expect(first(l, facts)).toMatchObject({
      outcome: "refuse",
      cause,
      exit: 1,
      why: expect.stringContaining(why),
    });
  });

  it("stops at the first refusal: nothing after it is read", () => {
    const f = firstFacts({ midMerge: () => true, storePlans: true });
    firstPreconditions(landing({ force: true }), f);
    for (const later of ["planSaved", "commits", "authorize", "brake"])
      expect(f[later]).not.toHaveBeenCalled();
  });

  it("a landing with a worktree of its own stops at no edit made to the builder's plan since it began", () => {
    const facts = { storePlans: true, planSaved: () => "unsaved: x-plan.md" };
    expect(first({ worktree: "/tree", home: "/home" }, facts).outcome).toBe("go");
    expect(first({ worktree: "/home", home: "/home" }, facts).cause).toBe("precondition");
  });

  it("a store topic with no plan branch ends with its plan finished, unless its copy is unsaved", () => {
    const facts = { storePlans: true, hasBranch: () => false };
    const f = firstFacts(facts);
    expect(firstPreconditions(landing({ kind: "plan" }), f)).toEqual({
      outcome: "go",
      values: { ended: "1" },
    });
    expect(f.finishPlan).toHaveBeenCalledWith({ branch: false, check: false });
    expect(first({ kind: "plan" }, { ...facts, planSaved: () => "unsaved: p" }).cause).toBe("precondition");
    expect(first({ kind: "plan" }, { ...facts, finishPlan: () => ({ code: 1, out: "" }) })).toMatchObject({
      cause: "skeptic",
      why: "commands/plan-finish-front.ts failed (exit 1)",
    });
  });

  it("a plan branch with its plan saved and nothing committed has landed; one with commits goes on", () => {
    const saved = { storePlans: true, planSaved: () => "saved" };
    expect(first({ kind: "plan" }, { ...saved, commits: () => 0 }).values).toEqual({ ended: "1" });
    expect(first({ kind: "plan" }, saved).values).toEqual({ plan_idle: "" });
    expect(first({}, { ...saved, commits: () => 0 }).cause).toBe("precondition");
  });

  it("commits that can't be counted are never none: the plan isn't finished, and the landing is refused", () => {
    const f = firstFacts({ storePlans: true, planSaved: () => "saved", commits: () => null });
    expect(firstPreconditions(landing({ kind: "plan" }), f)).toMatchObject({
      outcome: "refuse",
      cause: "precondition",
      why: expect.stringContaining("couldn't be counted"),
    });
    expect(f.finishPlan).not.toHaveBeenCalled();
  });

  it("a synced tip's budget is read on what git reads of the branch, a landing's own", () => {
    const run = vi.fn(() => 0);
    first({ ref: "landing/prd/x" }, { budget: { synced: () => true, merge: () => "", run } });
    expect(run.mock.calls).toEqual([["main", "landing/prd/x"]]);
  });

  it("an unsynced tip's budget is read on its merge with the trunk, the tip where none can be built", () => {
    const run = vi.fn(() => 0);
    first({ base: "origin/main" }, { budget: { synced: () => false, merge: () => "abc", run } });
    first({ base: "origin/main" }, { budget: { synced: () => false, merge: () => "", run } });
    expect(run.mock.calls).toEqual([
      ["origin/main", "abc"],
      ["main", "prd/x"],
    ]);
  });

  it("a --force goes on with its word; the user's asks for no brake", () => {
    const f = firstFacts({ brake: vi.fn(() => ({ known: "red" })) });
    const r = firstPreconditions(landing({ force: true, byUser: true }), f);
    expect(r).toEqual({ outcome: "go", values: { verdicts: "word\n" } });
    expect(f.brake).not.toHaveBeenCalled();
  });
});

it("a plan's check that found nothing to change needs no finish", () => {
  expect(finishAnswer({ code: 0, out: `judged\n${IDLE_LINE}` }).values).toEqual({
    plan_idle: "1",
  });
  expect(finishAnswer({ code: 0, out: `${IDLE_LINE}\nmore` }).values).toEqual({ plan_idle: "" });
});

describe("after the drift is judged", () => {
  const facts = (over = {}) => ({
    dirty: () => false,
    crossGate: () => ({ code: 0, out: "" }),
    fence: () => ({ outcome: "go", values: {} }),
    noWorkflow: vi.fn(() => false),
    propose: () => ({ tier: "unit", why: "code", status: "ok" }),
    say: vi.fn(),
    ...over,
  });
  const last = (l, over) => lastPreconditions({ ...landing(l), tier: "", why: "", ...l }, facts(over));
  const refusal = { outcome: "refuse", cause: "fence", why: "held", exit: 1 };

  it.each([
    ["uncommitted work", {}, { dirty: () => true }, "precondition", "uncommitted changes in /w/x"],
    [
      "a worktree git cannot read",
      {},
      { dirty: () => null },
      "precondition",
      "/w/x has uncommitted changes couldn't be read",
    ],
    ["a side not ready", {}, { crossGate: () => ({ code: 1, out: "sync it" }) }, "ci", "sync it"],
    [
      "a side not ready, on a skeptic's --force",
      { force: true },
      { crossGate: () => ({ code: 2, out: "" }) },
      "ci",
      "failed (exit 2)",
    ],
    ["a topic held elsewhere", {}, { fence: () => refusal }, "fence", "held"],
    ["an unknown tier", { tier: "huge" }, { propose: () => null }, "tier", "unknown tier huge"],
    [
      "tier none under a real proposal",
      { tier: "none" },
      { propose: () => ({ tier: "unit", why: "code", status: "refused" }) },
      "tier",
      "this diff proposes unit (code)",
    ],
    [
      "a lower tier with no reason",
      { tier: "static" },
      { propose: () => ({ tier: "unit", why: "code", status: "below" }) },
      "tier",
      "--tier static is below the proposal, unit (code)",
    ],
  ])("refuses %s", (_, l, over, cause, why) => {
    expect(last(l, over)).toMatchObject({ outcome: "refuse", cause, why: expect.stringContaining(why) });
  });

  it("hands on the tier: the diff's, or the one declared with its reason", () => {
    expect(last({}).values).toEqual({
      tier: "unit",
      tier_why: "",
      tierline: "tier unit (proposed unit: code)",
    });
    const below = { propose: () => ({ tier: "unit", why: "code", status: "below" }) };
    expect(last({ tier: "static", why: "typo" }, below).values).toMatchObject({
      tier: "static",
      tier_why: "typo",
      tierline: expect.stringMatching(/below the proposal because: typo$/),
    });
    const none = { propose: () => ({ tier: "none", why: "docs", status: "ok" }) };
    expect(last({}, none).values.checkline).toContain("docs and tooling only");
  });

  it("no CI workflow, no tier; a plan and a --force ask for neither", () => {
    expect(last({ tier: "unit" }, { noWorkflow: () => true }).values).toMatchObject({ tier: "" });
    for (const l of [{ kind: "plan" }, { force: true }]) {
      const f = facts();
      expect(lastPreconditions({ ...landing(l), tier: "", why: "" }, f)).toEqual({
        outcome: "go",
        values: {},
      });
      expect(f.noWorkflow).not.toHaveBeenCalled();
    }
  });

  it("the user's --force skips the cross-repo gate and names it", () => {
    const r = last({ force: true, byUser: true }, { crossGate: () => ({ code: 1, out: "sync it" }) });
    expect(r.values.cross_skipped).toContain("--force --by-user): sync it");
  });
});

it("the landing check refuses, or is skipped on the user's --force, said once", () => {
  const say = vi.fn();
  const how = { force: false, byUser: false, skipped: "", say };
  const held = { code: 1, out: "held" };
  expect(fenceAnswer({ code: 0, out: "" }, how)).toEqual({ outcome: "go", values: {} });
  expect(fenceAnswer(held, how)).toMatchObject({ cause: "fence", why: "held" });
  expect(fenceAnswer(held, { ...how, force: true }).outcome).toBe("refuse");
  const skip = fenceAnswer(held, { ...how, force: true, byUser: true }).values.fence_skipped;
  expect(skip).toContain("held");
  expect(fenceAnswer(held, { ...how, force: true, byUser: true, skipped: skip }).values).toEqual({
    fence_skipped: skip,
  });
  expect(say).toHaveBeenCalledTimes(1);
});

describe("whose word a landing past a gate stands on", () => {
  const word = (over = {}) =>
    authorize({
      ...{ action: "force", tip: "abc", byUser: false, skeptics: ["s1"], because: "", risa: "tool" },
      ask: () => ({ code: 0, out: "s1 go: fine", crash: "" }),
      say: () => {},
      ...over,
    });
  it("a go, or the user's word, is noted for the report", () => {
    expect(word().values).toEqual({ verdicts: "- `--force`: skeptic s1 go: fine\n", skeptic_tip: "abc" });
    const ask = vi.fn();
    expect(word({ byUser: true, ask }).values.verdicts).toContain("the user's word");
    expect(ask).not.toHaveBeenCalled();
  });
  it.each([
    ["no word", { skeptics: [], because: "Codex is fine" }, "--by-user); Codex is fine"],
    ["a no-go", { ask: () => ({ code: 1, out: "s1 no: bad", crash: "" }) }, "--force refused: s1 no: bad"],
    [
      "a crash",
      { ask: () => ({ code: 2, out: "", crash: "Error: x" }) },
      "exit 2: no output; stderr: Error: x)",
    ],
  ])("refuses on %s, cause skeptic", (_, over, why) => {
    expect(word(over)).toMatchObject({
      outcome: "refuse",
      cause: "skeptic",
      why: expect.stringContaining(why),
    });
  });
});
