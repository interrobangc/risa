// The pin bump's gates and act (step-pin.ts) on a fake door: no folder, no process, no hub. Whole ticks of
// it are fleet/pin-bump.test.mjs's.
import { describe, expect, it } from "vitest";
import { fakeDoor } from "./step-door-fixture.ts";
import { openPinBump, pinHeldWhy } from "./step-pin.ts";

const free = /** @type {any} */ ({ paused: false, work: { on: true }, drain: null, busy: false });
const bump = { version: "0.2.0", pin: "0.1.0", told: ["pin:pin-v0-2-0"], now: 0 };

/** @param {{ answers?: Parameters<typeof fakeDoor>[0], mark?: () => void }} [how] */
const open = ({ answers = {}, mark = () => {} } = {}) => {
  const fake = fakeDoor(answers, { coordinatorTold: { "pin:pin-v0-2-0": 1, "dead:a": 2 } });
  /** @type {string[]} */ const lines = [];
  const opened = openPinBump(bump, fake.door, mark, (l) => lines.push(l));
  return { opened, lines, calls: fake.calls, told: Object.keys(fake.state.coordinatorTold ?? {}) };
};

describe("the pin bump", () => {
  it("is held by the pause, the usage and the load", () => {
    expect(pinHeldWhy(free)).toBeNull();
    expect(pinHeldWhy({ ...free, paused: true })).toContain("paused");
    expect(pinHeldWhy({ ...free, busy: true })).toContain("busy");
    expect(pinHeldWhy({ ...free, drain: { state: "drain", why: "90%" } })).toContain("90%");
  });

  it("opens its hotfix, forgets what it told of a failed one, then marks the version", () => {
    let marked = 0;
    const { opened, calls, told } = open({ mark: () => void marked++ });
    expect([opened, marked, told]).toEqual([true, 1, ["dead:a"]]);
    expect(calls).toEqual([["hotfix", "pin-v0-2-0", "coordinator"]]);
  });

  it("marks nothing when the hotfix didn't open, and says so when the mark wasn't written", () => {
    let marked = 0;
    const not = open({ answers: { noHotfix: true }, mark: () => void marked++ });
    expect([not.opened, marked, not.told]).toEqual([false, 0, ["pin:pin-v0-2-0", "dead:a"]]);
    const unmarked = open({
      mark() {
        throw new Error("the hub is down");
      },
    });
    expect([unmarked.opened, unmarked.lines.join()]).toEqual([
      true,
      expect.stringContaining("the hub is down"),
    ]);
  });
});
