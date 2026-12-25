// The idle lane's decision (lane-idle.ts): pure, on made-up lanes. Its act is step-lane-idle.test.mjs's.
import { describe, expect, it } from "vitest";
import { laneIdleDecide } from "./lane-idle.ts";

const MIN = 60_000;
const NOW = Date.parse("2027-01-15T03:00:00Z");
/** @param {object} [more] */
const lane = (more = {}) => ({
  topic: "x",
  session: "prd-x",
  pid: 7,
  builder: false,
  busy: null,
  idleMs: 20 * MIN,
  ...more,
});
/** @param {object} l @param {any} [state] @param {object} [facts] @param {number} [now] */
const decide = (l, state = {}, facts = {}, now = NOW) =>
  laneIdleDecide({ lanes: [/** @type {any} */ (l)], ...facts }, state, now);
const types = (/** @type {ReturnType<typeof decide>} */ r) => r.actions.map((a) => a.type);

describe("a lane idle with nothing it waits on", () => {
  it("is nudged once past the window, and never before it", () => {
    expect(types(decide(lane({ idleMs: 14 * MIN })))).toEqual([]);
    const first = decide(lane());
    expect(types(first)).toEqual(["nudge"]);
    expect(first.state).toEqual({ x: { pid: 7, nudgedAt: NOW } });
    expect(types(decide(lane({ idleMs: 25 * MIN }), first.state, {}, NOW + 5 * MIN))).toEqual([]);
  });

  it("still idle a window after its nudge, is told and then parked; a wait declared since keeps it", () => {
    const nudged = { x: { pid: 7, nudgedAt: NOW - 15 * MIN } };
    const told = decide(lane({ idleMs: 35 * MIN }), nudged);
    expect(types(told)).toEqual(["tell"]);
    expect(told.state.x).toMatchObject({ toldAt: NOW, afterNudge: true });
    const later = NOW + 6 * MIN;
    expect(types(decide(lane({ idleMs: 41 * MIN }), told.state, {}, later))).toEqual(["park"]);
    const waits = lane({ idleMs: 41 * MIN, wait: { id: "w1", named: true } });
    expect(types(decide(waits, told.state, {}, later))).toEqual([]);
    // Back at work since the nudge: its idle time is under the window, so nothing.
    expect(types(decide(lane({ idleMs: 3 * MIN }), nudged))).toEqual([]);
  });

  it("is nudged again as a fresh session, the old entry dropped", () => {
    const again = decide(lane({ pid: 8 }), { x: { pid: 7, nudgedAt: 1 } });
    expect(types(again)).toEqual(["nudge"]);
    expect(again.state.x.pid).toBe(8);
  });

  it("is left alone on a declared wait, bare or named: the stuck alarm's", () => {
    expect(types(decide(lane({ wait: { id: "w1", named: false } })))).toEqual([]);
    expect(types(decide(lane({ wait: { id: "w1", named: true } })))).toEqual([]);
  });
});

describe("what never acts", () => {
  it.each([
    ["a busy lane", { busy: "a landing under way" }],
    ["one whose idle time is unknown", { idleMs: null }],
    ["a held row", { held: true }],
    ["a standing topic with nothing runnable", { standingIdle: true }],
  ])("%s", (_name, more) => {
    expect(types(decide(lane({ question: "a9", builder: true, idleMs: 90 * MIN, ...more })))).toEqual([]);
  });

  it("a paused or draining dispatcher, the state kept as it is", () => {
    const state = { x: { pid: 7, toldAt: NOW - 6 * MIN, why: "w" } };
    for (const mode of [{ paused: true }, { draining: true }]) {
      const r = decide(lane({ question: "a9" }), state, mode);
      expect([r.actions, r.state]).toEqual([[], state]);
    }
  });

  it("a lane this machine may not rotate", () => {
    const r = decide(lane({ question: "a9" }), {}, { gate: () => "the home is Galileo's" });
    expect(types(r)).toEqual([]);
  });
});

