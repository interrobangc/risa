// Whether a tip can land on the trunk as it is, on plain values: no repo, no hub, no GitHub.
import { describe, expect, it } from "vitest";

import { NO_BRAKE } from "./dev-brake.ts";
import {
  FRESH,
  brakeRefusal,
  broughtSays,
  driftRefusal,
  judgeDrift,
  judgeEntry,
  landAgain,
  movedUnderGate,
  stateOf,
  takenWhy,
} from "./tip-judge.ts";

const tip = (over = {}) => ({
  ...{ branch: "prd/parrot-1", what: "parrot-1", topic: "parrot-1", kind: "prd", path: "pr" },
  ...{ trunk: "dev", base: "dev", main: "/m", worktree: "/w", risa: "risa", row: "topic" },
  ...{ force: false, byUser: false, fixes: "", onlySynced: false },
  ...over,
});
const live = { ...NO_BRAKE, why: "a dev-brake notice is live: B-1" };
const goes = { goes: true, dev: "d1", base: "b0", lint: false, markdown: [] };
/** Facts of a tip whose trunk brought unrelated code; ASKED names each costly read made. */
function facts(over = {}) {
  const asked = [];
  const noted = (name, value) => () => (asked.push(name), value);
  return {
    asked,
    state: structuredClone(FRESH),
    hasWorktree: () => true,
    ...{ docsOnly: () => false, noneOwed: () => false },
    tail: () => "code",
    keepPlace: noted("keep", ""),
    refs: () => "d1 t1",
    trunkTip: () => "d1",
    drifted: () => true,
    listsMoved: () => [],
    brought: () => goes,
    merge: () => ({ conflicts: false, taken: [] }),
    brake: (sha, only) => (asked.push(`brake ${only}`), NO_BRAKE),
    atTip: () => true,
    isClean: () => true,
    ...over,
  };
}
const refused = (cause, why) => ({ outcome: "refuse", cause, exit: 1, why: expect.stringContaining(why) });
const synced = (reason) => ({ outcome: "sync", reason: expect.stringContaining(reason) });

describe("judgeDrift", () => {
  it("passes a trunk that brought nothing, and doesn't judge the same two commits again", () => {
    let reads = 0;
    const f = facts({ drifted: () => (reads++, false) });
    expect(judgeDrift(tip(), f)).toEqual({ outcome: "go", values: {} });
    judgeDrift(tip(), f);
    expect(reads).toBe(1);
    expect(judgeDrift(tip(), f, "d2 t1").outcome).toBe("go");
    expect(reads).toBe(2);
  });

  it("syncs for a CI list the branch took and the trunk changed again", () => {
    const f = facts({ drifted: () => false, listsMoved: () => ["q.txt"] });
    expect(judgeDrift(tip(), f)).toEqual(synced("dev changed CI lists prd/parrot-1 took from it (q.txt)"));
    expect(f.state.clean).toBe("");
  });

  it.each([
    ["code: a typecheck is due", {}, "typecheck"],
    ["Markdown only: none is", { docsOnly: () => true, hasWorktree: () => false }, "docs"],
  ])("goes on unsynced over %s", (_, over, unsynced) => {
    const f = facts(over);
    expect(judgeDrift(tip(), f).outcome).toBe("go");
    expect(f.state.unsynced).toBe(unsynced);
  });

  it.each([
    ["RISA_UNSYNCED=off", { onlySynced: true }, {}, "drift", "RISA_UNSYNCED=off"],
    ["a skeptic's --force", { force: true }, {}, "drift", "a skeptic's go doesn't cover an unsynced tip"],
    [
      "a conflict",
      {},
      { merge: () => ({ conflicts: true, taken: [] }) },
      "drift",
      "the merge with dev conflicts",
    ],
    ["a live brake", {}, { brake: () => live }, "brake", live.why],
    ["a live brake, Markdown only", {}, { brake: () => live, docsOnly: () => true }, "brake", live.why],
    [
      "a conflict, the brake's fix on the trunk",
      {},
      { merge: () => ({ conflicts: true, taken: [] }), brake: () => ({ ...live, fixed: true }) },
      "drift",
      "the merge with dev conflicts",
    ],
    ["no worktree", {}, { hasWorktree: () => false }, "drift", "no worktree to typecheck the merge in"],
    ["a worktree off the tip", {}, { atTip: () => false }, "drift", "/w isn't at prd/parrot-1's tip"],
    ["a dirty worktree", {}, { isClean: () => false }, "drift", "uncommitted changes in /w"],
  ])("refuses %s", (_, l, f, cause, why) => {
    expect(judgeDrift(tip(l), facts(f))).toEqual(refused(cause, why));
  });

  it.each([
    ["--fixes", { fixes: "B-1" }, {}, "a landing with --fixes lands only synced"],
    [
      "what the trunk brought",
      {},
      { brought: () => ({ goes: false, why: "dev brought a.ts" }) },
      "dev brought a.ts",
    ],
    [
      "a file a sync settles",
      {},
      { merge: () => ({ conflicts: false, taken: ["CHANGELOG.md"] }) },
      "Unreleased lines",
    ],
    [
      "a brake whose fix is on the trunk",
      {},
      { brake: () => ({ ...live, fixed: true }) },
      "its fix is on dev",
    ],
  ])("syncs for %s", (_, l, f, why) => {
    expect(judgeDrift(tip(l), facts(f))).toEqual(synced(why));
  });

  it("a conflict reads no brake from GitHub, and a live notice names the refusal, its place in the queue kept", () => {
    const merge = () => ({ conflicts: true, taken: [] });
    const f = facts({ merge });
    judgeDrift(tip(), f);
    expect(f.asked).toEqual(["keep", "brake notices"]);
    const kept = facts({ merge, brake: () => live, keepPlace: () => "its place is kept" });
    expect(judgeDrift(tip(), kept)).toEqual(refused("brake", "; its place is kept"));
  });
});

