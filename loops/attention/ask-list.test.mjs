// The asks as a listing (ask-list.ts): what a record's `blocks` reads as, and the ranking on values.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  AskError,
  answerAsk,
  awaitingAsks,
  blocksOf,
  changeAsk,
  createAsk,
  dismissAsk,
  endReport,
  formatAsks,
  getAsk,
  listAsks,
  rankAsks,
  reportsOf,
  settleAsk,
} from "./door.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { AS_CARDED, isLateCard } from "../planning/door.ts";
import { archiveAsks, expireReports } from "./tidy.ts";

let dir;
beforeEach(() => (dir = join(testTempDir("asks-test-"), "asks")));

const question = (extra = {}) =>
  createAsk(dir, {
    kind: "question",
    topic: "demo",
    text: "Land now?",
    session: "prd-demo",
    options: ["yes", "wait for the check"],
    recommended: "yes",
    ...extra,
  });
const report = () => createAsk(dir, { kind: "report", topic: "demo", text: "Wave 1 landed." });

describe("blocks and ranking", () => {
  const T0 = Date.parse("2026-11-21T10:00:00Z");
  const q = (blocks, extra = {}) => question({ blocks, now: T0, ...extra });
  /** SESSION waits on ask ID, and nothing else waits. */
  const waits = (session, id) => (s, a) => s === session && a === id;
  const ranks = (facts) =>
    rankAsks(listAsks(dir, { owed: isLateCard }), facts).map((a) => [a.id, a.urgency, a.reasons]);

  it("createAsk stores blocks (default now), refuses it on a report and refuses later", () => {
    expect(question().blocks).toBe("now");
    expect(q("soon")).toMatchObject({ blocks: "soon", relayedAt: null });
    expect(() => createAsk(dir, { kind: "report", topic: "t", text: "r", blocks: "no" })).toThrow(
      /report blocks nothing/,
    );
    expect(() => q("later")).toThrow(/blocks is one of now, soon, no, not later/);
    expect(report()).not.toHaveProperty("blocks");
  });

  it("an ask file without the field reads now", () => {
    question(); // makes the folder
    writeFileSync(
      join(dir, "a9.json"),
      JSON.stringify({ id: "a9", kind: "question", topic: "t", text: "old?", options: [] }),
    );
    expect(blocksOf(getAsk(dir, "a9"))).toBe("now");
    expect(blocksOf({ kind: "report" })).toBeNull();
  });

  it("orders a no, a soon and a now question by urgency", () => {
    q("no");
    q("soon");
    q("now");
    expect(ranks({})).toEqual([
      ["a3", "now", []],
      ["a2", "soon", []],
      ["a1", "no", []],
    ]);
  });

  it("raises a soon question from a live prd session: holds a slot", () => {
    q("soon", { session: "prd-x", topic: "x" });
    expect(ranks({ sessions: [{ name: "prd-x", kind: "prd", topic: "x", live: true }] })).toEqual([
      ["a1", "now", ["holds a slot"]],
    ]);
  });

  it("keeps a no question from a live prd session at no, raised only by its own wait (RISA-1730)", () => {
    q("no", { session: "prd-x", topic: "x" });
    q("soon", { session: "prd-x", topic: "x" });
    const sessions = [{ name: "prd-x", kind: "prd", topic: "x", live: true }];
    expect(ranks({ sessions })).toEqual([
      ["a2", "now", ["holds a slot"]],
      ["a1", "no", ["holds a slot"]],
    ]);
    expect(ranks({ sessions, waitedOn: waits("prd-x", "a1") })).toEqual([
      ["a1", "now", ["its session waits on it", "holds a slot"]],
      ["a2", "now", ["holds a slot"]],
    ]);
  });

  it("raises a no question whose topic a row is after: <topic> waits on it", () => {
    q("no", { topic: "t", session: null });
    expect(
      ranks({
        rows: [
          { topic: "t2", after: ["t"] },
          { topic: "t3", after: [] },
        ],
      }),
    ).toEqual([["a1", "now", ["t2 waits on it"]]]);
  });

  it("raises a soon question its asker waits on: its session waits on it", () => {
    q("soon", { session: "plan-y" });
    q("soon", { session: "plan-y" });
    const sessions = [{ name: "plan-y", kind: "plan", live: true }];
    expect(ranks({ sessions, waitedOn: waits("plan-y", "a1") })).toEqual([
      ["a1", "now", ["its session waits on it"]],
      ["a2", "soon", []],
    ]);
  });

  it("names an asker whose record is dead, but not the dispatcher's", () => {
    q("soon", { session: "plan-gone" });
    createAsk(dir, {
      kind: "question",
      topic: "demo",
      text: "Q?",
      session: "dispatch",
      blocks: "soon",
      now: T0,
    });
    const sessions = [
      { name: "plan-gone", kind: "plan", live: false },
      { name: "dispatch", kind: "dispatch", live: false },
    ];
    expect(ranks({ sessions })).toEqual([
      ["a1", "soon", ["its session has ended"]],
      ["a2", "soon", []],
    ]);
  });

  it("breaks ties by reasons, then oldest first; reports after questions, decided ones last", () => {
    question({ blocks: "soon", defaults: true, waitMin: 0, now: T0 }); // a1: will default
    q("soon", { now: T0 + 3000, topic: "late" }); // a2
    q("soon", { now: T0 + 2000 }); // a3
    report(); // a4
    q("soon", { now: T0 + 4000, topic: "both", session: "prd-both" }); // a5
    q("soon", { now: T0 + 1000, topic: "late", session: "prd-one" }); // a6
    settleAsk(dir, "a1", { now: T0 + 60_000 });
    const facts = {
      sessions: [
        { name: "prd-both", kind: "prd", live: true },
        { name: "prd-one", kind: "plan", live: true },
      ],
      rows: [{ topic: "r", after: ["both", "late"] }],
    };
    expect(ranks(facts)).toEqual([
      ["a5", "now", ["holds a slot", "r waits on it"]],
      ["a6", "now", ["r waits on it"]],
      ["a2", "now", ["r waits on it"]],
      ["a3", "soon", []],
      ["a4", null, []],
      ["a1", null, []],
    ]);
  });

  it("formatAsks prints each question's urgency and reasons on its first line", () => {
    q("soon", { session: "prd-x", topic: "x" });
    q("no");
    const out = formatAsks(
      rankAsks(listAsks(dir, { owed: isLateCard }), {
        sessions: [{ name: "prd-x", kind: "prd", live: true }],
      }),
      isLateCard,
      T0 + 5 * 60_000,
    );
    const firsts = out.split("\n").filter((l) => /^a\d/.test(l));
    expect(firsts).toEqual([
      "a1  question  x  5m ago, prd-x, blocks now (holds a slot)",
      "a2  question  demo  5m ago, prd-demo, blocks no",
    ]);
  });

  it("asks who waits only of a live asker, and takes another machine's asker for none of ours", () => {
    const base = {
      kind: "question",
      topic: "t",
      text: "Q?",
      blocks: "soon",
      askedAt: new Date(T0).toISOString(),
    };
    const asks = [
      { ...base, id: "a1", session: "plan-gone" },
      { ...base, id: "a2", session: "prd-x", machine: "elsewhere" },
      { ...base, id: "a3", session: "prd-x", machine: "galley" },
    ];
    const sessions = [
      { name: "plan-gone", kind: "plan", live: false },
      { name: "prd-x", kind: "prd", live: true },
    ];
    const asked = [];
    const waitedOn = (session, id) => (asked.push([session, id]), true);
    const ranked = rankAsks(asks, { sessions, waitedOn }, { machine: "galley" });
    expect(ranked.map((a) => [a.id, a.reasons])).toEqual([
      ["a3", ["holds a slot", "its session waits on it"]],
      ["a1", ["its session has ended"]],
      ["a2", []],
    ]);
    expect(asked).toEqual([["prd-x", "a3"]]);
  });
});

