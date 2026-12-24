// What rm decides of a topic's row, on literal facts (./rm-registry.ts): no registry, plan, backlog or
// repository is read. A fact a rule reads late is a function, and a test that says it wasn't read throws from it.
import { describe, expect, it } from "vitest";
import * as rules from "./rm-registry.ts";

const never = () => {
  throw new Error("read too early");
};
const at = { branch: "prd/shelf", trunk: "dev" };
const tail = (/** @type {string} */ kind, commits = 2) => ({ kind, commits });

describe("the done check", () => {
  it("never marks a code tail done, says nothing of a branch that never landed, and reads the plan for the rest", () => {
    const code = rules.doneStart({ ...at, inTrunk: false, tail: tail("code", 3) });
    const why = "prd/shelf has 3 commit(s) past its last landing in dev that aren't Markdown only";
    expect(code).toEqual({ says: [why], workLeft: "", undone: why, readsPlan: false });
    expect(rules.doneStart({ ...at, inTrunk: false, tail: tail("unlanded", 0) })).toMatchObject({ says: [], readsPlan: false }); // prettier-ignore
    for (const kind of ["docs", "plan", "empty", "merged"])
      expect(rules.doneStart({ ...at, inTrunk: false, tail: tail(kind) }), kind).toMatchObject({ says: [], undone: "", readsPlan: true }); // prettier-ignore
    expect(rules.doneStart({ ...at, inTrunk: true, tail: null })).toMatchObject({ readsPlan: true });
    expect(() => rules.doneStart({ ...at, inTrunk: false, tail: null })).toThrow("wasn't read");
  });

  it("says each reason in one line", () => {
    expect(rules.undoneLine("shelf", "x")).toBe("Not marking shelf done: x");
    expect(rules.noTable("plans/shelf-plan.md", "prd/shelf")).toEqual({
      says: [
        "plans/shelf-plan.md has no _Status_ slice table to read, and no landing of prd/shelf brought code",
      ],
      workLeft: "",
      undone: "",
    });
  });

  it("reads a registry it can't read as work left (RISA-1976)", () => {
    expect(rules.rowsUnread("no such file")).toEqual({
      says: ["no such file"],
      workLeft: "the PRD registry couldn't be read (no such file)",
      undone: "",
    });
  });

  it("after the rows: a standing or done topic says so, slices left are work left, none left closes out", () => {
    const planName = () => "plans/shelf-plan.md";
    expect(rules.afterRows({ flags: null, left: ["2"], planName: never })).toEqual({ says: [], workLeft: "", undone: "", closeOut: false }); // prettier-ignore
    expect(rules.afterRows({ flags: { skip: "shelf is a standing topic" }, left: ["2"], planName: never })).toMatchObject({ says: ["shelf is a standing topic"], workLeft: "", closeOut: false }); // prettier-ignore
    expect(rules.afterRows({ flags: { flags: ["done"] }, left: ["2", "3"], planName })).toEqual({
      says: ["slices 2 3 are still to run (plans/shelf-plan.md)"],
      workLeft: "slices 2 3 are still to run",
      undone: "",
      closeOut: false,
    });
    expect(rules.afterRows({ flags: { flags: ["done"] }, left: [], planName: never })).toMatchObject({ says: [], closeOut: true }); // prettier-ignore
  });

  it("says what the close-out's sweep landed, or that it failed", () => {
    expect(rules.sweptLine("shelf", [])).toBe("");
    expect(rules.sweptLine("shelf", ["RISA-1", "RISA-2"])).toBe(
      "Close-out: no slice of shelf is left, so its in-progress items landed: RISA-1, RISA-2",
    );
    expect(rules.sweepFailedLine("shelf", "locked")).toBe("The close-out sweep of shelf failed: locked");
  });

  it("by its items: all landed is done, only parked ones left parks it, anything else is work left", () => {
    const base = { sweptOk: true, workOpen: () => 0, parkedPhrase: () => "RISA-3 blocked; RISA-4 triaged" };
    expect(rules.itemsVerdict({ ...base, open: [], workOpen: never, parkedPhrase: never })).toMatchObject({ done: true, parked: false, says: [], workLeft: "" }); // prettier-ignore
    expect(rules.itemsVerdict({ ...base, open: ["RISA-3", "RISA-4"] })).toMatchObject({
      done: false,
      parked: true,
      says: ["RISA-3 blocked; RISA-4 triaged"],
      workLeft: "",
    });
    expect(rules.itemsVerdict({ ...base, open: ["RISA-3"], parkedPhrase: () => "" }).says).toEqual([
      "RISA-3 blocked",
    ]);
    expect(rules.itemsVerdict({ ...base, open: ["RISA-3"], workOpen: () => 1 })).toMatchObject({
      done: false,
      parked: false,
      says: ["RISA-3 aren't landed yet"],
      workLeft: "RISA-3 aren't landed yet",
    });
  });

  it("never parks after a failed sweep, and never closes on items it couldn't read (RISA-1976)", () => {
    const failed = { sweptOk: false, workOpen: never, parkedPhrase: never };
    expect(rules.itemsVerdict({ ...failed, open: ["RISA-3"] })).toMatchObject({ parked: false, workLeft: "RISA-3 aren't landed yet" }); // prettier-ignore
    expect(rules.itemsVerdict({ ...failed, open: null })).toMatchObject({
      done: false,
      says: ["its items (unreadable) aren't landed yet"],
      workLeft: "its items couldn't be read",
    });
  });
});

