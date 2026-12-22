// The card gate's two switches: the row flag `no-card-wait` and the project's `planning.card`.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as reg from "./test-support/backlog-text.mjs";
import { CONFIG_NAME, configProblems } from "./config/config.ts";

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "fixture-project", CONFIG_NAME);
const changed = (change) => {
  const raw = JSON.parse(readFileSync(FIXTURE, "utf8"));
  change(raw);
  return raw;
};
const row = (o = {}) => ({ topic: "t", flags: [], after: [], hot: [], notes: "", ...o });

describe("the no-card-wait row flag", () => {
  it("is added and removed by setRow, changes no state, and unknown flags still fail", () => {
    const flagged = reg.setRow(row(), ["flags+=no-card-wait"]);
    expect(flagged.flags).toEqual(["no-card-wait"]);
    expect(reg.setRow(flagged, ["flags-=no-card-wait"]).flags).toEqual([]);
    const facts = { worktrees: new Set(), waiting: new Map(), plans: new Set(["t"]) };
    expect(reg.stateOf(flagged, facts)).toBe(reg.stateOf(row(), facts));
    expect(reg.stateOf(row({ flags: ["draft", "no-card-wait"] }), facts)).toBe("draft");
    expect(() => reg.setRow(row(), ["flags+=no-card"])).toThrow(/unknown flag no-card/);
  });
});

describe("the planning.card setting", () => {
  it("takes a boolean and nothing else under planning", () => {
    expect(configProblems(changed((c) => (c.planning = { card: false })))).toEqual([]);
    expect(configProblems(changed((c) => (c.planning = { card: true })))).toEqual([]);
    expect(configProblems(changed((c) => (c.planning = { card: "no" }))).join("\n")).toContain(
      "planning.card: must be true or false",
    );
    expect(configProblems(changed((c) => (c.planning = { x: 1 }))).join("\n")).toContain(
      "planning.x: unknown key",
    );
  });
});
