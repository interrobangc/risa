// A plan's _Status_ (status.ts, RISA-4925): the rows its readers get, whatever the table's shape, and
// the writes of a row, a wave's line. Each row of the old-against-new table has a case here.
import { describe, expect, it } from "vitest";
import {
  fromUserLines,
  openRows,
  runsThrough,
  slicesLeft,
  statusAt,
  statusRows,
  writeRows,
  writeWaveLine,
} from "./status.ts";

/** A plan with BODY as its _Status_ and one section for each of NUMBERS, of UNIT. @param {string} body */
const plan = (body, numbers = [1], unit = "Slice") =>
  `# Plan: crust\n\n## Status\n\n${body}\n\n## Decisions\n\nNone.\n\n${numbers
    .map((n) => `## ${unit} ${n}: loaf\n\nText.\n`)
    .join("\n")}`;
/** A Markdown table: its header, its rule and its rows. @param {string} head @param {string[]} rows */
const table = (head, ...rows) => [head, head.replace(/[^|]+/g, " - "), ...rows].join("\n");
/** Each row's number and state. @param {string} text */
const states = (text) => statusRows(text)?.map((r) => [r.n, r.state]) ?? null;

describe("statusRows", () => {
  it("reads a builder's table by its columns' names, with each part's wave", () => {
    const text = table("| Part | Title | Wave | State | Merge |", "| 1 | Crust | 2 | to do | |");
    expect(statusRows(plan(text, [1], "Part"))).toEqual([{ n: 1, state: "to do", wave: 2 }]);
  });

  it("finds the state with no wave column, and past an added one", () => {
    expect(statusRows(plan(table("| Slice | State | Merge |", "| 1 | started | a |")))).toEqual([
      { n: 1, state: "started", wave: null },
    ]);
    const more = table("| Slice | Item | Owner | Wave | State |", "| 1 | X-1 | me | 1 | started |");
    expect(states(plan(more))).toEqual([[1, "started"]]);
  });

  it("reads a row by its leading number, a title after it or not", () => {
    const rows = [
      "| 1 Rye | a |",
      "| 2: Rye | b |",
      "| 3. Rye | c |",
      "| **4** | d |",
      "| 5x | e |",
      "| — | f |",
    ];
    expect(states(plan(table("| Slice | State |", ...rows)))).toEqual([
      [1, "a"],
      [2, "b"],
      [3, "c"],
      [4, "d"],
    ]);
  });

  it("gives a state without Markdown's marks", () => {
    const rows = ["| 1 | **merged** |", "| 2 | merged ✅ |", "| 3 | `held` |"];
    expect(states(plan(table("| Slice | State |", ...rows)))?.map(([, s]) => s)).toEqual([
      "merged",
      "merged",
      "held",
    ]);
  });

  it("takes only tables headed by the plan's kind", () => {
    expect(statusRows(plan(table("| # | Wave | State | Merge |", "| 1 | 1 | started | |")))).toBeNull();
    // A table of parts in a plan with no part.
    expect(statusRows(plan(table("| Part | Wave | State |", "| 1 | 1 | started |")))).toBeNull();
    const two = `${table("| Slice | State |", "| 1 | started |")}\n\n${table("| Item | State |", "| 7 | open |")}`;
    expect(states(plan(two))).toEqual([[1, "started"]]);
  });

  it("reads every slice table, each by its own columns, and rows a blank line cut from theirs", () => {
    const first = table("| Slice | State |", "| 1 | started |");
    const second = table("| Slice | Wave | State |", "| 2 | 3 | held |");
    expect(statusRows(plan(`${first}\n\n**Next.**\n\n${second}\n\n| 3 | 4 | open |`))).toEqual([
      { n: 1, state: "started", wave: null },
      { n: 2, state: "held", wave: 3 },
      { n: 3, state: "open", wave: 4 },
    ]);
  });

  it("reads CRLF line ends, and a heading with more than one space", () => {
    const text = plan(table("| Slice | State |", "| 1 | started |"));
    expect(states(text.replace(/\n/g, "\r\n"))).toEqual([[1, "started"]]);
    expect(states(text.replace("## Status", "##  Status"))).toEqual([[1, "started"]]);
  });

  it("takes no section and no table inside a fence, nor a heading in lower case", () => {
    const rows = table("| Slice | State |", "| 1 | started |");
    expect(statusRows(`# Plan\n\n\`\`\`\n## Status\n\n${rows}\n\`\`\`\n`)).toBeNull();
    expect(statusRows(plan(`\`\`\`\n${rows}\n\`\`\``))).toBeNull();
    expect(statusRows(plan(rows).replace("## Status", "## status"))).toBeNull();
    // A fenced heading doesn't end the section either.
    expect(states(plan(`\`\`\`\n## Sample\n\`\`\`\n\n${rows}`))).toEqual([[1, "started"]]);
  });

  it("takes no table under a later heading", () => {
    const later = plan("Idle.").replace("None.", table("| Slice | State |", "| 1 | started |"));
    expect(statusRows(later)).toBeNull();
  });

  it("is null with no table, no section or no plan", () => {
    expect(statusRows(plan("All done."))).toBeNull();
    expect(statusRows("# Plan\n")).toBeNull();
    expect(statusRows(null)).toBeNull();
  });
});

