// A step taken in a tick (step.ts), and the condition each of the first three runs under.
import { describe, expect, it } from "vitest";
import { takeStep } from "./step.ts";
import { contextStep } from "./step-context.ts";
import { stuckStep } from "./step-stuck.ts";
import { watchStep } from "./step-watch.ts";

const MODE = { dryRun: false, paused: false, limited: false, notLead: null, workOff: null, hubDown: false };
const facts = /** @type {any} */ ({ mode: MODE });

describe("a step taken in a tick", () => {
  it("gives back what it said and its result, handed the facts and the earlier results by name", () => {
    const step = {
      name: "oven",
      runs: () => true,
      step: (/** @type {any} */ f, /** @type {{ heat: number }} */ { heat }, /** @type {any} */ say) => {
        say(`oven: at ${heat}, dry ${f.mode.dryRun}`);
        return heat > 1;
      },
    };
    expect(takeStep(step, facts, { heat: 2 })).toEqual({ lines: ["oven: at 2, dry false"], result: true });
  });

  it("isn't taken when its condition says no", () => {
    const step = { name: "oven", runs: () => false, step: () => expect.unreachable() };
    expect(takeStep(step, facts, {})).toEqual({ lines: [], result: null });
  });

  it("that fails keeps what it had said, then says why under its name", () => {
    const step = {
      name: "oven",
      runs: () => true,
      step: (/** @type {any} */ _f, /** @type {any} */ _e, /** @type {any} */ say) => {
        say("oven: lit");
        throw new Error("no gas");
      },
    };
    expect(takeStep(step, facts, {})).toEqual({ lines: ["oven: lit", "oven: no gas"], result: null });
  });
});

it("the follow-ups wait behind a usage limit, the start watch doesn't; none runs with the hub down", () => {
  const runs = (/** @type {object} */ mode) =>
    [contextStep, stuckStep, watchStep].map((s) => s.runs({ ...MODE, ...mode }));
  expect(runs({})).toEqual([true, true, true]);
  // Their pure decisions read a pause themselves; a dry run is the act's. A topic's session is its own machine's,
  // whoever leads the project.
  expect(
    runs({ dryRun: true, paused: true, notLead: "galileo leads it", workOff: "work is off here" }),
  ).toEqual([true, true, true]);
  expect(runs({ limited: true })).toEqual([false, false, true]);
  expect(runs({ hubDown: true })).toEqual([false, false, false]);
});
