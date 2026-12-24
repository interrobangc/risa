// The drain's step (step-drain.ts): its decisions from values, each act on a fake door. The rules it asks are
// scheduling's drain-core tests, the whole tick's drain dispatch-drain.test.mjs.
import { describe, expect, it } from "vitest";
import { LIMITED_ERROR, SWAP_ERROR } from "../scheduling/door.ts";
import {
  allowanceLine,
  autoSwapWords,
  changedLine,
  endSwapped,
  keepDrain,
  limitMark,
  reportUnknown,
  swapOver,
} from "./step-drain.ts";
import { fakeDoor } from "./step-door-fixture.ts";

const NOW = Date.parse("2026-03-04T12:00:00Z");
const GRACE = 15 * 60_000;
const harbor = { name: "harbor", dir: "/acct/harbor" };
const lantern = { name: "lantern", dir: "/acct/lantern" };
/** The automatic swap's facts; DECISION over a swap to lantern. @param {any} [decision] @returns {any} */
const autoOf = (decision = {}) => ({
  decision: decision && {
    swap: lantern,
    why: "5h 99.6%",
    window: "5h",
    percent: 99.6,
    resetsAt: null,
    ...decision,
  },
  backup: new Set(),
  moving: new Set(["prd-x"]),
  auto: { accounts: [harbor, lantern], current: harbor, state: null, file: "/acct/state.json" },
});
/** @param {any} [over] @returns {any} */
const drainOf = (over = {}) => ({
  state: "limited",
  resetsAt: NOW + 1,
  why: "5h 100%",
  unknown: false,
  ...over,
});
/** @param {any} [over] @returns {any} */
const swapNow = (over = {}) => ({
  step: {
    old: { "prd-x": "/acct/harbor" },
    kept: [],
    held: [],
    holding: true,
    why: "",
    actions: [],
    ...over.step,
  },
  swap: { account: "lantern", from: "harbor", at: "2026-03-04T11:00:00Z" },
  reported: over.reported ?? [],
  table: over.table ?? true,
  stored: over.stored ?? true,
});
const saying = () => {
  /** @type {string[]} */ const lines = [];
  return { lines, say: (/** @type {string} */ l) => void lines.push(l) };
};

describe("the automatic swap", () => {
  it("moves the machine, and reports the cause and when it may come back", () => {
    const { door, calls } = fakeDoor();
    const { lines, say } = saying();
    const how = { dryRun: false, now: NOW, graceMs: GRACE };
    expect(swapOver(autoOf({ resetsAt: NOW }), how, door, say)).toBe(true);
    expect(calls.map(([name]) => name)).toEqual(["swapAccount", "report"]);
    expect(calls[0].slice(1)).toEqual([
      "/acct/state.json",
      expect.objectContaining({ account: "lantern", auto: true }),
    ]);
    const text = /** @type {any} */ (calls[1][1]).text;
    expect(text).toContain("harbor's 5h window reached 99.6%");
    expect(text).toContain("2026-03-04T12:00:00.000Z");
    expect(lines).toHaveLength(1);
  });

  it("writes nothing in a dry run, nor with nothing to swap", () => {
    const { door, calls } = fakeDoor();
    const { lines, say } = saying();
    const how = { dryRun: true, now: NOW, graceMs: GRACE };
    expect(swapOver(autoOf(), how, door, say)).toBe(false);
    for (const none of [null, autoOf(null)])
      expect(swapOver(none, { ...how, dryRun: false }, door, say)).toBe(false);
    expect(calls).toEqual([]);
    expect(lines).toEqual([expect.stringContaining("would swap to lantern from harbor")]);
  });

  it("names a rate limit as the cause where no window did it", () => {
    expect(autoSwapWords(autoOf({ window: null }), GRACE)?.report).toContain(
      "harbor stopped on a rate limit",
    );
  });
});

describe("an unknown reading", () => {
  const at = { before: false, dryRun: false };
  const unknown = { unknown: true, why: "no reading" };

  it("is reported once, and again after a report that failed or a known reading between", () => {
    const { say } = saying();
    expect(reportUnknown(unknown, at, fakeDoor().door, say)).toEqual({ reported: true, acted: true });
    const told = fakeDoor();
    expect(reportUnknown(unknown, { ...at, before: true }, told.door, say)).toEqual({
      reported: true,
      acted: false,
    });
    expect(told.calls).toEqual([]);
    const down = fakeDoor({ report: "the hub is down" });
    expect(reportUnknown(unknown, at, down.door, say)).toEqual({ reported: false, acted: false });
    const known = { ...unknown, unknown: false };
    expect(reportUnknown(known, { ...at, before: true }, told.door, say).reported).toBe(false);
  });

  it("is only said in a dry run", () => {
    const { door, calls } = fakeDoor();
    const { lines, say } = saying();
    expect(reportUnknown(unknown, { ...at, dryRun: true }, door, say).acted).toBe(false);
    expect([calls, lines.length]).toEqual([[], 1]);
  });
});

