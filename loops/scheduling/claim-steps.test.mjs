// Another machine's claims on the facts of the pick (claim-steps.ts applyClaims, RISA-1194), from values; the
// home's start and the lane step are in loops/fleet/fleet-home.test.mjs and reclaim.test.mjs. All
// projects, machines and topics are fictional.
import { describe, expect, it } from "vitest";
import { claimTopic, land, parseClaims } from "./claim-rules.ts";
import { applyClaims } from "./claim-steps.ts";

const AT = "2026-11-29T12:00:00.000Z";
const none = parseClaims(null);
const one = { project: "bakery", topic: "oven-timer" };

/** A deep copy, to show an edit never changed its input. */
const frozen = (/** @type {any} */ v) => JSON.parse(JSON.stringify(v));

describe("applyClaims", () => {
  const facts = {
    rows: [
      { topic: "oven-timer", state: "planned", flags: [] },
      { topic: "bread-log", state: "planned", flags: [] },
      { topic: "fixes", state: "planned", flags: ["standing"], waiting: 2 },
      { topic: "own-lane", state: "planned", flags: [] },
    ],
  };
  let c = claimTopic(none, { ...one, machine: "mac-b", at: AT }).claims;
  c = claimTopic(c, { project: "bakery", topic: "bread-log", machine: "mac-b", at: AT }).claims;
  c = land(c, { project: "bakery", topic: "bread-log", machine: "mac-b", at: AT }).claims;
  c = claimTopic(c, { project: "bakery", topic: "fixes", machine: "mac-b", at: AT }).claims;
  c = land(c, { project: "bakery", topic: "fixes", machine: "mac-b", at: AT }).claims;
  c = claimTopic(c, { project: "bakery", topic: "own-lane", machine: "mac-a", at: AT }).claims;
  c = claimTopic(c, { project: "orchard", topic: "oven-timer", machine: "mac-b", at: AT }).claims;
  c = claimTopic(c, { project: "bakery", topic: "new-elsewhere", machine: "mac-c", at: AT }).claims;

  it("another machine's claim reads as running, a landed one as done on a non-standing row; a standing row and this machine's own are left alone", () => {
    const before = frozen(facts);
    const r = applyClaims(facts, c, { project: "bakery", machine: "mac-a" });
    expect(r.facts.rows.map((x) => [x.topic, x.state])).toEqual([
      ["oven-timer", "running"],
      ["bread-log", "done"],
      ["fixes", "planned"],
      ["own-lane", "planned"],
      ["new-elsewhere", "running"],
    ]);
    expect(r.notes).toEqual([
      "claim bakery/oven-timer by mac-b reads as running",
      "claim bakery/bread-log landed on mac-b: reads as done",
      "claim bakery/new-elsewhere by mac-c reads as running",
    ]);
    expect(facts).toEqual(before);
  });

  it("returns FACTS as given with no claim from elsewhere", () => {
    expect(applyClaims(facts, null, { project: "bakery", machine: "mac-a" })).toEqual({ facts, notes: [] });
    const own = applyClaims(facts, c, { project: "bakery", machine: "mac-b" });
    expect(own.facts.rows.find((x) => x.topic === "own-lane")?.state).toBe("running");
  });

  it("a standing topic whose claim landed claims again", () => {
    const r = claimTopic(c, {
      project: "bakery",
      topic: "fixes",
      machine: "mac-a",
      at: "2026-11-29T15:00:00.000Z",
    });
    expect(r.claims).not.toBe(c);
    expect(r.holder).toMatchObject({ machine: "mac-a", state: "running" });
  });
});
