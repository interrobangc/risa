// RISA-1308: the dispatcher's landed guard (withItemsLanded) reads finish's rule
// for the items truly left (landing/landed.mjs workItemsLeft): with no slice left, an
// in-progress item is rm's close-out sweep's, not work left (RISA-1293).
import { describe, expect, it } from "vitest";
import { withItemsLanded } from "../dispatch.mjs";
import { finishDecision } from "../landing/finish.ts";
import { inProgressOf, itemsLeft, workItemsLeft } from "../landing/landed.mjs";

const LANDED = { t: { sha: "aaa" } };
const inProgress = { id: "RC-14", status: "in-progress" };
const triaged = { id: "RC-15", status: "triaged" };
const landedItem = { id: "RC-13", status: "landed" };

describe("withItemsLanded", () => {
  it("counts a topic whose only items left are in-progress as landed", () => {
    expect(withItemsLanded("/r", LANDED, () => [landedItem, inProgress])).toEqual(LANDED);
  });

  it("drops a topic with a triaged item left", () => {
    expect(withItemsLanded("/r", LANDED, () => [inProgress, triaged])).toEqual({});
  });

  it("keeps a topic landed when every item is finished", () => {
    expect(withItemsLanded("/r", LANDED, () => [landedItem])).toEqual(LANDED);
  });

  it("keeps a topic landed when its items can't be read", () => {
    expect(withItemsLanded("/r", LANDED, () => null)).toEqual(LANDED);
  });
});

describe("workItemsLeft", () => {
  const items = [landedItem, inProgress];
  const left = itemsLeft(items);

  it("drops in-progress items once no slice is left", () => {
    expect(workItemsLeft(left, inProgressOf(items), [])).toEqual([]);
  });

  it("keeps an in-progress item while a slice is left", () => {
    expect(workItemsLeft(left, inProgressOf(items), ["5"])).toEqual(["RC-14"]);
  });

  it("keeps an in-progress item when the plan has no table to read", () => {
    expect(workItemsLeft(left, inProgressOf(items), null)).toEqual(["RC-14"]);
  });

  it("keeps a triaged item with no slice left", () => {
    const all = [...items, triaged];
    expect(workItemsLeft(itemsLeft(all), inProgressOf(all), [])).toEqual(["RC-15"]);
  });
});

describe("finish's decision, unchanged", () => {
  const NOW = Date.parse("2026-03-01T12:00:00Z");
  const ago = (/** @type {number} */ min) => new Date(NOW - min * 60_000).toISOString();
  const idle = { running: {}, firstAt: ago(60), lastEnd: ago(30), stoppedAt: ago(20) };
  const facts = (/** @type {object} */ over) => ({
    topic: "t",
    landed: true,
    sha: "aaa",
    tail: "merged",
    tailCommits: 0,
    branch: "prd/t",
    tip: "tip1",
    worktree: { name: "t", dir: "/r/.loops/t", dirty: false },
    slot: "/r/.loops/.slots/2",
    sliceWorktrees: [],
    row: { topic: "t", flags: [] },
    sessions: [{ name: "prd-t", pid: 11, heartbeats: [idle] }],
    unrecorded: [],
    journal: null,
    now: NOW,
    idleMin: 10,
    reported: [],
    ...over,
  });

  it("hands a topic whose only items left are in-progress to rm once no slice is left", () => {
    const d = finishDecision(facts({ slicesLeft: [], itemsLeft: ["RC-14"], itemsInProgress: ["RC-14"] }));
    expect(d).toMatchObject({ kind: "act", rm: true });
  });

  it("leaves the topic running with a slice left", () => {
    const d = finishDecision(facts({ slicesLeft: ["5"], itemsLeft: ["RC-14"], itemsInProgress: ["RC-14"] }));
    expect(d.kind).toBe("running");
    expect(d.why).toMatch(/slices 5 are still to run; RC-14 aren't landed yet/);
  });

  it("leaves the topic running with a triaged item", () => {
    const d = finishDecision(
      facts({ slicesLeft: [], itemsLeft: ["RC-14", "RC-15"], itemsInProgress: ["RC-14"] }),
    );
    expect(d.kind).toBe("running");
    expect(d.why).toMatch(/: RC-15 aren't landed yet$/);
  });
});
