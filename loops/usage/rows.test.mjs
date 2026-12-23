// Token rows (rows.ts): what a log's replies give, the line of its topic each belongs to, one row per
// message id, and the CI turns. Every transcript here is made up.
import { describe, expect, it } from "vitest";
import { CI_COMMAND, attribute, mergeRows } from "./rows.ts";
import { FACTS, jsonl, parseTranscript, reply, user } from "./transcript-fixture.ts";

const OPUS = "claude-opus-5-5";
const { roleOf } = FACTS;

describe("parseTranscript", () => {
  it("counts a message streamed over three lines once, its last line winning", () => {
    const { rows } = parseTranscript(
      jsonl(reply("m1", { output: 1 }), reply("m1", { output: 5 }), reply("m1", { output: 9 })),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "m1",
      model: OPUS,
      input: 1,
      output: 9,
      cacheRead: 3,
      cacheWrite: 4,
    });
  });

  it("counts malformed lines and skips them", () => {
    const p = parseTranscript(jsonl(reply("m1"), "{not json", "", "[1,", reply("m2")));
    expect(p.malformed).toBe(2);
    expect(p.rows.map((r) => r.id)).toEqual(["m1", "m2"]);
  });

  it("keeps the first prompt, and leaves out synthetic replies", () => {
    const p = parseTranscript(
      jsonl(user("go", "prd/t"), reply("m1", { model: "<synthetic>" }), reply("m2")),
      {
        file: "f",
        worktree: "t",
        agent: true,
        description: "t slice 3",
      },
    );
    expect(p).toMatchObject({ prompt: "go" });
    expect(p.rows).toEqual([
      expect.objectContaining({
        id: "m2",
        file: "f",
        worktree: "t",
        subagent: true,
        description: "t slice 3",
      }),
    ]);
  });
});

describe("the CI turns", () => {
  // A CI run, the message reading it, and two others: half the tokens are CI's.
  const fixture = jsonl(
    reply("c1", { bash: ["cd /x && risa ci run unit --wait"] }),
    reply("c2"),
    reply("c3", { bash: ["git status"] }),
    reply("c4"),
  );

  it("marks a CI command's message and the next one, counting the runs", () => {
    const { rows } = parseTranscript(fixture);
    expect(rows.map((r) => [r.id, !!r.ci, r.runs ?? 0])).toEqual([
      ["c1", true, 1],
      ["c2", true, 0],
      ["c3", false, 0],
      ["c4", false, 0],
    ]);
  });

  it("counts a land as a run, and marks a sync or a gate without one", () => {
    const { rows } = parseTranscript(
      jsonl(
        reply("l1", { bash: ["risa land"] }),
        reply("l2", { bash: ["git log -1"] }),
        reply("l3", { bash: ["loops/prd.sh sync"] }),
        reply("l4"),
        reply("l5", { bash: ["git status"] }),
      ),
    );
    expect(rows.map((r) => [r.id, !!r.ci, r.runs ?? 0])).toEqual([
      ["l1", true, 1],
      ["l2", true, 0],
      ["l3", true, 0],
      ["l4", true, 0],
      ["l5", false, 0],
    ]);
    for (const c of ["risa ci gate unit", "risa ci status", "risa sync"])
      expect(CI_COMMAND.test(c)).toBe(true);
    for (const c of ["git status", "pnpm check", "risa cost"]) expect(CI_COMMAND.test(c)).toBe(false);
  });

  it("keeps the marks through attribute and the ledger's merge", () => {
    const rows = mergeRows(attribute(parseTranscript(fixture, { worktree: "t" }).rows, "t", { roleOf }));
    expect(rows.find((r) => r.id === "c1")).toMatchObject({ ci: true, runs: 1 });
    expect(rows.find((r) => r.id === "c3")).not.toHaveProperty("ci");
  });
});