describe("slicesLeft", () => {
  const table = (rows) =>
    `# Plan\n\n## Status\n\n| Slice | Wave | State | Merge |\n| ----- | ---- | ----- | ----- |\n${rows}\n\n## Decisions\n\nx\n`;
  const sections = (n) =>
    Array.from({ length: n }, (_, i) => `## Slice ${i + 1}: S${i + 1}\n\nBody.\n`).join("\n");

  it("reads a slice cell by its leading number, title and all", () => {
    const text = table(
      "| 1 Vendor | 1 | merged | a |\n| 4 Chat | 3 | landed | b |\n| 5 Shell | 4 | open | |",
    );
    expect(slicesLeft(`${text}\n${sections(5)}`)).toEqual(["5"]);
  });

  it("counts a slice heading above the table's highest row as left, never one below it", () => {
    const text = table("| 3 | 2 | merged | a |\n| 4 | 2 | landed | b |");
    // Slices 1 and 2 were trimmed out of the table (status-trim); 5 was never listed.
    expect(slicesLeft(`${text}\n${sections(5)}`)).toEqual(["5"]);
    expect(slicesLeft(`${text}\n${sections(4)}`)).toEqual([]);
  });

  it("reads a slice cell with its title after a colon (RISA-1764)", () => {
    expect(slicesLeft(table("| 1: One | 1 | merged | a |\n| 2: Two | 2 | planned | |"))).toEqual(["2"]);
    expect(slicesLeft(table("| 1: One | 1 | merged | a |\n| 2: Two | 2 | merged | b |"))).toEqual([]);
  });

  it("reads a slice cell with its number and a full stop, as a landing counts them (RISA-4663)", () => {
    expect(slicesLeft(table("| 6. Six | 2 | landed | a |\n| 7. Seven | 3 | planned | |"))).toEqual(["7"]);
  });

  it("finishes a slice folded into another (RISA-4312)", () => {
    expect(slicesLeft(table("| 2 | 1 | merged | a |\n| 9 | 2 | folded into slice 2 | |"))).toEqual([]);
  });

  it("counts a stopped slice as finished, an open one as left (RISA-1819)", () => {
    expect(slicesLeft(table("| 1 | 1 | stopped | |\n| 2 | 1 | open | |"))).toEqual(["2"]);
  });

  it("finishes a no-op slice, and only one whose state opens with it (RISA-2548)", () => {
    const rows = [
      "| 4 | 1 | no-op (small-prompt rule) | |",
      "| 5 | 1 | No-op | |",
      "| 7 | 2 | planned, no-op later | |",
    ];
    expect(slicesLeft(table(rows.join("\n")))).toEqual(["7"]);
  });

  it("counts any other state as left, and a marked one as its word", () => {
    const rows = [
      "| 3 | 2 | not started | |",
      "| 4 | 2 | handed off | |",
      "| 5 | 2 | ✅ merged | x |",
      "| 6 | 2 | dropped | |",
      "| 7 | 2 | moved to x | |",
    ];
    expect(slicesLeft(table(rows.join("\n")))).toEqual(["3", "4"]);
  });

  it("reads a plan of parts, one the table never listed too (RISA-4686)", () => {
    const rows = ["landed", "done", "to do", "building"].map((s, i) => `| ${i + 1} | Lamp | 1 | ${s} | |`);
    const parts = plan(
      ["| Part | Title | Wave | State | Merge |", ...rows].join("\n"),
      [1, 2, 3, 4, 5],
      "Part",
    );
    expect(slicesLeft(parts)).toEqual(["3", "4", "5"]);
    expect(slicesLeft(parts.replace(/to do|building/g, "landed").replace("## Part 5", "## Notes"))).toEqual(
      [],
    );
  });

  it("is null with no table to read: unknown, not nothing left", () => {
    expect(slicesLeft("# Plan\n\n## Status\n\nAll done.\n")).toBeNull();
    expect(slicesLeft("# Plan\n")).toBeNull();
  });
});

