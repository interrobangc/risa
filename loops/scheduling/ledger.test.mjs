// The ledger and what a rank is checked against (ledger.ts and rank-checks.ts, RISA-794), as unit cases.
// All projects, machines and words are fictional.
import { describe, expect, it } from "vitest";
import { MAX_ROW_LANES } from "./caps.ts";
import { RANKS_FILE as BRIEF_RANKS_FILE, LEDGER_FILE as BRIEF_LEDGER_FILE } from "../commands/fleet-brief.ts";
import { digestOf } from "../fleet/fleet-digest.ts";
import { isLedgerId } from "../shared/ledger-id.ts";
import {
  FleetError,
  LEDGER_FILE,
  addPref,
  checkTarget,
  dropPref,
  markPastRounds,
  parseLedger,
  renderLedger,
} from "./ledger.ts";
import { checkCites, checkLanes, closedIn, decidedForYou } from "./rank-checks.ts";
import { RANKS_FILE, parseRanks, setRank } from "../../backlog/door.ts";

const NOW = Date.parse("2026-11-29T12:00:00Z");
const BY = { machine: "mac-b", project: "orchard", session: "backlog" };

/** A fictional digest of PROJECT listing open rows TOPICS. */
const digest = (/** @type {string} */ project, /** @type {string[]} */ topics) =>
  digestOf({
    project,
    machine: "mac-a",
    now: NOW,
    facts: { rows: topics.map((topic) => ({ topic, state: "planned", flags: [], after: [], waiting: 0 })) },
  });

const refused = (/** @type {() => unknown} */ f) => {
  try {
    f();
  } catch (e) {
    expect(e).toBeInstanceOf(FleetError);
    return /** @type {Error} */ (e).message;
  }
  throw new Error("not refused");
};

const noRanks = parseRanks(null);
const noLedger = parseLedger(null);
const { ledger: oneLedger } = addPref(noLedger, {
  text: "Bread first this week.",
  scope: "bakery",
  by: BY,
  now: NOW,
});
/** setRank with the defaults: an opus rank from mac-b at NOW. */
const set = (/** @type {any} */ ranks, /** @type {Record<string, any>} */ row) =>
  setRank(ranks, { project: "bakery", why: "a reason", source: "opus", by: BY, now: NOW, ...row });

