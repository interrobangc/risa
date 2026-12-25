// The idle lane's decision (lane-idle.ts): pure, on made-up lanes. Its act is step-lane-idle.test.mjs's.
import { describe, expect, it } from "vitest";
import { laneIdleDecide } from "./lane-idle.ts";

const MIN = 60_000;
/** A declared wait's line, as live-work.ts laneWaits says it. */
const WAIT = "its wait w1 (commit:oven)";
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

  it("still idle a window after its nudge, is told and then ended; a wait declared since keeps it", () => {
    const nudged = { x: { pid: 7, nudgedAt: NOW - 15 * MIN } };
    const told = decide(lane({ idleMs: 35 * MIN }), nudged);
    expect(types(told)).toEqual(["tell"]);
    expect(told.state.x).toMatchObject({ toldAt: NOW, afterNudge: true });
    const later = NOW + 6 * MIN;
    expect(types(decide(lane({ idleMs: 41 * MIN }), told.state, {}, later))).toEqual(["end"]);
    const waits = lane({ idleMs: 41 * MIN, wait: WAIT });
    expect(types(decide(waits, told.state, {}, later))).toEqual([]);
    // Back at work since the nudge: its idle time is under the window, so nothing.
    expect(types(decide(lane({ idleMs: 3 * MIN }), nudged))).toEqual([]);
  });

  it("is nudged again as a fresh session, the old entry dropped", () => {
    const again = decide(lane({ pid: 8 }), { x: { pid: 7, nudgedAt: 1 } });
    expect(types(again)).toEqual(["nudge"]);
    expect(again.state.x.pid).toBe(8);
  });

  it("is left alone on a declared wait", () => {
    expect(types(decide(lane({ wait: WAIT })))).toEqual([]);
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
  it("is told at the window, then ended once idle for the grace after the tell", () => {
    const told = decide(lane({ question: "a9", idleMs: 15 * MIN }));
    expect(told.actions).toEqual([
      expect.objectContaining({ type: "tell", why: "it waits on a9", back: "once a9 is answered" }),
    ]);
    expect(told.state.x).toEqual({ pid: 7, toldAt: NOW, why: "it waits on a9" });
    // The tell woke it: idle again, but not yet for the grace.
    const soon = decide(lane({ question: "a9", idleMs: 2 * MIN }), told.state, {}, NOW + 4 * MIN);
    expect(types(soon)).toEqual([]);
    const ended = decide(lane({ question: "a9", idleMs: 5 * MIN }), told.state, {}, NOW + 6 * MIN);
    expect(ended.actions).toEqual([expect.objectContaining({ type: "end", why: "it waits on a9" })]);
    expect(ended.state.x.triedAt).toBe(NOW + 6 * MIN);
  });

  it("is not ended once the question is answered, a builder included", () => {
    const state = { x: { pid: 7, toldAt: NOW - 6 * MIN, why: "it waits on a9" } };
    expect(types(decide(lane({ idleMs: 6 * MIN }), state))).toEqual([]);
    expect(types(decide(lane({ idleMs: 6 * MIN, builder: true }), state))).toEqual([]);
  });

  it("is not ended while it works after the tell, and is watched afresh past the end window", () => {
    const state = { x: { pid: 7, nudgedAt: 1, toldAt: NOW - 10 * MIN, why: "it waits on a9" } };
    expect(types(decide(lane({ question: "a9", busy: "a job of its topic" }), state))).toEqual([]);
    const late = decide(lane({ question: "a9", idleMs: 1 * MIN }), state, {}, NOW + 25 * MIN);
    expect(late.state).toEqual({ x: { pid: 7 } });
    // Idle for the window again: told again.
    expect(types(decide(lane({ question: "a9" }), late.state, {}, NOW + 45 * MIN))).toEqual(["tell"]);
  });
});

