// The dead lanes (RISA-4392): the pick's `down` reasons, how long each has stood, and the one
// message to the coordinator.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEAD_LANE_MIN, deadLanes } from "./dead-lane.ts";
import { coordinatorTells } from "../scheduling/pick-words.ts";
import { pick } from "../scheduling/pick.ts";
import { readState } from "./state.ts";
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
