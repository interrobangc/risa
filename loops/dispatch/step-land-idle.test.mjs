// The land-idle backstop's act (step-land-idle.ts) on a fake door: no folder, no process. Its decision is
// land-idle.test.mjs's.
import { describe, expect, it } from "vitest";
import { LAND_IDLE_SESSION } from "./land-idle.ts";
import { fakeDoor } from "./step-door-fixture.ts";
import { actOnLandIdle } from "./step-land-idle.ts";

const on = {
  topic: "x",
  session: "prd-x",
  landedAt: "2027-01-15T11:00:00Z",
  minutes: 12,
  why: "a standing row",
};
const ENTRY = { landedAt: on.landedAt };

/** @param {any} action @param {{ prev?: any, next?: any, answers?: Parameters<typeof fakeDoor>[0] }} [more] */
const act = (action, { prev = {}, next = { x: { ...ENTRY } }, answers = {} } = {}) => {
  const fake = fakeDoor(answers, { landIdle: prev });
  /** @type {string[]} */ const lines = [];
  const facts = { prev, next: structuredClone(next), idleMin: 10 };
  const acted = actOnLandIdle([{ ...on, ...action }], facts, fake.door, (l) => lines.push(l));
  return { acted, lines, calls: fake.calls, state: /** @type {any} */ (fake.state.landIdle) };
};

describe("the land-idle backstop's act", () => {
  it("reports an idle orchestrator, and forgets the entry when it couldn't, so the next tick tries again", () => {
    const filed = act({ type: "nudge" });
    expect(filed.calls).toEqual([
      [
        "report",
        { topic: "x", text: expect.stringContaining("sat idle 12 min"), session: LAND_IDLE_SESSION },
      ],
    ]);
    expect(filed.state).toEqual({ x: ENTRY });
    const failed = act({ type: "nudge" }, { answers: { report: "the hub is down" } });
    expect([failed.acted, failed.state]).toEqual([true, {}]);
    expect(failed.lines.join()).toContain("the hub is down");
  });

  it("rotates and reports the script's first line; a failed one is noted and not reported yet", () => {
    const rotated = act({ type: "rotate" }, { answers: { outcome: { ok: true, said: "closed prd-x" } } });
    expect(rotated.calls.map(([name]) => name)).toEqual(["rotateIdle", "report"]);
    expect(rotated.calls[1][1]).toMatchObject({ text: expect.stringMatching(/closed prd-x$/) });
    const failed = act({ type: "rotate" }, { answers: { outcome: { ok: false, said: "uncommitted" } } });
    expect(failed.calls).toEqual([["rotateIdle", "x"]]);
    expect(failed.state.x.failed).toBe("uncommitted");
  });

  it("reports a failed rotate, and unmarks it when that wasn't filed", () => {
    const next = { x: { ...ENTRY, refusedAt: 5 } };
    const refused = { type: "report-refused", line: "uncommitted" };
    expect(act(refused, { next }).state).toEqual(next);
    expect(act(refused, { next, answers: { report: "the hub is down" } }).state).toEqual({ x: ENTRY });
  });

  it("says why it isn't rotated here once per reason, and writes nothing that didn't change", () => {
    const why = "the home is Galileo's";
    const gated = { type: "gated", why };
    expect(act(gated).lines).toEqual([`land-idle: prd-x isn't rotated here: ${why}`]);
    const said = { x: { ...ENTRY, gated: why } };
    const again = act(gated, { prev: said, next: said });
    expect([again.acted, again.lines, again.state]).toEqual([false, [], said]);
  });
});
