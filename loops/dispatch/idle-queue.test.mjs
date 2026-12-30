// Nobody at work, and work left (RISA-5999): what counts as that, and the one message to the coordinator. All made up.
import { describe, expect, it } from "vitest";
import { pick } from "../scheduling/pick.ts";
import { coordinatorTells } from "../scheduling/pick-words.ts";
import { IDLE_QUEUE_MIN, actOnIdleQueue, leftIdle } from "./idle-queue.ts";

const NOW = Date.parse("2027-01-15T03:00:00Z");
const later = (/** @type {number} */ min) => NOW + min * 60_000;
const facts = (/** @type {any} */ over = {}) => ({
  now: NOW,
  rows: [
    { topic: "garden", state: "running", flags: [], open: 1, waiting: 1 },
    { topic: "orchard", state: "hold", flags: ["hold"], open: 2, waiting: 2 },
    { topic: "pond", state: "hold", flags: ["hold"], open: 0, waiting: 0 },
  ],
  worktrees: [{ name: "garden", branch: "prd/garden" }],
  sessions: [{ name: "prd-garden", live: false, managed: true, bye: NOW }],
  ...over,
});
const left = (/** @type {any} */ over) => leftIdle(facts(over), pick(facts(over)));
const beside = (/** @type {object} */ s) => ({ sessions: [...facts().sessions, { managed: true, ...s }] });

describe("nobody at work", () => {
  it("names the parked topics with why, and the held ones with items open", () => {
    const found = /** @type {any} */ (left({}));
    expect(found).toMatchObject({ parked: [{ topic: "garden" }], held: ["orchard"] });
    expect(found.parked[0].why).toContain("signed off");
  });

  it.each([
    ["a lane is at work", { sessions: [{ name: "prd-garden", live: true, managed: true }] }],
    [
      "another machine runs a topic",
      { rows: [...facts().rows, { topic: "pear", state: "running", elsewhere: "mill" }] },
    ],
    ["a crash is to be reopened", { sessions: [{ name: "prd-garden", live: false, managed: true }] }],
    ["a planner is at work", beside({ name: "plan-pear", live: true })],
    ["a hotfix is at work", beside({ name: "hotfix-pear", live: true })],
    ["nothing is left", { rows: [], worktrees: [], sessions: [] }],
  ])("is not so when %s", (_, over) => {
    expect(left(over)).toBe(null);
  });

  it.each([
    ["it is paused", { paused: true }],
    ["the machine is busy", { busy: true }],
    ["a limit holds it", { drain: { state: "draining", why: "near its limit" } }],
    ["work is off", { work: { on: false, why: "off" } }],
    ["a planner's state is unknown", beside({ name: "plan-pear", live: false, unknown: true })],
    [
      "the parked lane's state is unknown",
      {
        parkedLanes: ["garden"],
        sessions: [{ name: "prd-garden", live: false, managed: true, unknown: true }],
      },
    ],
  ])("can't be told, or is said elsewhere, when %s", (_, over) => {
    expect(left(over)).toBe("unclear");
  });
});

describe("the message", () => {
  it("goes once after the window, whatever a tick can't tell in between, and again only after somebody was at work", () => {
    /** @type {any} */ const state = {};
    /** @type {string[]} */ const sent = [];
    const door = {
      update: (/** @type {(s: any) => void} */ change) => change(state),
      tellOnce(/** @type {string} */ key, /** @type {string} */ text, /** @type {number} */ now) {
        sent.push(text);
        state.coordinatorTold = { ...state.coordinatorTold, [key]: new Date(now).toISOString() };
        return true;
      },
    };
    const tick = (/** @type {number} */ min, what = left({})) => {
      // The tick drops each told key it doesn't know.
      state.coordinatorTold = coordinatorTells(state.coordinatorTold, facts()).told;
      actOnIdleQueue(what, { was: structuredClone(state), now: later(min) }, door, () => {});
    };
    tick(0);
    tick(5, "unclear");
    tick(IDLE_QUEUE_MIN - 1);
    expect(sent).toEqual([]);
    tick(IDLE_QUEUE_MIN);
    tick(IDLE_QUEUE_MIN + 1, "unclear");
    tick(3 * IDLE_QUEUE_MIN);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("garden");
    expect(sent[0]).toContain("orchard");
    tick(100, null);
    tick(101);
    tick(102 + IDLE_QUEUE_MIN);
    expect(sent).toHaveLength(2);
  });
});