describe("a late card", () => {
  const T0 = Date.parse("2026-11-21T10:00:00Z");
  const DAY = 86_400_000;
  /** A planned card answered ANSWER at T0. */
  const card = (answer) => {
    const { id } = question({ card: true, unwaited: true, now: T0 });
    changeAsk(dir, id, (a) => ({ ...a, planned: new Date(T0).toISOString() }));
    answerAsk(dir, id, answer, { now: T0 });
    return id;
  };
  const archived = () => archiveAsks(dir, { owed: isLateCard, now: T0 + 9 * DAY }).map((a) => a.id);

  it("stays listed and is not archived; one answered exactly as carded is", () => {
    const late = card("Drop the flag");
    const carded = card(AS_CARDED);
    expect(listAsks(dir, { owed: isLateCard }).map((a) => a.id)).toEqual([late]);
    expect(archived()).toEqual([carded]);
    dismissAsk(dir, late, { now: T0 });
    expect(archived()).toEqual([late]);
  });

  it("awaitingAsks gives only the questions awaiting an answer", () => {
    card("Drop the flag");
    report();
    const open = question();
    expect(awaitingAsks(dir).map((a) => a.id)).toEqual([open.id]);
  });
});

describe("one asker's reports", () => {
  const T0 = Date.parse("2026-11-21T10:00:00Z");
  const DAY = 86_400_000;
  const told = (/** @type {string} */ session, days = 0) =>
    createAsk(dir, { kind: "report", topic: "demo", session, text: "Too hot.", now: T0 + days * DAY }).id;

  it("are its open, dismissed, expired and archived ones, oldest first, and no one else's", () => {
    const dismissed = told("watch-oven");
    dismissAsk(dir, dismissed, { now: T0 });
    archiveAsks(dir, { owed: isLateCard, now: T0 + 2 * DAY });
    const expired = told("watch-oven");
    expireReports(dir, { now: T0 + 3 * DAY, fromOrchestrator: () => false });
    const other = told("watch-mill", 3);
    const open = told("watch-oven", 3);
    question({ session: "watch-oven" });
    const mine = reportsOf(dir, ["watch-oven"]);
    expect(mine.map((a) => a.id)).toEqual([dismissed, expired, open]);
    expect(mine.map((a) => [a.archived, a.expired])).toEqual([
      [true, undefined],
      [undefined, true],
      [undefined, undefined],
    ]);
    expect(reportsOf(dir, ["watch-mill", "watch-well"]).map((a) => a.id)).toEqual([other]);
  });
});

