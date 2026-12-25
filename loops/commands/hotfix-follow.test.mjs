// A small follow-up's model (hotfix-item.ts followModel, RISA-5242): the one its topic's row puts
// its builder on, read from a stand-in registry; never a fixed one. Every topic is made up.
import { describe, expect, it } from "vitest";
import { describe as role } from "../roles/door.ts";
import { followModel } from "./hotfix-item.ts";
import { Exit } from "./hotfix-options.ts";

const rows = [
  { topic: "garden", flags: ["standing", "builder", "builder-fable"] },
  { topic: "orchard", flags: ["builder"] },
];
/** A backlog whose `prd list --json` prints ROWS; its calls are kept. */
const registry = (out = JSON.stringify(rows), status = 0) => {
  /** @type {string[][]} */ const calls = [];
  const backlog = (/** @type {string[]} */ words) => (calls.push(words), { status, out });
  return { backlog, calls };
};

describe("followModel", () => {
  it("is the model the topic's row puts its builder on", () => {
    const { backlog, calls } = registry();
    const named = role("prd", { when: "open", flags: rows[0].flags }).model.claude;
    expect(followModel("garden", backlog)).toBe(named);
    expect(named).not.toBe(role("prd", { when: "open" }).model.claude);
    expect(calls).toEqual([["prd", "list", "--json"]]);
  });

  it("is none for a row that names no model, an unknown topic, or no topic: the hotfix keeps its own", () => {
    const { backlog, calls } = registry();
    expect(followModel("orchard", backlog)).toBe("");
    expect(followModel("meadow", backlog)).toBe("");
    expect(followModel("", backlog)).toBe("");
    // No topic: the registry isn't read.
    expect(calls).toHaveLength(2);
  });

  it("refuses when the registry can't be read, never the hotfix's own model unsaid", () => {
    expect(() => followModel("garden", registry("", 1).backlog)).toThrow(Exit);
    expect(() => followModel("garden", registry("not json").backlog)).toThrow(Exit);
  });
});