describe("--replan's tail", () => {
  const base = { ...at, replan: true, done: false, inTrunk: false, tail: tail("docs"), mainOn: () => "dev", mergesClean: () => true }; // prettier-ignore
  it("lands a Markdown tail of a topic not marked done", () => {
    expect(rules.replanTail(base)).toEqual({ kind: "docs", commits: 2 });
    expect(rules.replanTail({ ...base, tail: tail("plan", 1) })).toEqual({ kind: "plan", commits: 1 });
  });
  it("has none to land when not asked, done, in the trunk or merged, and reads nothing for it", () => {
    for (const over of [
      { replan: false },
      { done: true },
      { inTrunk: true, tail: null },
      { tail: tail("merged") },
    ])
      expect(rules.replanTail({ ...base, mainOn: never, mergesClean: never, ...over })).toBeNull();
  });
  it("refuses a code tail, a branch never landed, a main checkout off the trunk and a tail that won't merge, in that order", () => {
    const refusal = (/** @type {object} */ over) =>
      /** @type {any} */ (rules.replanTail({ ...base, ...over })).refuse;
    expect(refusal({ tail: tail("code"), mainOn: never, mergesClean: never })).toBe(
      "rm --replan: prd/shelf has 2 commit(s) past its last landing in dev that aren't Markdown only: land them first; nothing was removed",
    );
    expect(refusal({ tail: tail("unlanded", 0), mainOn: never, mergesClean: never })).toBe(
      "rm --replan: prd/shelf hasn't landed in dev; nothing was removed",
    );
    expect(refusal({ mainOn: () => "wip", mergesClean: never })).toBe(
      "rm --replan: the main checkout isn't on dev to land prd/shelf's 2 commit(s) past its last landing; nothing was removed",
    );
    expect(refusal({ mainOn: () => null, mergesClean: never })).toContain("the main checkout isn't on dev");
    expect(refusal({ mergesClean: () => false })).toBe(
      "rm --replan: prd/shelf's 2 commit(s) past its last landing don't merge cleanly into dev; nothing was removed",
    );
  });
});

describe("a held topic with nothing of its own (RISA-2227)", () => {
  const alone = { held: true, ahead: () => "0", changes: () => "", live: () => false };
  it("is one with no commit past the trunk, no edit and no live session", () => {
    expect(rules.heldAlone(alone)).toBe(true);
    expect(rules.heldAlone({ ...alone, ahead: () => "1", changes: never, live: never })).toBe(false);
    expect(rules.heldAlone({ ...alone, changes: () => " M a", live: never })).toBe(false);
    expect(rules.heldAlone({ ...alone, live: () => true })).toBe(false);
    expect(rules.heldAlone({ held: false, ahead: never, changes: never, live: never })).toBe(false);
  });
  it("is none when git gave no answer", () => {
    expect(rules.heldAlone({ ...alone, ahead: () => null, changes: never, live: never })).toBe(false);
    expect(rules.heldAlone({ ...alone, changes: () => null, live: never })).toBe(false);
  });
});

