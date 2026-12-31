// Whether a topic whose session ends itself is at rest (rest-rules.ts, RISA-5225, RISA-5570): the card's two cases
// and what overrides them. Pure.
import { describe, expect, it } from "vitest";
import { awaited } from "./pick-holds.ts";
import { restOf } from "./rest-rules.ts";

const NOTHING = {
  unread: [],
  words: [],
  go: false,
  slices: [],
  handed: [],
  merged: [],
  questions: [],
  waits: [],
  after: [],
  edits: false,
  unsaved: false,
  unlanded: false,
};
const IN_HAND = { edits: true, unsaved: true, unlanded: true };
const NAMED = { questions: ["a3"], waits: [{ id: "w1", named: true }], after: ["orchard"] };
const rest = (/** @type {Partial<Parameters<typeof restOf>[0]>} */ facts) => restOf({ ...NOTHING, ...facts });

describe("restOf", () => {
  it("rests on each named reason alone, whatever is in hand, and names it", () => {
    expect(rest({ ...IN_HAND, questions: NAMED.questions })).toEqual({ questions: ["a3"] });
    expect(rest({ ...IN_HAND, waits: NAMED.waits })).toEqual({ waits: ["w1"] });
    expect(rest({ ...IN_HAND, after: NAMED.after })).toEqual({ after: ["orchard"] });
    expect(rest({ ...NAMED, questions: ["a3", "a4"] })).toEqual({
      questions: ["a3", "a4"],
      waits: ["w1"],
      after: ["orchard"],
    });
  });

  it("names the slices finished there, one handed off no rest by itself", () => {
    const facts = { handed: ["garden-2"], merged: ["garden-1"] };
    expect(rest({ ...facts, waits: NAMED.waits })).toEqual({
      waits: ["w1"],
      slices: ["garden-2", "garden-1"],
    });
    expect(rest({ merged: ["garden-1"] })).toEqual({ slices: ["garden-1"] });
    expect(rest(facts)).toHaveProperty("why");
  });

  it("rests with nothing in hand, naming nothing", () => {
    expect(rest({})).toEqual({});
  });

  it.each([
    ["an undone message", { words: ["m4"] }],
    ["a go since it started", { go: true }],
    ["a slice in flight", { slices: ["garden-1"] }],
    ["a fact unread", { unread: ["its mailbox"] }],
  ])("never rests with %s, even beside every named reason", (_, facts) => {
    expect(rest(facts)).toHaveProperty("why");
    expect(rest({ ...NAMED, ...facts })).toHaveProperty("why");
  });

  it.each([["edits"], ["unsaved"], ["unlanded"]])("doesn't rest with %s alone in hand", (what) => {
    expect(rest({ [what]: true })).toHaveProperty("why");
  });

  it("takes a bare wait, or one past its time, for no reason, and leaves it off the mark", () => {
    const bare = [{ id: "w2" }, { id: "w3", named: true, over: true }];
    expect(rest({ waits: bare, edits: true })).toHaveProperty("why");
    expect(rest({ waits: bare })).toEqual({});
    expect(rest({ waits: [...bare, ...NAMED.waits] })).toEqual({ waits: ["w1"] });
  });
});

describe("awaited: the topics a row waits on that can still land", () => {
  const garden = { after: ["orchard"] };
  const orchard = { topic: "orchard", state: "planned", flags: [] };

  it("counts one planned, running or not started", () => {
    for (const state of ["planned", "running", "to-write"])
      expect(awaited(garden, [{ ...orchard, state }], {})).toEqual(["orchard"]);
    expect(awaited({}, [orchard], {})).toEqual([]);
  });

  it("leaves out one with no row, standing, held, done or landed", () => {
    expect(awaited(garden, [], {})).toEqual([]);
    for (const flag of ["standing", "hold", "done"])
      expect(awaited(garden, [{ ...orchard, flags: [flag] }], {})).toEqual([]);
    for (const state of ["done", "hold"]) expect(awaited(garden, [{ ...orchard, state }], {})).toEqual([]);
    expect(awaited(garden, [orchard], { orchard: { sha: "abc1234" } })).toEqual([]);
  });
});