describe("brakeRefusal", () => {
  it("reads the brake once for each tip of the trunk, and never on --force or --fixes", () => {
    const f = facts();
    brakeRefusal(tip(), f);
    brakeRefusal(tip(), f);
    expect(f.asked).toEqual(["brake all"]);
    brakeRefusal(tip(), { ...f, trunkTip: () => "d2" });
    expect(f.asked).toHaveLength(2);
    expect(brakeRefusal(tip({ force: true, byUser: true }), facts({ brake: () => live }))).toBeNull();
    expect(brakeRefusal(tip({ fixes: "B-1" }), facts({ brake: () => live }))).toBeNull();
  });
});

describe("driftRefusal", () => {
  const says = (l, f = {}) => driftRefusal(tip(l), { ...facts(), ...f }, "why").why;
  const gone = (tail) => ({ hasWorktree: () => false, tail: () => tail });
  it("names the sync in the worktree, and how to land after it", () => {
    expect(says()).toContain(
      "dev has moved since prd/parrot-1 last synced (why): run `risa sync --force` in /w",
    );
    expect(landAgain(tip(), () => false)).toContain("it pushes the synced tip itself");
    expect(landAgain(tip({ row: "standing" }), () => false)).toContain("`risa pr parrot-1`");
    expect(landAgain(tip({ row: "unread" }), () => false)).toContain("`risa pr parrot-1`");
    expect(landAgain(tip({ path: "local" }), () => false)).toBe("then land again");
  });
  it("with the worktree gone, names rm for a Markdown tail and else what puts it back", () => {
    expect(says({}, gone("docs"))).toContain("run `cd /m && risa rm parrot-1`");
    expect(says({}, gone("code"))).toContain("run `cd /m && risa start parrot-1` to put it back");
    expect(says({ kind: "hotfix" }, gone("docs"))).toContain("`cd /m && risa hotfix parrot-1`");
  });
});

describe("movedUnderGate", () => {
  it.each([
    ["nothing new", {}, { drifted: () => false }, null],
    ["news an unsynced landing takes", {}, {}, null],
    ["a CI list", {}, { drifted: () => false, listsMoved: () => ["q.txt"] }, { conflicts: false }],
    ["any move under --fixes", { fixes: "B-1" }, {}, { reason: "dev moved while CI ran", conflicts: false }],
    [
      "risky news",
      {},
      { brought: () => ({ goes: false, why: "x" }) },
      { reason: "x, while CI ran", conflicts: false },
    ],
    ["a conflict", {}, { merge: () => ({ conflicts: true, taken: [] }) }, { conflicts: true }],
  ])("%s", (_, l, f, stops) => {
    const got = movedUnderGate(tip(l), facts(f));
    if (stops) expect(got).toMatchObject(stops);
    else expect(got).toBeNull();
  });
});

