// card-later.ts (RISA-2333): a card's "Later, if you want it" field read, and filed into its
// held follow-on row through a fake backlog command that records each call.
import { describe, expect, it } from "vitest";

import { checkpointWhy } from "../../backlog/door.ts";
import { fileLater, followOnRow, laterOf } from "./card-later.ts";

// The shape of a real card (fictional topic and items).
const CARD = `Problem: the lamps have no rules.

Smallest thing that passes: about 6 slices.

Parts added beyond your words:
1. The split follow-up is filed by land.

Later, if you want it (lamp-rules-3, held for your pick): the lamps' own definitions (RISA-24); the lamp model config key (the model half of RISA-25); a project's check picking up the lamp checks (RISA-28, RISA-29); the other listed-not-built checks (no runtime deps, tests beside modules).

Won't do: split any file already over the limit.`;

describe("laterOf", () => {
  it("reads the row and each part, ids only from parentheses holding nothing else", () => {
    expect(laterOf(CARD)).toEqual({
      row: "lamp-rules-3",
      parts: [
        { text: "the lamps' own definitions (RISA-24)", ids: ["RISA-24"] },
        { text: "the lamp model config key (the model half of RISA-25)", ids: [] },
        {
          text: "a project's check picking up the lamp checks (RISA-28, RISA-29)",
          ids: ["RISA-28", "RISA-29"],
        },
        { text: "the other listed-not-built checks (no runtime deps, tests beside modules)", ids: [] },
      ],
      words: ["held", "for", "your", "pick"],
    });
  });

  it("reads bullets under a bold label, ending at the next field", () => {
    const text = "**Later, if you want it:**\n- a lamp timer\n- dimming (B-7)\n**Won't do:** colours";
    expect(laterOf(text)).toEqual({
      row: null,
      parts: [
        { text: "a lamp timer", ids: [] },
        { text: "dimming (B-7)", ids: ["B-7"] },
      ],
      words: [],
    });
  });

  it("finds no parts for none, or no field", () => {
    expect(laterOf("Later, if you want it: none.\n\nWon't do: x").parts).toEqual([]);
    expect(laterOf("Problem: x\n\nWon't do: y").parts).toEqual([]);
  });
});

describe("laterOf's sentence end (RISA-3788)", () => {
  const texts = (field) => laterOf(`Later, if you want it: ${field}`).parts.map((p) => p.text);

  it("drops the sentences after the parts, a period in parentheses or after e.g. ending none", () => {
    expect(texts("a; b (see x. Y). Note; more")).toEqual(["a", "b (see x. Y)"]);
    expect(texts("a; b e.g. Foo; c")).toEqual(["a", "b e.g. Foo", "c"]);
    expect(texts("a; b; c")).toEqual(["a", "b", "c"]);
  });

  it("keeps bullets whole, two sentences each", () => {
    const text = "Later, if you want it:\n- one part. It Says more\n- two part. And More\nWon't do: x";
    expect(laterOf(text).parts.map((p) => p.text)).toEqual(["one part. It Says more", "two part. And More"]);
  });
});

describe("laterOf's row after the colon, and a ';' in parentheses (RISA-2619, RISA-2692)", () => {
  it("reads a row prefix after the colon as one before it, and an id's parentheses as a part", () => {
    const want = {
      row: "filters-2",
      parts: [
        { text: "partA", ids: [] },
        { text: "partB", ids: [] },
        { text: "(RISA-1601)", ids: ["RISA-1601"] },
      ],
      words: ["held", "for", "your", "pick"],
    };
    expect(
      laterOf("Later, if you want it: (filters-2, held for your pick): partA; partB; (RISA-1601)"),
    ).toEqual(want);
    expect(
      laterOf("Later, if you want it (filters-2, held for your pick): partA; partB; (RISA-1601)"),
    ).toEqual(want);
    const ids = laterOf("Later, if you want it: (RISA-1935); the same audit elsewhere");
    expect(ids.row).toBe(null);
    expect(ids.parts.map((p) => p.text)).toEqual(["(RISA-1935)", "the same audit elsewhere"]);
  });

  it("splits only at a ';' outside parentheses", () => {
    expect(laterOf("Later, if you want it: partA (your rule 8; not in this build); partB").parts).toEqual([
      { text: "partA (your rule 8; not in this build)", ids: [] },
      { text: "partB", ids: [] },
    ]);
  });
});

