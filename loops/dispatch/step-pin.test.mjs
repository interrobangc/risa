// The word of a new release (step-pin.ts) on a fake door: no folder, no process, no hub. Whole ticks of it are
// fleet/pin-bump.test.mjs's.
import { describe, expect, it } from "vitest";
import { fakeDoor } from "./step-door-fixture.ts";
import { pinStep, tellRelease } from "./step-pin.ts";

const out = { project: "bakery", version: "0.2.0", text: "out" };
const tell = (/** @type {any} */ answers = {}, mark = () => {}) => {
  const fake = fakeDoor(answers);
  /** @type {string[]} */ const lines = [];
  const sent = tellRelease(out, fake.door, mark, (l) => lines.push(l));
  return { sent, lines, calls: fake.calls };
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

  it("goes to the coordinator, then marks the version; the same words have one id, others another", () => {
    let marked = 0;
    const { sent, calls } = tell({}, () => void marked++);
    expect([sent, marked]).toEqual([true, 1]);
    const id = expect.stringMatching(/^new-release-bakery-0\.2\.0-[0-9a-f]{12}$/);
    expect(calls).toEqual([["mail", "out", { storeId: id, anyMachine: true }]]);
    expect(tell().calls).toEqual(calls);
    const other = fakeDoor();
    tellRelease(
      { ...out, text: "out, with more" },
      other.door,
      () => {},
      () => {},
    );
    expect(other.calls[0][2]).not.toEqual(calls[0][2]);
  });

  it("marks nothing when it didn't go, and says when the mark wasn't written", () => {
    let marked = 0;
    const not = tell({ mail: "no mailbox" }, () => void marked++);
    expect([not.sent, marked, not.lines.join()]).toEqual([false, 0, expect.stringContaining("no mailbox")]);
    const unmarked = tell({}, () => {
      throw new Error("the hub is down");
    });
    expect([unmarked.sent, unmarked.lines.join()]).toEqual([
      false,
      expect.stringContaining("the hub is down"),
    ]);
  });
});
