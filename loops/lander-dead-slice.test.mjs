// A lander wave's slice with no live session and no final hand-off (RISA-2556): restarted once by
// code, held and told to the coordinator when dead again, never an `unrecognised` closed by a
// wake every two hours with nothing moved. All fictional: a bakery project, topic `crust`.
import { describe, expect, it } from "vitest";
import { STUCK_MS } from "./dispatch/lander-exceptions.ts";
import { applyResult, newWave, nextSteps } from "./dispatch/lander-plan.ts";
import { HANDLERS } from "./lander.mjs";

const MIN = 60_000;
const T0 = Date.parse("2026-12-04T09:00:00.000Z");

const wave = (/** @type {number[]} */ ns = [1]) =>
  newWave({
    project: "bakery",
    topic: "crust",
    wave: 4,
    slices: ns.map((n) => ({ n, id: `BAKE-${n}`, title: `loaf ${n}` })),
    machine: "oven-a",
    now: T0,
  });
/** The facts at minute M: slice 1 has no session record and no hand-off; SLICES adds others. */
const facts = (/** @type {number} */ m, slices = {}) => ({
  now: T0 + m * MIN,
  row: { lander: true },
  slices: { 1: { handoff: null, session: null }, ...slices },
  jobs: {},
  agents: {},
  asks: {},
});
const apply = (/** @type {any} */ w, /** @type {any} */ step, /** @type {number} */ m) =>
  applyResult(w, step, {}, T0 + m * MIN);
const only = (/** @type {any} */ w, /** @type {any} */ f) => {
  const steps = nextSteps(w, f);
  expect(steps).toHaveLength(1);
  return steps[0];
};
/** The coordinator messages HANDLERS.raise sends for STEP on W. */
const told = (/** @type {any} */ w, /** @type {any} */ step) => {
  /** @type {string[][]} */
  const runs = [];
  const deps = { project: "bakery", run: (/** @type {string[]} */ a) => (runs.push(a), { status: 0 }) };
  HANDLERS.raise(step, { topic: "crust", deps, wave: w });
  return runs.filter((a) => a[0] === "message" && a.includes("coordinator"));
};

/** A wave whose slice 1 was restarted by code at minute 20 and is dead again: its held raise. */
function deadAgain() {
  let w = wave();
  const restart = only(w, facts(20));
  expect(restart).toMatchObject({ kind: "restart", slice: 1, dead: true });
  expect(restart.record).toBeUndefined();
  w = apply(w, restart, 20);
  expect(nextSteps(w, facts(25))).toEqual([]);
  const raise = only(w, facts(40));
  expect(raise).toMatchObject({ kind: "raise", case: "stalled", slice: 1, held: true });
  return { w, raise };
}

describe("a dead slice", () => {
  it("is restarted once by code; dead again, the coordinator is told once and no wake or unrecognised follows", () => {
    const { w: before, raise } = deadAgain();
    expect(told(before, raise)).toHaveLength(1);
    const w = apply(before, raise, 40);
    for (const m of [41, 40 + STUCK_MS / MIN, 40 + (3 * STUCK_MS) / MIN])
      expect(nextSteps(w, facts(m))).toEqual([]);
    expect(told(w, { kind: "raise", case: "stalled", slice: 1 })).toEqual([]);
  });

  it("a drop takes the slice out of what the wave waits on", () => {
    const { w: before, raise } = deadAgain();
    const w = apply(before, raise, 40);
    const dropped = apply(w, { kind: "resolve", exception: w.exceptions[0].id, by: "drop" }, 50);
    expect(only(dropped, facts(51))).toMatchObject({ kind: "hand-back", record: true });

    let two = wave([1, 2]);
    two = apply(
      two,
      only(two, facts(20, { 2: { session: { live: true, started: new Date(T0).toISOString() } } })),
      20,
    );
    const live2 = { 2: { session: { live: true, started: new Date(T0).toISOString() } } };
    two = apply(two, only(two, facts(40, live2)), 40);
    two = apply(two, { kind: "resolve", exception: two.exceptions[0].id, by: "drop" }, 50);
    expect(two.slices.map((/** @type {any} */ s) => s.state)).toEqual(["dropped", "working"]);
    expect(nextSteps(two, facts(51 + STUCK_MS / MIN, live2))).toEqual([]);
  });

  it("a pass moves the slice on: code restarts it once more", () => {
    const { w: before, raise } = deadAgain();
    const w = apply(before, raise, 40);
    const passed = apply(w, { kind: "resolve", exception: w.exceptions[0].id, by: "pass" }, 50);
    expect(only(passed, facts(51))).toMatchObject({ kind: "restart", slice: 1, dead: true });
  });
});

describe("unrecognised a second time with no step between", () => {
  it("is held and told to the coordinator, and the wave isn't raised again", () => {
    // Slice 1 rotating inside its grace: no step of its own, so only the stuck rule speaks.
    // The wake w1 has ended.
    const rotating = (/** @type {number} */ m) => ({
      ...facts(m, {
        1: { session: { live: false, started: null, rotating: new Date(T0 + (m - 1) * MIN).toISOString() } },
      }),
      agents: { w1: { state: "ended" } },
    });
    let w = wave();
    const first = only(w, rotating(STUCK_MS / MIN));
    expect(first).toMatchObject({ kind: "raise", case: "unrecognised" });
    expect(first.held).toBeUndefined();
    w = apply(w, first, 120);
    w = applyResult(w, { kind: "wake", exception: "e1", slice: null }, { agent: "w1" }, T0 + 121 * MIN);
    w = apply(w, { kind: "resolve", exception: "e1", by: "pass" }, 130);
    const second = only(w, rotating(130 + STUCK_MS / MIN));
    expect(second).toMatchObject({ kind: "raise", case: "unrecognised", held: true });
    expect(told(w, second)).toHaveLength(1);
    w = apply(w, second, 250);
    expect(nextSteps(w, rotating(250 + 3 * (STUCK_MS / MIN)))).toEqual([]);
    expect(() => apply(w, { kind: "resolve", exception: "e2", by: "drop" }, 260)).toThrow();
  });
});
