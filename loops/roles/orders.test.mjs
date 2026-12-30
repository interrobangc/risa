// The user's standing orders read from a preferences doc (orders.ts): where one starts and ends, the mark
// at its end, and what is wrong with a doc's marks against the doc before it.
import { describe, expect, it } from "vitest";
import { aboutRisa, markFaults, ordersIn, unmarked } from "./orders.ts";

const doc = (/** @type {string[]} */ ...lines) =>
  ["# Preferences", "", "Intro.", "", ...lines, ""].join("\n");
const markOf = (/** @type {string} */ line) => ordersIn(doc(line))[0]?.mark ?? null;
const all = () => null;

describe("the orders of a doc", () => {
  it("are its bullets at the left edge, each with its nested lines, to the next line at the left edge", () => {
    const text = doc(
      "- **Jam before butter:** always. (the user)",
      "  - on toast too",
      "",
      "  - and on scones [code: src/toast.ts]",
      "- plain words with no bold opening are cut to eight of them",
      "",
      "**Reminders**",
      "",
      "  an indented line of no order",
      "- last [agents only: a reminder]",
      "## Another part",
      "words",
    );
    expect(ordersIn(text).map((o) => [o.lead, o.text.split("\n").length, o.mark?.kind ?? null])).toEqual([
      ["Jam before butter", 4, "code"],
      ["plain words with no bold opening are cut", 1, null],
      ["last [agents only: a reminder]", 1, "agents only"],
    ]);
  });

  it.each([
    ["- a [risa: RISA-1]", { kind: "risa", ids: ["RISA-1"] }],
    ["- a [risa: RISA-1, B-2]", { kind: "risa", ids: ["RISA-1", "B-2"] }],
    ["- a [code: src/a.ts, risa:loops/b.ts]", { kind: "code", files: ["src/a.ts", "risa:loops/b.ts"] }],
    ["- a [code: app/[slug]/page.tsx]", { kind: "code", files: ["app/[slug]/page.tsx"] }],
    ["- a [agents only: how to talk]", { kind: "agents only", why: "how to talk" }],
    ["- a [agents only: risa: a review]", { kind: "agents only", why: "risa: a review" }],
    ["- a [risa: RISA-1] and more", null],
    ["- a [code: src/a.ts] and [a link]", null],
    ["- a [risa: ]", null],
    ["- a [risa: RISA-1,]", null],
    ["- a [code: risa:]", null],
    ["- a [agents only: risa: ]", null],
    ["- a [link](b.md)", null],
  ])("%s", (line, mark) => {
    expect(markOf(line)).toEqual(mark);
  });

  it("are about how Risa works by their marks", () => {
    const about = (/** @type {string} */ mark) => aboutRisa(/** @type {any} */ (ordersIn(`- a ${mark}`)[0]));
    expect(["[risa: RISA-1]", "[code: risa:a.ts]", "[agents only: risa: x]"].map(about)).toEqual([
      true,
      true,
      true,
    ]);
    expect(["", "[code: a.ts]", "[agents only: x]"].map(about)).toEqual([false, false, false]);
  });

  it("read without their marks as they did before them, on the last line or on one of its own", () => {
    const words = ["- **A:** b\n  - c", "- **A:** see [d] (the user)"];
    const read = [
      `${words[0]} [risa: RISA-1]`,
      `${words[0]}\n  - [code: a.ts]`,
      `${words[1]} [code: [d].ts]`,
    ];
    expect(read.map((t) => unmarked(/** @type {any} */ (ordersIn(t)[0])))).toEqual([
      words[0],
      words[0],
      words[1],
    ]);
  });
});

describe("the faults of a doc's marks", () => {
  it("name every order with none, new or old", () => {
    const text = doc("- **Old:** x", "- **Marked:** y [agents only: z]");
    expect(markFaults(text, text, all)).toEqual([expect.stringContaining('"Old"')]);
  });

  it("ask about what is named of a new or a changed order alone, each thing it names", () => {
    /** @type {any[]} */ const asked = [];
    const before = doc("- **Kept:** x [code: gone.ts]", "- **Changed:** y [risa: RISA-1]");
    const after = doc(
      "- **Kept:** x [code: gone.ts]",
      "- **Changed:** y, now [risa: RISA-1, RISA-2]",
      "- **New:** z [code: a.ts, risa:b.ts]",
    );
    const known = (/** @type {any} */ c) => (asked.push(c), c.item === "RISA-2" ? "no RISA-2" : null);
    expect(markFaults(before, after, known)).toEqual(['"Changed": no RISA-2']);
    expect(asked).toEqual([
      { item: "RISA-1" },
      { item: "RISA-2" },
      { file: "a.ts", ofRisa: false },
      { file: "b.ts", ofRisa: true },
    ]);
  });

  it("want the never list's order marked on a line of its own, also where it was saved otherwise", () => {
    const line = "- **Default on silence:** take it. Never (`--waits`): money. (a note, 2026-11-22)";
    expect(markFaults(null, doc(line, "  - [code: a.ts]"), all)).toEqual([]);
    const wrong = doc(`${line} [code: a.ts]`);
    expect(markFaults(wrong, wrong, all)).toHaveLength(1);
    expect(markFaults(null, doc(line), all)).toEqual([expect.stringContaining("nested line")]);
  });
});
