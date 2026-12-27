// How a session is ended at a limit or after a swap (step-end.ts) on a fake door: no folder, no process.
import { describe, expect, it } from "vitest";
import { LIMITED_ERROR, SWAP_ERROR } from "../scheduling/door.ts";
import { fakeDoor } from "./step-door-fixture.ts";
import { DRAIN_SESSION, actOnEnds, sayEnds } from "./step-end.ts";

const NOW = Date.parse("2026-03-04T12:00:00Z");
/** @type {any} */ const LIMITED = { error: LIMITED_ERROR, resetsAt: NOW + 60_000, account: null };
/** @type {any} */ const SWAPPED = {
  error: SWAP_ERROR,
  resetsAt: NOW,
  account: "/acct/harbor",
  to: "lantern",
};

/** @param {any[]} actions @param {{ mark?: any, headless?: string[], then?: string, answers?: Parameters<typeof fakeDoor>[0] }} [more] */
const act = (actions, { mark = LIMITED, headless = [], then, answers } = {}) => {
  const fake = fakeDoor(answers);
  /** @type {string[]} */ const lines = [];
  let stale = 0;
  const how = {
    what: "usage limited",
    never: "opened by hand",
    markOf: () => mark,
    headless: new Set(headless),
    now: NOW,
    then,
    ending: () => void stale++,
  };
  const did = actOnEnds(actions, how, fake.door, (l) => lines.push(l));
  return { ...did, lines, calls: fake.calls, state: fake.state, stale };
};
const end = { type: "end", session: "prd-x", pid: 7 };

describe("ending a session", () => {
  it("marks it before it ends it, at its own reset, a default account kept as null", () => {
    const r = act([end]);
    expect(r.calls).toEqual([
      ["markStalled", "prd-x", { ...LIMITED, pid: 7, now: NOW }],
      ["end", { name: "prd-x", pid: 7, headless: false, signal: "SIGTERM" }],
    ]);
    expect([r.acted, r.stale]).toEqual([true, 1]);
    expect(r.lines).toEqual(["usage limited: ended prd-x (pid 7, sent; marked stalled)"]);
  });

  it("ends it though its mark failed, and says so", () => {
    const r = act([end], { answers: { unmarked: "the disk is full" } });
    expect(r.calls.map(([name]) => name)).toEqual(["markStalled", "end"]);
    expect(r.lines.join()).toContain("its stall mark failed: the disk is full");
  });

  it("notes a swap's end for its reopening, and in a kept session's own entry", () => {
    const r = act([end], { mark: { ...SWAPPED, kept: true }, then: ": to be reopened on lantern" });
    expect(r.calls[2]).toEqual([
      "markSwapEnded",
      "prd-x",
      { at: NOW, pid: 7, from: "/acct/harbor", to: "lantern" },
    ]);
    expect(r.state.keepAlive).toEqual({ "prd-x": { swapped: NOW } });
    expect(r.lines[0]).toMatch(/marked swap\): to be reopened on lantern$/);
  });

  it("leaves one whose turn holds a phone message running after a swap, unmarked, and ends it once it doesn't", () => {
    const waits = act([end], { mark: { ...SWAPPED, kept: true }, answers: { holdsMail: true } });
    expect([waits.acted, waits.calls, waits.stale]).toEqual([false, [["closeChat", "prd-x"]], 0]);
    expect(waits.state).toEqual({});
    expect(waits.lines.join()).toContain("prd-x left running");
    expect(act([end], { mark: SWAPPED }).calls.map(([name]) => name)).toContain("end");
    // At a limit it can't answer: it is ended all the same.
    expect(act([end], { answers: { holdsMail: true } }).calls.map(([name]) => name)).toContain("end");
  });

  it("kills one that outlived its stop, a headless one by its own stop, with no new mark", () => {
    const kill = { ...end, type: "kill" };
    const [byHand, headless] = [act([kill]), act([kill], { headless: ["prd-x"] })];
    expect(byHand.calls).toEqual([["end", { name: "prd-x", pid: 7, headless: false, signal: "SIGKILL" }]]);
    expect(byHand.lines[0]).toContain("ignored TERM");
    expect(headless.calls[0][1]).toMatchObject({ headless: true, signal: "SIGKILL" });
    expect(headless.lines[0]).toContain("outlived its stop");
  });

  it("leaves one in a landing running, and counts that as no act", () => {
    const r = act([{ type: "wait", session: "prd-x", why: "it runs a landing" }]);
    expect([r.acted, r.calls, r.stale]).toEqual([false, [], 0]);
    expect(r.lines).toHaveLength(1);
  });

  it("reports the ones it never ends, and names them reported only once that is filed", () => {
    const report = { type: "report", sessions: ["backlog", "deep"], text: "still live" };
    const r = act([report]);
    expect(r.calls).toEqual([["report", { topic: "dispatch", text: "still live", session: DRAIN_SESSION }]]);
    expect([r.reported, r.stale]).toEqual([["backlog", "deep"], 0]);
    const failed = act([report], { answers: { report: "the hub is down" } });
    expect([failed.acted, failed.reported]).toEqual([true, []]);
    expect(failed.lines.join()).toContain("the hub is down");
  });

  it("only says it in a dry run", () => {
    /** @type {string[]} */ const lines = [];
    const all = [end, { type: "wait", session: "prd-y", why: "a landing" }];
    sayEnds(/** @type {any} */ (all), "account swap", (l) => lines.push(l));
    expect(lines[0]).toContain("would end prd-x");
    expect(lines[1]).toContain("prd-y left running");
  });
});
