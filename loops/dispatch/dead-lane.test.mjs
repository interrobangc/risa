// The dead lanes (RISA-4392): the pick's `down` reasons, how long each has stood, and the one
// message to the coordinator.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEAD_LANE_MIN, actOnRests, deadLanes, restsOnNothing } from "./dead-lane.ts";
import { coordinatorTells } from "../scheduling/pick-words.ts";
import { pick } from "../scheduling/pick.ts";
import { readState } from "./state.ts";
import { fakeDoor } from "./step-door-fixture.ts";
import { deadLaneStep } from "./step-calls-fixture.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const NOW = Date.parse("2026-03-01T12:00:00Z");
const later = (min) => NOW + min * 60_000;
const facts = (session = {}, over = {}) => ({
  now: NOW,
  rows: [{ topic: "a", state: "running", flags: [], open: 1, waiting: 1, ...over.row }],
  worktrees: [{ name: "a", branch: "prd/a" }],
  sessions: [{ name: "prd-a", live: false, managed: true, ...session }],
  ...over.facts,
});
const landed = { landed: { a: { sha: "aaaaaaaa" } } };
const downOf = (f) =>
  pick(f)
    .reasons.filter((r) => r.down)
    .map((r) => r.topic);

describe("the pick's down reasons", () => {
  it.each([
    ["landed", facts({}, { facts: landed })],
    ["signed off", facts({ bye: NOW })],
    ["ended in its rm", facts({ removing: "2026-03-01T11:00:00Z" })],
    ["done with its worktree left", facts({}, { row: { state: "done" } })],
    ["standing with nothing open", facts({}, { row: { flags: ["standing"], open: 0, waiting: 0 } })],
  ])("marks a lane whose orchestrator is gone: %s", (_, f) => {
    expect(downOf(f)).toEqual(["a"]);
  });

  it.each([
    ["live", facts({ live: true }, { facts: landed })],
    ["of unknown liveness", facts({ unknown: true }, { facts: landed })],
    ["to be reopened", facts()],
    ["waiting on the resume", facts({ resuming: true })],
    ["held by the user", facts({}, { row: { flags: ["hold"] }, facts: landed })],
  ])("marks none whose orchestrator is %s", (_, f) => {
    expect(downOf(f)).toEqual([]);
  });
});

describe("deadLanes", () => {
  const down = [{ topic: "a", why: "landed", down: true }];

  it("is due once the lane has been dead for the whole window, keeping its first time", () => {
    const first = deadLanes(undefined, down, NOW);
    expect(first.due).toEqual([]);
    expect(deadLanes(first.since, down, later(DEAD_LANE_MIN - 1)).due).toEqual([]);
    const at = deadLanes(first.since, down, later(DEAD_LANE_MIN));
    expect(at.due).toMatchObject([{ topic: "a", minutes: DEAD_LANE_MIN }]);
    expect(at.since).toEqual(first.since);
  });

  it("forgets a lane that is no longer down", () => {
    const { since } = deadLanes(undefined, down, NOW);
    expect(deadLanes(since, [{ topic: "a", why: "running" }], later(60))).toEqual({ since: {}, due: [] });
  });
});

describe("deadLaneStep", () => {
  const setup = () => {
    const state = join(testTempDir("dead-lane-"), "dispatch.json");
    writeFileSync(state, "{}");
    const told = [];
    const tick = (reasons, min, dryRun = false) =>
      deadLaneStep({ state }, reasons, { dryRun, tell: (t) => told.push(t), out: () => {}, now: later(min) });
    return { state, told, tick };
  };
  const { reasons } = pick(facts({}, { facts: landed }));

  it("tells the coordinator once, the key outliving the tick's other tells", () => {
    const { state, told, tick } = setup();
    for (const min of [0, 29, 30, 31, 90]) tick(reasons, min);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/a's lane is dead/);
    const kept = coordinatorTells(readState(state).coordinatorTold, facts({}, { facts: landed }));
    expect(Object.keys(kept.told)).toEqual(["dead:a"]);
  });

  it("tells again only after the lane was freed in between", () => {
    const { state, told, tick } = setup();
    for (const min of [0, 30]) tick(reasons, min);
    tick([], 31);
    expect(readState(state).deadLanes).toBeUndefined();
    for (const min of [40, 69]) tick(reasons, min);
    expect(told).toHaveLength(1);
    tick(reasons, 70);
    expect(told).toHaveLength(2);
  });

  it("writes and tells nothing on a dry run", () => {
    const { state, told, tick } = setup();
    tick(reasons, 0, true);
    tick(reasons, 60, true);
    expect(told).toEqual([]);
    expect(readState(state).deadLanes).toBeUndefined();
  });
});

