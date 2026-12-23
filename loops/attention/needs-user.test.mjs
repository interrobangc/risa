// The needs-you mark (ask-record.ts markNeedsUser): set at filing, on a relay, on a push, on a hand to the user,
// and by the tidy for an overdue relay; never on a report or a decided question. Fictional data.
import { describe, expect, it } from "vitest";
import {
  answerAsk,
  createAsk,
  getAsk,
  needsUser,
  handToUser,
  markAskerPush,
  markPushed,
  markRelayed,
  formatRelay,
  relayPlan,
  tidyAsks,
} from "./door.ts";
import { fromOrchestrator } from "../sessions/session-names.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import { isLateCard } from "../planning/door.ts";
import { whoIsLive } from "../sessions/coordinator-live.ts";

/** SESSIONS as facts are handed in. */
const withLive = (/** @type {any} */ facts) => ({ ...facts, live: whoIsLive(facts.sessions ?? []) });

const T0 = Date.parse("2026-01-05T10:00:00Z");
const MIN = 60_000;
const iso = (/** @type {number} */ t) => new Date(t).toISOString();
/** A go-between question that defaults: the one kind left unmarked at filing. */
const q = (/** @type {string} */ dir, extra = {}) =>
  createAsk(dir, {
    kind: "question",
    topic: "demo",
    text: "Which way?",
    options: ["left", "right"],
    recommended: "left",
    defaults: true,
    push: "go-between",
    now: T0,
    ...extra,
  });

describe("the mark at filing", () => {
  it("marks a card, a waiting question and a dispatcher push, with needsUserAt", () => {
    const dir = testTempDir("needs-user-");
    for (const a of [
      q(dir, { card: true, defaults: false }),
      q(dir, { defaults: false }),
      q(dir, { push: "dispatcher" }),
    ]) {
      expect(needsUser(a)).toBe(true);
      expect(getAsk(dir, a.id)).toMatchObject({ needsUser: true, needsUserAt: iso(T0) });
    }
  });

  it("leaves a defaulting go-between question, a tender's (waiting or not) and a decided one unmarked; never a report", () => {
    const dir = testTempDir("needs-user-");
    const decided = q(dir, {
      chose: "left",
      recommended: null,
      defaults: false,
      skeptic: { id: "s1", verdict: "decide", why: "plain" },
    });
    const report = createAsk(dir, { kind: "report", topic: "demo", text: "Wave 1 landed.", now: T0 });
    for (const a of [
      q(dir),
      q(dir, { for: "tender" }),
      q(dir, { for: "tender", defaults: false, recommended: null }),
      decided,
      report,
    ]) {
      const stored = getAsk(dir, a.id);
      expect(needsUser(stored)).toBe(false);
      expect(stored.needsUserAt).toBeUndefined();
    }
  });
});