describe("a lane waiting on a question", () => {
  it("is told at the window, then parked once idle for the grace after the tell", () => {
    const told = decide(lane({ question: "a9", idleMs: 15 * MIN }));
    expect(told.actions).toEqual([
      expect.objectContaining({ type: "tell", why: "it waits on a9", back: "once a9 is answered" }),
    ]);
    expect(told.state.x).toEqual({ pid: 7, toldAt: NOW, why: "it waits on a9" });
    // The tell woke it: idle again, but not yet for the grace.
    const soon = decide(lane({ question: "a9", idleMs: 2 * MIN }), told.state, {}, NOW + 4 * MIN);
    expect(types(soon)).toEqual([]);
    const parked = decide(lane({ question: "a9", idleMs: 5 * MIN }), told.state, {}, NOW + 6 * MIN);
    expect(parked.actions).toEqual([expect.objectContaining({ type: "park", why: "it waits on a9" })]);
    expect(parked.state.x.triedAt).toBe(NOW + 6 * MIN);
  });

  it("is not parked once the question is answered, a builder included", () => {
    const state = { x: { pid: 7, toldAt: NOW - 6 * MIN, why: "it waits on a9" } };
    expect(types(decide(lane({ idleMs: 6 * MIN }), state))).toEqual([]);
    expect(types(decide(lane({ idleMs: 6 * MIN, builder: true }), state))).toEqual([]);
  });

  it("is not parked while it works after the tell, and is watched afresh past the park window", () => {
    const state = { x: { pid: 7, nudgedAt: 1, toldAt: NOW - 10 * MIN, why: "it waits on a9" } };
    expect(types(decide(lane({ question: "a9", busy: "a job of its topic" }), state))).toEqual([]);
    const late = decide(lane({ question: "a9", idleMs: 1 * MIN }), state, {}, NOW + 25 * MIN);
    expect(late.state).toEqual({ x: { pid: 7 } });
    // Idle for the window again: told again.
    expect(types(decide(lane({ question: "a9" }), late.state, {}, NOW + 45 * MIN))).toEqual(["tell"]);
  });
});

describe("a builder idle an hour", () => {
  it("is left under the hour on a named wait, then told and parked whatever it waits on", () => {
    const wait = { id: "w1", named: true };
    expect(types(decide(lane({ builder: true, wait, idleMs: 59 * MIN })))).toEqual([]);
    const told = decide(lane({ builder: true, wait, idleMs: 60 * MIN }));
    expect(told.actions).toEqual([
      expect.objectContaining({
        type: "tell",
        back: "once wait w1 ends",
        why: expect.stringContaining("w1"),
      }),
    ]);
    expect(told.state.x.hour).toBe(true);
    const parked = decide(lane({ builder: true, wait, idleMs: 6 * MIN }), told.state, {}, NOW + 7 * MIN);
    expect(types(parked)).toEqual(["park"]);
  });

  it("with nothing it waits on is nudged at the window and parked at the hour, back at once", () => {
    const nudged = decide(lane({ builder: true }));
    expect(types(nudged)).toEqual(["nudge"]);
    const told = decide(lane({ builder: true, idleMs: 61 * MIN }), nudged.state);
    expect(told.actions).toEqual([
      expect.objectContaining({ type: "tell", back: "when it has work it doesn't have now" }),
    ]);
  });

  it("an orchestrator idle an hour on a named wait is left", () => {
    expect(types(decide(lane({ wait: { id: "w1", named: true }, idleMs: 120 * MIN })))).toEqual([]);
  });

  it("honours the windows it is handed", () => {
    const r = decide(
      lane({ builder: true, idleMs: 31 * MIN, wait: { id: "w", named: true } }),
      {},
      { builderMin: 30 },
    );
    expect(types(r)).toEqual(["tell"]);
    expect(types(decide(lane({ idleMs: 6 * MIN }), {}, { idleMin: 5 }))).toEqual(["nudge"]);
  });
});

