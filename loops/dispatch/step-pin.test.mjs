// The word of a new release (step-pin.ts) on a fake door: no folder, no process, no hub. Whole ticks of it are
// fleet/pin-bump.test.mjs's.
import { describe, expect, it } from "vitest";
import { fakeDoor } from "./step-door-fixture.ts";
import { pinStep, tellRelease } from "./step-pin.ts";

/** @param {{ sends?: boolean, told?: string[], mark?: () => void }} [how] */
const tell = ({ sends = true, told = ["dead:a", "pin:0.1.9"], mark = () => {} } = {}) => {
  const fake = fakeDoor({}, { coordinatorTold: Object.fromEntries(told.map((k) => [k, "1"])) });
  /** @type {string[]} */ const lines = [];
  const door = { ...fake.door, ...(sends ? {} : { tellOnce: () => false }) };
  const sent = tellRelease({ version: "0.2.0", text: "out", told, now: 0 }, door, mark, (l) => lines.push(l));
  return { sent, lines, calls: fake.calls, told: Object.keys(fake.state.coordinatorTold ?? {}) };
};

describe("the word of a new release", () => {
  it("is the lead's alone: one word a project, never in a dry run or with the hub down", () => {
    const mode = {
      dryRun: false,
      paused: false,
      limited: false,
      notLead: null,
      workOff: null,
      hubDown: false,
    };
    expect(pinStep.runs(mode)).toBe(true);
    for (const not of [{ notLead: "galileo leads bakery" }, { dryRun: true }, { hubDown: true }])
      expect(pinStep.runs({ ...mode, ...not })).toBe(false);
  });

  it("goes to the coordinator, then marks the version; an older version's note is forgotten", () => {
    let marked = 0;
    const { sent, calls, told } = tell({ mark: () => void marked++ });
    expect([sent, marked, told]).toEqual([true, 1, ["dead:a"]]);
    expect(calls).toEqual([["tellOnce", "pin:0.2.0", "out"]]);
  });

  it("marks nothing when it didn't go, and a mark not written is tried again with no second word", () => {
    let marked = 0;
    const not = tell({ sends: false, mark: () => void marked++ });
    expect([not.sent, marked]).toEqual([false, 0]);
    const unmarked = tell({
      mark() {
        throw new Error("the hub is down");
      },
    });
    expect([unmarked.sent, unmarked.lines.join()]).toEqual([
      true,
      expect.stringContaining("the hub is down"),
    ]);
    const again = tell({ told: ["pin:0.2.0"], mark: () => void marked++ });
    expect([again.sent, again.calls, marked]).toEqual([false, [], 1]);
  });
});
