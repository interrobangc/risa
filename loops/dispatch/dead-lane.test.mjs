// The dead lanes (RISA-4392): the pick's `down` reasons, how long each has stood, and the one
// message to the coordinator.
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEAD_LANE_MIN, actOnRests, deadLanes, restsOnNothing } from "./dead-lane.ts";
import { coordinatorTells } from "../scheduling/pick-words.ts";
import { pick } from "../scheduling/pick.ts";
import { readState } from "./state.ts";
import { fakeDoor } from "./step-door-fixture.ts";
import { deadLaneStep } from "./step-calls-fixture.ts";
import { readRecord, writeRecord } from "../sessions/record.ts";
import { DISPATCH_SESSION } from "../shared/dispatch-names.ts";
import { processOf } from "../shared/processes.ts";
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
  it("is told once: a message that couldn't be sent is sent again", () => {
    const state = join(testTempDir("dead-lane-"), "dispatch.json");
    writeFileSync(state, "{}");
    const told = [];
    let down = true;
    const tell = (t) => {
      if (down) throw new Error("no mailbox");
      told.push(t);
    };
    const tick = (min, landedUnread) =>
      deadLaneStep({ state }, [], {
        ...{ dryRun: false, tell, out: () => {}, now: later(min) },
        facts: { machine: "oven", landedUnread },
      });
    const unread = { topics: { a: "git gone quiet" }, asked: ["a"] };
    for (const min of [0, 30]) tick(min, unread);
    down = false;
    tick(31, unread);
    // Told, it keeps its cause.
    expect(readState(state).landedUnread.a).toEqual({
      ...{ since: later(0), last: later(31), told: true, why: "git gone quiet" },
    });
    tick(32, unread);
    expect(told).toEqual([expect.stringMatching(/a has landed can't be read on oven.*git gone quiet/)]);
    expect(readState(state)).toEqual({
      landedUnread: { a: { since: later(0), last: later(32), told: true, why: "git gone quiet" } },
    });
    tick(33, { topics: {}, asked: ["a"] });
    expect(readState(state).landedUnread).toBeUndefined();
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

describe("the parked topics kept for the next tick (RISA-6014)", () => {
  it("are written as this tick's pick has them, and the pick reads them as facts", () => {
    const state = join(testTempDir("parked-"), "state.json");
    writeFileSync(state, "{}");
    const p = /** @type {any} */ ({ state });
    const step = (f) =>
      deadLaneStep(p, pick(f).reasons, { now: NOW, facts: f, dryRun: false, out: () => {} });
    step(facts({ bye: NOW }));
    expect(readState(state).parkedLanes).toEqual(["a"]);
    // Unknown for a tick, it is remembered, and marked as one that counts.
    step({ ...facts({ unknown: true }), parkedLanes: ["a"] });
    expect(readState(state)).toMatchObject({ parkedLanes: ["a"], parkedUnsure: ["a"] });
    step(facts({ live: true }));
    expect(readState(state).parkedLanes).toEqual([]);
    expect(readState(state)).not.toHaveProperty("parkedUnsure");
  });

  it("give back the machine's place a failed launch had marked, but one coming back this tick keeps its own", () => {
    const sessions = testTempDir("parked-place-");
    const state = join(sessions, "state.json");
    writeFileSync(state, "{}");
    const p = /** @type {any} */ ({ state, sessions, loops: join(sessions, "loops") });
    const marked = (session, { claimed = null, ...over } = {}) => {
      writeRecord(sessions, "prd-a", { kind: "prd", topic: "a", launchingAt: new Date().toISOString() });
      const f = facts(session, over);
      deadLaneStep(p, pick(f).reasons, { now: NOW, facts: f, claimed, dryRun: false, out: () => {} });
      return Boolean(readRecord(sessions, "prd-a")?.launchingAt);
    };
    const failed = { codexFailed: { "prd-a": "no" }, reopens: { "prd-a": 2 } };
    const asked = { id: "a9", kind: "question", topic: "a", session: DISPATCH_SESSION, askedAt: "2026-03-01T11:00:00Z" }; // prettier-ignore
    // Its retry due, or its question not filed yet: kept.
    expect(marked({}, { facts: { ...failed, reopens: {} } })).toBe(true);
    // Parked on its question: given back.
    expect(marked({}, { facts: { ...failed, asks: [asked] } })).toBe(false);
    expect(marked({}, { facts: { parkedLanes: ["a"] }, claimed: "a" })).toBe(true);
    // Its launch, cut off, is still under way: kept, though it comes back in no tick yet (RISA-6156).
    const { startedMs } = /** @type {any} */ (processOf(process.pid));
    const starting = { pid: process.pid, started: new Date(startedMs).toISOString() };
    writeFileSync(join(sessions, "prd-a.pending"), JSON.stringify(starting));
    expect(marked({}, { facts: { parkedLanes: ["a"] } })).toBe(true);
    rmSync(join(sessions, "prd-a.pending"));
    // Its wrapper gone, the launcher may still run.
    writeFileSync(join(sessions, "prd-a.launching"), JSON.stringify(starting));
    expect(marked({}, { facts: { parkedLanes: ["a"] } })).toBe(true);
    rmSync(join(sessions, "prd-a.launching"));
    // Either claim there, but holding nothing that can be read: no word that nothing runs (RISA-6205).
    for (const claim of ["prd-a.pending", "prd-a.launching"]) {
      writeFileSync(join(sessions, claim), "{}");
      expect(marked({}, { facts: { parkedLanes: ["a"] } }), claim).toBe(true);
      rmSync(join(sessions, claim));
    }
    expect(marked({}, { facts: { parkedLanes: ["a"] } })).toBe(false);
  });
});
