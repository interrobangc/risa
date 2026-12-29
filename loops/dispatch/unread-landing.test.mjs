// What git gives no answer on, landed or not (unread-landing.ts, RISA-5617): since when, and what is told of it.
import { describe, expect, it } from "vitest";
import { unreadMarks, unreadWords } from "./unread-landing.ts";

const MIN = 60_000;
const one = { topics: { a: "git gone quiet" }, asked: ["a"] };
const all = { topics: { a: "no branches", b: "no branches" }, asked: ["a", "b"], all: "no branches" };
const none = { topics: {}, asked: ["a", "b"] };

/** The topics each message covered, by the minute it was sent, over TICKS ([minute, what was read]). */
function told(/** @type {[number, any][]} */ ...ticks) {
  /** @type {any} */ let marks;
  const sent = [];
  for (const [min, unread] of ticks) {
    const now = min * MIN;
    const read = unreadMarks(marks, unread, now);
    marks = read.marks;
    for (const { covers } of unreadWords(read, unread, { machine: "oven", now })) {
      sent.push([min, ...covers]);
      for (const t of covers) marks[t].told = true;
    }
  }
  return sent;
}

describe("a topic git gives no answer on", () => {
  it("is told of once after the whole window, and again only after an answer in between", () => {
    expect(told([0, one], [29, one], [30, one], [90, one])).toEqual([[30, "a"]]);
    expect(told([0, one], [30, one], [31, none], [32, one], [61, one], [62, one])).toEqual([
      [30, "a"],
      [62, "a"],
    ]);
    expect(unreadMarks({ a: { since: 0, last: 0 } }, none, MIN).marks).toEqual({});
  });

  it("keeps its time through a tick that asked of others alone, and however far apart the ticks are", () => {
    expect(told([0, one], [29, { topics: {}, asked: ["b"] }], [30, one])).toEqual([[30, "a"]]);
    expect(told([0, one], [31, one])).toEqual([[31, "a"]]);
  });

  it("is told of in time when a read they all rest on fails just then, and not twice when that ends", () => {
    expect(told([0, one], [29, one], [30, all], [31, none])).toEqual([[30, "a"]]);
    expect(told([0, all], [30, all], [31, one], [90, one])).toEqual([[30, "a", "b"]]);
    // One the message didn't name has its own once it is due.
    const other = { topics: { b: "git gone quiet" }, asked: ["a", "b"] };
    expect(told([0, one], [30, all], [59, other], [60, other])).toEqual([
      [30, "a"],
      [60, "b"],
    ]);
    expect(told([0, one], [1, all], [29, all], [30, one])).toEqual([[30, "a"]]);
  });

  it("is named with its cause", () => {
    const read = unreadMarks({ a: { since: 0, last: 0 } }, one, 30 * MIN);
    const [{ text }] = unreadWords(read, one, { machine: "oven", now: 30 * MIN });
    for (const word of ["a has landed", "oven", "30 min", "git gone quiet"]) expect(text).toContain(word);
  });

  it("is told with its own cause while a read the others rest on fails (RISA-5695)", () => {
    const both = {
      topics: { a: "git gone quiet", b: "no branches" },
      asked: ["a", "b"],
      all: "no branches",
      own: ["a"],
    };
    const since = { a: { since: 0, last: 0 }, b: { since: 0, last: 0 } };
    const words = unreadWords(unreadMarks(since, both, 30 * MIN), both, { machine: "oven", now: 30 * MIN });
    const of = (/** @type {string} */ t) => words.filter(({ covers }) => covers.includes(t));
    expect(of("a")).toHaveLength(1);
    expect(of("a")[0].text).toContain("git gone quiet");
    expect(of("a")[0].text).not.toContain("no branches");
    expect(of("b").map(({ covers }) => covers)).toEqual([["b"]]);
    expect(of("b")[0].text).toContain("no branches");
    // In the same words too: it stays its own.
    const same = { ...both, topics: { a: "no branches", b: "no branches" } };
    const read1 = unreadMarks(since, same, 30 * MIN);
    expect(read1.marks.a.why).toBe("no branches");
    expect(read1.marks.b.why).toBeUndefined();
    const covered = unreadWords(read1, same, { machine: "oven", now: 30 * MIN }).map((w) => w.covers.join());
    expect(covered.toSorted()).toEqual(["a", "b"]);
    // One the shared read failed for just now, after a cause of its own: both are named, for it alone.
    const { marks } = unreadMarks(undefined, one, 0);
    const read = unreadMarks({ ...marks, b: { since: 0, last: 0 } }, all, 30 * MIN);
    const [{ text, covers }, ...more] = unreadWords(read, all, { machine: "oven", now: 30 * MIN });
    expect([covers, more]).toEqual([["a", "b"], []]);
    expect(text).toContain("no branches");
    expect(text.split("git gone quiet")).toHaveLength(2);
  });

  it("nobody asks about any more is forgotten in the end", () => {
    const elsewhere = { topics: {}, asked: ["b"] };
    expect(unreadMarks({ a: { since: 0, last: 0 } }, elsewhere, 25 * 60 * MIN).marks).toEqual({});
  });
});
