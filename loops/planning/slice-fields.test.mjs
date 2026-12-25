// The slice fields parser, through its exports and its command line.
import { execFileSync, spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { runGroup } from "../test-support/test-temp.mjs";
import {
  formatFields,
  lineAnchors,
  mergedSlices,
  opusReason,
  planKind,
  parseFieldsLine,
  sliceFields,
  sliceRows,
  sliceSections,
  splitList,
} from "./slice-fields.ts";

const CLI = new URL("./slice-fields.ts", import.meta.url).pathname;

const plan = `# Plan: Example

## Status

Slice 1 is ready.

## Slice 1: Everything given

Stack: yes · Reads: docs/loops.md, AGENTS.md (all of it, once) · Tests: unit, e2e:invites

**What to build:** …

## Slice 2: Nothing given

**What to build:** …

## Slice 3: Some given, other separators

Reads: handbook/sync.md; tests: component

## Slice 4: Malformed

Stack: maybe · Colour: blue · Tests:

## Slice 5: Fields after the text are not fields

Some text first.

Stack: yes

## Slice 6: Blocked by

Stack: no · Reads: none · Tests: unit · Blocked by: slice 3, 4

## Slice 7: Blocked by, other forms

Stack: no · Tests: unit · blocked  BY: none · Colour: blue

## Slice 8: Blocked by, malformed

Blocked by: 2, later · Stack: no · Reads: none · Tests: unit

## Slice 21: Blocked by none, with a note

Stack: no · Reads: none · Tests: unit · Blocked by: none (slice 3 landed another way)

## Slice 10: Check

Stack: no · Reads: plans/fixes-rules.md · Tests: unit · Blocked by: none · Check: loops/x.test.mjs

## Slice 22: Tests none

Stack: no · Reads: none · Tests: none

## Slice 15: Check none with a note

Stack: no · Reads: none · Tests: unit · Check: none (Markdown only: pnpm docs:budget)

## Slice 16: Check a command

Stack: no · Reads: none · Tests: unit · Check: pnpm docs:budget

## Slice 17: Check files with a note

Stack: no · Reads: none · Tests: unit · Check: a.test.mjs (new), b.test.mjs

## Slice 18: Check a command with a subshell

Stack: no · Reads: none · Tests: unit · Check: pnpm format:check && (pnpm docs:budget)

## Slice 19: Check a backticked command

Stack: no · Reads: none · Tests: unit · Check: \`pnpm exec tsc --noEmit\`

## Slice 20: Check backticked files

Stack: no · Reads: none · Tests: unit · Check: \`loops/x.test.mjs\`, \`loops/y.test.mjs\` (new)

## Slice 13: Sonnet

Stack: no · Reads: none · Tests: unit · Check: loops/y.test.mjs · Model: Sonnet

## Slice 14: Haiku is a helper's model

Stack: no · Reads: none · Tests: unit · Model: haiku

## Slice 12: Two digits

Stack: no | Reads: none | Tests: integration
`;

describe("sliceFields", () => {
  it("reads a Stack value with a note as its yes or no (RISA-3451)", () => {
    const stack = (/** @type {string} */ v) =>
      sliceFields(`## Slice 1: x\n\nStack: ${v} · Reads: none · Tests: unit\n`, 1);
    expect(stack("yes (needs the hub)")).toMatchObject({ stack: true, warnings: [] });
    expect(stack("no (docs only)")).toMatchObject({ stack: false, warnings: [] });
    const maybe = stack("maybe");
    expect(maybe.stack).toBe(false);
    expect(maybe.warnings).toHaveLength(1);
  });

  it("reads the real slice past a fenced slice heading (RISA-2919)", () => {
    const text = "```\n### Slice 1: example\n\nStack: no\n```\n\n## Slice 1: real\n\nStack: yes\n";
    expect(sliceFields(text, 1).stack).toBe(true);
  });

  it("reads all three fields", () => {
    const f = sliceFields(plan, 1);
    expect(f).toMatchObject({
      found: true,
      stack: true,
      reads: ["docs/loops.md", "AGENTS.md (all of it, once)"],
      readsText: "docs/loops.md, AGENTS.md (all of it, once)",
      tests: ["unit", "e2e:invites"],
      missing: [],
      warnings: [],
    });
  });

  it("defaults every missing field, with a warning each", () => {
    const f = sliceFields(plan, 2);
    expect(f).toMatchObject({ found: true, stack: false, reads: [], tests: [] });
    expect(f.missing).toEqual(["stack", "reads", "tests"]);
    expect(f.warnings).toEqual(["no Stack field", "no Reads field", "no Tests field"]);
  });

  it("accepts ; and | separators and any case", () => {
    const f = sliceFields(plan, 3);
    expect(f).toMatchObject({ stack: false, reads: ["handbook/sync.md"], tests: ["component"] });
    expect(f.missing).toEqual(["stack"]);
    expect(sliceFields(plan, 12)).toMatchObject({
      stack: false,
      reads: [],
      tests: ["integration"],
      missing: [],
    });
  });

  it("joins a part after ; that isn't a field to the field before it, and warns after · (RISA-2335)", () => {
    const reads =
      "PRD _Implementation decisions_ (Pull to refresh), _Decisions_ (the pull row); [`public/pull.mjs`] (the pull)";
    expect(parseFieldsLine(`Stack: no · Reads: ${reads} · Tests: unit`)).toEqual({
      values: { stack: "no", reads, tests: "unit" },
      warnings: [],
    });
    expect(parseFieldsLine("Stack: no; Tests: unit").values).toEqual({ stack: "no", tests: "unit" });
    expect(parseFieldsLine("Stack: no · junk").warnings).toEqual([
      'can\'t read "junk" (expected Name: value)',
    ]);
  });

  it("warns about malformed fields and falls back to the defaults", () => {
    const f = sliceFields(plan, 4);
    expect(f.stack).toBe(false);
    expect(f.tests).toEqual([]);
    expect(f.warnings).toEqual(
      expect.arrayContaining([
        'unknown field "Colour"',
        'Stack must be yes or no, not "maybe"; using no',
        "Tests is empty",
        "no Reads field",
      ]),
    );
  });

  it("reads Tests: none as no tests, with no warning (RISA-1952)", () => {
    expect(sliceFields(plan, 22)).toMatchObject({ tests: [], warnings: [] });
  });

  it("takes a Blocks field with no warning (RISA-4607)", () => {
    const line = "Stack: no · Reads: a.md · Tests: unit · Blocked by: none · Blocks: 2, 3 · Model: opus";
    const f = sliceFields(`## Slice 1: A\n\n${line}\n`, 1);
    expect(f.warnings).toEqual([]);
    expect(f.reads).toEqual(["a.md"]);
  });

  it("knows Blocked by, parses its value and still warns on an unknown field", () => {
    const f = sliceFields(plan, 6);
    expect(f).toMatchObject({ stack: false, tests: ["unit"], blockedBy: [3, 4], missing: [], warnings: [] });
    const g = sliceFields(plan, 7);
    expect(g.blockedBy).toEqual([]);
    expect(g.warnings).toEqual(['unknown field "Colour"', "no Reads field"]);
    expect(sliceFields(plan, 1).blockedBy).toEqual([]);
  });

  it("warns on a Blocked by that isn't slice numbers, and starts a fields line with it", () => {
    const f = sliceFields(plan, 8);
    expect(f).toMatchObject({ tests: ["unit"], blockedBy: [2], missing: [] });
    expect(f.warnings).toEqual(['Blocked by takes slice numbers, not "later"']);
  });

  it("reads a Blocked by of none with a note as no blocker (RISA-3311)", () => {
    expect(sliceFields(plan, 21)).toMatchObject({ blockedBy: [], warnings: [] });
  });

  it("knows Check: the fields parse complete, with its file", () => {
    const f = sliceFields(plan, 10);
    expect(f).toMatchObject({ check: ["loops/x.test.mjs"], missing: [], warnings: [] });
    expect(f.given).toEqual(["stack", "reads", "tests", "blocked by", "check"]);
    expect(sliceFields(plan, 1)).toMatchObject({ check: [], given: ["stack", "reads", "tests"] });
  });

  it("reads a Check of none with a parenthesised note as no check, and commands and files as today (RISA-1176)", () => {
    expect(sliceFields(plan, 15)).toMatchObject({ check: [], warnings: [] });
    expect(sliceFields(plan, 16).check).toEqual(["pnpm docs:budget"]);
    expect(sliceFields(plan, 10).check).toEqual(["loops/x.test.mjs"]);
    expect(sliceFields(plan, 17).check).toEqual(["a.test.mjs", "b.test.mjs"]);
    expect(sliceFields(plan, 18).check).toEqual(["pnpm format:check && (pnpm docs:budget)"]);
    const none = spawnSync("node", [CLI, "15", "--get", "check"], { input: plan, encoding: "utf8" });
    expect([none.status, none.stdout, none.stderr]).toEqual([0, "\n", ""]);
  });

  it("reads a backticked Check as its bare command or files, inner backticks kept (RISA-1987)", () => {
    expect(sliceFields(plan, 19).check).toEqual(["pnpm exec tsc --noEmit"]);
    expect(sliceFields(plan, 20).check).toEqual(["loops/x.test.mjs", "loops/y.test.mjs"]);
    const get = runGroup("node", [CLI, "19", "--get", "check"], { input: plan, encoding: "utf8" });
    expect([get.stdout, get.stderr]).toEqual(["pnpm exec tsc --noEmit\n", ""]);
    const inner = "## Slice 1: x\n\nStack: no · Reads: a · Tests: unit · Check: echo `date` done\n";
    expect(sliceFields(inner, 1).check).toEqual(["echo `date` done"]);
    const noted =
      "## Slice 1: x\n\nStack: no · Reads: a · Tests: unit · Check: `pnpm exec vitest run x.test.mjs` (fixture)\n";
    expect(sliceFields(noted, 1).check).toEqual(["pnpm exec vitest run x.test.mjs"]);
  });

  it("knows Model: sonnet parses, no field reads opus, any other model is an error", () => {
    expect(sliceFields(plan, 13)).toMatchObject({ model: "sonnet", warnings: [], errors: [] });
    expect(sliceFields(plan, 1)).toMatchObject({ model: "opus", errors: [] });
    const f = sliceFields(plan, 14);
    expect(f).toMatchObject({ model: "opus", warnings: [] });
    expect(f.errors).toEqual(['Model must be opus or sonnet, not "haiku"']);
  });

  it("reads the Opus because line under the fields line, and its test numbers and evidence (RISA-2894)", () => {
    const text =
      "## Slice 1: x\n\nStack: no · Reads: a · Tests: unit\nModel: opus\n\n**Opus because:** 4: `loops/land.mjs` is hot\n\n**Build:** y\n";
    expect(sliceFields(text, 1)).toMatchObject({ model: "opus", opusBecause: "4: `loops/land.mjs` is hot" });
    expect(sliceFields("## Slice 1: x\n\nStack: no · Model: opus\n\n**Build:** y\n", 1).opusBecause).toBe(
      null,
    );
    expect(opusReason("2, 3: a sync change with no referee")).toEqual({
      tests: [2, 3],
      evidence: "a sync change with no referee",
    });
    for (const bad of ["it feels big", "5: no such test", "2:", ": evidence"])
      expect(opusReason(bad)).toBe(null);
  });

  it("only reads fields directly under the heading", () => {
    const f = sliceFields(plan, 5);
    expect(f.stack).toBe(false);
    expect(f.missing).toEqual(["stack", "reads", "tests"]);
  });

  it("says when the slice isn't in the plan", () => {
    const f = sliceFields(plan, 9);
    expect(f.found).toBe(false);
    expect(f.warnings).toEqual(['no "Slice 9" heading in the plan']);
    // "Slice 1" doesn't match "Slice 12", nor the other way round
    expect(sliceFields(plan, 12).found).toBe(true);
  });

  it("formats the fields for the loop's prompt", () => {
    expect(formatFields(sliceFields(plan, 1))).toBe(
      "Stack: yes\nReads: docs/loops.md, AGENTS.md (all of it, once)\nTests: unit, e2e:invites\nModel: opus",
    );
    expect(formatFields(sliceFields(plan, 2))).toBe(
      "Stack: no\nReads: nothing besides AGENTS.md\nTests: none named\nModel: opus",
    );
  });
});

describe("mergedSlices", () => {
  it("reads merge SHAs and done states from any table with a Slice column", () => {
    const status =
      "| Slice | State | Merge |\n| - | - | - |\n| 1 | started | |\n| 2 | landed | |\n| 3 | | abc1234 |";
    expect([...mergedSlices([status])].sort()).toEqual([2, 3]);
  });
});

describe("splitList", () => {
  it("splits on commas outside parentheses and drops none", () => {
    expect(splitList("a (b, c), d ,, none")).toEqual(["a (b, c)", "d"]);
  });
});

describe("lineAnchors", () => {
  it("finds a line number beside a file, or alone in a code span", () => {
    expect(lineAnchors("Change `loops/file.mjs ~158`, then file.mjs:231 and `:231`.")).toEqual([
      "loops/file.mjs ~158",
      "file.mjs:231",
      "`:231`",
    ]);
    expect(lineAnchors("see `land.sh` line 40")).toEqual(["land.sh` line 40"]);
  });

  it("leaves plain numbers in prose alone", () => {
    expect(lineAnchors("Rotate past ~120k; 3 files in `land.sh`, port :5436, 10:30, slice 158.")).toEqual([]);
  });
});

describe("sliceSections", () => {
  it("gives each slice's body, to the next heading of its level or above", () => {
    const text =
      "## Wave 1\n\n### Slice 1: a\n\nx\n\n#### Notes\n\ny\n\n### Slice 2: b\n\nz\n\n## Wave 2\n\nw";
    expect(sliceSections(text).map((s) => [s.n, s.body.trim()])).toEqual([
      [1, "x\n\n#### Notes\n\ny"],
      [2, "z"],
    ]);
  });

  it("takes no fenced line as a slice's end or start (RISA-2754)", () => {
    const fenced = ["````\n```\n## x\n````", "~~~\n```\n## x\n~~~", "```\n### Slice 9: y\n```"];
    const text = fenced.map((f, i) => `## Slice ${i + 1}: a\n\n${f}\n`).join("\n");
    expect(sliceSections(text).map((s) => [s.n, s.body.trim()])).toEqual(fenced.map((f, i) => [i + 1, f]));
  });
});

describe("the command line", () => {
  it("prints the fields of a plan on stdin, with warnings on stderr", () => {
    const r = spawnSync("node", [CLI, "3"], { input: plan, encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("Stack: no\nReads: handbook/sync.md\nTests: component\nModel: opus\n");
    expect(r.stderr).toBe("warning: slice 3: no Stack field\n");
  });

  it("prints one field with --get", () => {
    expect(execFileSync("node", [CLI, "1", "--get", "stack"], { input: plan, encoding: "utf8" })).toBe(
      "yes\n",
    );
    expect(execFileSync("node", [CLI, "1", "--get", "tests"], { input: plan, encoding: "utf8" })).toBe(
      "unit, e2e:invites\n",
    );
    const check = spawnSync("node", [CLI, "10", "--get", "check"], { input: plan, encoding: "utf8" });
    expect([check.stdout, check.stderr]).toEqual(["loops/x.test.mjs\n", ""]);
    expect(execFileSync("node", [CLI, "13", "--get", "model"], { input: plan, encoding: "utf8" })).toBe(
      "sonnet\n",
    );
  });

  it("refuses Model: haiku, naming opus and sonnet", () => {
    const r = spawnSync("node", [CLI, "14", "--get", "model"], { input: plan, encoding: "utf8" });
    expect([r.status, r.stdout]).toEqual([1, ""]);
    expect(r.stderr).toBe('error: slice 14: Model must be opus or sonnet, not "haiku"\n');
  });

  it("refuses a bad slice number", () => {
    const r = spawnSync("node", [CLI, "x"], { input: plan, encoding: "utf8" });
    expect(r.status).toBe(2);
  });
});

describe("a plan of parts (RISA-4686)", () => {
  const status =
    "## Status\n\n| Part | Title | Wave | State | Merge |\n| - | - | - | - | - |\n| 1 | Lamp | 1 | done | abc1234 |\n| 2 | Wick | 1 | to do | |\n";
  const parts = `# Plan: lamp\n\n${status}\n## Part 1: Lamp\n\nOne.\n\n## Part 2: Wick\n\nTwo.\n`;

  it("reads its parts as sections and its Part column as rows", () => {
    expect(planKind(parts)).toBe("part");
    expect(sliceSections(parts).map((s) => [s.n, s.kind])).toEqual([
      [1, "part"],
      [2, "part"],
    ]);
    expect(sliceRows(parts).map((r) => r.slice)).toEqual([1, 2]);
    expect([...mergedSlices([parts])]).toEqual([1]);
    const begun =
      "## Part 1: A\n\n| Part | State | Merge |\n| --- | --- | --- |\n| 1 | in progress | abc1234 |\n";
    expect([...mergedSlices([begun])]).toEqual([]);
  });

  // RISA-4722: a fix topic's landed slices hid the parts of the builder that took it over.
  it("with both headings goes by its Status table, and by its slices with none", () => {
    const both = `${parts}\n## Slice 7: Glass\n\nSeven.\n`;
    expect(planKind(both)).toBe("part");
    expect(sliceSections(both).map((s) => [s.n, s.kind])).toEqual([
      [1, "part"],
      [2, "part"],
    ]);
    expect(sliceRows(both).map((r) => r.slice)).toEqual([1, 2]);
    const slices = both.replace("| Part |", "| Slice |");
    expect(sliceSections(slices).map((s) => [s.n, s.kind])).toEqual([[7, "slice"]]);
    expect(planKind(both.replace("## Status", "## Trimmed"))).toBe("slice");
  });

  it("takes no Part heading in a fence for one", () => {
    expect(planKind("# Plan\n\n```\n## Part 1: Lamp\n```\n")).toBe("slice");
  });
});