describe("the ledger and what a rank is checked against", () => {
  it("reads an absent ledger as an empty one, and gives a written one back", () => {
    expect(noLedger).toEqual({ v: 1, seq: 0, prefs: [] });
    expect(parseLedger(renderLedger(oneLedger))).toEqual(oneLedger);
    // What the commands take for an entry's id is what the ledger writes (RISA-5940).
    expect([oneLedger.prefs[0]?.id ?? "", "p", "a1", "p1 ", "xp1"].map(isLedgerId)).toEqual([
      true,
      ...[false, false, false, false],
    ]);
    expect(oneLedger.prefs[0]).toEqual({
      id: "p1",
      text: "Bread first this week.",
      scope: "bakery",
      at: new Date(NOW).toISOString(),
      by: BY,
      droppedAt: null,
    });
    expect([RANKS_FILE, LEDGER_FILE]).toEqual([BRIEF_RANKS_FILE, BRIEF_LEDGER_FILE]);
  });

  it("refuses another version and a file that isn't JSON, naming the file", () => {
    expect(() => parseLedger('{"v":9,"seq":0,"prefs":[]}')).toThrow(/^fleet-ledger\.json: version 9/);
    expect(() => parseLedger("{")).toThrow(/^fleet-ledger\.json: not JSON/);
    expect(() => parseLedger('{"v":1,"seq":0}')).toThrow(/^fleet-ledger\.json: its prefs must be a list$/);
  });

  it("refuses each case with one line", () => {
    const row = { project: "bakery", why: "a reason", source: "opus" };
    expect(refused(() => checkLanes({ ...row, lanes: MAX_ROW_LANES + 1 }))).toMatch(
      /lanes is a whole number from 0 to 19/,
    );
    expect(() => checkLanes({ ...row, lanes: MAX_ROW_LANES })).not.toThrow();
    expect(refused(() => checkCites(oneLedger, { ...row, cites: ["p7"] }))).toBe(
      "bakery: cites p7, and the ledger has no such entry (it has p1)",
    );
    const dropped = dropPref(oneLedger, "p1", NOW).ledger;
    expect(refused(() => checkCites(dropped, { ...row, cites: ["p1"] }))).toMatch(
      /^bakery: cites p1, dropped at /,
    );
    expect(refused(() => dropPref(oneLedger, "p9"))).toBe("no preference p9 (there are p1)");
    expect(refused(() => dropPref(dropped, "p1"))).toMatch(/^p1 was dropped already/);
    expect(refused(() => addPref(noLedger, { text: " ", by: BY }))).toBe(
      "a preference needs the user's words",
    );
  });

  it("marks an entry for landings past the review rounds, kept as others are added and once it is dropped (RISA-5766)", () => {
    const marked = markPastRounds(oneLedger, "p1").ledger;
    expect(oneLedger.prefs[0].pastRounds).toBeUndefined();
    const more = addPref(parseLedger(renderLedger(marked)), { text: "Bread first.", by: BY }).ledger;
    expect(more.prefs.map((p) => p.pastRounds)).toEqual([true, undefined]);
    expect(refused(() => markPastRounds(dropPref(more, "p1", NOW).ledger, "p1"))).toMatch(/^p1 was dropped/);
    expect(refused(() => markPastRounds(more, "p9"))).toContain("no preference p9");
  });

  it("refuses a project or topic the digests don't list", () => {
    const digests = { bakery: digest("bakery", ["bakery-1", "bakery-2"]) };
    expect(() => checkTarget(digests, "bakery", "bakery-2")).not.toThrow();
    expect(() => checkTarget(digests, "bakery", null)).not.toThrow();
    expect(refused(() => checkTarget(digests, "bakry", null))).toBe(
      "no digest for bakry on the hub (known: bakery)",
    );
    expect(refused(() => checkTarget(digests, "bakery", "bakery-9"))).toBe(
      "bakery's digest lists no open row bakery-9 (it lists bakery-1, bakery-2)",
    );
  });

  it("closedIn marks a row whose topic the digest no longer lists", () => {
    let r = set(noRanks, { topic: "bakery-1", hold: true }).ranks;
    r = set(r, { topic: "bakery-9", hold: true }).ranks;
    r = set(r, { lanes: 1 }).ranks;
    r = set(r, { project: "cellar", topic: "cellar-1", hold: true }).ranks; // no digest: unknown
    const marked = closedIn(r, { bakery: digest("bakery", ["bakery-1"]) });
    expect(marked.map((x) => [x.id, x.closed])).toEqual([
      ["r1", false],
      ["r2", true],
      ["r3", false],
      ["r4", false],
    ]);
  });

  it("decidedForYou lists live model rows newest first, with what they cite", () => {
    let r = set(noRanks, { topic: "bakery-1", hold: true, now: NOW, cites: ["p1"] }).ranks; // r1
    r = set(r, { topic: "bakery-2", order: 1, now: NOW + 1000, source: "fable" }).ranks; // r2
    r = set(r, { topic: "bakery-3", hold: true, now: NOW + 2000, source: "user" }).ranks; // r3: user
    r = set(r, { topic: "bakery-9", hold: true, now: NOW + 3000 }).ranks; // r4: closed
    const got = decidedForYou(r, oneLedger, {
      bakery: digest("bakery", ["bakery-1", "bakery-2", "bakery-3"]),
    });
    expect(got.map((x) => x.rank.id)).toEqual(["r2", "r1"]);
    expect(got[1].cites.map((p) => p.text)).toEqual(["Bread first this week."]);
    expect(got[0].cites).toEqual([]);
  });
});
