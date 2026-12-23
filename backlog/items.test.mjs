import { describe, expect, it } from "vitest";
import * as fmt from "./items.ts";
import * as inboxFmt from "./inbox/inbox-format.ts";
import { parseRegistry, rowsOf } from "./topics.ts";
import { formOf } from "./form.ts";
import { FORM } from "./test-form.mjs";
import { loadConfig } from "../loops/config/config.ts";

const DOC = `# Backlog

Intro text.

## PRDs

| PRD | State |
| --- | ----- |

## Summary

stale table

## Items

### B-2 · feature · Infinite scroll
- status: triaged
- prd: timeline-polish

Some notes.

- 2026-11-17 (dev keeper): a note line

### B-1 · bug · Sign-in | twice
- status: inbox
- owner:
`;

describe("parse and render", () => {
  it("keeps the preamble, regenerates the summary, and sorts items by id", () => {
    const b = fmt.parse(FORM, DOC);
    expect(b.preamble).toContain("## PRDs");
    expect(b.preamble).not.toContain("stale table");
    expect(b.items.map((i) => i.id)).toEqual(["B-2", "B-1"]);
    expect(b.items[0]).toMatchObject({
      type: "feature",
      status: "triaged",
      prd: "timeline-polish",
      owner: "",
    });
    expect(b.items[0].notes).toBe("Some notes.\n\n- 2026-11-17 (dev keeper): a note line");

    const out = fmt.render(FORM, b);
    expect(out.indexOf("### B-1")).toBeLessThan(out.indexOf("### B-2"));
    expect(out).toContain("| B-1 | bug | inbox |  |  | Sign-in \\| twice |");
    expect(out).not.toContain("stale table");
  });

  it("round-trips: rendering a parsed render changes nothing", () => {
    const once = fmt.render(FORM, fmt.parse(FORM, DOC));
    expect(fmt.render(FORM, fmt.parse(FORM, once))).toBe(once);
  });

  it("refuses a file without an Items heading, or a duplicate id", () => {
    expect(() => fmt.parse(FORM, "# Backlog\n")).toThrow(fmt.BacklogError);
    expect(() => fmt.parse(FORM, "## Items\n### B-1 · bug · a\n### B-1 · bug · b\n")).toThrow(/twice/);
  });

  it("reads a note line that looks like a field as a note once the fields have ended", () => {
    const b = fmt.parse(FORM, "## Items\n### B-1 · bug · a\n- status: inbox\n\ntext\n- owner: not a field\n");
    expect(b.items[0].owner).toBe("");
    expect(b.items[0].notes).toBe("text\n- owner: not a field");
  });
});

describe("two projects in one process", () => {
  it("each text is read by its own project's ids and heading, in turn, and neither sees the other's", () => {
    const own = loadConfig().config;
    const oak = formOf({ ...own, backlog: { ...own.backlog, idPrefix: "OAK", prdsHeading: "## Groves" } });
    const text = DOC.replaceAll("B-", "OAK-")
      .replace("## PRDs", "## Groves")
      .replace("| PRD | State |", "| PRD | Flags | After | Hot files | Doc and notes |")
      .replace("| --- | ----- |", "| --- | --- | --- | --- | --- |\n| fern | | | | |");
    const ids = (/** @type {{ items: { id: string }[] }} */ b) => b.items.map((i) => i.id);
    for (let i = 0; i < 2; i++) {
      expect(ids(fmt.parse(FORM, DOC))).toEqual(["B-2", "B-1"]);
      const b = fmt.parse(oak, text);
      expect(ids(b)).toEqual(["OAK-2", "OAK-1"]);
      expect(rowsOf(oak, b.preamble).map((r) => r.topic)).toEqual(["fern"]);
      expect(parseRegistry(FORM, b.preamble).format).toBe("none");
      expect(ids(fmt.parse(FORM, text, { lenient: true }))).toEqual([]);
    }
  });

  it("each is written, numbered and refused in its own project's ids and words, in turn", () => {
    const own = loadConfig().config;
    const oak = formOf({ ...own, backlog: { ...own.backlog, idPrefix: "OAK" } });
    const forms = /** @type {const} */ ([
      [FORM, DOC, "B"],
      [oak, DOC.replaceAll("B-", "OAK-"), "OAK"],
    ]);
    for (const [form, text, prefix] of [...forms, ...forms]) {
      const b = fmt.parse(form, text);
      expect(fmt.nextId(form, b)).toBe(`${prefix}-3`);
      const again = fmt.parse(form, fmt.render(form, b));
      expect(again.items.map((i) => i.id)).toEqual([`${prefix}-1`, `${prefix}-2`]);
      expect(() => fmt.find(form, b, "9")).toThrow(`no item ${prefix}-9`);
      const archive = { ...b, items: b.items.filter((i) => i.id === `${prefix}-1`) };
      const open = {
        ...b,
        items: b.items.filter((i) => i.id !== `${prefix}-1`),
        archived: [`${prefix}-1`],
      };
      expect(() => fmt.find(form, open, "1")).toThrow(`${prefix}-1 is archived`);
      expect(fmt.unarchive(form, open, archive, "1").id).toBe(`${prefix}-1`);
      expect(fmt.archivePreamble(form)).toContain(`show ${prefix}-n`);
    }
  });
});

