// What becomes of a blocked item, given the states of what is waited for (unblock.ts). The states
// themselves, and the command on real asks and messages, are loops/dispatch/unblock-states.test.mjs's.
import { describe, expect, it } from "vitest";
import { unblockPlan } from "./unblock.ts";

const own = [
  { id: "B-1", status: "landed" },
  { id: "B-2", status: "live" },
  { id: "B-3", status: "dropped" },
  { id: "B-4", status: "triaged" },
  { id: "B-5", status: "staging" },
];
/** The outcome of one item of topic alpha waiting on WAITS. */
const on = (/** @type {string} */ waits, /** @type {Record<string, any>} */ states = {}) =>
  unblockPlan([{ id: "B-9", status: "blocked", waits, prd: "alpha" }], own, states).items[0];

describe("an item waiting on this project's own", () => {
  it("landed, staging and live are met, dropped is dropped: back to triaged, with a note", () => {
    for (const id of ["B-1", "B-2", "B-5"])
      expect(on(id)).toMatchObject({ state: "met", flip: true, to: "triaged" });
    expect(on("B-3")).toMatchObject({ state: "dropped", flip: true, to: "triaged" });
    for (const id of ["B-1", "B-2", "B-3", "B-5"]) expect(on(id).note).toContain(id);
  });

  it("an open one stays, and so does an id nobody knows", () => {
    expect(on("B-4")).toMatchObject({ state: "open", seen: "triaged", flip: false, to: null, note: null });
    expect(on("B-99")).toMatchObject({ state: "unknown", seen: null, flip: false });
  });

  it("is judged by the item, whatever state is handed in for its id", () => {
    expect(on("B-4", { "B-4": { state: "met", seen: "landed", how: "landed" } }).flip).toBe(false);
  });
});

describe("an item waiting on what the backlog doesn't have", () => {
  it.each([
    ["met", "triaged"],
    ["dropped", "triaged"],
    ["parked", "inbox"],
    ["open", null],
    ["unknown", null],
  ])("%s sends it to %s", (state, to) => {
    const r = on("a7", { a7: { state, seen: "seen", how: "came to an end" } });
    expect([r.to, r.flip]).toEqual([to, to !== null]);
    if (to) expect(r.note).toContain("a7 came to an end");
  });

  it("with no state handed in stays", () => {
    expect(on("m7")).toMatchObject({ state: "unknown", flip: false });
  });

  it("says the topic it left when it goes back to the inbox (RISA-4570)", () => {
    expect(on("a7", { a7: { state: "parked", seen: "parked", how: "was put off" } }).note).toContain("alpha");
  });
});

it("looks at blocked items alone, and flips the ones whose wait is over", () => {
  const plan = unblockPlan(
    [
      { id: "B-6", status: "blocked", waits: "B-1" },
      { id: "B-7", status: "blocked", waits: "B-3" },
      { id: "B-8", status: "blocked", waits: "RC-12" },
      { id: "B-4", status: "triaged" },
    ],
    own,
    { "RC-12": { state: "open", seen: "in-progress" } },
  );
  expect(plan.items.map((r) => r.id)).toEqual(["B-6", "B-7", "B-8"]);
  expect(plan.flips.map((r) => r.id)).toEqual(["B-6", "B-7"]);
});

it("takes an id in both the backlog and the archive as the backlog has it", () => {
  const waiting = [{ id: "B-9", status: "blocked", waits: "B-5" }];
  const both = (/** @type {string[]} */ ...statuses) =>
    unblockPlan(
      waiting,
      statuses.map((status) => ({ id: "B-5", status })),
      {},
    ).flips.length;
  expect([both("triaged", "live"), both("live", "triaged")]).toEqual([0, 1]);
});
