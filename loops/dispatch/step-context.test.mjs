// The context follow-up's act (step-context.ts) on a fake door: no folder, no process. Its decision is
// dispatch-context.test.mjs's, and so is a whole tick of it.
import { describe, expect, it } from "vitest";
import { CONTEXT_OPTIONS, CONTEXT_SESSION } from "./dispatch-context.ts";
import { fakeDoor } from "./step-door-fixture.ts";
import { actOnContext } from "./step-context.ts";

const NOW = Date.parse("2027-01-15T12:00:00Z");
const ENTRY = { pid: 100, askId: "a3", answer: /** @type {const} */ ("rotate") };
/**
 * @param {import("./dispatch-context.ts").ContextAction[]} actions
 * @param {{ entries?: Record<string, any>, dryRun?: boolean, answers?: Parameters<typeof fakeDoor>[0] }} [more]
 */
const act = (actions, { entries = {}, dryRun = false, answers = {} } = {}) => {
  const fake = fakeDoor(answers, { context: structuredClone(entries) });
  /** @type {string[]} */ const lines = [];
  const facts = { entries, limit: 225_000, now: NOW, dryRun };
  const acted = actOnContext(actions, facts, fake.door, (l) => lines.push(l));
  return { acted, lines, calls: fake.calls, context: fake.state.context ?? {} };
};
const on = { session: "prd-x", pid: 100, topic: "x" };
const ask = /** @type {const} */ ({ type: "ask", ...on, text: "too big", recommend: CONTEXT_OPTIONS[0] });

describe("the context follow-up's act", () => {
  it("files the question, notes its id, then pushes it", () => {
    const { acted, calls, context } = act([ask]);
    expect(acted).toBe(true);
    const q = { topic: "x", text: "too big", session: CONTEXT_SESSION, options: CONTEXT_OPTIONS };
    expect(calls).toEqual([
      ["ask", { ...q, recommend: CONTEXT_OPTIONS[0] }],
      ["push", "the line to push"],
    ]);
    expect(context).toEqual({ "prd-x": { pid: 100, askId: "a7" } });
  });

  it("notes nothing when the filing failed, and pushes nothing with no line to push", () => {
    const failed = act([ask], { answers: { asked: { failed: "the hub is down" } } });
    expect(failed.context).toEqual({});
    expect(failed.calls.map(([name]) => name)).toEqual(["ask"]);
    expect(failed.lines.join()).toContain("the hub is down");
    const held = act([ask], { answers: { asked: { id: "a7", push: null, noPush: "held for the tender" } } });
    expect(held.calls.map(([name]) => name)).toEqual(["ask"]);
    expect(held.lines.join()).toContain("held for the tender");
  });

  it("rotates each kind its own way: a wave, a brief or none said, the inbox with no word of one", () => {
    const { calls } = act([
      { type: "rotate", ...on },
      { type: "rotate-backlog", session: "backlog", pid: 200, topic: "backlog", brief: true },
      { type: "rotate-inbox", session: "inbox", pid: 300, topic: "inbox" },
    ]);
    expect(calls).toEqual([
      ["rotate", { topic: "x", midWave: true, reason: "context" }],
      ["rotateInto", { session: "backlog", pid: 200, reason: "context", brief: true }],
      ["rotateInto", { session: "inbox", pid: 300, reason: "context" }],
    ]);
  });

  it("reports a refused rotation once, and stamps each try", () => {
    const rotate = /** @type {const} */ ({ type: "rotate", ...on });
    const answers = { rotate: "uncommitted changes" };
    const first = act([rotate], { entries: { "prd-x": ENTRY }, answers });
    expect(first.calls.map(([name]) => name)).toEqual(["rotate", "report"]);
    expect(first.context["prd-x"]).toMatchObject({ answer: "rotate", triedAt: NOW, reported: true });
    const again = act([rotate], { entries: { "prd-x": { ...ENTRY, reported: true } }, answers });
    expect(again.calls.map(([name]) => name)).toEqual(["rotate"]);
  });

  it("notes the pid of a lead it rotates with no question before, so the next tick knows the entry", () => {
    const rotate = /** @type {const} */ ({
      type: "rotate-backlog",
      session: "lead-tides",
      pid: 400,
      topic: "",
    });
    const { context } = act([{ ...rotate, brief: false }]);
    expect(context["lead-tides"]).toMatchObject({ pid: 400, triedAt: NOW });
  });

  it("nudges, keeps an answer, and clears an entry with its open question", () => {
    const { calls, context } = act(
      [
        { type: "nudge", session: "prd-y", pid: 200, limit: 250_000 },
        { type: "answered", session: "prd-x", pid: 100, answer: "leave", askId: "a3" },
        { type: "clear", session: "prd-z", askId: "a4" },
      ],
      { entries: { "prd-x": { pid: 100, askId: "a3" }, "prd-z": { pid: 300, askId: "a4" } } },
    );
    expect(calls).toEqual([
      ["nudge", { session: "prd-y", pid: 200, limit: 250_000, now: NOW }],
      ["settle", "a4"],
    ]);
    expect(context).toEqual({ "prd-x": { pid: 100, askId: "a3", answer: "leave" } });
  });

  it("says why a session isn't rotated here once per reason, and that alone is an act", () => {
    const gated = /** @type {const} */ ({
      type: "gated",
      session: "prd-x",
      pid: 100,
      why: "the home is Galileo's",
    });
    const first = act([gated], { entries: { "prd-x": ENTRY } });
    expect([first.acted, first.lines.length]).toEqual([true, 1]);
    expect(first.context["prd-x"].gated).toBe(gated.why);
    const again = act([gated], { entries: { "prd-x": { ...ENTRY, gated: gated.why } } });
    expect([again.acted, again.lines]).toEqual([false, []]);
    // A held rotation is said each tick, and is none.
    const held = act([{ type: "hold", session: "prd-x" }]);
    expect([held.acted, held.lines.length, held.calls]).toEqual([false, 1, []]);
  });

  it("on a dry run says what it would do and touches nothing", () => {
    const entries = { "prd-x": ENTRY };
    const { acted, lines, calls, context } = act(
      [ask, { type: "rotate", ...on }, { type: "answered", ...on, answer: "leave", askId: "a3" }],
      { entries, dryRun: true },
    );
    expect([acted, calls, context]).toEqual([false, [], entries]);
    expect(lines).toHaveLength(2);
  });
});
