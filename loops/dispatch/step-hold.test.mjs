// What the pause that lifts itself says (step-hold.ts); the lift on the hub is pause-command.test.mjs's.
import { describe, expect, it } from "vitest";
import { holdStep, liftWords } from "./step-hold.ts";

const paused = { why: "the oven is out", until: "RISA-9" };
const release = { project: "bakery", version: "1.2.0" };
/** @param {any} lifted */
const words = (lifted, stands = false) =>
  liftWords(paused, release, { unanswered: false, ...lifted }, stands);

describe("a pause whose item shipped", () => {
  it("is said and reported with its release, a version's v never doubled", () => {
    const { line, report } = words({ how: "lifted" });
    expect(line).toMatch(/RISA-9 is in v1\.2\.0$/);
    expect(report).toContain("RISA-9 is in bakery v1.2.0");
    expect(
      liftWords(paused, { ...release, version: "v1.2.0" }, { how: "lifted", unanswered: false }, false).line,
    ).toBe(line);
  });

  it("is reported by the machine that lifted it alone", () => {
    expect(words({ how: "none" })).toEqual({
      line: expect.stringContaining("was lifted already"),
      report: null,
    });
  });

  it("says when its own lift got no answer, and when an outage's pause stands after it", () => {
    const { line, report } = words({ how: "lifted", unanswered: true }, true);
    for (const said of [line, report]) expect(said).toContain("got no answer");
    expect(line).toMatch(/the outage stands$/);
  });

  it("is looked at on a real tick while paused, only", () => {
    const { runs } = holdStep;
    expect(runs({ dryRun: false, paused: true })).toBe(true);
    expect(runs({ dryRun: true, paused: true }) || runs({ dryRun: false, paused: false })).toBe(false);
  });
});