describe("judgeEntry", () => {
  const entry = (over = {}) => ({
    ...facts(),
    ahead: () => ["dev", "origin/dev"],
    mergeOf: () => ({ conflicts: false, taken: [] }),
    conflicted: () => ["a.ts", "b.ts"],
    round: () => "2",
    carries: () => "",
    ...over,
  });
  const conflicts = (ref) => ({ conflicts: ref === "origin/dev", taken: [] });
  it("goes on over clean merges its review carries to", () => {
    expect(judgeEntry(tip(), entry()).outcome).toBe("go");
  });
  it("refuses a conflict with either trunk, naming its files and a topic wave's next round", () => {
    const says = (l) => judgeEntry(tip(l), entry({ mergeOf: conflicts })).why;
    expect(says()).toContain("the merge with origin/dev conflicts in a.ts, b.ts; ");
    expect(says()).toContain("round 2");
    for (const l of [{ row: "standing" }, { row: "unread" }, { byUser: true }])
      expect(says(l)).not.toContain("round");
  });
  it("a live brake refuses before the conflict", () => {
    expect(judgeEntry(tip(), entry({ mergeOf: conflicts, brake: () => live }))).toEqual(
      refused("brake", live.why),
    );
  });
  it("refuses a review that won't carry to the synced tip, for a topic wave alone", () => {
    const f = entry({ carries: (ref) => (ref === "dev" ? "code review: none" : "") });
    expect(judgeEntry(tip(), f)).toEqual(refused("code-review", "code review: none once synced"));
    expect(judgeEntry(tip({ row: "standing" }), f).outcome).toBe("go");
  });
});

describe("broughtSays", () => {
  const answered = {
    answered: true,
    drift: true,
    refusal: null,
    dev: "d",
    base: "b",
    lint: true,
    sharedMarkdown: ["a.md"],
  };
  it("goes only on an answered drift with no refusal", () => {
    expect(broughtSays(answered)).toEqual({
      goes: true,
      dev: "d",
      base: "b",
      lint: true,
      markdown: ["a.md"],
    });
    expect(broughtSays(null).goes).toBe(false);
    expect(broughtSays({ ...answered, drift: false }).goes).toBe(false);
    expect(broughtSays({ ...answered, refusal: "risky" })).toEqual({ goes: false, why: "risky" });
    expect(broughtSays({ answered: false, refusal: "two bases" })).toEqual({ goes: false, why: "two bases" });
  });
  it("goes over what the trunk brought where the project skips the retest, never over what git can't say (RISA-5785)", () => {
    expect(broughtSays({ ...answered, lint: false, refusal: "risky" }, true)).toMatchObject({
      ...{ goes: true, lint: false, over: "risky" },
    });
    expect(broughtSays({ answered: false, refusal: "two bases" }, true).goes).toBe(false);
    const over = () => ({ ...goes, over: "dev changed a.ts" });
    const conflict = { merge: () => ({ conflicts: true, taken: [] }) };
    expect(judgeDrift(tip(), facts({ brought: over })).outcome).toBe("go");
    expect(judgeDrift(tip(), facts({ brought: over, ...conflict })).outcome).toBe("refuse");
    const prompt = facts({ brought: over, docsOnly: () => true });
    judgeDrift(tip(), prompt);
    expect(prompt.state.unsynced).toBe("typecheck");
    expect(judgeDrift(tip({ fixes: "B-1" }), facts({ brought: over })).outcome).toBe("sync");
  });
  it("names the lists and the changelog a sync settles apart", () => {
    expect(takenWhy(tip(), ["q.txt", "CHANGELOG.md"])).toMatch(/\(q\.txt\); .*CHANGELOG\.md/);
  });
});

describe("the state between the stages", () => {
  it("comes back whole", () => {
    const state = { ...structuredClone(FRESH), syncs: 2, losses: 1, unsynced: "docs" };
    expect(stateOf(JSON.stringify(state))).toEqual(state);
  });
  it("is refused when it doesn't parse, lacks a field or has one of another kind: never a default", () => {
    const { syncs: _, ...lacking } = FRESH;
    const { unread: __, ...brake } = NO_BRAKE;
    for (const text of [
      "",
      "{",
      "null",
      "[]",
      JSON.stringify(lacking),
      JSON.stringify({ ...FRESH, brake }),
      JSON.stringify({ ...FRESH, losses: "1" }),
    ])
      expect(() => stateOf(text), text).toThrow();
  });
});
