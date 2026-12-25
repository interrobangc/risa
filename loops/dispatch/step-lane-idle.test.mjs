// The idle lane's act (step-lane-idle.ts) on a fake door: no folder, no process. Its decision is
// lane-idle.test.mjs's.
import { describe, expect, it } from "vitest";
import { LANE_IDLE_SESSION } from "./lane-idle.ts";
import { fakeDoor } from "./step-door-fixture.ts";
import { actOnLaneIdle } from "./step-lane-idle.ts";

const on = { topic: "x", session: "prd-x", minutes: 17, why: "it waits on a9" };
const ENTRY = { pid: 7, toldAt: 5, why: on.why };

/** @param {any} action @param {{ prev?: any, next?: any, answers?: Parameters<typeof fakeDoor>[0] }} [more] */
const act = (action, { prev = {}, next = { x: { ...ENTRY } }, answers = {} } = {}) => {
  const fake = fakeDoor(answers, { laneIdle: prev });
  /** @type {string[]} */ const lines = [];
  const facts = { prev, next: structuredClone(next), now: 900, itemsOf: () => ["B-1"] };
  const acted = actOnLaneIdle([{ ...on, ...action }], facts, fake.door, (l) => lines.push(l));
  const { laneIdle, laneParks } = /** @type {any} */ (fake.state);
  return { acted, lines, calls: fake.calls, state: laneIdle, parks: laneParks };
};

describe("the idle lane's act", () => {
  it("messages the session before its park and for a nudge, and files no question or report", () => {
    const told = act({ type: "tell", back: "once a9 is answered" });
    expect(told.calls).toEqual([["mail", expect.stringContaining("once a9 is answered"), "prd-x"]]);
    expect(told.calls[0][1]).toContain("17 min");
    expect(told.state).toEqual({ x: ENTRY });
    const nudged = act(
      { type: "nudge", why: "nothing it waits on" },
      { next: { x: { pid: 7, nudgedAt: 5 } } },
    );
    expect(nudged.calls.map(([name, , to]) => [name, to])).toEqual([["mail", "prd-x"]]);
  });

  it("parks through the door with the reason, reports it and drops the entry", () => {
    const parked = act(
      { type: "park", since: 77, question: "a9", wait: "its wait w1 holds it" },
      { answers: { outcome: { ok: true, said: "Parking prd-x" } } },
    );
    expect(parked.calls).toEqual([
      ["park", "x", "it waits on a9", 77],
      ["report", { topic: "x", text: expect.stringContaining("Parking prd-x"), session: LANE_IDLE_SESSION }],
    ]);
    expect(parked.state).toEqual({});
    // What the pick starts it again by.
    expect(parked.parks).toEqual({
      x: { at: 900, items: ["B-1"], question: "a9", wait: "its wait w1 holds it" },
    });
    expect(parked.calls[1][1].text).toContain("once a9 is answered, or its wait ends, or it gets a new item");
  });

  it("notes a refused park in the entry and reports nothing yet", () => {
    const refused = act(
      { type: "park", since: 77 },
      { answers: { outcome: { ok: false, said: "2 untracked file(s)" } } },
    );
    expect(refused.calls).toEqual([["park", "x", "it waits on a9", 77]]);
    expect(refused.parks).toBeUndefined();
    expect(refused.state.x.failed).toBe("2 untracked file(s)");
  });

  it("reports a refused park and tells the session; a report not filed is tried again", () => {
    const next = { x: { ...ENTRY, failed: "2 untracked file(s)", refusedAt: 9 } };
    const said = act({ type: "refused", line: "2 untracked file(s)" }, { next });
    expect(said.calls.map(([name]) => name)).toEqual(["report", "mail"]);
    expect(said.calls[0][1]).toMatchObject({ text: expect.stringContaining("2 untracked file(s)") });
    expect(said.state).toEqual(next);
    const unfiled = act({ type: "refused", line: "x" }, { next, answers: { report: "the hub is down" } });
    expect(unfiled.calls.map(([name]) => name)).toEqual(["report"]);
    expect(unfiled.state.x).not.toHaveProperty("refusedAt");
  });

  it("ends the session a cut-off park left with no worktree, reports it once and remembers the park", () => {
    const records = { "prd-x": /** @type {any} */ ({ pid: 7, kind: "prd" }) };
    const end = { type: "end", question: "a9" };
    const ended = act(end, { answers: { records } });
    expect(ended.calls.map(([name]) => name)).toEqual(["end", "report"]);
    expect(ended.calls[0][1]).toMatchObject({ name: "prd-x", pid: 7, signal: "SIGTERM" });
    expect(ended.parks.x).toMatchObject({ question: "a9" });
    const again = act(end, { answers: { records }, next: ended.state });
    expect(again.calls.map(([name]) => name)).toEqual(["end"]);
    // Another session has the name by now: it is left alone.
    const other = { "prd-x": /** @type {any} */ ({ pid: 8, kind: "prd" }) };
    expect(act(end, { answers: { records: other } }).calls).toEqual([]);
  });

  it("writes nothing when the entries didn't change, and says it didn't act with no action", () => {
    const fake = fakeDoor({}, { laneIdle: { x: ENTRY } });
    const same = { prev: { x: ENTRY }, next: { x: { ...ENTRY } }, now: 900, itemsOf: () => [] };
    expect(actOnLaneIdle([], same, fake.door, () => {})).toBe(false);
    expect(fake.state.laneIdle).toEqual({ x: ENTRY });
  });
});
