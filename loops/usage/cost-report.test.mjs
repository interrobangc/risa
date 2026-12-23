// The cost report's figures and lines (cost-report.ts), by value: a topic by line, every topic, by day, the
// CI turns' price and the unpriced line. Every row here is made up.
import { describe, expect, it } from "vitest";
import { formatCi, reportBody, summarise, unpricedLine } from "./cost-report.ts";
import { attribute } from "./rows.ts";
import { FACTS, jsonl, parseTranscript, reply } from "./transcript-fixture.ts";

const OPUS = "claude-opus-5-5";
const HAIKU = "claude-haiku-5-5";

describe("the CI turns", () => {
  // A CI run, the message reading it, and two others: half the tokens are CI's.
  const fixture = jsonl(
    reply("c1", { bash: ["cd /x && risa ci run unit --wait"] }),
    reply("c2"),
    reply("c3", { bash: ["git status"] }),
    reply("c4"),
  );

  it("summarise gives the CI tokens, their share and the tokens per run", () => {
    const s = summarise(attribute(parseTranscript(fixture, { worktree: "t" }).rows, "t", FACTS));
    expect(s.ci).toEqual({ input: 2, output: 4, cacheRead: 6, cacheWrite: 8 });
    expect(s.ciShare).toBe(0.5);
    expect(s.ciRuns).toBe(1);
    expect(formatCi("t", s)).toBe("t: CI turns 20 (50%), 1 run, 20 per run");
  });

  it("a ledger row without ci counts as not CI", () => {
    const s = summarise([
      { id: "x", model: OPUS, input: 5, output: 5, cacheRead: 0, cacheWrite: 0, line: "slice 1" },
    ]);
    expect(s).toMatchObject({
      ci: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      ciShare: 0,
      ciRuns: 0,
    });
    expect(formatCi("t", s)).toBe("t: CI turns 0 (0%), 0 runs, - per run");
  });
});

describe("summarise", () => {
  it("totals by model, each line in order", () => {
    const s = summarise([
      { id: "1", model: OPUS, input: 1, output: 1, cacheRead: 1, cacheWrite: 1, line: "slice 10" },
      { id: "2", model: HAIKU, input: 2, output: 2, cacheRead: 2, cacheWrite: 2, line: "slice 2" },
      { id: "3", model: OPUS, input: 3, output: 3, cacheRead: 3, cacheWrite: 3, line: "orchestration" },
      { id: "4", model: HAIKU, input: 4, output: 4, cacheRead: 4, cacheWrite: 4, line: "planning" },
    ]);
    expect(s.lines.map((l) => l.line)).toEqual(["planning", "orchestration", "slice 2", "slice 10"]);
    expect(s.total).toEqual({
      messages: 4,
      models: {
        [OPUS]: { input: 4, output: 4, cacheRead: 4, cacheWrite: 4 },
        [HAIKU]: { input: 6, output: 6, cacheRead: 6, cacheWrite: 6 },
      },
    });
    const one = { id: "1", model: OPUS, input: 1, output: 0, cacheRead: 0, cacheWrite: 0 };
    const lines = ["slice 2", "builder", "planning"].map((line) => ({ ...one, line }));
    expect(summarise(lines).lines.map((l) => l.line)).toEqual(["planning", "builder", "slice 2"]);
  });
});

describe("reportBody", () => {
  const row = (id, topic, line, input, day) => ({
    ...{ id, topic, line, model: OPUS, input, output: 0, cacheRead: 0, cacheWrite: 0 },
    at: day ? `${day}T10:00:00.000Z` : null,
  });
  const got = {
    rows: [
      row("1", "tea", "orchestration", 1, "2026-11-21"),
      row("2", "tea", "slice 1", 10, "2026-11-20"),
      row("3", "jam", "orchestration", 100, "2026-11-20"),
      row("4", "jam", "orchestration", 1000, null),
    ],
    malformed: 2,
    files: 3,
  };
  const of = (topic) => ({ ...got, rows: got.rows.filter((r) => r.topic === topic) });

  it("gives a topic by line, and says its malformed lines", () => {
    const { lines, json } = reportBody(of("tea"), { topic: "tea" });
    expect(lines[0]).toMatch(/^tea \(2 messages\)\n/);
    expect(lines.slice(1)).toEqual(["  2 malformed lines skipped"]);
    expect(json).toMatchObject({ topic: "tea", malformed: 2, files: 3, total: { messages: 2 } });
    expect(json.lines.map((l) => [l.line, l.models[OPUS].input])).toEqual([
      ["orchestration", 1],
      ["slice 1", 10],
    ]);
  });

  it("gives every topic one line, in order, and says when there is none", () => {
    const { lines, json } = reportBody(got);
    expect(lines.map((l) => l.split(";")[0])).toEqual(["jam: 2 messages", "tea: 2 messages"]);
    expect(json.topics.map((t) => [t.topic, t.total.models[OPUS].input])).toEqual([
      ["jam", 1100],
      ["tea", 11],
    ]);
    const none = { rows: [], malformed: 0, files: 0 };
    expect(reportBody(none).lines).toEqual(["cost: no topics with cost rows or transcripts"]);
    expect(reportBody(none, { byDay: true }).lines).toEqual(["cost: no rows in that range"]);
  });

  it("gives a line a day, the undated last", () => {
    const { lines, json } = reportBody(got, { byDay: true });
    expect(lines.map((l) => l.split(";")[0])).toEqual([
      "2026-11-20: 2 messages",
      "2026-11-21: 1 messages",
      "undated: 1 messages",
    ]);
    expect(json.days.map((d) => d.day)).toEqual(["2026-11-20", "2026-11-21", null]);
  });

  it("names each model id with no price, once", () => {
    expect(unpricedLine(got.rows)).toBe("");
    const odd = { ...got.rows[0], model: "claude-zephyr-9" };
    expect(unpricedLine([odd, odd])).toBe(
      "cost: unpriced model ids: claude-zephyr-9 (add them to loops/usage/token-price.ts)",
    );
  });
});
