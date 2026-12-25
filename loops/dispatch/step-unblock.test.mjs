// What the unblock pass says with nothing to say, and who runs it (step-unblock.ts); its lines are read through a tick in
// dispatch-unblock.test.mjs.
import { expect, it } from "vitest";
import { takeStep } from "./step.ts";
import { unblockStep, unblockWords } from "./step-unblock.ts";

it("says nothing on a dry run with nothing to unblock", () => {
  expect(unblockWords({}, true)).toEqual([]);
});

it("is the lead's pass: a machine that doesn't lead takes none and marks none, and none runs with the hub down", () => {
  // No state file to write and no pass to run: reaching either would throw on these facts.
  const facts = /** @type {any} */ ({
    p: {},
    g: { blocked: 2, state: {}, facts: { now: 1767261600000 } },
    env: {},
    mode: { dryRun: false, hubDown: false },
  });
  expect(takeStep(unblockStep, facts, { home: true, holds: false })).toEqual({
    lines: [],
    result: undefined,
  });
  expect(unblockStep.runs(/** @type {any} */ ({ hubDown: true }))).toBe(false);
  // With no lease in use (null) or the lease held here the pass is this machine's: it goes on to its state.
  for (const holds of [null, true]) {
    const took = takeStep(unblockStep, facts, { home: true, holds });
    expect(took.lines.join()).toMatch(/^unblock: /);
  }
});
