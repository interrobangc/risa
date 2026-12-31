// Nobody at work, and work left (RISA-5999): what counts as that, and the one message to the coordinator. All made up.
import { describe, expect, it } from "vitest";
import { MAX_TEXT } from "../messaging/door.ts";
import { MAYBE_ELSEWHERE } from "../scheduling/caps.ts";
import { pick } from "../scheduling/pick.ts";
import { IDLE_QUEUE_MIN, actOnIdleQueue, idleQueueText, leftIdle } from "./idle-queue.ts";
import { fakeDoor } from "./step-door-fixture.ts";

const NOW = Date.parse("2027-01-15T03:00:00Z");
const garden = { topic: "garden", state: "running", flags: [], open: 1, waiting: 1 };
const HELD = [
  { topic: "orchard", state: "hold", flags: ["hold"], open: 2, waiting: 2 },
  { topic: "pond", state: "hold", flags: ["hold"], open: 0, waiting: 0 },
];
const off = { name: "prd-garden", live: false, managed: true, bye: NOW };
const facts = (/** @type {any} */ over = {}) => ({
  now: NOW,
  rows: [garden, ...HELD],
  worktrees: [{ name: "garden", branch: "prd/garden" }],
  sessions: [off],
  ...over,
});
const left = (/** @type {any} */ over) => leftIdle(facts(over), pick(facts(over)));
const topics = (/** @type {any} */ over) => {
  const found = left(over);
  return Array.isArray(found) ? found.map((l) => l.topic) : found;
};
const beside = (/** @type {object} */ s) => ({ sessions: [off, { managed: true, ...s }] });
const alone = (/** @type {object} */ row, /** @type {object} */ more = {}) => ({
  rows: [{ ...garden, ...row }],
  worktrees: [],
  sessions: [],
  ...more,
});
const FIX = ["standing", "builder"];

describe("nobody at work", () => {
  it("names the parked topics with why, and the held ones with items open", () => {
    expect(topics({})).toEqual(["garden", "orchard"]);
    expect(/** @type {any} */ (left({}))[0].why).toContain("signed off");
  });

  it("names a landed topic with items waiting, and a fix topic that closed with nothing it could start", () => {
    const landed = { landed: { garden: { sha: "aaaaaaaa" } } };
    expect(topics(alone({ state: "planned" }, landed))).toEqual(["garden"]);
    expect(topics(alone({ state: "planned", waiting: 0 }, landed))).toBe("unclear");
    const parked = { garden: { items: ["B-1"], by: [], parked: true } };
    expect(topics(alone({ state: "planned", flags: FIX, waitingIds: ["B-1"] }, { parked }))).toEqual([
      "garden",
    ]);
  });

  it("counts no empty leftover as work", () => {
    const tree = { worktrees: facts().worktrees, sessions: [off] };
    expect(topics(alone({ state: "done" }, tree))).toBe("unclear");
    expect(topics(alone({ flags: FIX, open: 0, waiting: 0 }, tree))).toBe("unclear");
    expect(topics(alone({ flags: FIX, open: 0, waiting: 0 }, { ...tree, unlanded: ["garden"] }))).toEqual([
      "garden",
    ]);
  });

  it.each([
    ["a lane is at work", { sessions: [{ name: "prd-garden", live: true, managed: true }] }],
    [
      "another machine runs a topic",
      { rows: [...HELD, { topic: "pear", state: "running", elsewhere: "mill" }] },
    ],
    ["another machine runs the one parked here", { rows: [{ ...garden, elsewhere: "mill" }, ...HELD] }],
    ["a planner is at work", beside({ name: "plan-pear", live: true })],
    ["a slice is at work", beside({ name: "slice-garden-1", live: true })],
    ["a hotfix is at work", beside({ name: "hotfix-pear", live: true })],
  ])("is not so when %s", (_, over) => {
    expect(left(over)).toBe(null);
  });

  it.each([
    ["a crash is only to be reopened", { sessions: [{ ...off, bye: undefined }] }],
    ["a session is only starting", beside({ name: "prd-pear", live: true, starting: true })],
    ["it is paused", { paused: true }],
    ["no work is left", { rows: [], worktrees: [], sessions: [] }],
    ["the machine is busy", { busy: true }],
    ["a limit holds it", { drain: { state: "draining", why: "near its limit" } }],
    [
      "its own program's limit holds it",
      { ownKinds: { prd: "codex" }, ownDrains: { codex: { state: "limited", why: "used up" } } },
    ],
    [
      "another machine may run it, the hub out",
      { rows: [{ ...garden, elsewhere: MAYBE_ELSEWHERE }, ...HELD] },
    ],
    [
      "a topic's own program's limit holds it, the others' free (RISA-6187)",
      {
        rows: [garden, { topic: "pear", state: "planned", flags: [], open: 1, waiting: 1 }],
        ownTopics: { "prd-pear": "codex" },
        ownDrains: { codex: { state: "limited", why: "used up" } },
      },
    ],
    [
      "a parked builder's program's limit holds it, with code to land and no item open",
      {
        rows: [{ topic: "garden", state: "running", flags: ["standing"], open: 0, waiting: 0 }],
        unlanded: ["garden"],
        sessions: [{ ...off, own: "codex" }],
        ownDrains: { codex: { state: "limited", why: "used up" } },
      },
    ],
    ["work is off", { work: { on: false, why: "off" } }],
    ["a session's state is unknown", { sessions: [{ ...off, unknown: true }] }],
  ])("can't be told, or is said elsewhere, when %s", (_, over) => {
    expect(left(over)).toBe("unclear");
  });

  it("is told though a program's limit holds a topic, where that topic's work is all done", () => {
    const spent = { topic: "pear", state: "planned", flags: [], open: 0, waiting: 0 };
    const limited = { codex: { state: "limited", why: "used up" } };
    const got = left({ rows: [garden, spent], ownTopics: { "prd-pear": "codex" }, ownDrains: limited });
    expect(got).toMatchObject([{ topic: "garden" }]);
  });
});