describe("marking a filed question", () => {
  it("markRelayed marks it; a later push keeps the first needsUserAt", () => {
    const dir = testTempDir("needs-user-");
    const a = q(dir);
    markRelayed(dir, a.id, { now: T0 + MIN });
    expect(getAsk(dir, a.id)).toMatchObject({ needsUser: true, needsUserAt: iso(T0 + MIN) });
    markPushed(dir, a.id, T0 + 5 * MIN);
    expect(getAsk(dir, a.id)).toMatchObject({ needsUserAt: iso(T0 + MIN), pushedAt: iso(T0 + 5 * MIN) });
  });

  it("markPushed marks it; a relay after keeps the first needsUserAt", () => {
    const dir = testTempDir("needs-user-");
    const a = q(dir);
    markPushed(dir, a.id, T0 + 2 * MIN);
    expect(getAsk(dir, a.id)).toMatchObject({ needsUser: true, needsUserAt: iso(T0 + 2 * MIN) });
    markRelayed(dir, a.id, { now: T0 + 3 * MIN });
    expect(getAsk(dir, a.id).needsUserAt).toBe(iso(T0 + 2 * MIN));
  });

  it("markAskerPush marks an overdue relay", () => {
    const dir = testTempDir("needs-user-");
    const a = q(dir);
    expect(markAskerPush(dir, a.id, { now: T0 + 11 * MIN }).pushed).toBe(true);
    expect(getAsk(dir, a.id)).toMatchObject({
      push: "asker",
      needsUser: true,
      needsUserAt: iso(T0 + 11 * MIN),
    });
  });

  it("handToUser marks a coordinator's question", () => {
    const dir = testTempDir("needs-user-");
    const a = q(dir, { for: "coordinator" });
    expect(needsUser(a)).toBe(false);
    expect(handToUser(dir, a.id, { now: T0 + 4 * MIN }).handed).toBe(true);
    const stored = getAsk(dir, a.id);
    expect(stored).toMatchObject({ needsUser: true, needsUserAt: iso(T0 + 4 * MIN) });
    expect(stored.for).toBeUndefined();
  });

  it("handToUser marks a tender's stall question (filed waiting) only when it hands it", () => {
    const dir = testTempDir("needs-user-");
    const a = q(dir, { for: "tender", defaults: false, recommended: null });
    expect(needsUser(getAsk(dir, a.id))).toBe(false);
    expect(handToUser(dir, a.id, { now: T0 + 30 * MIN }).handed).toBe(true);
    expect(getAsk(dir, a.id)).toMatchObject({ needsUser: true, needsUserAt: iso(T0 + 30 * MIN) });
  });

  it("a marked card keeps its filing time through a relay", () => {
    const dir = testTempDir("needs-user-");
    const a = q(dir, { card: true, defaults: false });
    markRelayed(dir, a.id, { now: T0 + 6 * MIN });
    expect(getAsk(dir, a.id).needsUserAt).toBe(iso(T0));
  });

  it("a pushed notice is not marked", () => {
    const dir = testTempDir("needs-user-");
    const n = createAsk(dir, { kind: "report", topic: "demo", text: "Heads up.", notice: true, now: T0 });
    markPushed(dir, n.id, T0 + MIN);
    expect(needsUser(getAsk(dir, n.id))).toBe(false);
  });
});

describe("the tidy marks an overdue relay", () => {
  it("marks one 10 minutes past filing and unrelayed; leaves a young, a relayed and an answered one", () => {
    const dir = testTempDir("needs-user-");
    const old = q(dir);
    const young = q(dir, { now: T0 + 5 * MIN });
    const relayed = q(dir);
    markRelayed(dir, relayed.id, { now: T0 + MIN });
    const answered = q(dir);
    answerAsk(dir, answered.id, "left", { now: T0 + MIN });

    const res = tidyAsks(dir, { owed: isLateCard, fromOrchestrator, now: T0 + 10 * MIN });
    expect(res.marked).toEqual([old.id]);
    expect(getAsk(dir, old.id)).toMatchObject({ needsUser: true, needsUserAt: iso(T0 + 10 * MIN) });
    expect(needsUser(getAsk(dir, young.id))).toBe(false);
    expect(needsUser(getAsk(dir, answered.id))).toBe(false);
    expect(getAsk(dir, relayed.id).needsUserAt).toBe(iso(T0 + MIN));
    // A second tidy finds nothing new to mark.
    expect(tidyAsks(dir, { owed: isLateCard, fromOrchestrator, now: T0 + 12 * MIN }).marked).toEqual([]);
  });
});

describe("the mark on the relay list", () => {
  it("carries the mark on each --relay row, in the JSON too (RISA-3106)", () => {
    const dir = testTempDir("needs-user-");
    const marked = q(dir, { defaults: false });
    const plain = q(dir);
    const live = relayPlan([getAsk(dir, marked.id), getAsk(dir, plain.id)], withLive({}), T0);
    const plan = JSON.parse(JSON.stringify(live));
    const mark = Object.fromEntries(plan.questions.map((/** @type {any} */ a) => [a.id, a.needsUser]));
    expect(mark).toEqual({ [marked.id]: true, [plain.id]: false });
    const head = (/** @type {string} */ id) =>
      formatRelay(live, T0)
        .split("\n")
        .find((l) => l.startsWith(`${id} `));
    expect(head(marked.id)).toContain("needs you");
    expect(head(plain.id)).not.toContain("needs you");
  });
});
