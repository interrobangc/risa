// The caps on lanes (caps.ts, RISA-5063): a row's and a budget's highest is the dispatcher's own, and a
// machine's is another, lower number. All topics are fictional.
import { describe, expect, it } from "vitest";
import { MAX_LANES } from "../config/machine.ts";
import { MAX_CAP } from "../dispatch/state.ts";
import { DEFAULT_CAPS, MAX_ROW_LANES, worktreeKind } from "./caps.ts";

describe("the caps", () => {
  it("gives a row and a budget as many lanes as the dispatcher's highest cap, more than a machine's config", () => {
    expect(MAX_ROW_LANES).toBe(MAX_CAP);
    expect([MAX_ROW_LANES, MAX_LANES]).toEqual([19, 12]);
    expect(DEFAULT_CAPS).toEqual({ prds: 4, planners: 1, fixesMin: 3 });
  });

  it("tells a topic's worktree and a planner's by the branch, and nothing else's", () => {
    expect(worktreeKind("prd/shelf")).toEqual({ kind: "prd", topic: "shelf" });
    expect(worktreeKind("plan/shelf")).toEqual({ kind: "plan", topic: "shelf" });
    expect(["slice/shelf/1", "hotfix/shelf", "main"].map(worktreeKind)).toEqual([null, null, null]);
  });
});