describe("a topic git gives no answer on, landed or not (RISA-5617)", () => {
  const setup = () => {
    const state = join(testTempDir("dead-lane-"), "dispatch.json");
    writeFileSync(state, "{}");
    const told = [];
    const tick = (landedUnread, min) => {
      const how = { dryRun: false, tell: (t) => told.push(t), out: () => {}, now: later(min) };
      deadLaneStep({ state }, [], { ...how, facts: { machine: "oven", landedUnread } });
      const s = readState(state);
      // The tick's other tells keep its key.
      expect(coordinatorTells(s.coordinatorTold, facts()).told).toEqual(s.coordinatorTold ?? {});
      return s.landedUnread;
    };
    return { told, tick, state: () => readState(state) };
  };
  const one = { topics: { a: "git gone quiet" }, asked: ["a"] };
  const all = { topics: { a: "no branches", b: "no branches" }, asked: ["a", "b"], all: "no branches" };

  it("is told once after the whole window, and forgotten once git answers", () => {
    const { told, tick, state } = setup();
    for (const min of [0, 29, 30, 50]) tick(one, min);
    expect(told).toEqual([expect.stringMatching(/a has landed can't be read on oven.*git gone quiet/)]);
    tick({ topics: {}, asked: ["a"] }, 51);
    expect(state()).toEqual({ coordinatorTold: {} });
    tick(one, 52);
    expect(told).toHaveLength(1);
  });

  it("one line stands for them all where they rest on one read", () => {
    const { told, tick } = setup();
    for (const min of [0, 30]) tick(all, min);
    expect(told).toEqual([expect.stringMatching(/^Which topics have landed.*no branches/)]);
  });

  it("keeps a topic's time through ticks where the read they all rest on failed", () => {
    const { told, tick } = setup();
    tick(one, 0);
    for (let min = 1; min < 30; min++) tick(all, min);
    tick(one, 30);
    expect(told).toEqual([expect.stringMatching(/^Whether a has landed/)]);
  });

  it("isn't told as a dead lane too, when the finish couldn't read what the pick called down", () => {
    const state = join(testTempDir("dead-lane-"), "dispatch.json");
    writeFileSync(state, "{}");
    const told = [];
    const down = [{ topic: "a", why: "landed: not reopened", down: true }];
    for (const min of [0, 29, 30])
      deadLaneStep({ state }, down, {
        ...{ dryRun: false, tell: (t) => told.push(t), out: () => {}, now: later(min) },
        facts: { machine: "oven", landedUnread: one },
      });
    expect(told).toEqual([expect.stringMatching(/^Whether a has landed/)]);
  });

  it("isn't called at rest: it may have landed", () => {
    const end = { at: "2026-03-01T11:00:00Z", items: [], self: true };
    const f = facts({ idleEnd: end }, { facts: { landedUnread: { topics: { a: "git gone quiet" } } } });
    expect(restsOnNothing(f, [{ topic: "a", why: "down" }])).toEqual([]);
  });
});

describe("a topic at rest on nothing named (RISA-5225)", () => {
  const AT = "2026-03-01T11:00:00Z";
  const rest = (more = {}, over = {}) =>
    facts({ selfEnded: AT, idleEnd: { at: AT, items: [], self: true, ...more } }, over);
  const named = (f) => restsOnNothing(f, pick(f).reasons);

  it("is one whose own end named nothing; never one that did, or that sat idle, or is held, done or landed", () => {
    expect(named(rest({ items: ["RISA-1"] }))).toEqual([{ topic: "a", at: AT }]);
    for (const end of [{ questions: ["a3"] }, { waits: ["w1"] }, { after: ["b"] }, { self: undefined }])
      expect(restsOnNothing(rest(end), [{ topic: "a", why: "down" }])).toEqual([]);
    for (const over of [{ row: { flags: ["hold"] } }, { row: { state: "done" } }, { facts: landed }])
      expect(named(rest({}, over))).toEqual([]);
  });

  it("isn't told of while it is on its way back", () => {
    const back = rest({}, { facts: { words: { a: "m4" } } });
    expect(pick(back).action).toBe("reopen");
    expect(named(back)).toEqual([]);
  });

  it("is told once an end, with what is left of it, and again only for a later one", () => {
    const { door, calls, state } = fakeDoor();
    const read = [];
    const left = (topic) => (read.push(topic), "open items: RISA-7");
    const tick = (at) => {
      const was = structuredClone(state);
      actOnRests(
        at ? [{ topic: "a", at }] : [],
        { was, ends: new Set(at ? [`rest:a@${at}`] : []), now: NOW },
        left,
        door,
        () => {},
      );
      const told = calls.splice(0).filter(([name]) => name === "tellOnce");
      for (const [, key] of told) state.coordinatorTold = { ...state.coordinatorTold, [key]: AT };
      return told;
    };
    const [first] = tick(AT);
    expect(first[2]).toContain("RISA-7");
    // The go it gives is one the dispatcher takes: with who and why.
    expect(first[2]).toMatch(/--wave-go a --by coordinator --why/);
    expect(tick(AT)).toEqual([]);
    expect(read).toEqual(["a"]);
    // The tick's other tells keep the key.
    expect(coordinatorTells(state.coordinatorTold, facts()).told).toEqual(state.coordinatorTold);
    expect(tick("2026-03-01T11:30:00Z")).toHaveLength(1);
    tick(null);
    expect(state.coordinatorTold).toEqual({});
  });
});
