// The words that tell a session its account moved (handoff-line.ts): each kind's own hand-off.
import { describe, expect, it } from "vitest";
import { toolCmd } from "../config/config.ts";
import { handOffLine } from "./handoff-line.ts";

describe("the hand-off line", () => {
  it("names the move and each kind's own hand-off; none for another kind", () => {
    const p = toolCmd.prd;
    const prd = handOffLine("prd", "x", "main", "work");
    expect(prd).toContain("moved from main to work");
    expect(prd).toContain("Commit _Status_");
    expect(prd).toContain(`\`${p} rotate --mid-wave --reason swap\``);
    const plan = handOffLine("plan", "x", "main", "work");
    expect(plan).toMatch(/on plan\/x .*push the branch, then run `[^`]+ end --after-turn`/);
    expect(handOffLine("backlog", "", "main", "work")).toContain(
      `\`${p} rotate --self --brief <that file>\``,
    );
    expect(handOffLine("inbox", "", "main", "work")).toContain(`\`${p} rotate --self\``);
    expect(handOffLine("inbox", "", "main", "work", { inbox: "cd /m && x rotate --self" })).toContain(
      "`cd /m && x rotate --self`",
    );
    const lead = handOffLine("backlog", "", "main", "work", { lead: true });
    expect(lead).toContain(`\`${p} rotate --self\``);
    expect(lead).not.toBe(handOffLine("backlog", "", "main", "work"));
    expect(handOffLine("loop", "", "main", "work")).toBeNull();
  });
});
