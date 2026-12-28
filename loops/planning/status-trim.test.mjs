// The status trim (loops/planning/status-trim.test.mjs): moving finished-wave history out of a
// plan's _Status_ (B-598).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { main, nextSlice, splitBlocks, statusBytes, trimStatus } from "./status-trim.ts";
import { fixesColumns, fixesPlan } from "./plan-copy.ts";
import { loadConfig } from "../config/config.ts";
import { sampleFoldersConfig } from "../test-support/config-fixture.mjs";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { runGroup, runShort, tempDir } from "../test-support/test-temp.mjs";
import { sliceRows, sliceSections } from "./slice-fields.ts";

/** The sample project's config: its trunk is main, and the repo has no dev (RISA-1419). */
const ELSEWHERE = loadConfig({ path: SAMPLE_CONFIG }).config;
/** The sample config with its plans in plans/, where these tests' repos keep them. */
const SAMPLE = { ...ELSEWHERE, paths: { ...ELSEWHERE.paths, plans: "plans" } };

const plan = (rows) => `# Plan: Fixes (x)

Topic \`fixes-x\`.

## Status

**Landing mode: run everything through** (land each green wave).

**Hand-off (2026-11-20, after the wave 1 landing).** Wave 1 landed as aaaa1111.

**Wave 1 (2026-11-19, this session).** Slices 1-3 started.

**Hand-off (2026-11-22, after the wave 2 landing).** The latest one.

**Hand-over (2026-11-21, mid-wave).** Open things:

- one open thing
- another

**Wave 3 (2026-11-22).** Slices 4 and 5 started.

**Later waves:** keep this.

- Gotchas: the table's columns stay.

| Slice | Item | State | Merge |
| ----- | ---- | ----- | ----- |
${rows}

## Wave 1

### Slice 1: one (B-1)

### Slice 2: two (B-2)

### Slice 3: three (B-3)

## Wave 2

### Slice 6: six (B-6)

## Wave 3

### Slice 4: four (B-4)

### Slice 5: five (B-5)
`;

const ROWS = [
  "| 1 | B-1 | merged | aaaa1111 |",
  "| 2 | B-2 | merged (note) | bbbb2222 (cafe0001) |",
  "| 3 | B-3 | handed off (no commits) | — |",
  "| 6 | B-6 | done (no commits) | — |",
  "| 4 | B-4 | merged | cccc3333 |",
  "| 5 | B-5 | started (opus) | — |",
].join("\n");
const LANDED = new Set(["aaaa1111", "bbbb2222"]);
const isLanded = (sha) => LANDED.has(sha);
const statusOf = (text) => /^## Status\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)[1];

