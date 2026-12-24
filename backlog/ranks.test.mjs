// The rank records (ranks.ts, RISA-794): the file's reading and writing, a set, a shift, a drop and what
// is closed, with their refusals. `risa fleet rank` runs them on the store (loops/commands/fleet-records.test.mjs).
// All projects, topics and machines are fictional.
import { describe, expect, it } from "vitest";
import { BacklogError } from "./items.ts";
import { closedRanks, dropRank, parseRanks, ranksFor, renderRanks, setRank } from "./ranks.ts";

const NOW = Date.parse("2026-11-29T12:00:00Z");
const BY = { machine: "mac-b", project: "orchard", session: "backlog" };
const noRanks = parseRanks(null);
/** setRank with the defaults: an opus rank from mac-b at NOW. */
const set = (/** @type {any} */ ranks, /** @type {Record<string, any>} */ row) =>
  setRank(ranks, { project: "bakery", why: "a reason", source: "opus", by: BY, now: NOW, ...row });

const refused = (/** @type {() => unknown} */ f) => {
  try {
    f();
  } catch (e) {
    expect(e).toBeInstanceOf(BacklogError);
    return /** @type {Error} */ (e).message;
  }
  throw new Error("not refused");
};

describe("the rank records", () => {
  it("reads an absent file as no ranks, and gives a written one back", () => {
    expect(noRanks).toEqual({ v: 1, seq: 0, ranks: [] });
    const { ranks } = set(noRanks, { topic: "bakery-2", order: 1, hold: true, cites: ["p1"] });
    expect(parseRanks(renderRanks(ranks))).toEqual(ranks);
    expect(ranks.ranks[0]).toEqual({
      id: "r1",
      project: "bakery",
      topic: "bakery-2",
      order: 1,
      hold: true,
      lanes: null,
      why: "a reason",
      cites: ["p1"],
      source: "opus",
      by: BY,
      at: new Date(NOW).toISOString(),
    });
  });

  it("refuses another version and a file that isn't JSON, naming the file", () => {
    expect(refused(() => parseRanks('{"v":2,"seq":0,"ranks":[]}'))).toBe(
      "fleet-ranks.json: version 2, and this release reads v: 1",
    );
    expect(refused(() => parseRanks("{"))).toMatch(/^fleet-ranks\.json: not JSON/);
    expect(refused(() => parseRanks('{"v":1}'))).toBe("fleet-ranks.json: its ranks must be a list");
  });

  it("refuses each case with one line", () => {
    expect(refused(() => set(noRanks, { topic: "bakery-2", lanes: 2 }))).toBe(
      "bakery/bakery-2: lanes go on a project row (bakery), not a topic row",
    );
    expect(refused(() => set(noRanks, { order: 1 }))).toBe(
      "bakery: order goes on a topic row (bakery/<topic>), not a project row",
    );
    expect(refused(() => set(noRanks, { topic: "bakery-2" }))).toBe(
      "bakery/bakery-2: a rank sets at least one of order, hold and lanes",
    );
    expect(refused(() => set(noRanks, { topic: "bakery-2", order: 0 }))).toBe(
      "bakery/bakery-2: order is a whole number from 1, not 0",
    );
    expect(refused(() => set(noRanks, { hold: true, why: "  " }))).toBe("bakery: a rank needs a why");
    expect(refused(() => set(noRanks, { hold: true, source: "haiku" }))).toBe(
      'unknown source "haiku": a rank\'s source is user, opus, fable',
    );
    const user = set(noRanks, { topic: "bakery-2", order: 1, source: "user" }).ranks;
    expect(refused(() => set(user, { topic: "bakery-2", hold: true, source: "opus" }))).toBe(
      "r1 (bakery/bakery-2) was set by the user: a opus write can't replace it (the user changes or drops it)",
    );
    expect(refused(() => dropRank(user, "r1", "fable"))).toBe(
      "r1 (bakery/bakery-2) was set by the user: a fable drop can't remove it (the user changes or drops it)",
    );
    expect(refused(() => dropRank(user, "r9", "user"))).toBe("no rank r9 (there are r1)");
  });

  it("takes a row with no cite from every source", () => {
    for (const source of ["user", "opus", "fable"])
      expect(set(noRanks, { hold: true, source }).rank).toMatchObject({ source, cites: [] });
  });

  it("a set of order shifts the project's other ordered rows; a replaced row keeps its id", () => {
    let r = set(noRanks, { topic: "a", order: 1 }).ranks; // r1
    r = set(r, { topic: "b", order: 2 }).ranks; // r2
    r = set(r, { topic: "c", order: 1 }).ranks; // r3, before a and b
    r = set(r, { project: "orchard", topic: "x", order: 1 }).ranks; // another project's row
    const order = () => ranksFor(r, "bakery").map((x) => `${x.topic}:${x.order}`);
    expect(order()).toEqual(["c:1", "a:2", "b:3"]);
    const moved = set(r, { topic: "a", order: 3, why: "after b now" });
    expect(moved.rank.id).toBe("r1");
    expect(moved.replaced?.id).toBe("r1");
    expect(moved.ranks.seq).toBe(4);
    r = moved.ranks;
    expect(order()).toEqual(["c:1", "b:2", "a:3"]);
    expect(ranksFor(r, "orchard").map((x) => x.order)).toEqual([1]);
    r = set(r, { lanes: 2 }).ranks; // the project row comes first
    r = set(r, { topic: "d", hold: true }).ranks; // unordered rows last
    expect(ranksFor(r, "bakery").map((x) => x.topic)).toEqual([null, "c", "b", "a", "d"]);
    r = dropRank(r, "r3", "opus").ranks; // c drops; the rest close up
    expect(order()).toEqual(["null:null", "b:1", "a:2", "d:null"]);
    expect(r.ranks.map((x) => x.id)).not.toContain("r3");
  });

  it("closedRanks marks a row whose topic its project no longer has open", () => {
    let r = set(noRanks, { topic: "bakery-1", hold: true }).ranks;
    r = set(r, { topic: "bakery-9", hold: true }).ranks;
    r = set(r, { lanes: 1 }).ranks;
    r = set(r, { project: "cellar", topic: "cellar-1", hold: true }).ranks; // not known: never closed
    expect(closedRanks(r, { bakery: ["bakery-1"] }).map((x) => [x.id, x.closed])).toEqual([
      ["r1", false],
      ["r2", true],
      ["r3", false],
      ["r4", false],
    ]);
  });
});