describe("the step's end", () => {
  /** @type {import("./rm-registry.ts").EndFacts} */
  const base = { topic: "shelf", name: "shelf", dir: "/r/.loops/shelf", main: "/r", done: false, workLeft: "", undone: "", gone: false, force: false, replan: false, own: false, heldAlone: () => false, prdCmd: "risa", backlogCmd: "risa backlog" }; // prettier-ignore
  const refusal = (/** @type {Partial<typeof base>} */ over) =>
    /** @type {any} */ (rules.registryEnd({ ...base, ...over })).refuse;
  const left = { workLeft: "slices 2 are still to run" };

  it("lets a done topic, and one with nothing left, through", () => {
    expect(rules.registryEnd({ ...base, done: true, heldAlone: never })).toEqual({ heldFree: false });
    expect(rules.registryEnd({ ...base, heldAlone: never })).toEqual({ heldFree: false });
  });
  it("with no worktree, refuses anything short of done, before all else", () => {
    expect(refusal({ gone: true, ...left, force: true, heldAlone: never })).toBe(
      "rm: shelf has no worktree at /r/.loops/shelf and isn't done (above), so nothing was changed: from the main checkout, run `cd /r && risa start shelf` to put it back, finish and land what's left there, then `risa rm shelf`",
    );
    expect(rules.registryEnd({ ...base, gone: true, done: true })).toEqual({ heldFree: false });
  });
  it("refuses work left (RISA-1248), but under --force or --replan, which never ask whether it is held", () => {
    expect(refusal(left)).toBe(
      "rm: shelf isn't done (slices 2 are still to run), so nothing was removed: finish it, or remove it anyway with `risa rm shelf --force`",
    );
    expect(rules.registryEnd({ ...base, ...left, force: true, heldAlone: never })).toEqual({
      heldFree: false,
    });
    expect(rules.registryEnd({ ...base, ...left, replan: true, heldAlone: never })).toEqual({
      heldFree: false,
    });
  });
  it("frees a held topic with nothing of its own, its work left forgotten", () => {
    expect(rules.registryEnd({ ...base, ...left, heldAlone: () => true })).toEqual({ heldFree: true });
    expect(rules.registryEnd({ ...base, ...left, own: true, heldAlone: () => true })).toEqual({
      heldFree: true,
    });
  });
  it("from inside its own session, names no --force for work left (RISA-2655), and refuses any topic it won't mark done, --force too (RISA-2505)", () => {
    expect(refusal({ ...left, own: true })).toBe(
      "rm: shelf isn't done (slices 2 are still to run), and this is its own session inside shelf, so nothing was removed: finish or move what is left (its follow-ups to another topic, or `risa backlog move`), then `risa rm shelf`",
    );
    const ending =
      "removing it would end the session with shelf's row not done, for the dispatcher to start again; nothing was removed: finish or move what is left, then `risa rm shelf`";
    expect(refusal({ ...left, own: true, force: true })).toBe(
      `rm: shelf isn't done (slices 2 are still to run), and this is its own session inside shelf: ${ending}`,
    );
    expect(refusal({ undone: "a code tail", own: true })).toBe(
      `rm: shelf isn't done (a code tail), and this is its own session inside shelf: ${ending}`,
    );
    expect(rules.registryEnd({ ...base, undone: "a code tail", own: true, replan: true })).toEqual({
      heldFree: false,
    });
    expect(rules.registryEnd({ ...base, undone: "a code tail" })).toEqual({ heldFree: false });
  });
});

describe("the facts the script goes on with", () => {
  const base = { topic: "shelf", done: false, flags: [], parked: false, replanTail: null, inTrunk: true, tail: null, heldFree: false }; // prettier-ignore
  it("are none for a topic left as it is", () => {
    expect(rules.registryFacts(base)).toEqual({});
  });
  it("mark a done topic, with its tail when it has one past the trunk", () => {
    expect(rules.registryFacts({ ...base, done: true, flags: ["builder", "done"] })).toEqual({ flags: "builder,done", done: "shelf" }); // prettier-ignore
    const tailed = { ...base, done: true, flags: ["done"], inTrunk: false };
    expect(rules.registryFacts({ ...tailed, tail: tail("docs", 3) })).toEqual({ flags: "done", done: "shelf", tail: "docs", tail_n: "3" }); // prettier-ignore
    expect(rules.registryFacts({ ...tailed, tail: tail("merged", 0) })).toEqual({
      flags: "done",
      done: "shelf",
    });
  });
  it("name a parked topic, a replan's tail and a held topic freed", () => {
    expect(rules.registryFacts({ ...base, parked: true })).toEqual({ parked: "shelf" });
    expect(rules.registryFacts({ ...base, replanTail: { kind: "plan", commits: 1 } })).toEqual({ replan_tail: "plan", tail_n: "1" }); // prettier-ignore
    expect(rules.registryFacts({ ...base, heldFree: true })).toEqual({ held_free: "shelf" });
  });
});