describe("attribute", () => {
  const rows = (text, opts) => parseTranscript(text, opts).rows;
  it("goes by description, then prompt, else orchestration; plan- is planning", () => {
    const out = attribute(
      [
        ...rows(jsonl(reply("a")), { worktree: "t", agent: true, description: "t slice 2" }),
        ...rows(jsonl(user("worktree /x/.loops/t-4 is yours"), reply("b")), { worktree: "t", agent: true }),
        ...rows(jsonl(user("review the diff"), reply("c")), {
          worktree: "t",
          agent: true,
          description: "review",
        }),
        ...rows(jsonl(reply("d")), { worktree: "t" }),
        ...rows(jsonl(reply("e")), { worktree: "plan-t", agent: true, description: "slice 1" }),
        ...rows(jsonl(reply("f")), { worktree: "t-5" }),
        // Another topic's worktree named in a prompt isn't a slice of this one.
        ...rows(jsonl(user("see .loops/t-2-1"), reply("g")), { worktree: "t", agent: true }),
      ],
      "t",
      { roleOf },
    );
    expect(Object.fromEntries(out.map((r) => [r.id, r.line]))).toEqual({
      a: "slice 2",
      b: "slice 4",
      c: "orchestration",
      d: "orchestration",
      e: "planning",
      f: "slice 5",
      g: "orchestration",
    });
    expect(Object.keys(out[0]).sort()).toEqual(
      ["cacheRead", "cacheWrite", "id", "input", "line", "model", "output", "subagent"].sort(),
    );
  });

  it("marks a subagent transcript's rows subagent and a session's not, the lines as before", () => {
    const out = attribute(
      [
        ...rows(jsonl(user("orchestrate"), reply("s1")), { worktree: "t" }),
        ...rows(jsonl(reply("a1")), { worktree: "t", agent: true, description: "t slice 3" }),
        ...rows(jsonl(reply("h1")), { worktree: "t", agent: true, description: "explore" }),
        ...rows(jsonl(reply("w1")), { worktree: "t-2" }),
      ],
      "t",
      { roleOf },
    );
    expect(out.map((r) => [r.id, r.line, r.subagent])).toEqual([
      ["s1", "orchestration", false],
      ["a1", "slice 3", true],
      ["h1", "orchestration", true],
      ["w1", "slice 2", false],
    ]);
    // A ledger row with no mark reads as not a subagent's, and keeps its line.
    expect(
      attribute(
        [{ id: "x", model: OPUS, input: 1, output: 1, cacheRead: 0, cacheWrite: 0, line: "slice 9" }],
        "t",
        { roleOf },
      )[0],
    ).toMatchObject({ line: "slice 9", subagent: false });
  });

  it("leaves a plan-<topic> worktree's rows out when plan-<topic> is a topic of its own", () => {
    const text = jsonl(reply("p"));
    const plan = rows(text, { worktree: "plan-t" });
    expect(attribute(plan, "t", { roleOf })[0].line).toBe("planning");
    expect(attribute(plan, "t", { roleOf, planTopic: true })).toEqual([]);
    expect(attribute(rows(text, { worktree: "plan-t" }), "plan-t", { roleOf })[0].line).toBe("orchestration");
  });
});

describe("mergeRows", () => {
  it("counts a message in a session and its --continue copy once", () => {
    const first = parseTranscript(jsonl(reply("m1"), reply("m2")), { worktree: "t" }).rows;
    const copy = parseTranscript(jsonl(reply("m1"), reply("m2"), reply("m3")), { worktree: "t" }).rows;
    const counts = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 };
    const merged = mergeRows(first, copy);
    expect(merged.map((r) => r.id)).toEqual(["m1", "m2", "m3"]);
    for (const r of merged) expect(r).toMatchObject(counts);
  });

  it("keeps one row per id from a ledger and newer transcripts, the newer winning", () => {
    const ledger = [
      { id: "m1", model: OPUS, input: 1, output: 1, cacheRead: 0, cacheWrite: 0, line: "slice 1" },
      { id: "old", model: OPUS, input: 7, output: 0, cacheRead: 0, cacheWrite: 0, line: "planning" },
    ];
    const fresh = attribute(
      parseTranscript(jsonl(reply("m1", { output: 8 }), reply("m2")), { worktree: "t-1" }).rows,
      "t",
      { roleOf },
    );
    const merged = mergeRows(ledger, fresh);
    expect(merged.map((r) => r.id).sort()).toEqual(["m1", "m2", "old"]);
    expect(merged.find((r) => r.id === "m1")?.output).toBe(8);
  });
});