describe("a builder idle an hour", () => {
  it("is left under the hour on a declared wait, then told and ended whatever it waits on", () => {
    const wait = WAIT;
    expect(types(decide(lane({ builder: true, wait, idleMs: 59 * MIN })))).toEqual([]);
    const told = decide(lane({ builder: true, wait, idleMs: 60 * MIN }));
    expect(told.actions).toEqual([
      expect.objectContaining({
        type: "tell",
        back: "once that wait ends",
        why: expect.stringContaining(WAIT),
      }),
    ]);
    expect(told.state.x.hour).toBe(true);
    const ended = decide(lane({ builder: true, wait, idleMs: 6 * MIN }), told.state, {}, NOW + 7 * MIN);
    expect(types(ended)).toEqual(["end"]);
  });

  it("with nothing it waits on is nudged at the window and told at the hour", () => {
    const nudged = decide(lane({ builder: true }));
    expect(types(nudged)).toEqual(["nudge"]);
    const told = decide(lane({ builder: true, idleMs: 61 * MIN }), nudged.state);
    expect(told.actions).toEqual([
      expect.objectContaining({ type: "tell", back: expect.stringContaining("work it doesn't have now") }),
    ]);
  });

  it("an orchestrator idle an hour on a declared wait is left", () => {
    expect(types(decide(lane({ wait: WAIT, idleMs: 120 * MIN })))).toEqual([]);
  });

  it("honours the windows it is handed", () => {
    const r = decide(lane({ builder: true, idleMs: 31 * MIN, wait: WAIT }), {}, { builderMin: 30 });
    expect(types(r)).toEqual(["tell"]);
    expect(types(decide(lane({ idleMs: 6 * MIN }), {}, { idleMin: 5 }))).toEqual(["nudge"]);
  });
});

describe("work resumed after a message", () => {
  const wait = WAIT;
  const hour = { x: { pid: 7, toldAt: NOW, why: "w", hour: true } };
  const builder = (/** @type {object} */ more) => lane({ builder: true, wait, ...more });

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
    expect(types(decide(builder({ idleMs: 6 * MIN }), hour, {}, NOW + 9 * MIN))).toEqual(["end"]);
  });

  it("clears the nudge too: idle again, it is nudged again and not told", () => {
    const nudged = { x: { pid: 7, nudgedAt: NOW - 60 * MIN } };
    expect(types(decide(lane({ idleMs: 16 * MIN }), nudged))).toEqual(["nudge"]);
  });
});

describe("an end", () => {
  const told = { x: { pid: 7, toldAt: NOW - 7 * MIN, why: "it waits on a9" } };

  it("carries the session's last event and what the topic waits on", () => {
    const r = decide(lane({ question: "a9", waits: ["w2"], idleMs: 6 * MIN }), told);
    expect(r.actions).toEqual([
      expect.objectContaining({ type: "end", since: NOW - 6 * MIN, question: "a9", waits: ["w2"] }),
    ]);
  });

  it("is held by a declared wait beside the question, at the tell and after it", () => {
    expect(types(decide(lane({ question: "a9", wait: WAIT })))).toEqual([]);
    expect(types(decide(lane({ question: "a9", wait: WAIT, idleMs: 6 * MIN }), told))).toEqual([]);
  });

  it("comes for a lane whose only wait ran past its hold, as for one that waits on nothing", () => {
    const over = { ranOut: WAIT, waits: ["w1"] };
    const nudged = decide(lane(over));
    expect(nudged.actions).toEqual([
      expect.objectContaining({ type: "nudge", why: expect.stringContaining("ran past its hold") }),
    ]);
    const tell = decide(lane({ ...over, idleMs: 35 * MIN }), nudged.state, {}, NOW + 15 * MIN);
    expect(types(tell)).toEqual(["tell"]);
    const end = decide(lane({ ...over, idleMs: 6 * MIN }), tell.state, {}, NOW + 22 * MIN);
    expect(end.actions).toEqual([expect.objectContaining({ type: "end", waits: ["w1"] })]);
  });
});

describe("an end that failed", () => {
  const told = { pid: 7, toldAt: NOW - 6 * MIN, why: "it waits on a9", triedAt: NOW - 1 * MIN };

  it("is reported once, with why, whatever the session does now", () => {
    const state = { x: { ...told, failed: "TERM failed (EPERM)" } };
    const r = decide(lane({ question: "a9", busy: "a command under it" }), state);
    expect(r.actions).toEqual([expect.objectContaining({ type: "refused", line: "TERM failed (EPERM)" })]);
    expect(r.state.x.refusedAt).toBe(NOW);
    expect(types(decide(lane({ question: "a9", idleMs: 6 * MIN }), r.state))).toEqual([]);
  });

  it("is tried again after the window, inside the end window", () => {
    const state = { x: { ...told, failed: "TERM failed (EPERM)", refusedAt: NOW - 1 * MIN } };
    const again = decide(lane({ question: "a9", idleMs: 16 * MIN }), state, {}, NOW + 15 * MIN);
    expect(types(again)).toEqual(["end"]);
    expect(again.state.x).not.toHaveProperty("failed");
  });
});