describe("changes", () => {
  const ctx = { by: "prd/x", date: "2026-11-17" };

  it("adds with the next id, triaged when it has a PRD", () => {
    const b = fmt.parse(FORM, DOC);
    const it = fmt.add(FORM, b, { type: "bug", title: "  New  ", prd: "quick-fixes", ...ctx });
    expect(it).toMatchObject({ id: "B-3", title: "New", status: "triaged" });
    expect(fmt.add(FORM, b, { type: "question", title: "Q", ...ctx }).status).toBe("inbox");
    expect(() => fmt.add(FORM, b, { type: "nope", title: "x", ...ctx })).toThrow(/type/);
  });

  it("lets the first claim win", () => {
    const b = fmt.parse(FORM, DOC);
    const it = fmt.find(FORM, b, "1");
    fmt.claim(it, "prd/a", false);
    expect(it).toMatchObject({ owner: "prd/a", status: "in-progress" });
    expect(() => fmt.claim(it, "prd/b", false)).toThrow(/already claimed by prd\/a/);
    fmt.claim(it, "prd/a", false); // the owner again is fine
    fmt.claim(it, "prd/b", true);
    expect(it.owner).toBe("prd/b");
    fmt.release(it);
    expect(it).toMatchObject({ owner: "", status: "triaged" });
  });

  it("validates set", () => {
    const it = fmt.find(FORM, fmt.parse(FORM, DOC), "B-1");
    fmt.setField(FORM, it, "status", "dropped");
    expect(it.status).toBe("dropped");
    expect(() => fmt.setField(FORM, it, "status", "done")).toThrow(/status/);
    expect(() => fmt.setField(FORM, it, "id", "B-9")).toThrow(/can't set/);
  });

  it("derives statuses from containment, leaving manual ones alone", () => {
    const it = { ...fmt.find(FORM, fmt.parse(FORM, DOC), "B-1"), commit: "abc", status: "ready" };
    expect(fmt.derive(it, { dev: false, staging: false, main: false })).toBe("ready");
    expect(fmt.derive(it, { dev: true, staging: false, main: false })).toBe("landed");
    expect(fmt.derive(it, { dev: true, staging: true, main: false })).toBe("staging");
    expect(fmt.derive(it, { dev: true, staging: true, main: true })).toBe("live");
    expect(fmt.derive({ ...it, status: "dropped" }, { dev: true, staging: true, main: true })).toBe(
      "dropped",
    );
    expect(fmt.derive({ ...it, commit: "" }, { dev: true, staging: true, main: true })).toBe("ready");
  });
});

describe("inbox", () => {
  const INBOX = `# Inbox

Add a line under a heading.

- not under a heading, ignored

## Bugs

- Login link can be clicked twice (B-1)
- The timeline jumps when I scroll
  It happens on my phone.
  Only in cards view.

## Change requests
* Bigger day headers

## Big plans
- Medication tracking

## Random thoughts
- Dark mode?

### Deeper heading
- ignored too

\`\`\`
## Bugs
- inside a code fence
\`\`\`
`;

  it("finds bullets under ## headings, with their type, details and tag", () => {
    const entries = inboxFmt.parseInbox(FORM, INBOX);
    expect(entries.map((e) => [e.type, e.text, e.id])).toEqual([
      ["bug", "Login link can be clicked twice", "B-1"],
      ["bug", "The timeline jumps when I scroll", null],
      ["change", "Bigger day headers", null],
      ["plan", "Medication tracking", null],
      ["feature", "Dark mode?", null],
    ]);
    expect(entries[1].details).toBe("It happens on my phone.\nOnly in cards view.");
    expect(inboxFmt.newInboxEntries(FORM, INBOX)).toHaveLength(4);
  });

  it("maps headings to types", () => {
    expect(inboxFmt.typeForHeading("BUGS:")).toBe("bug");
    expect(inboxFmt.typeForHeading("Feature requests")).toBe("feature");
    expect(inboxFmt.typeForHeading("Questions")).toBe("question");
    expect(inboxFmt.typeForHeading("Something else")).toBe("feature");
  });

  it("tags a line in place, leaving every other line as it was", () => {
    const line = inboxFmt.parseInbox(FORM, INBOX)[1].line;
    const out = inboxFmt.tagInboxLine(INBOX, line, "B-7");
    expect(out.split("\n")[line]).toBe("- The timeline jumps when I scroll (B-7)");
    expect(out.replace(" (B-7)", "")).toBe(INBOX);
    expect(inboxFmt.newInboxEntries(FORM, out)).toHaveLength(3);
  });

  it("shortens long bullets to a title", () => {
    const long = "word ".repeat(40).trim();
    const title = inboxFmt.titleFromBullet(long);
    expect(title.length).toBeLessThanOrEqual(101);
    expect(title.endsWith("…")).toBe(true);
    expect(inboxFmt.titleFromBullet("short  one")).toBe("short one");
  });
});

describe("archive and doctor helpers", () => {
  const item = (title, notes = "") => ({
    id: "B-1",
    type: "bug",
    title,
    status: "inbox",
    prd: "",
    owner: "",
    commit: "",
    notes,
  });
  const entry = (text, details = "") => ({ line: 0, type: "bug", text, details, id: "B-1" });

  it("removes tagged bullets with their details, and nothing else", () => {
    const text =
      "# Inbox\n\n## Bugs\n\n- One (B-1)\n  detail\n\n  more detail\n- Two (B-2)\n- Three\n  its detail\n\n## Other\n\n- Four (B-1x)\n";
    expect(inboxFmt.removeInboxEntries(FORM, text, ["B-1", "B-3"])).toBe(
      "# Inbox\n\n## Bugs\n\n- Two (B-2)\n- Three\n  its detail\n\n## Other\n\n- Four (B-1x)\n",
    );
    expect(inboxFmt.removeInboxEntries(FORM, text, [])).toBe(text);
  });

  it("leaves an emptied section and the end of the file formatted", () => {
    const text = "# Inbox\n\n## Bugs\n\n- One (B-1)\n  detail\n\n## Questions\n\n- Two (B-2)\n";
    expect(inboxFmt.removeInboxEntries(FORM, text, ["B-1", "B-2"])).toBe(
      "# Inbox\n\n## Bugs\n\n## Questions\n",
    );
  });

  it("tells whether a title came from a bullet", () => {
    expect(inboxFmt.titleFromEntry(entry("Dates overflow on phones"), item("Dates overflow on phones"))).toBe(
      true,
    );
    // Retitled by an agent, sharing words with the bullet.
    expect(
      inboxFmt.titleFromEntry(
        entry("Login link allows clicking multiple times while already loading login flow... very slow."),
        item("Sign-in can be submitted again while it's loading, and the first load is slow"),
      ),
    ).toBe(true);
    // Quoted by ingest's note.
    expect(
      inboxFmt.titleFromEntry(
        entry("Some long thing"),
        item("Other words", "- d (x): From the inbox: Some long thing"),
      ),
    ).toBe(true);
    // The B-106 case.
    expect(
      inboxFmt.titleFromEntry(
        entry("Browser testing without a timeout keeps causing hung processes."),
        item("Turning email invites off also blocks staff owner invites from /admin"),
      ),
    ).toBe(false);
  });

  it("reads the summary rows as written, and the ones render would write", () => {
    const b = fmt.parse(FORM, "# B\n\n## Items\n\n### B-2 · bug · Two\n\n- status: inbox\n");
    const text = fmt.render(FORM, b);
    expect(fmt.summaryRows(FORM, text)).toEqual(fmt.expectedSummaryRows(FORM, b));
    expect(fmt.summaryRows(FORM, text).map((r) => r.id)).toEqual(["B-2"]);
  });

  it("keeps duplicate ids only when lenient, and skips reserved ids", () => {
    const dup = "# B\n\n## Items\n\n### B-1 · bug · A\n\n### B-1 · bug · B\n";
    expect(() => fmt.parse(FORM, dup)).toThrow(/B-1 appears twice/);
    expect(fmt.duplicateIds(fmt.parse(FORM, dup, { lenient: true }).items)).toEqual(["B-1"]);
    expect(fmt.nextId(FORM, { preamble: "", items: [item("x")], reserved: ["B-7", "B-3"] })).toBe("B-8");
  });
});

describe("similarItems", () => {
  const it_ = (id, title, extra = {}) => ({ id, title, status: "triaged", prd: "topic", ...extra });

  it("matches the same title reworded lightly", () => {
    const items = [it_("B-1", "Login link can be clicked twice")];
    expect(inboxFmt.similarItems(FORM, "The login link gets clicked twice", items).map((m) => m.id)).toEqual([
      "B-1",
    ]);
  });

  it("finds an archived match and marks it, with status and topic", () => {
    const items = [it_("B-2", "Calendar export drops the time zone", { status: "live", archived: true })];
    expect(inboxFmt.similarItems(FORM, "Calendar export drops time zones", items)).toEqual([
      expect.objectContaining({ id: "B-2", status: "live", topic: "topic", archived: true }),
    ]);
    expect(
      inboxFmt.similarLine(inboxFmt.similarItems(FORM, "Calendar export drops time zones", items)[0]),
    ).toBe("B-2  live (archived)  topic  Calendar export drops the time zone");
  });

  it("doesn't match unrelated titles that share only common words", () => {
    const items = [it_("B-1", "Add a button to the timeline"), it_("B-2", "The medication list is slow")];
    expect(inboxFmt.similarItems(FORM, "Add a filter to the calendar", items)).toEqual([]);
  });

  it("puts the best match first", () => {
    const items = [
      it_("B-1", "Dose reminder email arrives late on weekends"),
      it_("B-2", "Dose reminder email arrives late"),
    ];
    expect(inboxFmt.similarItems(FORM, "Dose reminder email arrives late", items).map((m) => m.id)).toEqual([
      "B-2",
      "B-1",
    ]);
  });

  it("matches identical short titles, but not ones that differ only by a number", () => {
    expect(inboxFmt.similarItems(FORM, "Dates", [it_("B-1", "dates")])).toHaveLength(1);
    expect(inboxFmt.similarItems(FORM, "Parallel 1", [it_("B-1", "Parallel 2")])).toEqual([]);
  });

  it("doesn't match titles alike only in the folders and extensions they name (RISA-1536)", () => {
    const items = [
      it_(
        "RISA-1524",
        "Fleet ranks and the ledger of the user's words on the hub (the store's fleet-ranks.json and fleet-ledger.json, loops/fleet-records.mjs)",
      ),
      it_("RISA-1526", "Notices on the hub: .loops/.notices (loops/notices.mjs, ci/ci-io.mjs) as hub rows"),
    ];
    for (const text of [
      "The fleet brief on the hub",
      "The fleet brief on the hub: the written brief (the store's fleet-brief.json, loops/fleet-brief.mjs) as a hub record, not a git file",
      "Session requests on the hub",
      "Session requests on the hub: .loops/.requests (loops/session-requests.mjs) as hub rows",
      "Job records on the hub",
      "Job records on the hub: .loops/.jobs (loops/job.mjs, loops/tidy.mjs) as hub rows",
    ])
      expect(inboxFmt.similarItems(FORM, text, items)).toEqual([]);
  });

  it("still matches titles naming the same file", () => {
    const items = [it_("B-1", "Calendar export (lib/calendar-export.mjs) drops the time zone")];
    expect(
      inboxFmt.similarItems(FORM, "calendar-export.mjs drops time zones", items).map((m) => m.id),
    ).toEqual(["B-1"]);
  });

  it("returns nothing for an empty backlog or empty text", () => {
    expect(inboxFmt.similarItems(FORM, "Anything at all", [])).toEqual([]);
    expect(inboxFmt.similarItems(FORM, "  ", [it_("B-1", "Anything")])).toEqual([]);
  });
});