describe("followOnRow", () => {
  it("numbers a numbered topic on, else adds -later", () => {
    expect(followOnRow("lamp-rules-2")).toBe("lamp-rules-3");
    expect(followOnRow("lamp-rules")).toBe("lamp-rules-later");
  });
});

/**
 * A fake backlog: ITEMS by id ({ status, prd, title }), recording calls; ALIKE, the ids an add
 * without --anyway stops on (exit 3), printed as backlog's lookAlikeLine prints them;
 * QUEUE: add and set queue as f3 (its queueCommand's words), changing nothing.
 */
function fake(items, { alike = [], failAdd = false, queue = false } = {}) {
  const calls = [];
  let next = 100;
  const run = (args) => {
    calls.push(args);
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (args[0] === "prd" && args[1] === "add")
      return failAdd ? { status: 1, stdout: "", stderr: "hub down" } : ok(`added ${args[2]}`);
    if (args[0] === "list") {
      const row = args[args.indexOf("--prd") + 1];
      return ok(
        JSON.stringify(
          Object.entries(items)
            .filter(([, i]) => i.prd === row)
            .map(([id, i]) => ({ id, ...i })),
        ),
      );
    }
    if (args[0] === "show") {
      const i = items[args[1]];
      return i
        ? ok(`${args[1]} · feature · ${i.title}\n  status: ${i.status}\n  prd: ${i.prd}\n\n${i.notes ?? ""}`)
        : { status: 1, stdout: "", stderr: `no item ${args[1]}` };
    }
    if (queue && (args[0] === "add" || args[0] === "set"))
      return ok(`queued f3: ${args.join(" ")} (filed when the hub is back)\n`);
    if (args[0] === "set") {
      items[args[1]].prd = args[2].slice(4);
      return ok("");
    }
    if (args[0] === "add") {
      if (alike.length && !args.includes("--anyway")) {
        const lines = alike.map((id) => `  ${id}  ${items[id].status}  ${items[id].prd || "no topic"}  x`);
        const stderr = [
          "backlog: this looks like what's already filed; nothing was added:",
          ...lines,
          "Note it.",
        ];
        return { status: 3, stdout: "", stderr: stderr.join("\n") };
      }
      const id = `RISA-${next++}`;
      items[id] = { status: "triaged", prd: args[args.indexOf("--prd") + 1], title: args[2] };
      return ok(`filed ${id}`);
    }
    throw new Error(`unexpected ${args.join(" ")}`);
  };
  return { run, calls, items };
}

const ITEMS = () => ({
  "RISA-24": { status: "triaged", prd: "fixes-bug", title: "definitions" },
  "RISA-28": { status: "triaged", prd: "", title: "checks" },
  "RISA-29": { status: "landed", prd: "lamp-rules-2", title: "done one" },
});

