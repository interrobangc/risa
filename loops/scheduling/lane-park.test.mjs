// A topic parked for sitting idle (lane-park.ts, RISA-5240, RISA-5242): what brings it back, and the pick
// meanwhile. Every topic is made up.
import { describe, expect, it } from "vitest";
import { lanePark } from "./lane-park.ts";
import { standingMemory } from "./pick-standing.ts";
import { pick } from "./pick.ts";

const NOW = Date.parse("2027-01-15T03:00:00Z");
const row = (/** @type {string} */ topic, /** @type {object} */ more = {}) => ({
  ...{ topic, flags: [], after: [], hot: [], state: "planned", waiting: 1, waitingIds: ["B-1"] },
  ...more,
});
const PARK = { at: NOW, items: ["B-1"] };
/** Whether garden stays parked on PARK, on FACTS. @param {object} park @param {object} [facts] */
const stays = (park, facts = {}) =>
  "garden" in
  lanePark(
    { garden: { ...PARK, ...park } },
    { rows: [row("garden")], worktrees: new Set(), questions: new Set(), waitHolds: {}, ...facts },
  );

describe("lanePark", () => {
  it("keeps one parked with nothing it waited on until it has an item it didn't have, or a go given since", () => {
    expect(stays({})).toBe(true);
    expect(stays({}, { rows: [row("garden", { waitingIds: ["B-1", "B-2"] })] })).toBe(false);
    const go = (/** @type {number} */ at) => ({
      waveGo: { garden: { by: "user", why: "now", at: new Date(at).toISOString() } },
    });
    expect(stays({}, go(NOW + 1000))).toBe(false);
    expect(stays({}, go(NOW - 1000))).toBe(true);
  });

  it("keeps one parked on a question until it is no longer open, and on a named wait until it is over", () => {
    expect(stays({ question: "a9" }, { questions: new Set(["a9"]) })).toBe(true);
    expect(stays({ question: "a9" })).toBe(false);
    const held = { garden: { line: "its wait w1 holds it" } };
    expect(stays({ wait: "w" }, { waitHolds: held })).toBe(true);
    expect(stays({ wait: "w" }, { waitHolds: { garden: { line: "it ran out", over: true } } })).toBe(false);
    expect(stays({ wait: "w" })).toBe(false);
  });

  it("ends nothing on what couldn't be read", () => {
    expect(stays({ question: "a9", wait: "w" }, { questions: null, waitHolds: null })).toBe(true);
  });

  it("forgets one that was started again or left the registry", () => {
    expect(stays({}, { worktrees: new Set(["garden"]) })).toBe(false);
    expect(stays({}, { rows: [] })).toBe(false);
  });
});

describe("the pick, with a topic parked idle", () => {
  const facts = { now: NOW, rows: [row("garden", { hot: ["src/a"] }), row("orchard", { hot: ["src/a"] })] };

  it("doesn't start it, says what will, and keeps no hot file for it", () => {
    expect(pick(facts)).toMatchObject({ action: "start", topic: "garden" });
    const held = pick({ ...facts, laneParks: { garden: PARK } });
    expect(held).toMatchObject({ action: "start", topic: "orchard" });
    const why = held.reasons.find((r) => r.topic === "garden")?.why;
    expect(why).toContain("parked idle with nothing it waited on");
  });

  // Parked with nothing claimed, its items are those of its start: as a close with nothing runnable it
  // would stay down for good. The gather leaves it out of that memory while its park is there.
  it("starts a standing topic parked with nothing claimed once it has runnable work", () => {
    const standing = (/** @type {string[]} */ ids) =>
      row("garden", { flags: ["standing"], waiting: ids.length, waitingIds: ids });
    const run = { garden: { items: ["B-1"], by: [] } };
    const same = { now: NOW, rows: [standing(["B-1"])], worktrees: [], caps: { fixesMin: 1 } };
    const at = { worktrees: new Set(), questions: new Set(), waitHolds: {} };
    expect(standingMemory(run, same).parked).toHaveProperty("garden");
    const parks = lanePark({ garden: PARK }, { ...at, rows: same.rows });
    expect(pick({ ...same, laneParks: parks }).action).not.toBe("start");
    const more = { ...same, rows: [standing(["B-1", "B-2"])] };
    const { parked } = standingMemory({}, more);
    const over = lanePark({ garden: PARK }, { ...at, rows: more.rows });
    expect(pick({ ...more, parked, laneParks: over })).toMatchObject({ action: "start", topic: "garden" });
  });
});