describe("endReport", () => {
  const T0 = Date.parse("2026-11-21T10:00:00Z");
  const at = (/** @type {number} */ days) => new Date(T0 + days * 86_400_000).toISOString();
  const end = (/** @type {string} */ id) => endReport(dir, id, { now: T0 + 86_400_000 });

  it("marks an open report done and ended, and a dismissed one ended as of its dismissal", () => {
    const [open, dismissed] = [report().id, report().id];
    dismissAsk(dir, dismissed, { now: T0 });
    expect([end(open), end(dismissed)]).toEqual([true, true]);
    expect(getAsk(dir, open)).toMatchObject({ ended: true, doneAt: at(1) });
    expect(getAsk(dir, dismissed)).toMatchObject({ ended: true, doneAt: at(0) });
  });

  it("leaves a dismissed one as it is when only an open one is to end", () => {
    const [open, dismissed] = [report().id, report().id];
    dismissAsk(dir, dismissed, { now: T0 });
    const only = (/** @type {string} */ id) => endReport(dir, id, { now: T0, openOnly: true });
    expect([only(open), only(dismissed)]).toEqual([true, false]);
    expect(getAsk(dir, dismissed)).not.toHaveProperty("ended");
  });

  it("marks one in the archive where it is, and no other write reaches it there", () => {
    const { id } = report();
    dismissAsk(dir, id, { now: T0 });
    archiveAsks(dir, { owed: isLateCard, now: T0 + 5 * 86_400_000 });
    expect(end(id)).toBe(true);
    expect(getAsk(dir, id)).toMatchObject({ archived: true, ended: true, doneAt: at(0) });
    expect(existsSync(join(dir, `${id}.json`))).toBe(false);
    expect(() => dismissAsk(dir, id)).toThrow(/read-only/);
  });

  it("leaves one expired, ended already or gone as it is, and refuses a question", () => {
    const [expired, ended] = [report(), report()].map((r) => r.id);
    endReport(dir, ended, { now: T0 });
    expireReports(dir, { now: Date.now() + 9 * 86_400_000, fromOrchestrator: () => false });
    for (const id of [expired, ended]) {
      const before = getAsk(dir, id);
      expect([end(id), getAsk(dir, id)]).toEqual([false, before]);
    }
    expect(getAsk(dir, expired)).not.toHaveProperty("ended");
    expect(end("a99")).toBe(false);
    expect(() => end(question().id)).toThrow(AskError);
  });
});
