// The slice brief (what a slice prompt embeds of its plan and PRD), through
// its exports and its command line. The prompt itself: ../prompt.test.mjs.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { backlogIds } from "../config/config.mjs";
import {
  CARD_RULE,
  citations,
  citedParts,
  commitItems,
  commitTail,
  notedItems,
  topicItems,
  DECISIONS_WHOLE,
  sliceBrief,
  sliceItems,
  sliceSection,
  squeezeTables,
} from "./slice-brief.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { renderSections } from "./prompt-render.ts";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";

const CLI = new URL("./slice-brief.ts", import.meta.url).pathname;

const plan = `# Plan: P

## Status

Slice 2 is next.

## Wave 1

Wave one's intro.

### Slice 1: First

Stack: no · Reads: none · Tests: unit

#### Notes

Slice one's notes stay with it.

\`\`\`md
## Slice 2: not a heading, it's fenced
\`\`\`

### Slice 2: Second

Slice two's text.

## Slice 3: Outside any wave

Slice three's text.
`;

describe("sliceSection", () => {
  it("runs from the heading to the next of its level, deeper headings and fences included", () => {
    const s = sliceSection(plan, 1);
    expect(s.heading).toBe("Slice 1: First");
    expect(s.text).toMatch(/^### Slice 1: First\n/);
    expect(s.text).toContain("Slice one's notes stay with it.");
    expect(s.text).toContain("## Slice 2: not a heading, it's fenced");
    expect(s.text).not.toContain("Slice two's text");
    expect(s.wave).toEqual({ name: "Wave 1", intro: "Wave one's intro." });
    expect(s.architecture).toBeNull();
  });

  it("finds the real heading, not a fenced one, and no wave outside one", () => {
    expect(sliceSection(plan, 2).text).toBe("### Slice 2: Second\n\nSlice two's text.");
    expect(sliceSection(plan, 3).wave).toBeNull();
    expect(sliceSection(plan, 9)).toBeNull();
  });

  it("carries the plan's architectural decisions", () => {
    const s = sliceSection("# P\n\n## Architectural decisions\n\n- One rule.\n\n## Slice 1: A\n\nText.\n", 1);
    expect(s.architecture).toBe("- One rule.");
  });
});

describe("the plan's rules every slice follows (RISA-2002)", () => {
  const rulesPlan =
    "# P\n\n## Rules every slice follows\n\n- Use the shared helper.\n\n## Slice 1: A\n\nText.\n";

  it("embeds a rules section above the slices in the brief", () => {
    const out = sliceBrief({ planText: rulesPlan, prdText: "", n: 1, topic: "P" });
    expect(out).toContain("----- plans/P-plan.md: _Rules every slice follows_\n- Use the shared helper.");
  });

  it("leaves a plan without one unchanged", () => {
    expect(sliceBrief({ planText: plan, prdText: "", n: 2, topic: "P" })).toBe(
      "----- plans/P-plan.md: Wave 1, its intro\nWave one's intro.\n\n" +
        "----- plans/P-plan.md: slice 2's section\n### Slice 2: Second\n\nSlice two's text.\n\n----- end\n",
    );
  });
});

describe("the slice's backlog ids for its commit subjects (RISA-2002)", () => {
  const ids = backlogIds({ backlog: { idPrefix: "RISA" } });

  it("reads the Build lead's ids, not those its text cites", () => {
    expect(sliceItems("**Build (RISA-12):** like RISA-7 did.", ids)).toEqual(["RISA-12"]);
    // An id elsewhere on the Build line is a mention, not the slice's (RISA-2644).
    expect(sliceItems("Stack: no\n\n**Build:** the fix (RISA-12).", ids)).toEqual([]);
    expect(sliceItems("No build lead (RISA-12).", ids)).toEqual([]);
  });

  it("names the ids for the subject, or says to ask the orchestrator", () => {
    expect(commitTail(3, ["RISA-12"])).toBe(", ending `(slice 3, RISA-12)`");
    const none = commitTail(3, []);
    expect(none).toMatch(/ask your orchestrator/);
    expect(none).not.toMatch(/-n\b|<n>/);
  });

  it("reads a slice's id from the Status list or table of commit ids, else its Build line (RISA-2394)", () => {
    const body = `## Slice 2: B\n\nNothing here.\n\n## Slice 3: C\n\n**Build (RISA-901):** x.\n`;
    const list = `# P\n\n## Status\n\nCommit ids per slice:\n\n- Slice 1: RISA-899\n- Slice 2 → RISA-900\n\n${body}`;
    expect(commitItems(list, 2, ids)).toEqual(["RISA-900"]);
    expect(commitItems(list, 3, ids)).toEqual(["RISA-901"]);
    const table = `# P\n\n## Status\n\n### Commit ids per slice\n\n| Slice | Id |\n| --- | --- |\n| 12 | RISA-1 |\n| 2 | RISA-900 |\n\n${body}`;
    expect(commitItems(table, 2, ids)).toEqual(["RISA-900"]);
    expect(commitItems(table, 3, ids)).toEqual(["RISA-901"]);
  });

  it("reads the commit ids inline on the Status label line, (+id) kept (RISA-2394)", () => {
    const body = `## Slice 1: A\n\nNothing here.\n\n## Slice 2: B\n\nNothing here.\n`;
    const plan = `# P\n\n## Status\n\nCommit ids per slice: 1 RISA-899 (+RISA-12), 2 RISA-900, 3 RISA-900.\n\n${body}`;
    expect(commitItems(plan, 1, ids)).toEqual(["RISA-899", "RISA-12"]);
    expect(commitItems(plan, 2, ids)).toEqual(["RISA-900"]);
  });

  it("gives every slice in a range its ids, and skips a parenthetical on the label (RISA-2401)", () => {
    const body = `## Slice 1: A\n\nNothing here.\n\n## Slice 5: E\n\n**Build (RISA-905):** x.\n`;
    for (const dash of ["–", "-"]) {
      const plan = `# P\n\n## Status\n\nCommit ids per slice: 1${dash}3 RISA-900, 4 RISA-901.\n\n${body}`;
      for (const k of [1, 2, 3]) expect(commitItems(plan, k, ids)).toEqual(["RISA-900"]);
      expect(commitItems(plan, 4, ids)).toEqual(["RISA-901"]);
      expect(commitItems(plan, 5, ids)).toEqual(["RISA-905"]);
    }
    const labelled = `# P\n\n## Status\n\nCommit ids per slice (RISA-7): 1 RISA-900\n\n${body}`;
    expect(commitItems(labelled, 1, ids)).toEqual(["RISA-900"]);
  });

  it("reads a worded range or pair on the label line, up to its sentence's end (RISA-2835)", () => {
    const plan = `# P\n\n## Status\n\nCommit ids per slice: 1 and 3 RISA-900; 4 to 6 RISA-901. RISA-902 is the closing step's.\n\n## Slice 1: A\n\nText.\n`;
    const got = [1, 2, 3, 4, 5, 6, 7].map((k) => commitItems(plan, k, ids).join("+"));
    expect(got).toEqual(["RISA-900", "", "RISA-900", "RISA-901", "RISA-901", "RISA-901", ""]);
  });

  it("never reads a commit id from a Status table that isn't the id list (RISA-2394)", () => {
    const body = `## Slice 1: A\n\nNothing here.\n\n## Slice 2: B\n\nNothing here.\n`;
    const state = `| Slice | State |\n| --- | --- |\n| 1 | merged (see RISA-777) |\n| 2 | merged (see RISA-778) |\n\n`;
    const inline = `# P\n\n## Status\n\nCommit ids per slice: 1 RISA-900, 2 RISA-901.\n\n${state}${body}`;
    expect(commitItems(inline, 1, ids)).toEqual(["RISA-900"]);
    expect(commitItems(inline, 2, ids)).toEqual(["RISA-901"]);
    expect(commitItems(inline.replace(", 2 RISA-901", ""), 2, ids)).toEqual([]);
    const unread = `# P\n\n## Status\n\nCommit ids per slice: kept by the orchestrator.\n\n${state}${body}`;
    expect(commitItems(unread, 1, ids)).toEqual([]);
  });

  it("takes the Build label's id over one the body mentions, else the topic's one open item (RISA-2644)", () => {
    const plan = `# P\n\n## Slice 1: A\n\n**Build (RISA-20):** as \`describe("RISA-10 …")\` says.\n\n## Slice 2: B\n\n**Build:** see RISA-10's test.\n`;
    const topic = topicItems(
      JSON.stringify([
        { id: "RISA-30", status: "in-progress" },
        { id: "RISA-31", status: "triaged" },
        { id: "RISA-32", status: "landed" },
      ]),
    );
    expect(commitTail(1, commitItems(plan, 1, ids, topic))).toBe(", ending `(slice 1, RISA-20)`");
    expect(commitTail(2, commitItems(plan, 2, ids, topic))).toBe(", ending `(slice 2, RISA-30)`");
    // Several open items: none picked from the text; none at all: ask.
    const two = ["RISA-30", "RISA-33"];
    expect(commitItems(plan, 2, ids, two)).toEqual([]);
    expect(commitTail(2, [])).toMatch(/ask your orchestrator/);
    expect(commitItems(plan, 2, ids, topicItems("not json"))).toEqual([]);
  });

  describe("where else the plan names it (RISA-2090)", () => {
    const former = backlogIds({ backlog: { idPrefix: "RISA", formerIdPrefix: "B" } });
    const own = backlogIds({ backlog: { idPrefix: "B" } });
    const status = (row) =>
      `# P\n\n## Status\n\n| Slice | Wave | Item | Model |\n| --- | --- | --- | --- |\n| 4 | 1 | RISA-50 | opus |\n${row}\n\n`;

    it.each([
      ["a ### heading's end, a former B- id", "### Slice 7: X (B-1872)\n\nText.", former, ["RISA-1872"]],
      ["a ## heading's end, the project's own B- id", "## Slice 7: X (B-1872)\n\nText.", own, ["B-1872"]],
      ["a heading's end, a RISA- id", "## Slice 7: X (RISA-1872)\n\nText.", former, ["RISA-1872"]],
      [
        "a plain Build label",
        "## Slice 7: X\n\nBuild (RISA-60; covers RISA-61): see RISA-9.",
        former,
        ["RISA-60", "RISA-61"],
      ],
      [
        "a User stories line",
        "## Slice 7: X\n\nUser stories: 5 (RISA-2754)\n\nSee RISA-9.",
        former,
        ["RISA-2754"],
      ],
    ])("reads %s", (_, section, ids, want) => {
      expect(commitItems(`# P\n\n${section}\n`, 7, ids, ["RISA-1", "RISA-2"])).toEqual(want);
    });

    it.each([
      ["User stories 1 and 2 (B-1046)", ["RISA-1046"]],
      ["User story 5 (B-1399)", ["RISA-1399"]],
      ["**User stories 1 and 2** (B-1046)", ["RISA-1046"]],
      ["- User stories 1, 3 to 5 (RISA-2754), see (RISA-9)", ["RISA-2754"]],
      ["**User story:** US 5 (RISA-2754)", ["RISA-2754"]],
      // Prose that starts with the words names none.
      ["User stories that cite RISA-9 (RISA-10) stay out.", []],
      ["User stories 1 and 2 build on the old one (RISA-9).", []],
      ["User story 5 (the export) follows (RISA-9).", []],
    ])("reads a User stories line's lead: %s (RISA-2835)", (line, want) => {
      // The other open items' titles share the section's words: never a guess among them.
      const topic = [
        { id: "RISA-1373", title: "the report export keeps its columns" },
        { id: "RISA-1374", title: "the report export" },
      ];
      const section = `## Slice 7: the report export keeps its columns\n\n${line}\n\n**Build:** see RISA-9.`;
      const items = commitItems(
        `# P\n\n${section}\n`,
        7,
        former,
        topic.map((i) => i.id),
      );
      expect(items).toEqual(want);
      if (want.length)
        expect(commitTail(7, items, topic, "", section)).toBe(`, ending \`(slice 7, ${want[0]})\``);
    });

    it.each([
      ["Item: RISA-12.", ["RISA-12"]],
      ["Item: RISA-12 (with RISA-14).", ["RISA-12"]],
      ["**Item:** RISA-12", ["RISA-12"]],
      ["- Items: RISA-12, RISA-13. See RISA-9.", ["RISA-12", "RISA-13"]],
      ["Item: the export one (RISA-12).", ["RISA-12"]],
    ])("reads the first Item line, never a guess among the topic's items: %s (RISA-3397)", (line, want) => {
      const plan = `# P\n\n## Slice 7: X\n\n${line}\n\nsee Item: RISA-9 in slice 2\n\nItem: RISA-8.\n`;
      expect(commitItems(plan, 7, former, ["RISA-1", "RISA-2"])).toEqual(want);
    });

    it("reads no body line past the first Item line, and the heading's id over an Item line (RISA-3397)", () => {
      const body = "# P\n\n## Slice 7: X\n\nItem: the export.\n\nsee Item: RISA-9 in slice 2\n";
      expect(commitItems(body, 7, former, ["RISA-1", "RISA-2"])).toEqual([]);
      const heading = "# P\n\n## Slice 7: X (RISA-30)\n\nItem: RISA-12.\n";
      expect(commitItems(heading, 7, former, ["RISA-1", "RISA-2"])).toEqual(["RISA-30"]);
    });

    it("reads the Status table row's Item column, its (+n) numbers under the id's prefix", () => {
      const plan = `${status("| 7 | 2 | RISA-2090 (+2219, 2313) | opus |")}## Slice 7: X\n\nNo id; RISA-9 is mentioned.\n`;
      expect(commitItems(plan, 7, former, ["RISA-1", "RISA-2"])).toEqual([
        "RISA-2090",
        "RISA-2219",
        "RISA-2313",
      ]);
    });

    it("takes the one open topic item only when the plan names none, else asks", () => {
      const plan = `${status("| 7 | 2 | | opus |")}## Slice 7: X\n\nBuild: see RISA-9.\n`;
      expect(commitItems(plan, 7, former, ["RISA-30"])).toEqual(["RISA-30"]);
      expect(commitItems(plan, 7, former, ["RISA-30", "RISA-31"])).toEqual([]);
      expect(commitItems(plan, 7, former, [])).toEqual([]);
    });
  });

  describe("the backlog's notes when the plan names no id (RISA-3256)", () => {
    // What `backlog list --prd <topic> --json --notes` prints for a fixture topic.
    const rows = (...items) =>
      JSON.stringify(items.map(([id, notes, status = "in-progress"]) => ({ id, status, notes })));
    const noId =
      "# P\n\n## Slice 3: C\n\n**User stories:** US 3.\n\n## Slice 13: M\n\n**User stories:** US 4.\n";
    const tail = (n, json, planText = noId) =>
      runGroup("node", [CLI, String(n), "P", "--commit", "--topic-items", json], {
        input: planText,
        encoding: "utf8",
      });

    it("takes the item noted for the slice, never one noted for a slice sharing its digits", () => {
      const json = rows(
        ["RISA-40", "- 2026-12-01 (Ann): planned: slice 13"],
        ["RISA-41", "- 2026-12-01 (Ann): planned: slice 3."],
        ["RISA-42", "- 2026-12-01 (Ann): planned: slice 3.1"],
        ["RISA-43", "planned: slice 3", "landed"],
      );
      expect(notedItems(json, 3)).toEqual(["RISA-41"]);
      expect(notedItems(json, 13)).toEqual(["RISA-40"]);
      expect(notedItems(json, 1)).toEqual([]);
      const r = tail(3, json);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("(slice 3, RISA-41)");
      expect(tail(13, json).stdout).toContain("(slice 13, RISA-40)");
    });

    it("takes the topic's one item; of several naming none, picks one itself by title, never asking (RISA-2090)", () => {
      expect(tail(3, rows(["RISA-50", ""])).stdout).toContain("(slice 3, RISA-50)");
      // direct-messaging-2's wave 1: two in-progress items, no id per slice.
      const titled = JSON.stringify([
        { id: "RISA-50", status: "in-progress", title: "the old git message path deleted", notes: "" },
        {
          id: "RISA-51",
          status: "in-progress",
          title: "mail kept past 7 days, with full threads",
          notes: "",
        },
      ]);
      const plan =
        "# P\n\n## Slice 2: report tests observe the hub path\n\nUS 2. **Build:** port the tests.\n\n" +
        "## Slice 8: hub mail kept 90 days\n\nUS 5. **Build:** keep taken mail longer.\n\n" +
        "## Slice 9: one command\n\n**Build:** a new command.\n";
      const ids = (out) => out.match(/\(slice \d+, RISA-\d+\)/g);
      for (const [n, want] of [
        [2, "RISA-50"],
        [8, "RISA-51"],
        [9, "RISA-50"], // no shared word: the first listed
      ]) {
        const out = tail(n, titled, plan).stdout;
        expect(ids(out), `slice ${n}`).toEqual([`(slice ${n}, ${want})`]);
        expect(out).not.toMatch(/ask your orchestrator/);
      }
      // No item open at all: still asks.
      expect(tail(3, "[]").stdout).toMatch(/ask your orchestrator/);
    });

    it("takes a topic's one finished item when none is open, else asks (RISA-3447)", () => {
      const one = rows(["RISA-60", "", "landed"], ["RISA-61", "", "dropped"]);
      expect(tail(3, one).stdout).toContain("(slice 3, RISA-60)");
      const two = rows(["RISA-60", "", "landed"], ["RISA-62", "", "live"]);
      const out = tail(3, two).stdout;
      expect(out).toMatch(/ask your orchestrator/);
      expect(out).not.toMatch(/\(slice 3, RISA-/);
    });

    it("keeps an id the plan gives over a note naming another", () => {
      const id = `${backlogIds().prefix}60`;
      const given = `# P\n\n## Slice 3: C (${id})\n\nText.\n`;
      expect(tail(3, rows(["RISA-41", "planned: slice 3"]), given).stdout).toContain(`(slice 3, ${id})`);
    });

    it("says in the brief when the backlog read failed, and guesses no id", () => {
      const r = runGroup("node", [CLI, "3", "P", "--commit", "--topic-items-error", "hub down"], {
        input: noId,
        encoding: "utf8",
      });
      expect(r.status).toBe(0);
      expect(r.stdout).toMatch(/couldn't be read \(hub down\): ask your orchestrator/);
      expect(r.stdout).not.toMatch(/\(slice 3, RISA-/);
    });
  });

  it("prints the commit line's end from the command line", () => {
    const id = `${backlogIds().prefix}12`;
    const fixes = `# P\n\n## Slice 1: A\n\n**Build (${id}):** x.\n\n## Slice 2: B\n\nNo id.\n`;
    const one = runGroup("node", [CLI, "1", "P", "--commit"], { input: fixes, encoding: "utf8" });
    expect(one.status).toBe(0);
    expect(one.stdout).toContain(`(slice 1, ${id})`);
    const two = runGroup("node", [CLI, "2", "P", "--commit"], { input: fixes, encoding: "utf8" });
    expect(two.stdout).toMatch(/ask your orchestrator/);
  });

  it("reads the ids with the config of the project whose plan it is, as slice.sh runs it (RISA-3202)", () => {
    // Another project, prefix WIDGET: its config in its own checkout, given as
    // slice.sh gives it (RISA_CONFIG, the found mark, its folder as the cwd).
    const dir = tempDir("slice-brief-widget-");
    const raw = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    raw.backlog = { ...raw.backlog, idPrefix: "WIDGET" };
    delete raw.backlog.formerIdPrefix;
    mkdirSync(join(dir, ".git"));
    const config = join(dir, "risa.json");
    writeFileSync(config, `${JSON.stringify(raw, null, 2)}\n`);
    const status = (item) =>
      `# P\n\n## Status\n\n| Slice | Wave | Item | Model |\n| --- | --- | --- | --- |\n| 4 | 2 | ${item} | opus |\n\n`;
    const plans = {
      heading: `${status("")}## Slice 4: Fix the widget (WIDGET-114)\n\nStack: no · Reads: none · Tests: unit\n\n**Build:** fix it.\n`,
      status: `${status("WIDGET-114")}## Slice 4: Fix the widget\n\nStack: no · Reads: none · Tests: unit\n\n**Build:** fix it.\n`,
    };
    for (const env of [
      { ...process.env, RISA_CONFIG: config, RISA_CONFIG_FOUND: config },
      { ...process.env, RISA_CONFIG: config, RISA_CONFIG_FOUND: "" },
    ])
      for (const [where, planText] of Object.entries(plans)) {
        const r = runGroup("node", [CLI, "4", "P", "--commit", "--topic-items", "[]"], {
          input: planText,
          encoding: "utf8",
          cwd: dir,
          env,
        });
        expect(r.status, where).toBe(0);
        expect(r.stdout, where).toContain("(slice 4, WIDGET-114)");
      }
  });

  it("says on stderr why unparsable topic items give none, and still prints (RISA-2776)", () => {
    const fixes = `# P\n\n## Slice 2: B\n\nNo id.\n`;
    const r = runGroup("node", [CLI, "2", "P", "--commit", "--topic-items", "{not json"], {
      input: fixes,
      encoding: "utf8",
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/ask your orchestrator/);
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    expect(r.stderr).toMatch(/no backlog items.*doesn't parse: .*JSON/);
    const warned = [];
    expect(topicItems('{"id":1}', (c) => warned.push(c))).toEqual([]);
    expect(topicItems("", (c) => warned.push(c))).toEqual([]);
    expect(warned).toEqual(["its JSON isn't a list"]);
  });
});

describe("citations", () => {
  it("reads italic names, story numbers and ranges, and backlog ids", () => {
    const c = citations(
      "Build the PRD's _The `design` flag_ and _Asking:_ (B-12, B-7). **User stories:** US 1, 3 to 5 and 8.",
    );
    expect([...c.names]).toEqual(["the design flag", "asking"]);
    expect(c.stories).toEqual([1, 3, 4, 5, 8]);
    expect([...c.items]).toEqual(["B-12", "B-7"]);
  });

  it("ignores snake_case words and code", () => {
    expect([...citations("the `care_recipient` table and SOME_X_Y").names]).toEqual([]);
  });

  it("reads backlog ids in the config's form", () => {
    const ids = backlogIds({ backlog: { idPrefix: "SAM" } });
    expect([...citations("(SAM-3, B-4, XSAM-5)", ids).items]).toEqual(["SAM-3"]);
  });

  it("cites a former prefix's id as its own", () => {
    const ids = backlogIds({ backlog: { idPrefix: "RISA", formerIdPrefix: "B" } });
    expect([...citations("(RISA-3, B-772, RISA-772, C-4)", ids).items]).toEqual(["RISA-3", "RISA-772"]);
  });
});

describe("citedParts", () => {
  const prd = `# PRD

## Decisions

| Decision          | Why | Source   |
| ----------------- | --- | -------- |
| **Kept:** a rule  | x   | assumed  |
| Another rule      | y   | item B-3 |

## The store

Store text.

### Inside it

- **Nested** bullet, inside a cited heading.

## Implementation decisions

- **Asking:** asks first.
  and its second line.
- **Other:** not cited.
`;

  it("embeds a cited heading whole, cited bullets with their lines, and no part twice", () => {
    const parts = citedParts(prd, citations("_The store_, _Nested_ and _Asking_"));
    expect(parts.map((p) => p.label)).toEqual(["_Decisions_", "_The store_", "_Asking_"]);
    expect(parts[1].text).toContain("- **Nested** bullet");
    expect(parts[2].text).toBe("- **Asking:** asks first.\n  and its second line.");
  });

  it("embeds the whole Decisions table, squeezed, though the section names none of its rows", () => {
    const whole =
      "| Decision | Why | Source |\n| --- | --- | --- |\n| **Kept:** a rule | x | assumed |\n| Another rule | y | item B-3 |";
    expect(citedParts(prd, citations("nothing cited"))).toEqual([{ label: "_Decisions_", text: whole }]);
    expect(citedParts(prd, citations("_Kept_ (B-3)"))).toEqual([{ label: "_Decisions_", text: whole }]);
  });

  it("a long table: the rows named or sourced in full, the rest by their leads", () => {
    const filler = "z".repeat(200);
    const many = Array.from({ length: 40 }, (_, k) => `| **Rule ${k}:** ${filler} | why | assumed |`);
    const long = `# PRD\n\n## Decisions\n\n| Decision | Why | Source |\n| --- | --- | --- |\n${many.join(
      "\n",
    )}\n| Plain row ${filler} | why | item B-3 |\n| Plain other | why | assumed |\n\n## After\n\nText.\n`;
    expect(long.length).toBeGreaterThan(DECISIONS_WHOLE);
    const [dec] = citedParts(long, citations("_Rule 7_ (B-3)"));
    expect(dec.label).toBe("_Decisions_ (the rows it names in full, the rest by lead)");
    expect(dec.text).toMatch(
      /^\| Decision \| Why \| Source \|\n\| --- \| --- \| --- \|\n\| \*\*Rule 7:\*\* z+ \| why/,
    );
    expect(dec.text).toContain(`| Plain row ${filler} | why | item B-3 |`);
    expect(dec.text).toContain("each in full in the PRD's _Decisions_");
    expect(dec.text).toContain("\n- **Rule 0**\n");
    expect(dec.text).toContain("\n- **Plain other**");
    expect(dec.text).not.toContain("- **Rule 7**");
    expect(dec.text.match(/z{200}/g)).toHaveLength(2);

    const [none] = citedParts(long, citations("nothing cited"));
    expect(none.label).toBe("_Decisions_ (by lead)");
    expect(none.text).not.toContain("| Decision |");
    expect(none.text.split("\n").filter((l) => l.startsWith("- **"))).toHaveLength(42);
  });

  it("the whole table when _Decisions_ is cited", () => {
    const parts = citedParts(prd, citations("the PRD's _Decisions_ (B-3)"));
    expect(parts.map((p) => p.label)).toEqual(["_Decisions_"]);
  });
});

describe("the card in a builder's brief (card-gate)", () => {
  const state = 'Ask a12 · answered: "Build it as carded"';
  const quote = "> **Won't do:** the export.";
  const withCard = (body) =>
    `# PRD\n\n## Decisions\n\n| Decision | Why | Source |\n| --- | --- | --- |\n| A | x | assumed |\n\n## Card\n\n${state}\n\n${body}\n\n## After\n\nText.\n`;
  const planOne = "# P\n\n## Slice 1: A\n\nBuilds the _After_ part.\n";
  const card = (out) => out.split("\n\n----- ").find((b) => b.startsWith("plans/P-prd.md: _Card_"));

  it("embeds the section once under the rule line, whether or not the slice cites it", () => {
    for (const planText of [planOne, "# P\n\n## Slice 1: A\n\nPer the _Card_ and its _Won't do_.\n"]) {
      const out = sliceBrief({ planText, prdText: withCard(quote), n: 1, topic: "P" });
      expect(out.split(state)).toHaveLength(2);
      expect(out.split(quote)).toHaveLength(2);
      expect(card(out)).toContain(`${CARD_RULE}\n\n${state}\n\n${quote}`);
    }
  });

  it("embeds a card longer than the Decisions limit whole", () => {
    const long = Array.from({ length: 80 }, (_, k) => `> Line ${k} ${"w".repeat(100)}`).join("\n");
    expect(long.length).toBeGreaterThan(DECISIONS_WHOLE);
    expect(card(sliceBrief({ planText: planOne, prdText: withCard(long), n: 1, topic: "P" }))).toContain(
      long,
    );
  });

  it("a PRD without one: no card block", () => {
    const out = sliceBrief({ planText: planOne, prdText: "# PRD\n\n## After\n\nText.\n", n: 1, topic: "P" });
    expect(out).not.toContain(CARD_RULE);
  });
});

describe("sliceBrief and the command line", () => {
  it("labels each block and ends with an end line", () => {
    const out = sliceBrief({ planText: plan, prdText: "", n: 1, topic: "P" });
    expect(out).toMatch(/^----- plans\/P-plan\.md: Wave 1, its intro\nWave one's intro\.\n\n/);
    expect(out).toContain("----- plans/P-plan.md: slice 1's section\n### Slice 1: First");
    expect(out.endsWith("----- end\n")).toBe(true);
  });

  it("prints the brief, or exits 1 for a missing slice", () => {
    const ok = spawnSync("node", [CLI, "2", "P"], { input: plan, encoding: "utf8" });
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain("Slice two's text.");
    const missing = spawnSync("node", [CLI, "9", "P"], { input: plan, encoding: "utf8" });
    expect(missing.status).toBe(1);
    expect(missing.stdout).toBe("");
    expect(spawnSync("node", [CLI, "x"], { input: "", encoding: "utf8" }).status).toBe(2);
  });

  it("squeezes only table rows", () => {
    expect(squeezeTables("a  b\n|  a   |  ------ |")).toBe("a  b\n| a | --- |");
  });
});

describe("the command run through a symlink", () => {
  it("prints its usage instead of exiting silently", () => {
    const dir = tempDir("slice-brief-");
    try {
      const link = join(dir, "slice-brief.mjs");
      symlinkSync(CLI, link);
      const r = spawnSync(process.execPath, [link], { encoding: "utf8" });
      expect(r.stdout + r.stderr).toMatch(/usage/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the slice prompt's started paths", () => {
  // slice.sh runs the brief with its errors silenced, so a stale path drops it quietly.
  it("every file it starts with node exists", () => {
    const sh = readFileSync(new URL("./slice.sh", import.meta.url), "utf8");
    const paths = [...sh.matchAll(/\bnode\s+"\$\(dirname "\$0"\)\/([^"]+)"/g)].map((m) => m[1]);
    expect(paths).toContain("prompts/slice-brief.ts");
    // prompt.sh sources slice.sh, so "$0" is its folder, loops/.
    expect(paths.filter((p) => !existsSync(new URL(`../${p}`, import.meta.url)))).toEqual([]);
  });
});

describe("a slice render's node starts (RISA-3619)", () => {
  it("runs slice-brief and slice-redo once each, keeping the brief and the commit tail", () => {
    const root = realpathSync(tempDir("slice-render-"));
    const main = join(root, "main");
    const prompts = readdirSync(new URL(".", import.meta.url))
      .filter((f) => /\.(md|sh)$/.test(f))
      .map((f) => `prompts/${f}`);
    copyLoops(main, {
      roots: ["loops/prompts/slice-brief.ts", "loops/landing/cross.ts", "loops/sessions/slice-redo.ts"],
      extra: ["prompt.sh", "shared/lib.sh", "backlog-config.sh", ...prompts],
    });
    mkdirSync(join(main, "plans"));
    mkdirSync(join(main, "backlog"));
    writeFileSync(join(main, "backlog/backlog.mjs"), 'console.log("[]");\n');
    writeFileSync(
      join(main, "plans/T-plan.md"),
      `# Plan: T\n\n## Slice 1: A (${backlogIds().prefix}12)\n\nStack: no · Reads: none · Tests: unit\n\nSlice one's text.\n`,
    );
    const git = (...args) => expect(runGroup("git", args, { cwd: main }).status).toBe(0);
    git("init", "-q", "-b", "dev");
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [], flavor: "none" }));
    const bin = join(root, "bin");
    const log = join(bin, "starts");
    mkdirSync(bin);
    writeFileSync(join(bin, "node"), `#!/bin/sh\necho "$1" >>"${log}"\nexec "${process.execPath}" "$@"\n`);
    chmodSync(join(bin, "node"), 0o755);
    const r = runGroup("bash", [join(main, "loops/prompt.sh"), "slice", "T", "1"], {
      cwd: main,
      env: { ...process.env, RISA_MACHINE_CONFIG: machine, PATH: `${bin}:${process.env.PATH}` },
      encoding: "utf8",
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("Slice one's text.");
    expect(r.stdout).toContain(`(slice 1, ${backlogIds().prefix}12)`);
    const starts = readFileSync(log, "utf8").trim().split("\n");
    expect(starts.filter((s) => s.endsWith("/slice-brief.ts"))).toHaveLength(1);
    expect(starts.filter((s) => s.endsWith("/slice-redo.ts"))).toHaveLength(1);
  });
});

// A long slice check (RISA-3675, RISA-3695): a headless slice waits once in the background on 75,
// woken by its notification; a subagent slice ends with its turn, so it re-waits in the foreground.
describe("a slice's wait on a long check, headless or a subagent", () => {
  const cases = [
    ["slice", "T", "1"],
    ["slice", "T", "1", "--continue"],
  ];
  const [headless, subagent] = [{ RISA_SLICE_HEADLESS: "1" }, {}].map((env) =>
    renderSections(SAMPLE_CONFIG, { cases, env }),
  );

  it("a headless slice waits in the background on 75, never again on each 75", () => {
    for (const { text, sections } of headless) {
      expect(sections).toContain("headless");
      expect(text).toMatch(/on 75 run `risa job wait <id>` once, in the background/);
      expect(text).not.toContain("on each 75");
    }
  });

  it("a subagent slice repeats the foreground wait and never ends its turn on a background wait", () => {
    for (const { text, sections } of subagent) {
      expect(sections).not.toContain("headless");
      expect(text).toContain("`risa job wait <id> --timeout 170` the same way, again on each 75");
      expect(text).toMatch(/Never end your turn[^\n]*, nor on a background wait/);
      expect(text).not.toMatch(/job wait <id>` once, in the background/);
    }
  });

  // RISA-3382: a subagent slice can't SendMessage its parent; it asks by ending its turn.
  const neverEnd = (text) => text.split("\n").find((line) => line.includes("Never end your turn"));

  it("a subagent slice asks by a `Question:` last message, never by prd message", () => {
    for (const { text } of subagent) {
      expect(neverEnd(text)).toContain("opening `Question:`");
      expect(neverEnd(text)).toContain("Never message it yourself");
      expect(text).not.toMatch(/message \S+ --to prd-/);
    }
  });

  it("a headless slice asks by prd message, with no `Question:` exception", () => {
    for (const { text } of headless) {
      expect(neverEnd(text)).toMatch(/message \S+ --to prd-T "<question>"/);
      expect(text).not.toContain("`Question:`");
    }
  });

  it("names orchestrator:T only in the job watch --tell command", () => {
    for (const { text } of [...headless, ...subagent]) {
      const outside = text.replaceAll("job watch --tell orchestrator:T`", "");
      expect(text).toContain("job watch --tell orchestrator:T`");
      expect(outside).not.toContain("orchestrator:T");
    }
  });
});
