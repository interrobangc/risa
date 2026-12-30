// The card gate (card-gate.ts) on a stand-in for the asks: no asks folder, no store. Its quote check runs
// against a PRD as the save formats it: Prettier rewrites `land-*, pr-*` in the quote as `land-_, pr-_`
// (RISA-3160). stampCard's late cards: those listed before its stamp (RISA-2132).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  AS_CARDED,
  cardSection,
  findCard,
  formatted,
  isGo,
  isLateCard,
  isUnread,
  secondCard,
  stampCard,
  verifyCard,
  whyNoGo,
} from "./door.ts";
import { cardFormatPath } from "../landing/plan-finish.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const TASTER = { project: "bakery", session: "taster" };
const T0 = Date.parse("2026-11-20T09:00:00Z");
const TEXT = "**Build:** the sweep skips land-*, pr-* branches.\n\n**Won't do:** a new flag.";
const PRD = "# PRD: demo\n\n## Problem\n\nNo sweep.\n\n";
const iso = (/** @type {number} */ t) => new Date(t).toISOString();

let root;
/** The asks, by id, and what runs once a stamp is written: the gap before stampCard dismisses. @type {Map<string, any>} */
let asks;
/** @type {(() => void) | null} */
let gap;
beforeEach(() => {
  root = testTempDir("card-gate-test-");
  asks = new Map();
  gap = null;
});

/** @type {import("./card-gate.ts").AskPort} */
const port = {
  get: (id) => asks.get(id) ?? null,
  list: (topic) => [...asks.values()].filter((a) => a.topic === topic),
  change: (id, write) => {
    const written = write({ ...asks.get(id) });
    if (!written) return;
    asks.set(id, written);
    if (written.planned) gap?.();
  },
  dismiss: (id, now) => void asks.set(id, { ...asks.get(id), doneAt: iso(now) }),
  awaiting: (a) => a.kind === "question" && !a.doneAt && !a.answeredAt,
};
const waitLine = (/** @type {{ id: string }} */ a) => `wait for ${a.id}`;
const gate = { port, topic: "demo", waitLine };

/** A card of the topic demo, unanswered, EXTRA its other fields. */
const card = (extra = {}) => {
  const id = `a${asks.size + 1}`;
  asks.set(id, { id, kind: "question", topic: "demo", text: TEXT, card: true, askedAt: iso(T0), ...extra });
  return asks.get(id);
};
const answer = (/** @type {string} */ id, /** @type {string} */ words, now = T0 + 60_000) =>
  void asks.set(id, { ...asks.get(id), answer: words, answeredAt: iso(now) });

const format = (/** @type {string} */ md) => formatted(root, "plans/demo-prd.md", md);

/** An answered card with TEXT, and a PRD quoting QUOTE, as Prettier formats it. */
function saved(quote = TEXT) {
  const ask = card();
  answer(ask.id, AS_CARDED);
  const prd = format(PRD + cardSection({ id: ask.id, text: quote, answer: AS_CARDED }));
  expect(prd).not.toBeNull();
  return /** @type {string} */ (prd);
}