describe("runsThrough", () => {
  it("reads run-through from _Status_ only", () => {
    expect(runsThrough(plan("**Landing mode: run everything through** (queued)."))).toBe(true);
    expect(runsThrough(plan("Landing mode: **run it through** (the user)."))).toBe(true);
    expect(runsThrough(plan("**Landing mode: ask before each landing.**"))).toBe(false);
    expect(runsThrough(plan("**Landing mode: land some automatically** (wave 1)."))).toBe(false);
    expect(runsThrough("# Plan\n\nLanding mode: run everything through\n")).toBe(false);
  });

  it("reads CRLF line ends, and no section inside a fence", () => {
    const text = plan("Landing mode: run it through.");
    expect(runsThrough(text.replace(/\n/g, "\r\n"))).toBe(true);
    expect(runsThrough("# Plan\n\n```\n## Status\n\nLanding mode: run it through\n```\n")).toBe(false);
  });
});

describe("openRows", () => {
  it("leaves the landed rows out of any table, and gives the open slices with their waves", () => {
    const rows = [
      "| 1 | 1 | landed | a |",
      "| 2 | 1 | **landed** | b |",
      "| 3. Rye | 2 | started | |",
      "| 4 | — | held | |",
    ];
    const items = table("| Item | State |", "| X-1 | landed |", "| X-2 | open |");
    const got = openRows(
      plan(`**Now:** idle.\n\n${table("| Slice | Wave | State | Merge |", ...rows)}\n\n${items}`),
    );
    expect(got?.open).toEqual([{ n: 3, wave: 2 }]);
    const text = got?.lines.join("\n") ?? "";
    expect(text).toMatch(/Now:[^]*3\. Rye[^]*\| 4 \|[^]*X-2/);
    expect(text).not.toMatch(/landed|Decisions/);
  });

  it("counts a slice by the table's first column alone", () => {
    const text = plan(table("| Wave | Slice | State |", "| 2 | 1 | started |"));
    expect(openRows(text)?.open).toEqual([]);
    expect(statusRows(text)).toBeNull();
  });

  it("is null with no section, a heading in lower case none", () => {
    expect(openRows("# Plan\n")).toBeNull();
    expect(openRows("# Plan\n\n## status\n\nx\n")).toBeNull();
  });
});

describe("fromUserLines", () => {
  const said = ['**From the user:** "Keep the rye crust."', '- 2026-12-02: "Bake 2 before 3."'];

  it("gives the user's lines word for word, and none with no _Status_", () => {
    expect(fromUserLines(plan(`${said.join("\n")}\n\n**Landing mode:** ask.`))).toEqual(said);
    expect(fromUserLines(plan(said.join("\n")).replace(/\n/g, "\r\n"))).toEqual(said);
    expect(fromUserLines("# Plan\n\n## Slice 1\n")).toEqual([]);
  });
});

describe("the writes", () => {
  const rows = [
    "| 1     | 1    | started | —     |",
    "| 2: Rye | 1   | started | —     |",
    "| 3     | 2    | —       | —     |",
  ];
  const text = plan(`**From the user:** rye.\n\n${table("| Slice | Wave | State   | Merge |", ...rows)}`);
  /** The lines of NEXT that TEXT doesn't have. @param {string} next */
  const changed = (next, from = text) => next.split("\n").filter((l) => !from.split("\n").includes(l));

  it("writes only the given rows, a titled one too, their columns kept", () => {
    const next = writeRows(text, [
      { n: 1, state: "merged", merge: "`0123456`" },
      { n: 2, state: "dropped", merge: "—" },
    ]);
    expect(changed(next)).toEqual([
      "| 1     | 1    | merged  | `0123456` |",
      "| 2: Rye | 1   | dropped | —     |",
    ]);
    expect(next.split("\n")).toHaveLength(text.split("\n").length);
  });

  it("writes a row after a blank line, and keeps CRLF line ends", () => {
    const crlf = text.replace("| 3 ", "\n| 3 ").replace(/\n/g, "\r\n");
    const next = writeRows(crlf, [{ n: 3, state: "started", merge: "—" }]);
    expect(changed(next, crlf)).toEqual(["| 3     | 2    | started | —     |\r"]);
  });

  it("puts a wave's line before the table, then replaces it, and changes nothing else", () => {
    const first = writeWaveLine(text, 1, "**Wave 1:** baked.");
    expect(changed(first)).toEqual(["**Wave 1:** baked."]);
    expect(first.indexOf("**Wave 1:**")).toBeLessThan(first.indexOf("| Slice"));
    const second = writeWaveLine(first, 1, "**Wave 1:** landed.");
    expect(changed(second, first)).toEqual(["**Wave 1:** landed."]);
    expect(second.split("\n")).toHaveLength(first.split("\n").length);
  });

  it("puts a wave's line at the section's end with no table, and leaves a plan with no _Status_", () => {
    expect(statusAt(writeWaveLine(plan("Idle."), 2, "**Wave 2:** baked."))?.body.trim()).toBe(
      "Idle.\n\n**Wave 2:** baked.",
    );
    expect(writeWaveLine("# Plan\n", 1, "x")).toBe("# Plan\n");
    expect(writeRows("# Plan\n", [{ n: 1, state: "x", merge: "y" }])).toBe("# Plan\n");
  });
});