describe("trimStatus on a fixes plan", () => {
  const before = plan(ROWS);
  const r = trimStatus(before, { topic: "fixes-x", isLanded, date: "2026-11-24" });
  const status = statusOf(r.plan);

  it("keeps the latest hand-off, the landing mode, the open rows and the other paragraphs", () => {
    expect(status).toContain("**Landing mode: run everything through**");
    expect(status).toContain("The latest one.");
    expect(status).toContain("**Wave 3 (2026-11-22).**");
    expect(status).toContain("**Later waves:** keep this.");
    expect(status).toContain("- Gotchas: the table's columns stay.");
    expect(status).toContain("| 4 | B-4 | merged | cccc3333 |");
    expect(status).toContain("| 5 | B-5 | started (opus) | — |");
    // Wave 2 has no merge SHA and the wave after it hasn't landed: unknown, so it stays.
    expect(status).toContain("| 6 | B-6 | done (no commits) | — |");
    expect(status).toContain("| Slice | Item | State | Merge |");
  });

  it("trims a plan with CRLF line ends the same, into LF alone (RISA-4925)", () => {
    const crlf = trimStatus(before.replace(/\n/g, "\r\n"), {
      topic: "fixes-x",
      isLanded,
      date: "2026-11-24",
    });
    expect(crlf.plan).toBe(r.plan);
    expect([crlf.rows, crlf.paragraphs]).toEqual([r.rows, r.paragraphs]);
  });

  it("moves the older hand-offs, the landed waves' paragraphs and rows, and a list after a colon", () => {
    for (const gone of ["after the wave 1 landing", "**Wave 1 (2026-11-19", "Hand-over", "one open thing"])
      expect(status).not.toContain(gone);
    for (const slice of ["| 1 |", "| 2 |", "| 3 |"]) expect(status).not.toContain(slice);
    expect(r.landedWaves).toEqual([1]);
    expect(r.rows).toBe(3);
    expect(r.paragraphs).toBe(4); // two hand-offs, the hand-over's list, Wave 1
  });

  it("writes the history newest first, with the moved rows under the plan's columns", () => {
    const h = r.history;
    expect(h).toMatch(/^# History: fixes-x\n/);
    expect(h).toContain("## Trimmed 2026-11-24");
    const order = ["Hand-over (2026-11-21", "one open thing", "Hand-off (2026-11-20", "Wave 1 (2026-11-19"];
    const at = order.map((s) => h.indexOf(s));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    const rows = h.split("\n").filter((l) => l.startsWith("|"));
    expect(rows[0]).toBe("| Slice | Item | State | Merge |");
    expect(rows.slice(2).map((l) => l.split("|")[1].trim())).toEqual(["3", "2", "1"]);
  });

  it("leaves a one-line pointer after the landing mode", () => {
    const blocks = splitBlocks(status);
    expect(blocks[0]).toMatch(/^\*\*Landing mode/);
    expect(blocks[1]).toContain("[`plans/fixes-x-history.md`](fixes-x-history.md)");
    expect(blocks[1].split("\n")).toHaveLength(1);
    expect(statusBytes(r.plan)).toBeLessThan(statusBytes(before));
  });

  it("leaves the plan below _Status_ alone", () => {
    expect(r.plan.slice(r.plan.indexOf("## Wave 1"))).toBe(before.slice(before.indexOf("## Wave 1")));
  });

  it("changes nothing on a rerun", () => {
    const again = trimStatus(r.plan, {
      topic: "fixes-x",
      historyText: r.history,
      isLanded,
      date: "2026-11-25",
    });
    expect(again.plan).toBe(r.plan);
    expect(again.history).toBe(r.history);
    expect(again.paragraphs + again.rows).toBe(0);
  });

  it("keeps the next slice number across the trim", () => {
    expect(nextSlice(before)).toBe(7);
    expect(nextSlice(r.plan, r.history)).toBe(7);
    // With the plan's slices gone, the history's rows still count.
    expect(nextSlice("# P\n\n## Status\n", r.history)).toBe(4);
  });

  it("numbers the next slice past the plan's headings and the history's rows, alone", () => {
    const plan = "# P\n\n## Wave 1\n\n### Slice 2: A\n\n#### Slice 5: B\n";
    const history = "# H\n\n| Slice | What |\n| ----- | ---- |\n| 9 | old |\n| x | not a row |\n";
    expect(nextSlice(plan)).toBe(6);
    expect(nextSlice(plan, history)).toBe(10);
    expect(nextSlice("# P\n", "")).toBe(1);
  });

  it("takes no fenced heading as a slice, numbering or cutting (RISA-2919)", () => {
    const fence = "````\n```\n## Slice 40: example\n````";
    expect(nextSlice(`# P\n\n## Slice 2: A\n\n${fence}\n`)).toBe(3);
    const plan = `# P\n\n## Status\n\n| Slice | State |\n| - | - |\n\n## Notes\n\n${fence}\n\n## Slice 2: A\n`;
    const history = "# H\n\n| Slice | State |\n| - | - |\n| 2 | merged |\n| 40 | merged |\n";
    const cut = trimStatus(plan, { topic: "fixes-s", historyText: history });
    expect(cut.slices).toBe(1);
    expect(cut.plan).toContain(fence);
  });

  it("puts a second trim's section above the first", () => {
    LANDED.add("cccc3333");
    try {
      const next = trimStatus(r.plan, {
        topic: "fixes-x",
        historyText: r.history,
        isLanded,
        date: "2026-11-30",
      });
      expect(next.rows).toBe(2); // slice 4, and 6 now that a later wave landed; 5 is still in flight
      expect(next.landedWaves).toEqual([2, 3]); // wave 1's rows are in the history now
      expect(statusOf(next.plan)).toContain("| 5 | B-5 | started (opus) | — |");
      expect(next.history.indexOf("## Trimmed 2026-11-30")).toBeLessThan(
        next.history.indexOf("## Trimmed 2026-11-24"),
      );
      expect(next.history.match(/^# History/gm)).toHaveLength(1);
      expect(next.plan.match(/fixes-x-history\.md`\]/g)).toHaveLength(1);
    } finally {
      LANDED.delete("cccc3333");
    }
  });
});

describe("a fixes plan's Status table keeps its header (B-807)", () => {
  const HEAD = ["| Slice | Item | State | Merge |", "| ----- | ---- | ----- | ----- |"];
  const headOf = (text) =>
    statusOf(text)
      .split("\n")
      .filter((l) => l.startsWith("|"));

  it("keeps the header and separator when every row moves out", () => {
    const all = new Set(["aaaa1111", "bbbb2222", "cccc3333", "dddd4444"]);
    const rows = ROWS.replace("| 3 | B-3 | handed off (no commits) | — |", "| 3 | B-3 | merged | dddd4444 |")
      .replace("| 6 | B-6 | done (no commits) | — |", "| 6 | B-6 | merged | dddd4444 |")
      .replace("| 5 | B-5 | started (opus) | — |", "| 5 | B-5 | merged | dddd4444 |");
    const r = trimStatus(plan(rows), {
      topic: "fixes-x",
      isLanded: (sha) => all.has(sha),
      date: "2026-11-26",
    });
    expect(r.rows).toBe(6);
    expect(headOf(r.plan)).toEqual(HEAD);
    expect(r.restored).toBe(false);
  });

  it("puts back an empty table a hand-written idle hand-over dropped, then changes nothing", () => {
    const idle = plan(ROWS).replace(/\| Slice[\s\S]*?\n\n(?=## Wave 1)/, "No slice in flight.\n\n");
    expect(headOf(idle)).toEqual([]);
    const r = trimStatus(idle, { topic: "fixes-x", isLanded, date: "2026-11-26" });
    expect(r.restored).toBe(true);
    expect(headOf(r.plan)).toEqual(HEAD);
    const blocks = splitBlocks(statusOf(r.plan));
    expect(blocks.at(-2)).toBe("No slice in flight.");
    const again = trimStatus(r.plan, { topic: "fixes-x", historyText: r.history, isLanded });
    expect(again.restored).toBe(false);
    expect(again.plan).toBe(r.plan);
  });

  it("takes the restored table's columns from the history's", () => {
    const history =
      "# History: fixes-y\n\n## Trimmed\n\n| Slice | Item | State | Merge | Note |\n| - | - | - | - | - |\n| 1 | B-1 | merged | abcd1234 | x |\n";
    const text = "# P\n\n## Status\n\nNo slice in flight.\n\n## Wave 1\n";
    const r = trimStatus(text, { topic: "fixes-y", historyText: history });
    expect(r).toMatchObject({ restored: true, paragraphs: 0, rows: 0, history });
    expect(r.plan).toBe(
      "# P\n\n## Status\n\nNo slice in flight.\n\n| Slice | Item | State | Merge | Note |\n| - | - | - | - | - |\n\n## Wave 1\n",
    );
  });
});

describe("a fixes plan's landed slice sections move to the history (RISA-2546)", () => {
  // Slice 1's row went to the history in an earlier trim; 2 is planned, unstarted, with no row (waves take
  // slices out of order); 3 and 4 are wave 1's, landed now; 5 is wave 2's, in flight.
  const text = `# Plan: fixes-s

Head.

## Status

| Slice | Wave | Item | State | Merge |
| ----- | ---- | ---- | ----- | ----- |
| 3 | 1 | B-3 | merged | aaaa1111 |
| 4 | 1 | B-4 | merged | aaaa1111 |
| 5 | 3 | B-5 | started | — |

## How to run this plan

- Gate.

## Slice 1: one

**Build (B-1):** one.

## Slice 2: planned

**Build (B-2):** not started.

## Slice 3: three

**Build (B-3):** three.

### A note

\`\`\`
## Slice 9: in a fence
\`\`\`

## Slice 4: four

**Build (B-4):** four.

## Slice 5: five

**Build (B-5):** five.
`;
  const history =
    "# History: fixes-s\n\n## Trimmed 2026-12-01\n\n| Slice | Wave | Item | State | Merge |\n| - | - | - | - | - |\n| 1 | 0 | B-1 | merged | — |\n";
  const isLanded = (sha) => sha === "aaaa1111";
  const r = trimStatus(text, { topic: "fixes-s", historyText: history, isLanded, date: "2026-12-07" });

  it("keeps the head, _Status_, How to run and the unlanded slices (a planned one with no row too), and moves the landed ones in order", () => {
    expect(r.slices).toBe(3);
    expect(r.plan).toContain("Head.");
    expect(r.plan).toContain("## How to run this plan\n\n- Gate.");
    expect(r.plan).toContain("| 5 | 3 | B-5 | started | — |");
    expect(r.plan.match(/^## Slice \d+/gm)).toEqual(["## Slice 2", "## Slice 5"]);
    const trimmed = r.history.slice(
      r.history.indexOf("## Trimmed 2026-12-07"),
      r.history.indexOf("## Trimmed 2026-12-01"),
    );
    expect(trimmed.match(/^### Slice \d+/gm)).toEqual(["### Slice 1", "### Slice 3", "### Slice 4"]);
    expect(trimmed).toContain("#### A note");
    expect(trimmed).toContain("## Slice 9: in a fence"); // a fence's text stays as it is
  });

  it("moves nothing more on a second trim, and numbers the next slice as before", () => {
    const again = trimStatus(r.plan, {
      topic: "fixes-s",
      historyText: r.history,
      isLanded,
      date: "2026-12-08",
    });
    expect(again).toMatchObject({ plan: r.plan, history: r.history, slices: 0, rows: 0, paragraphs: 0 });
    expect(nextSlice(r.plan, r.history)).toBe(nextSlice(text, history));
  });

  it("keeps a non-fixes plan's slices", () => {
    const other = trimStatus(text, { topic: "dash-s", historyText: history, isLanded, date: "2026-12-07" });
    expect(other.slices).toBe(0);
    expect(other.plan).toBe(text);
  });
});

describe("a landed wave's unmerged rows stay (RISA-1373)", () => {
  // Wave 1: slice 1 merged and landed, slice 2 stopped asking, slice 3 merged with no SHA.
  const rows = [
    "| 1 | B-1 | merged | aaaa1111 |",
    "| 2 | B-2 | stopped: denied command, asking | — |",
    "| 3 | B-3 | merged | — |",
    "| 6 | B-6 | started | — |",
    "| 4 | B-4 | started | — |",
    "| 5 | B-5 | started | — |",
  ].join("\n");

  it("moves only the merged rows and counts only them", () => {
    const r = trimStatus(plan(rows), { topic: "fixes-x", isLanded, date: "2026-12-01" });
    const status = statusOf(r.plan);
    expect(r.landedWaves).toEqual([1]);
    expect(status).toContain("| 2 | B-2 | stopped: denied command, asking | — |");
    expect(status).not.toContain("| 1 |");
    expect(status).not.toContain("| 3 |");
    expect(r.rows).toBe(2);
    expect(r.history).not.toContain("| 2 |");
  });

  it("a landed wave with one merged and one stopped row moves only the merged row", () => {
    const two = rows
      .split("\n")
      .filter((l) => !l.startsWith("| 3 "))
      .join("\n");
    const r = trimStatus(plan(two), { topic: "fixes-x", isLanded, date: "2026-12-01" });
    expect(r.rows).toBe(1);
    expect(statusOf(r.plan)).toContain("| 2 | B-2 | stopped: denied command, asking | — |");
    const again = trimStatus(r.plan, { topic: "fixes-x", historyText: r.history, isLanded });
    expect(again.rows).toBe(0);
    expect(again.plan).toBe(r.plan);
  });
});

describe("the newest landed wave's paragraph stays (RISA-1454)", () => {
  // Waves 83 and 84 both landed: wave 83's lead names wave 84 and says hand-off; wave 84's doesn't.
  const text = (extra = "") => `# Plan: Fixes (y)

## Status

**Landing mode: run everything through** (land each green wave).

**Wave 83 (2026-12-01): landed; hand-off: wave 84 next.** Wave 83's notes.

**Wave 84 (2026-12-01) landed, next: wave 85.** Next-wave notes:

- keep this note
${extra}
| Slice | Wave | Item | State | Merge |
| ----- | ---- | ---- | ----- | ----- |
| 1 | 83 | B-1 | merged | aaaa1111 |
| 2 | 84 | B-2 | merged | bbbb2222 |

## Slice 1: one (B-1)
`;

  it("keeps the Wave 84 paragraph and moves the Wave 83 one", () => {
    const r = trimStatus(text(), { topic: "fixes-y", isLanded, date: "2026-12-01" });
    const status = statusOf(r.plan);
    expect(r.landedWaves).toEqual([83, 84]);
    expect(status).toContain("**Wave 84 (2026-12-01) landed, next: wave 85.**");
    expect(status).toContain("- keep this note");
    expect(status).not.toContain("Wave 83 (2026-12-01)");
    expect(r.history).toContain("Wave 83's notes.");
    expect(r.history).not.toContain("Next-wave notes");
    expect(r.paragraphs).toBe(1);
  });

  it("keeps an idle hand-over dated later than both and moves both wave paragraphs", () => {
    const idle = "\n**Hand-over (2026-12-02, idle).** Nothing in flight.\n";
    const r = trimStatus(text(idle), { topic: "fixes-y", isLanded, date: "2026-12-02" });
    const status = statusOf(r.plan);
    expect(status).toContain("**Hand-over (2026-12-02, idle).**");
    expect(status).not.toContain("Wave 83 (2026-12-01)");
    expect(status).not.toContain("Wave 84 (2026-12-01)");
    expect(status).not.toContain("- keep this note");
    expect(r.paragraphs).toBe(3); // two wave paragraphs and the list after the colon
    expect(r.history.indexOf("Wave 84 (2026-12-01)")).toBeLessThan(r.history.indexOf("Wave 83 (2026-12-01)"));
  });
});

describe("an undated lead and older landed waves (RISA-1454, RISA-1950)", () => {
  const status = (body, rows) => `# Plan: Fixes (y)

## Status

${body}

| Slice | Wave | Item | State | Merge |
| ----- | ---- | ---- | ----- | ----- |
${rows}

## Slice 9: nine
`;

  it("keeps an undated idle hand-over after a dated landed wave's paragraph", () => {
    const text = status(
      "**Wave 15 (2026-12-06): landed.** Wave notes.\n\n**Idle hand-over:** Nothing in flight.",
      "| 1 | 15 | B-1 | merged | aaaa1111 |",
    );
    const r = trimStatus(text, { topic: "fixes-y", isLanded, date: "2026-12-07" });
    expect(statusOf(r.plan)).toContain("**Idle hand-over:**");
    expect(statusOf(r.plan)).not.toContain("Wave notes.");
    expect(r.history).toContain("Wave notes.");
  });

  it("moves an older wave's paragraph whose rows an earlier trim moved", () => {
    const text = status(
      "**Wave 18 (2026-12-01): landed.** Old notes.\n\n**Wave 19 (2026-12-04): landed.** New notes.",
      "| 2 | 19 | B-2 | merged | aaaa1111 |",
    );
    const history =
      "# History: fixes-y\n\n## Trimmed 2026-12-02\n\n| Slice | Wave | Item | State | Merge |\n| - | - | - | - | - |\n| 1 | 18 | B-1 | merged | bbbb2222 |\n";
    const r = trimStatus(text, { topic: "fixes-y", historyText: history, isLanded, date: "2026-12-05" });
    expect(statusOf(r.plan)).toContain("New notes.");
    expect(statusOf(r.plan)).not.toContain("Old notes.");
  });

  it("moves an older landed wave's bullet and keeps the rest as one tight list", () => {
    const list = [
      "- first bullet",
      "- **Wave 25** (2026-12-02): landed.",
      "- **Wave 26** (2026-12-03): landed.",
      "  more on 26",
      "- last bullet",
    ].join("\n");
    const text = status(`**Waves:** by wave.\n\n${list}`, "| 3 | 26 | B-3 | merged | aaaa1111 |");
    const r = trimStatus(text, { topic: "fixes-y", isLanded, date: "2026-12-05" });
    expect(statusOf(r.plan)).toContain(
      "- first bullet\n- **Wave 26** (2026-12-03): landed.\n  more on 26\n- last bullet",
    );
    expect(statusOf(r.plan)).not.toContain("Wave 25");
    expect(r.history).toContain("- **Wave 25** (2026-12-02): landed.");
  });

  it("moves a landed wave's lone bullet, a list an earlier trim cut to one", () => {
    const text = status(
      "**Waves:** by wave.\n\n- **Wave 26** (2026-12-03): landed.\n\n**Wave 27 (2026-12-04): landed.** Newest.",
      "| 3 | 27 | B-3 | merged | aaaa1111 |",
    );
    const r = trimStatus(text, { topic: "fixes-y", isLanded, date: "2026-12-05" });
    expect(statusOf(r.plan)).not.toContain("Wave 26");
    expect(statusOf(r.plan)).toContain("Newest.");
    expect(r.history).toContain("- **Wave 26** (2026-12-03): landed.");
  });
});

describe("fences nest as headingsOf reads them (RISA-2945)", () => {
  const nested = "````md\n```\n## x\n\n```\n````";

  it("keeps a heading inside a nested fence undeepened in a cut slice", () => {
    const text = `# P\n\n## Status\n\n| Slice | State |\n| - | - |\n\n## Slice 1: one\n\n${nested}\n`;
    const history = "# H\n\n| Slice | State |\n| - | - |\n| 1 | merged |\n";
    const r = trimStatus(text, { topic: "fixes-s", historyText: history });
    expect(r.slices).toBe(1);
    expect(r.history).toContain("### Slice 1: one");
    expect(r.history).toContain(nested);
  });

  it("keeps a nested fence with a blank line inside one block", () => {
    expect(splitBlocks(`a\n\n${nested}\n\nb`)).toEqual(["a", nested, "b"]);
  });
});

describe("trimStatus elsewhere", () => {
  it("moves only hand-offs in a plan that isn't a fixes plan", () => {
    const r = trimStatus(plan(ROWS).replace("fixes-x", "feature"), { topic: "feature", isLanded });
    const status = statusOf(r.plan);
    expect(status).toContain("**Wave 1 (2026-11-19");
    expect(status).toContain("| 1 | B-1 | merged | aaaa1111 |");
    expect(status).not.toContain("after the wave 1 landing");
    expect(status).toContain("The latest one.");
    expect(r.rows).toBe(0);
  });

  it("ranks hand-offs on the same date by the wave they name", () => {
    const text = plan(ROWS)
      .replace("2026-11-20, after the wave 1", "2026-11-22, after the wave 3")
      .replace("2026-11-21, mid-wave", "2026-11-19, mid-wave");
    const status = statusOf(trimStatus(text, { topic: "feature" }).plan);
    expect(status).toContain("after the wave 3 landing");
    expect(status).not.toContain("The latest one.");
  });

  it("does nothing with one hand-off and no landed wave", () => {
    const text =
      "# P\n\n## Status\n\n**Hand-off (2026-11-24).** Only one.\n\n| Slice | Item | State | Merge |\n| - | - | - | - |\n\n## Slice 1: a\n";
    const r = trimStatus(text, { topic: "fixes-y" });
    expect(r.plan).toBe(text);
    expect(r.history).toBe("");
    expect(r.restored).toBe(false);
  });

  it("puts back no table in a plan that isn't a fixes plan", () => {
    const text = "# P\n\n## Status\n\n**Hand-off (2026-11-24).** Only one.\n\n## Slice 1: a\n";
    expect(trimStatus(text, { topic: "feature" })).toMatchObject({ plan: text, restored: false });
  });

  it("keeps a fenced block whole", () => {
    expect(splitBlocks("a\n\n```sh\nx\n\ny\n```\n\nb")).toEqual(["a", "```sh\nx\n\ny\n```", "b"]);
  });
});

describe("the CLI", () => {
  let repo;
  let prd;
  const g = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" }).trim();
  const cli = async (...argv) => {
    const out = [];
    const opts = typeof argv.at(-1) === "object" ? argv.pop() : {};
    const code = await main([...argv, "--repo", repo], {
      config: SAMPLE,
      // The sample project's config sets no docBudget hook: no budget lines.
      env: { ...process.env, RISA_CONFIG: SAMPLE_CONFIG },
      out: (s) => out.push(s),
      err: (s) => out.push(s),
      ...opts,
    });
    return { code, out: out.join("\n") };
  };
  const planFile = () => join(repo, "plans", "fixes-x-plan.md");
  const historyFile = () => join(repo, "plans", "fixes-x-history.md");

  it("refuses with one line, nothing written, when the repo's config doesn't load", async () => {
    const bad = join(repo, "bad.json");
    writeFileSync(bad, "{ not json");
    const before = readFileSync(planFile(), "utf8");
    const r = await cli("fixes-x", { config: undefined, env: { ...process.env, RISA_CONFIG: bad } });
    rmSync(bad);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/^status-trim: nothing trimmed, as .* config doesn't load: .*bad\.json/);
    expect(readFileSync(planFile(), "utf8")).toBe(before);
  });

  beforeAll(() => {
    repo = tempDir("status-trim-");
    g("init", "-q", "-b", "main");
    g("config", "user.email", "t@example.com");
    g("config", "user.name", "t");
    mkdirSync(join(repo, "plans"));
    writeFileSync(join(repo, "a"), "1");
    g("add", "-A");
    g("commit", "-q", "-m", "one");
    const landed = g("rev-parse", "--short=8", "HEAD");
    g("checkout", "-q", "-b", "prd/fixes-x");
    writeFileSync(join(repo, "a"), "2");
    g("commit", "-q", "-am", "two");
    const open = g("rev-parse", "--short=8", "HEAD");
    prd = open;
    const rows = ROWS.replace("aaaa1111", landed)
      .replace("bbbb2222 (cafe0001)", landed)
      .replace("cccc3333", open);
    writeFileSync(planFile(), plan(rows));
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it("a dry run writes nothing", async () => {
    const before = readFileSync(planFile(), "utf8");
    const r = await cli("fixes-x", "--dry-run");
    expect(r.code).toBe(0);
    expect(r.out).toContain("would move 4 paragraph(s) and 3 row(s)");
    expect(readFileSync(planFile(), "utf8")).toBe(before);
    expect(existsSync(historyFile())).toBe(false);
  });

  it("finds landed waves in a trunk named main, with no dev; --base overrides (RISA-1419)", async () => {
    expect(() => g("rev-parse", "--verify", "-q", "dev")).toThrow();
    const before = readFileSync(planFile(), "utf8");
    // With no --base: the config's trunk, main, holds wave 1's SHAs but not slice 4's.
    const r = await cli("fixes-x", "--dry-run");
    expect(r.out).toContain(
      "would move 4 paragraph(s) and 3 row(s) to plans/fixes-x-history.md; landed waves 1",
    );
    // --base naming the PRD branch, which holds slice 4's too: waves 2 and 3 land as well.
    const wide = await cli("fixes-x", "--dry-run", "--base", prd);
    expect(wide.out).toContain("and 5 row(s) to plans/fixes-x-history.md; landed waves 1, 2, 3");
    // --base naming a ref without them: nothing lands.
    const none = await cli("fixes-x", "--dry-run", "--base", "no-such-ref");
    expect(none.out).toContain("3 paragraph(s) and 0 row(s)");
    // A trunk of dev (the fixture project's) that the repo hasn't: nothing lands either.
    const fixture = { ...SAMPLE, branches: { ...SAMPLE.branches, trunk: "dev" } };
    expect((await cli("fixes-x", "--dry-run", { config: fixture })).out).toContain("and 0 row(s)");
    expect(readFileSync(planFile(), "utf8")).toBe(before);
  });

  it("writes both files, formatted, then a rerun changes nothing", async () => {
    const r = await cli("fixes-x", "--date", "2026-11-24", "--base", "main");
    expect(r.code).toBe(0);
    expect(r.out).toContain("moved 4 paragraph(s) and 3 row(s) to plans/fixes-x-history.md; landed waves 1");
    const plan1 = readFileSync(planFile(), "utf8");
    const history1 = readFileSync(historyFile(), "utf8");
    expect(plan1).toMatch(/^\| 5 {5}\| B-5 {2}\| started \(opus\) +\| — +\|$/m); // Prettier realigned the table
    expect(history1).toContain("## Trimmed 2026-11-24");
    const again = await cli("fixes-x", "--date", "2026-11-25", "--base", "main");
    expect(again.out).toContain("nothing to move");
    expect(readFileSync(planFile(), "utf8")).toBe(plan1);
    expect(readFileSync(historyFile(), "utf8")).toBe(history1);
  });

  it("keeps the table's header when it moves every row, and puts back a dropped one", async () => {
    const file = join(repo, "plans", "fixes-z-plan.md");
    const landed = g("rev-parse", "--short=8", "main");
    writeFileSync(
      file,
      plan(`| 1 | B-1 | merged | ${landed} |`)
        .replace("fixes-x", "fixes-z")
        .replace(/\*\*Wave 3[^\n]*\n\n/, ""),
    );
    const r = await cli("fixes-z", "--date", "2026-11-26", "--base", "main");
    expect(r.code).toBe(0);
    expect(r.out).toContain("1 row(s)");
    const head = (text) =>
      statusOf(text)
        .split("\n")
        .filter((l) => l.startsWith("|"));
    expect(head(readFileSync(file, "utf8"))).toEqual([
      "| Slice | Item | State | Merge |",
      "| ----- | ---- | ----- | ----- |",
    ]);
    // An idle hand-over written by hand drops it: the next trim puts it back, formatted.
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(/\| Slice[^\n]*\n\|[^\n]*\n/, "No slice in flight.\n"),
    );
    const dry = await cli("fixes-z", "--dry-run");
    expect(dry.out).toContain("_Status_ has no slice table: would put back an empty one");
    expect(head(readFileSync(file, "utf8"))).toEqual([]);
    const fix = await cli("fixes-z");
    expect(fix.out).toContain("_Status_ has no slice table: put back an empty one; commit the plan");
    expect(head(readFileSync(file, "utf8"))).toEqual([
      "| Slice | Item | State | Merge |",
      "| ----- | ---- | ----- | ----- |",
    ]);
    expect((await cli("fixes-z")).out).toContain("nothing to move");
  });

  it("trims unformatted and says so with no Prettier to be found (RISA-1023)", async () => {
    const file = join(repo, "plans", "fixes-w-plan.md");
    const text = plan(ROWS).replace("fixes-x", "fixes-w");
    writeFileSync(file, text);
    const r = await cli("fixes-w", "--date", "2026-11-24", "--base", "main", { prettier: async () => null });
    expect(r.code).toBe(0);
    expect(r.out).toContain("formatting skipped");
    expect(r.out).toContain("3 paragraph(s) and 0 row(s)"); // two hand-offs and a list; no SHA here is in main
    const want = trimStatus(text, { topic: "fixes-w", date: "2026-11-24" });
    expect(readFileSync(file, "utf8")).toBe(want.plan);
    expect(readFileSync(join(repo, "plans", "fixes-w-history.md"), "utf8")).toBe(want.history);
  });

  it("reports 1 row when a landed wave's other slice stopped unmerged (RISA-1373)", async () => {
    const file = join(repo, "plans", "fixes-v-plan.md");
    const landed = g("rev-parse", "--short=8", "main");
    writeFileSync(
      file,
      plan(`| 1 | B-1 | merged | ${landed} |\n| 2 | B-2 | stopped: denied command, asking | — |`).replace(
        "fixes-x",
        "fixes-v",
      ),
    );
    const r = await cli("fixes-v", "--date", "2026-12-01", "--base", "main");
    expect(r.code).toBe(0);
    expect(r.out).toContain("and 1 row(s) to plans/fixes-v-history.md; landed waves 1");
    expect(statusOf(readFileSync(file, "utf8"))).toMatch(
      /^\| 2 +\| B-2 +\| stopped: denied command, asking/m,
    );
  });

  it("trims a plan kept where paths.plans says, its history beside it, and names both paths", async () => {
    mkdirSync(join(repo, "work/plans"), { recursive: true });
    const file = join(repo, "work/plans/fixes-u-plan.md");
    writeFileSync(file, plan(ROWS).replace("fixes-x", "fixes-u"));
    const r = await cli("fixes-u", "--base", "main", { config: ELSEWHERE });
    expect(r.code).toBe(0);
    expect(r.out).toContain("to work/plans/fixes-u-history.md");
    expect(readFileSync(file, "utf8")).toContain("[`work/plans/fixes-u-history.md`](fixes-u-history.md)");
    expect(existsSync(join(repo, "work/plans/fixes-u-history.md"))).toBe(true);
    // The same plan with the config naming plans/: not there.
    const none = await cli("fixes-u", "--base", "main");
    expect(none).toEqual({ code: 1, out: `status-trim: no plans/fixes-u-plan.md in ${repo}` });
  });

  it("--next counts the plan and its history", async () => {
    const r = await cli("fixes-x", "--next");
    expect(r).toEqual({ code: 0, out: "7" });
  });

  it("refuses a missing plan or a bad topic", async () => {
    expect((await cli("nope")).code).toBe(1);
    expect((await cli("Bad Topic")).code).toBe(2);
  });
});

// RISA-2720: a doc over its budget shows at the trim, before the landing queue. The hook
// here, as land runs it (`land TRUNK --head HEAD --repo REPO`), budgets docs/x.md at 10 B.
describe("the CLI reads the doc budget on the tip", () => {
  let dir;
  let repo;
  let env;
  const g = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" }).trim();
  const cli = async (...argv) => {
    const out = [];
    const code = await main([...argv, "--repo", repo, "--base", "main"], {
      config: SAMPLE,
      env,
      prettier: async () => null,
      out: (s) => out.push(s),
      err: (s) => out.push(s),
    });
    return { code, out: out.join("\n") };
  };
  const docAt = (text) => {
    writeFileSync(join(repo, "docs", "x.md"), text);
    g("commit", "-qam", "docs");
  };

  beforeAll(() => {
    dir = tempDir("status-trim-budget-");
    repo = join(dir, "repo");
    const hook = join(dir, "budget.sh");
    writeFileSync(
      hook,
      [
        's=$(git -C "$6" cat-file -s "$4:docs/x.md")',
        '[ "$s" -le 10 ] || { echo "docs/x.md: $s B, over its 10 B"; exit 1; }',
        "",
      ].join("\n"),
    );
    const config = sampleFoldersConfig(join(dir, "config"));
    const raw = JSON.parse(readFileSync(config, "utf8"));
    raw.hooks = { ...raw.hooks, docBudget: `sh ${hook}` };
    writeFileSync(config, JSON.stringify(raw));
    env = { ...process.env, RISA_CONFIG: config };
    mkdirSync(join(repo, "docs"), { recursive: true });
    mkdirSync(join(repo, "plans"));
    g("init", "-q", "-b", "main");
    g("config", "user.email", "t@example.com");
    g("config", "user.name", "t");
    writeFileSync(join(repo, "docs", "x.md"), "short\n");
    g("add", "-A");
    g("commit", "-q", "-m", "one");
    g("checkout", "-q", "-b", "prd/fixes-x");
    writeFileSync(join(repo, "plans", "fixes-x-plan.md"), plan(ROWS));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("prints no budget line within the budget", async () => {
    const r = await cli("fixes-x", "--dry-run");
    expect(r.code).toBe(0);
    expect(r.out).not.toMatch(/budget/);
  });

  it("warns, naming the doc, its size and its budget, when the tip's doc is over it", async () => {
    docAt("far too long for ten bytes\n");
    const r = await cli("fixes-x", "--dry-run");
    expect(r.code).toBe(0);
    expect(r.out).toContain("docs/x.md: 27 B, over its 10 B");
    expect(r.out).toContain("warning: the tip grows a doc past its budget");
    docAt("short\n");
  });

  // RISA-2764: a config that fails to load warns after the trim, never throws past it.
  it("warns and keeps the trim's exit code when the budget hook's config won't load", async () => {
    const bad = join(dir, "bad.json");
    writeFileSync(bad, "{ not json");
    const saved = env;
    env = { ...process.env, RISA_CONFIG: bad };
    try {
      const r = await cli("fixes-x");
      expect(r.code).toBe(0);
      expect(r.out).toContain("warning: the doc budget wasn't read");
      expect(existsSync(join(repo, "plans", "fixes-x-history.md"))).toBe(true);
    } finally {
      env = saved;
    }
  });

  // RISA-3212: land reads an unsynced tip's merge with the trunk; so does the trim.
  it("reads the tip's merge with the trunk when the trunk moved on", async () => {
    g("checkout", "-q", "main");
    docAt("far too long for ten bytes\n");
    g("checkout", "-q", "-b", "shrunk");
    g("checkout", "-q", "main");
    docAt("short\n");
    g("checkout", "-q", "shrunk");
    const r = await cli("fixes-x", "--dry-run");
    expect(r.out).toContain("the doc budget reads the tip's merge with main");
    expect(r.out).not.toContain("warning");
    // The branch growing it itself still warns, on the merge.
    g("checkout", "-q", "-b", "grown", "main");
    docAt("again far too long for ten\n");
    g("checkout", "-q", "main");
    writeFileSync(join(repo, "other"), "1");
    g("add", "other");
    g("commit", "-qm", "other");
    g("checkout", "-q", "grown");
    const grown = await cli("fixes-x", "--dry-run");
    expect(grown.out).toContain("warning: the merge with main grows a doc past its budget");
  });
});

describe("a plan of parts (RISA-4686)", () => {
  it("moves its older hand-offs only: a landed wave keeps every row and every section", () => {
    const repo = tempDir("status-trim-parts-");
    const g = (...a) => runShort("git", ["-C", repo, ...a], { encoding: "utf8" }).stdout.trim();
    g("init", "-q", "-b", "main");
    g("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "base");
    const sha = g("rev-parse", "--short=8", "HEAD");
    const rows = `| 1 | Lamp | 1 | landed | ${sha} |\n| 2 | Wick | 2 | to do | |`;
    const sections = "## Part 1: Lamp\n\nOne.\n\n## Part 2: Wick\n\nTwo.\n";
    mkdirSync(join(repo, "work/plans"), { recursive: true });
    writeFileSync(
      join(repo, "work/plans/lamp-plan.md"),
      `# Plan: lamp\n\n## Status\n\n**Hand-off (2026-12-01).** The old one.\n\n**Hand-off (2026-12-02).** The latest.\n\n| Part | Title | Wave | State | Merge |\n| - | - | - | - | - |\n${rows}\n\n${sections}`,
    );
    const env = { ...process.env, RISA_CONFIG: SAMPLE_CONFIG };
    const r = runGroup(
      "node",
      [new URL("./status-trim.ts", import.meta.url).pathname, "lamp", "--repo", repo],
      {
        encoding: "utf8",
        env,
      },
    );
    expect(r.status).toBe(0);
    const after = readFileSync(join(repo, "work/plans/lamp-plan.md"), "utf8");
    expect(after).not.toContain("The old one.");
    expect(sliceRows(after).map((x) => x.slice)).toEqual([1, 2]);
    expect(sliceSections(after).map((x) => x.n)).toEqual([1, 2]);
  });
});

describe("a fix topic's plan a builder ran (RISA-4689)", () => {
  const landedShas = new Set(["aaaa1111", "bbbb2222"]);
  const opts = (historyText = "") => ({
    topic: "fixes-x",
    historyText,
    isLanded: (sha) => landedShas.has(sha),
    date: "2026-12-20",
    columns: () => fixesColumns(SAMPLE, "fixes-x"),
  });
  const PART_HEAD = "| Part | Title | Wave | State | Merge |\n| - | - | - | - | - |";
  const skeleton = fixesPlan(SAMPLE, "fixes-x");
  /** The skeleton with its empty table replaced by a builder's ROWS, and SECTIONS at the end. */
  const builderPlan = (rows, sections) =>
    `${skeleton.replace(/\| Slice[^\n]*\n\|[^\n]*/, () => `${PART_HEAD}\n${rows}`)}\n${sections}`;
  const tableHead = (text) =>
    statusOf(text)
      .split("\n")
      .find((l) => l.startsWith("|"))
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());
  const landed = builderPlan(
    "| 1 | One | 1 | landed | aaaa1111 |\n| 2 | Two | 1 | landed | |",
    "## Part 1: One (SAM-1)\n\nONE\n\n## Part 2: Two (SAM-2)\n\nTWO\n",
  );

  it("moves a landed batch's rows and sections, and the table is the skeleton's again", () => {
    const r = trimStatus(landed, opts());
    expect(r).toMatchObject({ rows: 2, slices: 2, landedWaves: [1] });
    expect(sliceSections(r.plan)).toEqual([]);
    expect(r.history).toContain("### Part 1: One (SAM-1)");
    expect(r.history).toContain("| Part | Title | Wave | State | Merge |");
    expect(tableHead(r.plan)).toEqual(tableHead(skeleton));
    const again = trimStatus(r.plan, opts(r.history));
    expect(again).toMatchObject({ plan: r.plan, history: r.history, restored: false });
    // The next orchestrator's run goes on from it: a slice row landed there is trimmed by its Wave.
    const next = nextSlice(r.plan, r.history, true);
    expect(next).toBe(3);
    const sep = statusOf(r.plan)
      .split("\n")
      .filter((l) => l.startsWith("|"))[1];
    const row = `| ${next} | 2 | SAM-3 | opus | merged | bbbb2222 |`;
    const ran = `${r.plan.replace(sep, () => `${sep}\n${row}`)}\n## Slice ${next}: Three\n\nTHREE\n`;
    const after = trimStatus(ran, opts(r.history));
    expect(after).toMatchObject({ rows: 1, slices: 1, landedWaves: [2] });
    expect(tableHead(after.plan)).toEqual(tableHead(skeleton));
  });

  it("takes the newest slice table's header from the history before the skeleton's", () => {
    const history =
      "# History: fixes-x\n\n## Trimmed\n\n| Part | Title | Wave | State | Merge |\n| - | - | - | - | - |\n| 8 | P | 4 | landed | |\n\n## Trimmed\n\n| Slice | Wave | Item | State | Merge |\n| - | - | - | - | - |\n| 7 | 3 | SAM-9 | merged | abcd1234 |\n";
    const r = trimStatus(landed, opts(history));
    expect(tableHead(r.plan)).toEqual(["Slice", "Wave", "Item", "State", "Merge"]);
  });

  it("keeps the row and section of a part not landed, under its own header", () => {
    const text = builderPlan(
      "| 1 | One | 1 | landed | aaaa1111 |\n| 2 | Two | 2 | done | cccc3333 |\n| 3 | Three | 2 | to do | |",
      "## Part 1: One\n\n## Part 2: Two\n\n## Part 3: Three\n",
    );
    const r = trimStatus(text, opts());
    expect(tableHead(r.plan)).toEqual(["Part", "Title", "Wave", "State", "Merge"]);
    expect(sliceRows(r.plan).map((x) => x.slice)).toEqual([2, 3]);
    expect(sliceSections(r.plan).map((x) => x.n)).toEqual([2, 3]);
  });

  it("gives an emptied table of parts its slice header back when the last part was put back by hand", () => {
    const text = builderPlan("", "").replace(`${PART_HEAD}\n`, `${PART_HEAD}\n\n`);
    const r = trimStatus(text, opts());
    expect(r.restored).toBe(true);
    expect(tableHead(r.plan)).toEqual(tableHead(skeleton));
  });

  // RISA-4721: caretook's rows went by hand, so 168 landed sections stayed in its plan.
  it("moves a section with no row once the trunk has its slice, and a landed wave's with none left", () => {
    const text = `${landed}
## Wave 1

ONE-NOTE

## Slice 4: Four

FOUR

## Wave 2

TWO-NOTE

## Slice 5: Five

FIVE
`;
    const r = trimStatus(text, {
      ...opts("## Trimmed\n\n| Part | Wave |\n| - | - |\n| 9 | 2 |\n"),
      inTrunk: new Set([4]),
    });
    expect(r).toMatchObject({ slices: 3, waves: 1 });
    expect(r.history).toContain("### Slice 4: Four\n\nFOUR");
    expect(r.history).toContain("### Wave 1\n\nONE-NOTE");
    expect(r.plan).not.toMatch(/FOUR|ONE-NOTE/);
    expect(r.plan).toContain("## Wave 2\n\nTWO-NOTE\n\n## Slice 5: Five\n\nFIVE");
  });

  it("reads the landed slices from the trunk's own commits of the topic", async () => {
    const repo = join(tempDir("status-trim-trunk-"), "repo");
    const git = (...a) => {
      const r = runShort("git", ["-C", repo, ...a], { encoding: "utf8" });
      if (r.status !== 0) throw new Error(r.stderr);
    };
    const commit = (subject) => git("commit", "-q", "--allow-empty", "-m", subject);
    mkdirSync(repo);
    git("init", "-q", "-b", "main");
    commit("fix(fixes-x): four (slice 4, SAM-4)");
    commit("fix(fixes-y): five (slice 5, SAM-5)");
    commit("fix(fixes-x): another run's six (slice 6, SAM-99)");
    commit("fix(fixes-x): another run's eight (slice 8, SAM-98)");
    git("checkout", "-q", "-b", "prd/fixes-x");
    commit("fix(fixes-x): seven, not landed (slice 7, SAM-7)");
    mkdirSync(join(repo, "plans"));
    const file = join(repo, "plans", "fixes-x-plan.md");
    const sections = [4, 5, 6, 7].map((n) => `## Slice ${n}: S (SAM-${n})\n\nTEXT\n`);
    const part = "## Part 8: P (SAM-8)\n\nTEXT\n";
    writeFileSync(file, `${skeleton}\n${sections.join("\n")}\n${part}`);
    const quiet = { config: SAMPLE, prettier: async () => null, out: () => {}, err: () => {} };
    expect(await main(["fixes-x", "--repo", repo, "--base", "main"], quiet)).toBe(0);
    expect(sliceSections(readFileSync(file, "utf8")).map((s) => s.n)).toEqual([5, 6, 7]);
    expect(readFileSync(file, "utf8")).toContain("## Part 8: P (SAM-8)");
  });

  it("numbers on past the highest, whichever kind holds it", () => {
    const history = "## Trimmed\n\n| Slice | Wave |\n| - | - |\n| 9 | 1 |\n";
    expect(nextSlice(landed, history, true)).toBe(10);
    expect(nextSlice(history, landed.replaceAll("| 2 | Two", "| 12 | Two"), true)).toBe(13);
  });
});