describe("the gate over each state of the card", () => {
  /** The PRD with ASK's section, as `risa card` writes it. */
  const attached = (/** @type {any} */ ask, unwaited = false) => PRD + cardSection(ask, { unwaited });
  const reason = (/** @type {any} */ v) => (v.ok ? "ok" : v.reason);
  const said = { answer: AS_CARDED, answeredAt: iso(T0) };

  it("refuses a section that doesn't name who accepted the card", () => {
    const ask = card({ ...said, acceptedBy: TASTER });
    const { acceptedBy: _, ...bare } = ask;
    expect(verifyCard(attached(ask), gate).ok).toBe(true);
    expect(verifyCard(attached(bare), gate).ok).toBe(false);
  });

  it.each([
    ["answered with a go", { ...said }, false, /^ok$/],
    [
      "unanswered, attached as answered",
      {},
      false,
      /is unanswered: wait for the user's answer \(`wait for a1`\)/,
    ],
    ["answered with a steer", { ...said, answer: "Steer: smaller" }, false, /which is no go/],
    ["accepted in away mode", { ...said, acceptedBy: TASTER }, false, /^ok$/],
    ["answered by a session in away mode", { ...said, awayBy: TASTER }, false, /not by the user/],
    ["answered on a standing order", { ...said, onOrder: "p7" }, false, /not by the user/],
    ["defaulted", { ...said, defaulted: true }, false, /was defaulted, not answered by the user/],
    ["dismissed unanswered", { doneAt: iso(T0) }, false, /was dismissed unanswered/],
    ["a report", { ...said, kind: "report" }, false, /a report, not a question/],
    ["archived after a go", { ...said, archived: true }, false, /^ok$/],
    ["filed unwaited, on a row with the flag", { unwaited: true }, true, /^ok$/],
    ["filed to be waited on, on a row with the flag", {}, true, /wasn't filed as an unwaited card/],
    ["unwaited, answered as carded since", { ...said, unwaited: true, answer: AS_CARDED }, true, /^ok$/],
    [
      "unwaited, steered since",
      { ...said, unwaited: true, answer: "Steer: no" },
      true,
      /has since been answered/,
    ],
    ["unwaited, dismissed since", { unwaited: true, doneAt: iso(T0) }, true, /was dismissed unanswered/],
  ])("%s", (_what, extra, unwaited, words) => {
    const ask = card(extra);
    // What the PRD quotes: a card with no answer yet was attached when it had one.
    const prd = attached(ask, unwaited);
    expect(reason(verifyCard(prd, { ...gate, unwaitedOk: unwaited }))).toMatch(words);
  });

  it("refuses an unwaited card on a row without the flag, asking for the flag only then", () => {
    const ask = card({ unwaited: true });
    let asked = 0;
    const unwaitedOk = () => (asked++, false);
    expect(reason(verifyCard(attached(ask, true), { ...gate, unwaitedOk }))).toMatch(
      /isn't flagged no-card-wait/,
    );
    expect(asked).toBe(1);
  });

  it("knows a go from what is none, in words too", () => {
    expect(isGo(card(said))).toBe(true);
    expect(whyNoGo(card(said))).toBeNull();
    for (const [extra, words] of /** @type {[any, string][]} */ ([
      [{ ...said, answer: "steer it" }, 'was answered "steer it", which is no go'],
      [{ ...said, answer: "Don’t build it" }, "which is no go"],
      [{ ...said, answer: "Stop here" }, "which is no go"],
      [{ ...said, settled: true }, "which is no go"],
      [{ ...said, defaulted: true }, "was defaulted"],
      [{}, "is unanswered"],
      [{ doneAt: iso(T0) }, "was dismissed unanswered"],
      [{ ...said, kind: "report" }, "is a report"],
    ])) {
      const ask = card(extra);
      expect(isGo(ask)).toBe(false);
      expect(whyNoGo(ask)).toContain(words);
    }
  });

  const LESS = "yes, but smaller";
  it.each([
    ["on a card", { answer: LESS }],
    ["beside a build option", { answer: `${AS_CARDED}, but smaller` }],
    ["that a session gave with the option it took them for", { said: LESS }],
    ["that name another option than the session gave", { said: "Build it without the added parts" }],
    ["on a question that isn't marked a card", { card: false, answer: "please don't", options: ["Go"] }],
    ["there, an option of its own too", { card: false, answer: "Wait", options: ["Release it", "Wait"] }],
    ["whole, the number they gave it too", { answer: "only search", said: "2. Only search" }],
  ])(
    "takes the user's own words %s for no go until the planner has read them as one (RISA-6111)",
    (_, extra) => {
      const ask = card({ ...said, ...extra });
      const own = ask.said ?? ask.answer;
      expect([isGo(ask), isUnread(ask)]).toEqual([false, true]);
      expect(whyNoGo(ask)).toContain(`words to be read, "${own}"`);
      expect(reason(verifyCard(attached(ask), gate))).toMatch(/card demo --ask a1 --go .* a redraft/);
      expect(verifyCard(PRD + cardSection(ask, { read: own }), gate).ok).toBe(true);
      expect(verifyCard(PRD + cardSection(ask, { read: "yes" }), gate).ok).toBe(false);
    },
  );

  it("reads own words back from a PRD that Prettier formatted", () => {
    const own = "yes, but land-*, pr-* later";
    const prd = format(PRD + cardSection(card({ ...said, said: own }), { read: own }));
    expect(verifyCard(/** @type {string} */ (prd), { ...gate, format }).ok).toBe(true);
  });

  it("holds a finished plan on a late answer relayed with own words, and on no plain pick", () => {
    const late = (/** @type {string} */ words) =>
      isLateCard(card({ ...said, planned: { at: iso(T0) }, said: words }));
    expect([late(LESS), late(AS_CARDED)]).toEqual([true, false]);
  });

  it("takes the card's own options for a go however they are given, on a question that is no card too", () => {
    for (const words of ["1. Build it as carded", "build it as carded.", "Build it without the added parts"])
      expect(isGo(card({ ...said, answer: words })), words).toBe(true);
    const options = [AS_CARDED, "Build it without the added parts"];
    for (const words of ["1", "build it as carded"])
      expect(isGo(card({ ...said, options, said: words })), words).toBe(true);
    expect(isGo(card({ ...said, options, said: "2" }))).toBe(false);
    expect(isGo(card({ ...said, card: false, options }))).toBe(true);
  });

  it("never lets a reading turn a steer, a default or a session's answer into a go", () => {
    for (const extra of [
      { answer: "Steer: smaller" },
      { said: "Stop here" },
      { defaulted: true },
      { awayBy: TASTER },
    ]) {
      const ask = card({ ...said, answer: "Go", ...extra });
      expect(isUnread(ask)).toBe(false);
      expect(verifyCard(PRD + cardSection(ask, { read: "Go" }), gate).ok).toBe(false);
    }
  });

  it("refuses a second card while the first waits or has a go, unless the row is replanned", () => {
    const rows = (/** @type {string[]} */ ...flags) => ({ rows: () => [{ topic: "demo", flags }], waitLine });
    expect(findCard(port, "demo")).toBeNull();
    expect(secondCard(port, "demo", rows())).toBeNull();
    const ask = card();
    expect(secondCard(port, "demo", rows())).toMatch(/a1 is still waiting: wait on it \(`wait for a1`\)/);
    // A redraft names the card it takes the place of, that one alone and only while it waits (RISA-5113).
    expect(secondCard(port, "demo", { ...rows(), replaces: "a1" })).toBeNull();
    expect(secondCard(port, "demo", { ...rows(), replaces: "a9" })).toMatch(/a9 isn't demo's waiting card/);
    answer(ask.id, AS_CARDED);
    expect(secondCard(port, "demo", { ...rows(), replaces: "a1" })).toMatch(/a1 isn't demo's waiting card/);
    expect(secondCard(port, "demo", rows())).not.toContain("--replaces");
    // One in the user's own words may be a go or none: the refusal names the way on for each (RISA-5253, RISA-6111).
    answer(ask.id, "hold this until spring");
    expect(secondCard(port, "demo", rows())).toMatch(/"hold this until spring".*--go .*--replaces a1/);
    expect(secondCard(port, "demo", { ...rows(), replaces: "a1" })).toBeNull();
    expect(secondCard(port, "demo", rows("replan"))).toBeNull();
    answer(ask.id, "Build it without the added parts");
    expect(secondCard(port, "demo", { ...rows(), replaces: "a1" })).toMatch(/a1 isn't demo's waiting card/);
    for (const steer of ["Steer: smaller", "3. Steer: smaller"]) {
      answer(ask.id, steer);
      expect(secondCard(port, "demo", rows())).toBeNull();
    }
    const newer = card({ askedAt: iso(T0 + 1000) });
    card({ card: false, askedAt: iso(T0 + 2000) });
    expect(findCard(port, "demo")?.id).toBe(newer.id);
    expect(findCard(port, "demo", { id: ask.id })?.id).toBe(ask.id);
  });
});

describe("verifyCard on a PRD Prettier formatted", () => {
  it("passes a quote whose land-*, pr-* Prettier saved as land-_, pr-_", () => {
    const prd = saved();
    expect(prd).toContain("land-_, pr-_");
    expect(verifyCard(prd, gate).ok).toBe(false);
    expect(verifyCard(prd, { ...gate, format }).ok).toBe(true);
  });

  it("still refuses a quote whose words differ from the ask's", () => {
    const prd = saved(TEXT.replace("skips", "keeps"));
    const v = verifyCard(prd, { ...gate, format });
    expect(v.ok).toBe(false);
  });
});

describe("verifyCard's refusals name the --answered route (RISA-2183)", () => {
  it("on a PRD with no card, and on a hand-written section naming no ask, which stays refused", () => {
    const none = verifyCard(PRD, gate);
    expect(none.ok).toBe(false);
    expect(/** @type {any} */ (none).reason).toContain("--answered");
    const hand = verifyCard(PRD + cardSection({ id: "a99", text: TEXT, answer: "Go" }), gate);
    expect(hand.ok).toBe(false);
    expect(/** @type {any} */ (hand).reason).toContain("--answered");
  });
});

describe("verifyCard's formatter (RISA-3168) and land's format path (RISA-3167)", () => {
  it("names Prettier when the quote differs and it couldn't run; else the old reason; passes on a match", () => {
    const prd = saved();
    const none = verifyCard(prd, { ...gate, format: () => null });
    expect(none.ok).toBe(false);
    expect(/** @type {any} */ (none).reason).toContain("Prettier");
    const other = verifyCard(prd, { ...gate, format: (md) => md.replace("skips", "keeps") });
    expect(other.ok).toBe(false);
    expect(/** @type {any} */ (other).reason).not.toContain("Prettier");
    expect(verifyCard(prd, { ...gate, format }).ok).toBe(true);
  });

  it("passes a quote formatted at the worktree copy's path when the project ignores the store-less fallback's", () => {
    // The project ignores root Markdown, where land formatted before (`demo-prd.md`).
    writeFileSync(join(root, ".prettierignore"), "/*.md\n");
    mkdirSync(join(root, "plans"));
    const prd = saved();
    const config = { paths: { plans: "plans" } };
    writeFileSync(join(root, "plans/demo-prd.md"), prd);
    const at = (/** @type {string} */ path) => (/** @type {string} */ md) => formatted(root, path, md);
    expect(verifyCard(prd, { ...gate, format: at("demo-prd.md") }).ok).toBe(false);
    const path = cardFormatPath(config, root, "demo");
    expect(verifyCard(prd, { ...gate, format: at(path) }).ok).toBe(true);
  });
});

describe("stampCard", () => {
  /** A late card of TOPIC: stamped, then answered with a steer. */
  const lateCard = (topic = "demo") => {
    const c = card({ topic, unwaited: true, askedAt: iso(T0 - 3_600_000) });
    expect(stampCard(port, c, { topic, now: T0 - 3_000_000 }).ok).toBe(true);
    answer(c.id, "Steer: smaller", T0 - 2_000_000);
    expect(isLateCard(asks.get(c.id))).toBe(true);
    return c.id;
  };

  it("keeps a card answered between its stamp and the dismiss loop as a late card", () => {
    const stale = lateCard();
    const c = card({ unwaited: true });
    gap = () => answer(c.id, "Stop here", T0 + 1_000);
    const r = stampCard(port, c, { topic: "demo", now: T0 });
    expect(r).toEqual({ ok: true, stamped: true, dismissed: [stale] });
    const after = asks.get(c.id);
    expect(after.doneAt).toBeFalsy();
    expect(isLateCard(after)).toBe(true);
  });

  it("refuses a card answered before the stamp, leaves an AS_CARDED one, dismisses only the topic's late cards", () => {
    const stale = lateCard();
    const other = lateCard("other");
    const steered = card({ unwaited: true });
    answer(steered.id, "Steer: smaller");
    expect(stampCard(port, steered, { topic: "demo", now: T0 }).ok).toBe(false);
    expect(asks.get(stale).doneAt).toBeFalsy();
    const carded = card({ unwaited: true });
    answer(carded.id, AS_CARDED);
    const r = stampCard(port, carded, { topic: "demo", now: T0 });
    expect(r).toEqual({ ok: true, stamped: false, dismissed: [stale] });
    expect(asks.get(carded.id).planned).toBeFalsy();
    expect(asks.get(stale).doneAt).toBeTruthy();
    expect(isLateCard(asks.get(other))).toBe(true);
  });
});
