// The line of a plan that says what it needs of a machine (plan-needs.ts, RISA-6299).
import { describe, expect, it } from "vitest";
import { planNeeds } from "./plan-needs.ts";

const plan = (/** @type {string} */ body) => `# Plan: the oven timer\n\n${body}\n\n## Part 1: The dial\n`;
const why = (/** @type {string | null} */ text) => {
  const r = planNeeds(text);
  return r.ok === false ? r.why : "";
};

describe("planNeeds", () => {
  it("reads none, and each need once", () => {
    expect(planNeeds(plan("Needs: none"))).toEqual({ ok: true, needs: [] });
    expect(planNeeds(plan("Needs: ios-build, safari,ios-build"))).toEqual({
      ok: true,
      needs: ["ios-build", "safari"],
    });
  });

  it("reads past code fences and a line that only mentions it", () => {
    const fenced = "```\nNeeds: android\n```\n\nIt Needs: thought.";
    expect(planNeeds(plan(`${fenced}\n\nNeeds: iphone`))).toEqual({ ok: true, needs: ["iphone"] });
    expect(why(plan(fenced))).toContain("Needs: none");
  });

  it("names an unknown word, and the five it knows", () => {
    const said = why(plan("Needs: safari, toaster"));
    expect(said).toContain('"toaster"');
    for (const id of ["ios-build", "iphone", "safari", "android", "local-ai"]) expect(said).toContain(id);
  });

  it.each([
    ["no plan", null],
    ["an empty line", plan("Needs:")],
    ["none beside a need", plan("Needs: none, safari")],
    ["two lines", plan("Needs: none\n\nNeeds: safari")],
  ])("refuses %s", (_, text) => expect(planNeeds(text).ok).toBe(false));
});