describe("fileLater", () => {
  it("adds the missing row held with the marker, moves named items, files the rest, and again files nothing new", () => {
    const f = fake(ITEMS());
    const later = laterOf(CARD);
    const first = fileLater({ topic: "lamp-rules-2", askId: "a16", later, rows: [], run: f.run });
    expect(first.failed).toEqual([]);
    expect(f.calls[0]).toEqual([
      "prd",
      "add",
      "lamp-rules-3",
      "after=lamp-rules-2",
      "flags=hold",
      `why=${checkpointWhy("follows lamp-rules-2 (card a16's later parts)")}`,
    ]);
    expect(f.items["RISA-24"].prd).toBe("lamp-rules-3");
    expect(f.items["RISA-28"].prd).toBe("lamp-rules-3");
    expect(f.items["RISA-29"].prd).toBe("lamp-rules-2");
    expect(first.lines).toContain("RISA-29 is landed: left where it is");
    const filed = Object.values(f.items)
      .filter((i) => i.prd === "lamp-rules-3")
      .map((i) => i.title);
    expect(filed).toContain("the lamp model config key (the model half of RISA-25)");
    expect(filed).toHaveLength(4);
    const rows = [{ topic: "lamp-rules-3", flags: ["hold"] }];
    const before = f.calls.length;
    const again = fileLater({ topic: "lamp-rules-2", askId: "a16", later, rows, run: f.run });
    expect(again.failed).toEqual([]);
    expect(f.calls.slice(before).filter((c) => c[0] === "add" || c[0] === "set" || c[0] === "prd")).toEqual(
      [],
    );
  });

  it("refuses a row that is running or done, and says what it couldn't file", () => {
    const later = laterOf(CARD);
    const running = fileLater({
      topic: "lamp-rules-2",
      askId: "a16",
      later,
      rows: [{ topic: "lamp-rules-3", flags: [] }],
      run: fake(ITEMS()).run,
    });
    expect(running.failed[0]).toMatch(/lamp-rules-3 isn't held/);
    const done = fileLater({
      topic: "lamp-rules-2",
      askId: "a16",
      later,
      rows: [{ topic: "lamp-rules-3", flags: ["done"] }],
      run: fake(ITEMS()).run,
    });
    expect(done.failed[0]).toMatch(/lamp-rules-3 is done/);
    const down = fileLater({
      topic: "lamp-rules-2",
      askId: "a16",
      later,
      rows: [],
      run: fake(ITEMS(), { failAdd: true }).run,
    });
    expect(down.failed).toEqual(["couldn't add the held row lamp-rules-3: hub down"]);
    const alike = fileLater({
      topic: "lamp-rules-2",
      askId: "a16",
      later,
      rows: [{ topic: "lamp-rules-3", flags: ["hold"] }],
      run: fake(ITEMS(), { alike: ["RISA-28"] }).run,
    });
    // The last part's look-alike, RISA-28, was moved into the row by the part before it.
    expect(alike.failed).toHaveLength(1);
    expect(alike.failed[0]).toMatch(/a look-alike exists/);
  });

  it("leaves an item in progress in another topic where it is, still moving a triaged one", () => {
    const f = fake({
      "RISA-24": { status: "in-progress", prd: "fixes-bug", title: "definitions" },
      "RISA-28": { status: "triaged", prd: "", title: "checks" },
    });
    const later = {
      row: "lamp-rules-3",
      parts: [{ text: "both (RISA-24, RISA-28)", ids: ["RISA-24", "RISA-28"] }],
    };
    const rows = [{ topic: "lamp-rules-3", flags: ["hold"] }];
    const out = fileLater({ topic: "lamp-rules-2", askId: "a16", later, rows, run: f.run });
    expect(out.failed).toEqual([]);
    expect(f.calls.filter((c) => c[0] === "set" && c[1] === "RISA-24")).toEqual([]);
    expect(f.items["RISA-24"].prd).toBe("fixes-bug");
    expect(out.lines).toContain("RISA-24 is in progress in fixes-bug: left where it is");
    expect(f.items["RISA-28"].prd).toBe("lamp-rules-3");
  });

  it("says a queued add or move is queued, and a rerun queues neither again (RISA-2347)", () => {
    const later = {
      row: "lamp-rules-3",
      parts: [
        { text: "a lamp timer", ids: [] },
        { text: "dimming (RISA-28)", ids: ["RISA-28"] },
      ],
    };
    const rows = [{ topic: "lamp-rules-3", flags: ["hold"] }];
    const f = fake(ITEMS(), { queue: true });
    const first = fileLater({ topic: "lamp-rules-2", askId: "a16", later, rows, run: f.run });
    expect(first.failed).toEqual([]);
    expect(first.lines.some((l) => /\bfiled in\b|\bmoved to\b/.test(l))).toBe(false);
    expect(first.lines.filter((l) => l.includes("(f3)"))).toHaveLength(2);
    const queued = f.calls.filter((c) => c[0] === "add" || c[0] === "set");
    expect(queued).toHaveLength(2);
    const again = fake(ITEMS(), { queue: true });
    const rerun = fileLater({ topic: "lamp-rules-2", askId: "a16", later, rows, run: again.run, queued });
    expect(rerun.failed).toEqual([]);
    expect(again.calls.filter((c) => c[0] === "add" || c[0] === "set")).toEqual([]);
  });

  it("files a dashless word's existing held row, else the follow-on row (RISA-3154)", () => {
    const text = "Later, if you want it (mvp, held for your pick): a lamp timer; dimming (RISA-28).";
    const later = laterOf(text);
    const held = fake(ITEMS());
    const rows = [{ topic: "mvp", flags: ["hold"] }];
    const into = fileLater({ topic: "lamp-rules", askId: "a16", later, rows, run: held.run });
    expect(into.failed).toEqual([]);
    expect(into.row).toBe("mvp");
    expect(held.calls.filter((c) => c[0] === "prd")).toEqual([]);
    expect(held.items["RISA-28"].prd).toBe("mvp");
    expect(Object.values(held.items).filter((i) => i.prd === "mvp")).toHaveLength(2);
    const none = fake(ITEMS());
    const out = fileLater({ topic: "lamp-rules", askId: "a16", later, rows: [], run: none.run });
    expect(out.row).toBe("lamp-rules-later");
    expect(none.calls[0].slice(0, 3)).toEqual(["prd", "add", "lamp-rules-later"]);
    expect(none.items["RISA-28"].prd).toBe("lamp-rules-later");
  });

  it("files a dashed numbered row that exists, adding none (RISA-3154)", () => {
    const text = "Later, if you want it (`documents-later-2`, held for your pick): a photo caption.";
    const f = fake({});
    const rows = [{ topic: "documents-later-2", flags: ["hold"] }];
    const out = fileLater({ topic: "documents-later", askId: "a16", later: laterOf(text), rows, run: f.run });
    expect(out.failed).toEqual([]);
    expect(out.row).toBe("documents-later-2");
    expect(f.calls.filter((c) => c[0] === "prd")).toEqual([]);
    expect(Object.values(f.items).map((i) => i.prd)).toEqual(["documents-later-2"]);
  });

  it("files a part whose only look-alike is the carded topic's own item; refuses one elsewhere (RISA-3154)", () => {
    const later = { row: "lamp-rules-3", parts: [{ text: "a lamp timer", ids: [] }] };
    const rows = [{ topic: "lamp-rules-3", flags: ["hold"] }];
    const own = fake(ITEMS(), { alike: ["RISA-24"] });
    const filed = fileLater({ topic: "fixes-bug", askId: "a16", later, rows, run: own.run });
    expect(filed.failed).toEqual([]);
    expect(Object.values(own.items).filter((i) => i.prd === "lamp-rules-3")).toHaveLength(1);
    const elsewhere = fake(ITEMS(), { alike: ["RISA-24"] });
    const refused = fileLater({ topic: "lamp-rules-2", askId: "a16", later, rows, run: elsewhere.run });
    expect(refused.failed[0]).toMatch(/a look-alike exists/);
    expect(elsewhere.calls.filter((c) => c.includes("--anyway"))).toEqual([]);
  });

  it("reports a part whose look-alike is already in the row as there; refuses one elsewhere (RISA-2619)", () => {
    const later = { row: "lamp-rules-3", parts: [{ text: "a lamp timer", ids: [] }] };
    const rows = [{ topic: "lamp-rules-3", flags: ["hold"] }];
    const items = { ...ITEMS(), "RISA-40": { status: "triaged", prd: "lamp-rules-3", title: "lamp timers" } };
    const there = fileLater({
      topic: "lamp-rules-2",
      askId: "a16",
      later,
      rows,
      run: fake(items, { alike: ["RISA-40"] }).run,
    });
    expect(there.failed).toEqual([]);
    expect(there.lines.some((l) => l.includes("RISA-40"))).toBe(true);
    const elsewhere = fileLater({
      topic: "lamp-rules-2",
      askId: "a16",
      later,
      rows,
      run: fake(ITEMS(), { alike: ["RISA-28"] }).run,
    });
    expect(elsewhere.failed[0]).toMatch(/a look-alike exists/);
  });

  it("leaves a part an earlier run filed and someone moved, or one like items of the topic and the row alike (RISA-3348)", () => {
    const later = { row: "lamp-rules-3", parts: [{ text: "a lamp timer", ids: [] }] };
    const rows = [{ topic: "lamp-rules-3", flags: ["hold"] }];
    const item = (prd, notes = "") => ({ status: "triaged", prd, title: "lamp timers", notes });
    const from = (topic) => `- 2026-11-20 (t): A later part of ${topic}'s card a9`;
    const file = (items) => {
      const f = fake(items, { alike: Object.keys(items) });
      return {
        ...fileLater({ topic: "lamp-rules-2", askId: "a16", later, rows, run: f.run }),
        calls: f.calls,
      };
    };
    for (const items of [
      { "RISA-40": item("lamps-later", from("lamp-rules-2")) },
      { "RISA-40": item("lamp-rules-2", from("lamp-rules-2")) },
      { "RISA-40": item("lamp-rules-2"), "RISA-41": item("lamp-rules-3") },
    ]) {
      const r = file(items);
      expect(r.failed).toEqual([]);
      expect(r.lines).toHaveLength(1);
      expect(r.calls.filter((c) => c.includes("--anyway"))).toEqual([]);
    }
    expect(file({ "RISA-40": item("lamps-later", from("lamp-rules")) }).failed).toHaveLength(1);
  });

  it("files nothing for a part whose look-alike can't be read, saying so (RISA-3348)", () => {
    const later = { row: "lamp-rules-3", parts: [{ text: "a lamp timer", ids: [] }] };
    const rows = [{ topic: "lamp-rules-3", flags: ["hold"] }];
    const f = fake(ITEMS(), { alike: ["RISA-29"] });
    const run = (args) =>
      args[0] === "show" ? { status: 1, stdout: "", stderr: "the hub is down" } : f.run(args);
    const r = fileLater({ topic: "lamp-rules-2", askId: "a16", later, rows, run });
    expect(r.failed).toEqual([expect.stringMatching(/couldn't read RISA-29.*the hub is down/)]);
    expect(f.calls.filter((c) => c.includes("--anyway"))).toEqual([]);
  });

  it("moves an item named by the project's own prefix, or with a comment after it (RISA-3596)", () => {
    const text =
      "Later, if you want it (pond-2, held for your pick): (POND-93); reeds (POND-7; cut last year)";
    const later = laterOf(text, "POND-\\d+");
    expect(later.parts.map((p) => p.ids)).toEqual([["POND-93"], ["POND-7"]]);
    const f = fake({
      "POND-93": { status: "triaged", prd: "pond-later", title: "frogs" },
      "POND-7": { status: "triaged", prd: "", title: "reeds" },
    });
    const rows = [{ topic: "pond-2", flags: ["hold"] }];
    fileLater({ topic: "pond", askId: "a16", later, rows, run: f.run, id: "POND-\\d+" });
    expect(Object.values(f.items).map((i) => i.prd)).toEqual(["pond-2", "pond-2"]);
  });

  it("does nothing for a card with no later parts", () => {
    const f = fake({});
    expect(
      fileLater({ topic: "x", askId: "a1", later: laterOf("Problem: x"), rows: [], run: f.run }),
    ).toEqual({ row: null, lines: [], failed: [] });
    expect(f.calls).toEqual([]);
  });

  it("files the part of a field with a trailing comment, not the comment (RISA-3788)", () => {
    const later = laterOf(
      "Later, if you want it (mjs-to-ts-folders-2, held for your pick): dispatch and fleet (about 12k). Each part is about one topic; files the running bug-fix topic is editing wait for it",
    );
    expect(later.row).toBe("mjs-to-ts-folders-2");
    expect(later.parts).toEqual([{ text: "dispatch and fleet (about 12k)", ids: [] }]);
    const f = fake({});
    const rows = [{ topic: "mjs-to-ts-folders-2", flags: ["hold"] }];
    const r = fileLater({ topic: "mjs-to-ts-folders", askId: "m3025", later, rows, run: f.run });
    expect(r.failed).toEqual([]);
    expect(f.calls.filter((c) => c[0] === "add").map((c) => c[2])).toEqual([
      "dispatch and fleet (about 12k)",
    ]);
  });
});
