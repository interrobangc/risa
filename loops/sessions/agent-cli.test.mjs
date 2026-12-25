import { describe, expect, it } from "vitest";
import { EFFORTS, machineProblems } from "../config/machine.ts";

const CODEX = { cli: "codex", model: "gpt-test" };

describe("the machine check's `agents`", () => {
  const problems = (agents) => machineProblems({ repos: [], agents });

  it("takes a model alone, and names an entry with neither a model nor a cli", () => {
    expect(problems({ slice: { model: "gpt-test", effort: "high" }, review: { model: "opus" } })).toEqual([]);
    expect(problems({ slice: {} })).toEqual([expect.stringMatching(/^agents\.slice:/)]);
    expect(problems({ slice: { effort: "high" } })).toEqual([expect.stringMatching(/^agents\.slice:/)]);
  });

  it("names an unknown role, an unknown CLI and a Codex role with no model", () => {
    expect(problems({ builder: CODEX })).toEqual([expect.stringMatching(/^agents\.builder:/)]);
    expect(problems({ review: { cli: "gemini", model: "m" } })).toEqual([
      expect.stringMatching(/^agents\.review\.cli:/),
    ]);
    expect(problems({ planner: { cli: "codex" } })).toEqual([
      expect.stringMatching(/^agents\.planner\.model:/),
    ]);
  });

  it("refuses an unknown effort, naming the allowed ones, and an effort on Claude", () => {
    const [unknown, ...more] = problems({ review: { ...CODEX, effort: "none" } });
    expect(more).toEqual([]);
    expect(unknown).toMatch(/^agents\.review\.effort:/);
    for (const effort of EFFORTS) expect(unknown).toContain(effort);
    expect(problems({ review: { cli: "claude", effort: "high" } })).toEqual([
      expect.stringMatching(/^agents\.review\.effort:/),
    ]);
    expect(problems({ review: { ...CODEX, effort: "high" } })).toEqual([]);
  });

  it("passes a good entry", () => {
    expect(problems({ skeptic: CODEX, review: { cli: "claude" } })).toEqual([]);
  });
});