describe("the mark of a session ended at a limit", () => {
  const limits = { drain: drainOf(), acct: { account: "/acct/harbor" }, auto: autoOf(), swap: null };
  const how = { own: "/acct/harbor", swapped: false, now: NOW };

  it("waits for its own account's reset, else the dispatcher's", () => {
    expect(limitMark("prd-x", limits, { ...how, resetsAt: NOW + 5 })).toEqual({
      error: LIMITED_ERROR,
      resetsAt: NOW + 5,
      account: "/acct/harbor",
    });
    expect(limitMark("prd-x", limits, how).resetsAt).toBe(NOW + 1);
    expect(limitMark("prd-x", limits, { ...how, resetsAt: null }).resetsAt).toBeNull();
  });

  it("is a swap's, resumed at once, on a swap's old account or on the one just swapped from", () => {
    const moved = { error: SWAP_ERROR, resetsAt: NOW, account: "/acct/harbor", to: "lantern" };
    expect(limitMark("prd-x", { ...limits, auto: null, swap: swapNow() }, how)).toEqual(moved);
    expect(limitMark("prd-x", limits, { ...how, swapped: true })).toEqual(moved);
    // One pinned to its folder, or on another account, is moved by no swap.
    for (const [name, own] of [
      ["prd-pinned", "/acct/harbor"],
      ["prd-x", "/acct/reef"],
    ])
      expect(limitMark(name, limits, { ...how, own, swapped: true }).error).toBe(LIMITED_ERROR);
  });
});

describe("the sessions on a swap's old account", () => {
  const actions = [
    { type: "wait", session: "prd-y", why: "a landing" },
    { type: "end", session: "prd-x", pid: 7 },
    { type: "report", sessions: ["backlog"], text: "still on harbor" },
  ];
  /** @param {any} swap @param {{ dryRun?: boolean, answers?: any }} [more] */
  const act = (swap, { dryRun = false, answers } = {}) => {
    const fake = fakeDoor(answers);
    const { lines, say } = saying();
    const acted = endSwapped(swap, { dryRun, now: NOW, headless: new Set() }, fake.door, say);
    return { acted, lines, names: fake.calls.map(([name]) => name), state: fake.state };
  };

  it("are ended or reported, and those reported kept with the swap", () => {
    const r = act(swapNow({ step: { actions }, reported: ["inbox"] }));
    expect(r.names).toEqual(["markStalled", "markSwapEnded", "end", "report"]);
    expect(r.state.swap).toEqual({ at: "2026-03-04T11:00:00Z", reported: ["inbox", "backlog"] });
    expect(r.acted).toBe(true);
  });

  it("are left alone while the process table can't be read, but still reported", () => {
    const r = act(swapNow({ step: { actions }, table: false }));
    expect(r.names).toEqual(["report"]);
    expect(r.lines[0]).toContain("the process table can't be read");
  });

  it("note a new swap once, and write nothing in a dry run", () => {
    expect(act(swapNow({ stored: false })).state.swap?.reported).toEqual([]);
    expect(act(swapNow()).state.swap).toBeUndefined();
    const dry = act(swapNow({ step: { actions }, stored: false }), { dryRun: true });
    expect([dry.acted, dry.names, dry.state, dry.lines.length]).toEqual([false, [], {}, 3]);
  });
});

describe("the drain kept in the state", () => {
  const draining = { state: "draining", unknownReported: false, reported: [], allow: null };

  it("is written when it changed or something was done, else not", () => {
    const written = (/** @type {any} */ prev, /** @type {any} */ next, acted = false) => {
      const { door, state } = fakeDoor();
      keepDrain(prev, next, acted, door);
      return state.drain ?? null;
    };
    expect(written({}, draining)).toEqual(draining);
    expect(written(draining, draining)).toBeNull();
    expect(written(draining, draining, true)).toEqual(draining);
    expect(written(draining, { ...draining, allow: "pies" })).toMatchObject({ allow: "pies" });
  });

  it("is said when it changes, a first normal one and a change of allowance outside a drain not", () => {
    const why = "under the line";
    const normal = drainOf({ state: "normal", why });
    expect(changedLine({}, normal)).toBeNull();
    expect(changedLine({ state: "limited" }, normal)).toContain(why);
    expect(changedLine({ state: "limited" }, drainOf())).toBeNull();
    expect(changedLine({ state: "draining" }, drainOf({ state: "draining", allow: "pies" }))).not.toBeNull();
    expect(changedLine({ state: "limited", allow: "pies" }, drainOf())).toBeNull();
  });

  it("says in a dry run what the stored allowance does in each state", () => {
    const states = /** @type {const} */ (["draining", "limited", "normal"]);
    const said = states.map((s) => allowanceLine("pies", s));
    expect(new Set(said).size).toBe(3);
    for (const line of said) expect(line).toContain("pies");
  });
});