describe("work resumed after a message", () => {
  const wait = { id: "w1", named: true };
  const hour = { x: { pid: 7, toldAt: NOW, why: "w", hour: true } };
  const builder = (/** @type {object} */ more) => lane({ builder: true, wait, waits: ["w1"], ...more });

  it("clears a builder's hour: it needs a new full hour", () => {
    // Its last event came 12 minutes after the tell; idle for the grace since.
    const back = decide(builder({ idleMs: 6 * MIN }), hour, {}, NOW + 18 * MIN);
    expect([types(back), back.state.x]).toEqual([[], { pid: 7 }]);
    expect(types(decide(builder({ idleMs: 59 * MIN }), back.state, {}, NOW + 71 * MIN))).toEqual([]);
    expect(types(decide(builder({ idleMs: 60 * MIN }), back.state, {}, NOW + 72 * MIN))).toEqual(["tell"]);
  });

  it("clears it on a call or something busy past the grace, not on the message being answered", () => {
    const at = NOW + 8 * MIN;
    expect(decide(builder({ idleMs: null }), hour, {}, at).state.x).toEqual({ pid: 7 });
    expect(decide(builder({ busy: "a job of its topic" }), hour, {}, at).state.x).toEqual({ pid: 7 });
    expect(decide(builder({ idleMs: null }), hour, {}, NOW + 2 * MIN).state.x).toEqual(hour.x);
    expect(types(decide(builder({ idleMs: 6 * MIN }), hour, {}, NOW + 9 * MIN))).toEqual(["park"]);
  });

  it("clears the nudge too: idle again, it is nudged again and not told", () => {
    const nudged = { x: { pid: 7, nudgedAt: NOW - 60 * MIN } };
    expect(types(decide(lane({ idleMs: 16 * MIN }), nudged))).toEqual(["nudge"]);
  });
});

describe("a park", () => {
  it("carries the session's last event and what the topic waits on", () => {
    const state = { x: { pid: 7, toldAt: NOW - 7 * MIN, why: "it waits on a9" } };
    const r = decide(lane({ question: "a9", waits: ["w1", "w2"], idleMs: 6 * MIN }), state);
    expect(r.actions).toEqual([
      expect.objectContaining({ type: "park", since: NOW - 6 * MIN, question: "a9", waits: ["w1", "w2"] }),
    ]);
  });

  it("cut off past the worktree, ends the session whatever it does; a worktree gone any other way is left", () => {
    const tried = { x: { pid: 7, toldAt: NOW - 7 * MIN, triedAt: NOW - 1 * MIN, failed: "timed out" } };
    expect(types(decide(lane({ gone: true, idleMs: null }), tried))).toEqual(["end"]);
    expect(
      types(decide(lane({ gone: true, idleMs: 6 * MIN }), { x: { pid: 7, nudgedAt: NOW - 7 * MIN } })),
    ).toEqual([]);
  });
});

describe("a refused park", () => {
  const told = { pid: 7, toldAt: NOW - 6 * MIN, why: "it waits on a9", triedAt: NOW - 1 * MIN };

  it("is reported once, with the script's line, whatever the session does now", () => {
    const state = { x: { ...told, failed: "2 uncommitted or untracked file(s)" } };
    const r = decide(lane({ question: "a9", busy: "a command under it" }), state);
    expect(r.actions).toEqual([
      expect.objectContaining({ type: "refused", line: "2 uncommitted or untracked file(s)" }),
    ]);
    expect(r.state.x.refusedAt).toBe(NOW);
    expect(types(decide(lane({ question: "a9", idleMs: 6 * MIN }), r.state))).toEqual([]);
  });

  it("is tried again after the window, inside the park window", () => {
    const state = { x: { ...told, failed: "the push failed", refusedAt: NOW - 1 * MIN } };
    const again = decide(lane({ question: "a9", idleMs: 16 * MIN }), state, {}, NOW + 15 * MIN);
    expect(types(again)).toEqual(["park"]);
    expect(again.state.x).not.toHaveProperty("failed");
  });
});
