// The rule for a start's `builder` mark (builder-default.ts, RISA-4691): the setting's order and each
// case that leaves the row. The program is loops/commands/builder-default.test.mjs's, the write
// commands/new.test.mjs's.
import { describe, expect, it } from "vitest";
import { builderDefault, markBuilder } from "./builder-default.ts";

const set = (on) => ({ builder: { default: on } });

describe("builderDefault", () => {
  it("is the project's value, else the machine's, else on", () => {
    expect(builderDefault(set(true), set(false)).on).toBe(true);
    expect(builderDefault(set(false), set(true)).on).toBe(false);
    expect(builderDefault({}, set(false)).on).toBe(false);
    expect(builderDefault({}, set(true)).on).toBe(true);
    expect(builderDefault({}, null).on).toBe(true);
  });
});

describe("markBuilder", () => {
  const slicePlan = (state, table = true) => `# Plan: lamp

## Status
${table ? `\n| Slice | State |\n| ----- | ----- |\n| 1 | ${state} |\n` : ""}
## Slice 1: The lamp

Build it.
`;
  const partPlan = (state) => slicePlan(state).replaceAll("Slice", "Part");
  const fresh = { kind: "plan", fixes: false, flags: [], plan: "", unlanded: false, on: true };
  const fixes = { ...fresh, kind: "prd", fixes: true, flags: ["standing"] };
  const numbered = { ...fixes, flags: [] };

  it("marks a new topic, and one replanned from a plan in parts", () => {
    expect(markBuilder(fresh).mark).toBe(true);
    expect(markBuilder({ ...fresh, flags: ["draft", "alone"] }).mark).toBe(true);
    expect(markBuilder({ ...fresh, plan: partPlan("to do") }).mark).toBe(true);
  });

  it("marks a fix topic with no slices, or with only landed ones", () => {
    expect(markBuilder(fixes).mark).toBe(true);
    expect(markBuilder({ ...fixes, plan: slicePlan("landed") }).mark).toBe(true);
  });

  it("marks a numbered fix topic, its row not standing, at its own start or its planner's (RISA-6282)", () => {
    expect(markBuilder(numbered).mark).toBe(true);
    expect(markBuilder({ ...numbered, plan: slicePlan("landed") }).mark).toBe(true);
    expect(markBuilder({ ...numbered, plan: partPlan("to do") }).mark).toBe(true);
    expect(markBuilder({ ...numbered, kind: "plan" }).mark).toBe(true);
  });

  it.each([
    ["a numbered fix topic kept on slices", { ...numbered, flags: ["slices"] }],
    ["a numbered fix topic with a slice left", { ...numbered, plan: slicePlan("to do") }],
    ["a numbered fix topic with unlanded code", { ...numbered, unlanded: true }],
    ["the setting off, a numbered fix topic", { ...numbered, on: false }],
    ["a row with builder", { ...fresh, flags: ["builder"] }],
    ["a row with slices", { ...fresh, flags: ["slices"] }],
    ["a row with lander", { ...fixes, flags: ["standing", "lander"] }],
    ["the setting off, a new topic", { ...fresh, on: false }],
    ["the setting off, a fix topic", { ...fixes, on: false }],
    ["a planner's standing row", { ...fresh, flags: ["standing"] }],
    ["a topic planned in slices", { ...fresh, plan: slicePlan("to do") }],
    ["a topic whose slices have landed", { ...fresh, plan: slicePlan("landed") }],
    ["a planned topic's own start", { ...fixes, fixes: false, flags: [] }],
    ["a fix topic with unlanded code", { ...fixes, unlanded: true }],
    ["a fix topic with a slice left", { ...fixes, plan: slicePlan("in progress") }],
    ["a fix topic with slices and no table", { ...fixes, plan: slicePlan("", false) }],
  ])("leaves %s", (_, start) => {
    expect(markBuilder(start).mark).toBe(false);
  });
});