describe("the message", () => {
  it("fits a mailbox however many topics are left, and counts those it leaves out", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      topic: `orchard-${i}`,
      what: "parked",
      why: "x".repeat(500),
    }));
    const text = idleQueueText(many, NOW);
    expect(text.length).toBeLessThanOrEqual(MAX_TEXT);
    const named = many.filter(({ topic }) => text.includes(`${topic}:`)).length;
    expect(text).toMatch(new RegExp(`and ${many.length - named} more$`));
  });

  it("goes once after the window, again when it couldn't be sent, and anew only after somebody was at work", () => {
    /** @type {any} */ const state = {};
    /** @type {{ mail?: string }} */ const answers = {};
    const { door, calls } = fakeDoor(answers, state);
    const sent = () => calls.filter(([name]) => name === "mail");
    const tick = (/** @type {number} */ min, what = left({})) =>
      actOnIdleQueue(
        what,
        { was: structuredClone(state.idleQueue), now: NOW + min * 60_000 },
        door,
        () => {},
      );
    tick(0);
    tick(5, "unclear");
    tick(IDLE_QUEUE_MIN - 1);
    expect(sent()).toEqual([]);
    answers.mail = "the outbox is full";
    tick(IDLE_QUEUE_MIN);
    // The last such topic isn't one for a tick (its hold was lifted): the message is still owed.
    tick(IDLE_QUEUE_MIN, left({ rows: [], worktrees: [], sessions: [] }));
    answers.mail = undefined;
    tick(IDLE_QUEUE_MIN + 1);
    // The same message, under the id it had.
    expect(sent()).toHaveLength(2);
    expect(sent()[1]).toEqual(sent()[0]);
    tick(IDLE_QUEUE_MIN + 2, "unclear");
    tick(3 * IDLE_QUEUE_MIN);
    expect(sent()).toHaveLength(2);
    tick(100, null);
    tick(101);
    tick(102 + IDLE_QUEUE_MIN);
    expect(sent()).toHaveLength(3);
    expect(sent()[2].at(-1)).not.toEqual(sent()[0].at(-1));
  });
});
