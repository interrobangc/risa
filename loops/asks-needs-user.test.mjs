// The needs-you mark (asks.mjs): set at filing, on relay, on a push, on a hand to the user,
// and by the tidy for an overdue relay; never on a report or a decided question. Fictional.
import { describe, expect, it } from "vitest";
import {
  answerAsk,
  createAsk,
  getAsk,
  handToUser,
  markAskerPush,
  markPushed,
  markRelayed,
  needsUser,
  tidyAsks,
} from "./asks.mjs";
import { testTempDir } from "./test-temp.mjs";

const T0 = Date.parse("2026-01-05T10:00:00Z");
const MIN = 60_000;
const q = (dir, extra = {}) =>
  createAsk(dir, {
    kind: "question",
    topic: "demo",
    text: "Which way?",
    options: ["a", "b"],
    recommended: "a",
    defaults: true,
    push: "go-between",
    now: T0,
    ...extra,
  });

describe("needs-you mark at filing", () => {
  it("marks a card, a waiting question and a dispatcher push; not the triaged kinds", () => {
    const dir = testTempDir("needs-user-");
    expect(needsUser(q(dir, { card: true, defaults: false }))).toBe(true);
    expect(q(dir, { defaults: false }).needsUserAt).toBe(new Date(T0).toISOString());
    expect(needsUser(q(dir, { push: "dispatcher" }))).toBe(true);
    expect(needsUser(q(dir))).toBe(false);
    expect(needsUser(q(dir, { for: "tender" }))).toBe(false);
    const decided = q(dir, {
      chose: "a",
      recommended: null,
      defaults: false,
      skeptic: { id: "s1", verdict: "decide", why: "clear" },
    });
    expect(needsUser(decided)).toBe(false);
    const report = createAsk(dir, { kind: "report", topic: "demo", text: "done", now: T0 });
    expect(needsUser(report)).toBe(false);
  });
});

describe("marking an existing question", () => {
  it("relay, push, asker push and hand to the user each mark, keeping the first time", () => {
    const dir = testTempDir("needs-user-");
    const a = q(dir);
    markRelayed(dir, a.id, { now: T0 + MIN });
    expect(getAsk(dir, a.id).needsUserAt).toBe(new Date(T0 + MIN).toISOString());
    markPushed(dir, a.id, T0 + 5 * MIN);
    expect(getAsk(dir, a.id).needsUserAt).toBe(new Date(T0 + MIN).toISOString());

    const b = q(dir);
    markPushed(dir, b.id, T0 + MIN);
    expect(needsUser(getAsk(dir, b.id))).toBe(true);

    const c = q(dir);
    expect(markAskerPush(dir, c.id, { now: T0 + 11 * MIN }).pushed).toBe(true);
    expect(needsUser(getAsk(dir, c.id))).toBe(true);

    const d = q(dir, { for: "coordinator" });
    expect(handToUser(dir, d.id, { now: T0 + MIN }).handed).toBe(true);
    expect(getAsk(dir, d.id).needsUserAt).toBe(new Date(T0 + MIN).toISOString());
  });

  it("a relayed report is refused, not marked", () => {
    const dir = testTempDir("needs-user-");
    const r = createAsk(dir, { kind: "report", topic: "demo", text: "done", now: T0 });
    expect(() => markRelayed(dir, r.id, { now: T0 })).toThrow();
    expect(needsUser(getAsk(dir, r.id))).toBe(false);
  });
});

describe("tidy marks an overdue relay", () => {
  it("marks one 10 minutes old and unrelayed; leaves young, relayed and answered ones", () => {
    const dir = testTempDir("needs-user-");
    const old = q(dir);
    const young = q(dir, { now: T0 + 5 * MIN });
    const relayed = q(dir);
    markRelayed(dir, relayed.id, { now: T0 });
    const answered = q(dir);
    answerAsk(dir, answered.id, "a", { now: T0 + MIN });
    const res = tidyAsks(dir, { now: T0 + 10 * MIN });
    expect(res.marked).toEqual([old.id]);
    expect(needsUser(getAsk(dir, young.id))).toBe(false);
    expect(needsUser(getAsk(dir, answered.id))).toBe(false);
    expect(getAsk(dir, relayed.id).needsUserAt).toBe(new Date(T0).toISOString());
    expect(tidyAsks(dir, { now: T0 + 11 * MIN }).marked).toEqual([]);
  });
});
