// The report of a `risa check-and-land` attempt (landing-report.ts): findings merged across checks,
// what blocks apart from what doesn't, and the attempts counted from the last landing.
import { describe, expect, it } from "vitest";
import { attemptsOf, mergeFindings, reportText, timesLines } from "./landing-report.ts";

const at = (where, what = "wrong", more = {}) => ({ where, what, ...more });
const check = (name, more = {}) => ({
  ...{ check: name, result: "passed", note: "fine", findings: [], others: [] },
  ...{ start: "2026-12-01T10:00:00.000Z", seconds: 5 },
  ...more,
});

describe("findings of two checks", () => {
  const merged = (...lines) =>
    mergeFindings(
      lines.map((where, i) => ({ check: ["code review", "Codex"][i], findings: [at(where, `says ${i}`)] })),
    );

  it("3 lines apart in one file are one, naming both checks with each one's words", () => {
    const [one, ...rest] = merged("src/a.ts:10", "src/a.ts:13");
    expect(rest).toEqual([]);
    expect(one.from.map((f) => [f.check, f.finding.what])).toEqual([
      ["code review", "says 0"],
      ["Codex", "says 1"],
    ]);
  });

  it("stay two 30 lines apart, in two files, and with no line to compare", () => {
    expect(merged("src/a.ts:10", "src/a.ts:40")).toHaveLength(2);
    expect(merged("src/a.ts:10", "src/b.ts:10")).toHaveLength(2);
    expect(merged("src/a.ts", "src/a.ts")).toHaveLength(2);
  });

  it("one check's own two near findings stay two", () => {
    const findings = [at("src/a.ts:10", "first"), at("src/a.ts:11", "second")];
    expect(mergeFindings([{ check: "Codex", findings }])).toHaveLength(2);
  });
});

describe("attempts", () => {
  const event = (kind, more) => ({ kind, branch: "prd/t", ...more });

  it("count from the branch's last landing, past a refused one and other branches' events", () => {
    const events = [
      event("land-check", { attempt: 4, check: "Codex" }),
      event("land-end", { landed: true }),
      event("land-check", { attempt: 1, check: "sync" }),
      event("land-end", { landed: false }),
      { kind: "land-end", landed: true, branch: "prd/other" },
      event("land-check", { attempt: 2, check: "Codex" }),
    ];
    const { times, next } = attemptsOf(events, "prd/t");
    expect(times.map((t) => t.check)).toEqual(["sync", "Codex"]);
    expect(next).toBe(3);
    // A code review run ahead has its time told and counts as no attempt.
    const ahead = attemptsOf([event("land-review", { check: "code review" })], "prd/t");
    expect([ahead.times.length, ahead.next]).toEqual([1, 1]);
    expect(attemptsOf([], "prd/t")).toEqual({ times: [], next: 1 });
  });
});

describe("the report", () => {
  const report = (checks, toFile) =>
    reportText({ topic: "t", tip: "a".repeat(40), attempt: 1, checks, times: [], toFile, dir: "/logs" });

  it("holds a finding with its thread, the follow-ups apart, and a long message cut", () => {
    const long = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    const text = report(
      [
        check("code review", {
          result: "failed",
          findings: [at("src/a.ts:1", long)],
        }),
        check("Codex", {
          result: "failed",
          findings: [at("src/c.ts:3", "P1 off by one", { thread: "T_1" })],
        }),
      ],
      [at("src/b.ts:2", "a long name", { level: "follow-up", id: "s4.2", review: { id: "s4" } })],
    );
    expect(text).toContain("src/a.ts:1");
    expect(text).toContain("line 0");
    expect(text).not.toContain("line 19");
    expect(text).toContain("T_1");
    expect(text).toContain("s4.2 follow-up src/b.ts:2");
    expect(text).toContain("/logs");
  });

  it("never says passed of a check that reviewed nothing, in its line, the summary or the times (RISA-6262)", () => {
    const codex = check("Codex", { unreviewed: "not asked", attempt: 1 });
    const text = [report([check("code review"), codex]), ...timesLines([codex])].join("\n");
    expect(text).toContain("code review: passed");
    expect(text.match(/Codex: not asked/g)).toHaveLength(3);
    expect(text).not.toContain("Codex: passed");
  });
});
