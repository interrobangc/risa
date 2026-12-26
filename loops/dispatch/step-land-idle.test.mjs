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

/** @param {any} action @param {{ prev?: any, next?: any, answers?: Parameters<typeof fakeDoor>[0], stops?: string | null }} [more] STOPS: what the last look finds */
const act = (action, { prev = {}, next = { x: { ...ENTRY } }, answers = {}, stops = null } = {}) => {
  const fake = fakeDoor(answers, { landIdle: prev });
  /** @type {string[]} */ const lines = [];
  const facts = { prev, next: structuredClone(next), idleMin: 10, look: () => stops };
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

  it("rotates nothing the last look stops, says why, and keeps the entry for the next tick (RISA-5272)", () => {
    const prev = { x: { ...ENTRY, nudgedAt: 4 } };
    const next = { x: { ...prev.x, rotatedAt: 5 } };
    const left = act({ type: "rotate" }, { prev, next, stops: "it has work now" });
    expect([left.calls, left.state]).toEqual([[], prev]);
    expect(left.lines.join()).toContain("it has work now");
  });

  it("reports a failed rotate, and unmarks it when that wasn't filed", () => {
    const next = { x: { ...ENTRY, refusedAt: 5 } };
    const refused = { type: "report-refused", line: "uncommitted" };
    expect(act(refused, { next }).state).toEqual(next);
    expect(act(refused, { next, answers: { report: "the hub is down" } }).state).toEqual({ x: ENTRY });
  });
});
