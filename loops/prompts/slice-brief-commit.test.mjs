// The backlog ids a slice's commit subjects end with, as ./slice-brief.ts reads them from the plan
// and the backlog. The brief itself: slice-brief.test.mjs.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { backlogIds } from "../config/config.mjs";
import { commitItems, commitTail, notedItems, topicItems, sliceItems } from "./slice-brief.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";
import { CLI } from "./slice-brief-fixture.ts";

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
