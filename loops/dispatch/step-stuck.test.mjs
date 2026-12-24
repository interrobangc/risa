// The stuck check's act (step-stuck.ts) on a fake door: no folder, no process. Its decision is
// dispatch-stuck-decision.test.mjs's, a whole tick of it dispatch-stuck-tick.test.mjs's.
import { describe, expect, it } from "vitest";
import { STUCK_OPTIONS } from "./dispatch-stuck.ts";
import { STUCK_IDLE_OPTIONS, STUCK_SESSION } from "./names.ts";
import { fakeDoor } from "./step-door-fixture.ts";
import { actOnStuck } from "./step-stuck.ts";

const NOW = Date.parse("2027-01-15T12:00:00Z");
const ENTRY = { pid: 100, since: NOW - 1000, askId: "a3" };
/**
 * @param {import("./dispatch-stuck.ts").StuckAction[]} actions
 * @param {{ entries?: Record<string, any>, paused?: boolean, answers?: Parameters<typeof fakeDoor>[0], stuck?: object }} [more]
 */
const act = (actions, { entries = {}, paused = false, answers = {}, stuck = {} } = {}) => {
  const fake = fakeDoor(answers, { stuck: { ...stuck, sessions: structuredClone(entries) } });
  /** @type {string[]} */ const lines = [];
  const facts = { entries, now: NOW, paused, clockFrom: null };
  const acted = actOnStuck(actions, facts, fake.door, (l) => lines.push(l));
  return { acted, lines, calls: fake.calls, stuck: /** @type {any} */ (fake.state.stuck) };
};
const on = { session: "prd-x", pid: 100, topic: "x" };
const ask = /** @type {const} */ ({ type: "ask", ...on, since: NOW - 5, text: "quiet", idle: false });

describe("the stuck check's act", () => {
  it("files a question that waits for its answer, notes the stall, then pushes it", () => {
    const { calls, stuck } = act([{ ...ask, options: STUCK_OPTIONS }]);
    expect(calls).toEqual([
      ["ask", { topic: "x", text: "quiet", session: STUCK_SESSION, options: STUCK_OPTIONS }],
      ["push", "the line to push"],
    ]);
    expect(stuck.sessions).toEqual({ "prd-x": { pid: 100, since: NOW - 5, askId: "a7" } });
    const idle = act([{ ...ask, options: STUCK_IDLE_OPTIONS, idle: true }]);
    expect(idle.stuck.sessions["prd-x"].idle).toBe(true);
  });

  it("leaves a stall whose question wasn't filed for the next tick", () => {
    const { lines, stuck } = act([{ ...ask, options: STUCK_OPTIONS }], {
      answers: { asked: { failed: "the hub is down" } },
    });
    expect(stuck.sessions).toEqual({});
    expect(lines.join()).toContain("the hub is down");
  });

  it("rotates mid-wave, and closes an idle topic with a plain rotation", () => {
    const { calls } = act([
      { type: "rotate", ...on },
      { type: "close", ...on, topic: "y" },
    ]);
    expect(calls).toEqual([
      ["rotate", { topic: "x", midWave: true, reason: "stuck" }],
      ["rotate", { topic: "y", midWave: false, reason: "stuck" }],
    ]);
  });

  it("reports a refused rotation once, and stamps each try", () => {
    const rotate = /** @type {const} */ ({ type: "rotate", ...on });
    const answers = { rotate: "uncommitted changes" };
    const first = act([rotate], { entries: { "prd-x": ENTRY }, answers });
    expect(first.calls.map(([name]) => name)).toEqual(["rotate", "report"]);
    expect(first.stuck.sessions["prd-x"]).toMatchObject({ askId: "a3", triedAt: NOW, reported: true });
    const again = act([rotate], { entries: { "prd-x": { ...ENTRY, reported: true } }, answers });
    expect(again.calls.map(([name]) => name)).toEqual(["rotate"]);
  });

  it("notes a group's report by its key, the last twenty kept; not one that failed", () => {
    const report = /** @type {const} */ ({
      type: "report",
      key: "k",
      sessions: ["prd-x", "prd-y"],
      text: "t",
    });
    const reported = Array.from({ length: 20 }, (_, i) => `k${i}`);
    expect(act([report], { stuck: { reported } }).stuck.reported).toEqual([...reported.slice(1), "k"]);
    const failed = act([report], { stuck: { reported }, answers: { report: "the hub is down" } });
    expect(failed.stuck.reported).toEqual(reported);
  });

  it("clears an entry with its open question, and keeps an answer", () => {
    const { calls, stuck } = act(
      [
        { type: "clear", session: "prd-y", askId: "a4" },
        { type: "answered", session: "prd-x", answer: "leave", askId: "a3" },
      ],
      { entries: { "prd-x": ENTRY, "prd-y": { ...ENTRY, askId: "a4" } } },
    );
    expect(calls).toEqual([["settle", "a4"]]);
    expect(stuck.sessions).toEqual({ "prd-x": { ...ENTRY, answer: "leave" } });
  });

  it("says why a session isn't rotated here once per reason", () => {
    const gated = /** @type {const} */ ({ type: "gated", session: "prd-x", why: "the home is Galileo's" });
    const first = act([gated], { entries: { "prd-x": ENTRY } });
    expect([first.acted, first.lines.length, first.stuck.sessions["prd-x"].gated]).toEqual([
      true,
      1,
      gated.why,
    ]);
    const again = act([gated], { entries: { "prd-x": { ...ENTRY, gated: gated.why } } });
    expect([again.acted, again.lines]).toEqual([false, []]);
  });

  it("writes the clocks on a tick with nothing to do, and none while paused", () => {
    expect(act([]).stuck).toMatchObject({ lastTickAt: NOW, clockFrom: null });
    expect(act([], { paused: true }).stuck).toEqual({ sessions: {} });
  });
});
