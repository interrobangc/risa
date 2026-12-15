import { describe, expect, it } from "vitest";
import { coderabbit, timingLines } from "./coderabbit-timing.ts";

const bot = { login: "coderabbitai" };
const other = { login: "sample-dev" };

describe("coderabbit timing", () => {
  it("reports a review after the merge, one before, none, and ignores other authors", () => {
    const prs = [
      {
        number: 11,
        mergedAt: "2026-01-02T10:00:00Z",
        reviews: [{ author: bot, submittedAt: "2026-01-02T10:08:00Z" }],
        comments: [
          { author: bot, createdAt: "2026-01-02T09:55:00Z" },
          { author: other, createdAt: "2026-01-02T11:00:00Z" },
        ],
      },
      {
        number: 12,
        mergedAt: "2026-01-02T10:00:00Z",
        reviews: [{ author: other, submittedAt: "2026-01-02T10:30:00Z" }],
        comments: [{ author: { login: "coderabbitai[bot]" }, createdAt: "2026-01-02T09:57:00Z" }],
      },
      {
        number: 13,
        mergedAt: "2026-01-02T10:00:00Z",
        reviews: [],
        comments: [{ author: other, createdAt: "2026-01-02T10:20:00Z" }],
      },
    ];
    const [after, before, none] = timingLines(JSON.stringify(prs));
    expect(after).toMatch(/#11 .*2026-01-02T10:08:00Z .*after, 8 min/);
    expect(before).toMatch(/#12 .*2026-01-02T09:57:00Z .*before, 3 min/);
    expect(none).toMatch(/#13 .*none/);
    expect(none).not.toMatch(/after|before/);
  });

  it("reads one PR through gh pr view", () => {
    const calls = [];
    const run = (args) => {
      calls.push(args);
      return { ok: true, out: JSON.stringify({ number: 7, mergedAt: "2026-01-02T10:00:00Z", comments: [] }) };
    };
    expect(coderabbit(["timing", "--pr", "7"], run)).toHaveLength(1);
    expect(calls[0].slice(0, 3)).toEqual(["pr", "view", "7"]);
  });
});
