// usage/lane-hours.ts: working runs and hours per lane, class and UTC day, on fixture rows.
// Every topic and session name is made up.
import { describe, expect, it } from "vitest";
import * as lanes from "./lane-hours.ts";

const at = (/** @type {string} */ hm, day = "2026-03-10") => `${day}T${hm}:00.000Z`;
/** @param {string} topic @param {string[]} times @param {object} [extra] */
const rows = (topic, times, extra = {}) =>
  times.map((t) => ({ topic, line: "orchestration", at: t, ...extra }));
const hotfix = (/** @type {string} */ name, /** @type {string[]} */ times, subagent = false) =>
  rows("hotfix", times, { kind: "hotfix", line: name, subagent });

/** The kind a caller hands in, here by the name's start. */
const isHotfix = (/** @type {string} */ line) => line.startsWith("hotfix-");
/** @param {any[]} list @param {object} [opts] */
const laneHours = (list, opts) => lanes.laneHours(list, { isHotfix, ...opts });
/** @param {any[]} list @param {object} [opts] */
const workingIntervals = (list, opts) => lanes.workingIntervals(list, { isHotfix, ...opts });

describe("workingIntervals", () => {
  it("joins messages up to the gap apart and splits past it", () => {
    const under = workingIntervals(rows("garden", [at("10:00"), at("10:04")]));
    const exact = workingIntervals(rows("garden", [at("10:00"), at("10:05")]));
    const over = workingIntervals(rows("garden", [at("10:00"), at("10:05"), at("10:11")]));
    expect(under.map((r) => r.end - r.start)).toEqual([4 * 60e3]);
    expect(exact.map((r) => r.end - r.start)).toEqual([5 * 60e3]);
    expect(over.map((r) => r.end - r.start)).toEqual([5 * 60e3, 0]);
    // Just past five minutes splits.
    const past = workingIntervals([
      { topic: "garden", at: "2026-03-10T10:00:00.000Z" },
      { topic: "garden", at: "2026-03-10T10:05:00.001Z" },
    ]);
    expect(past).toHaveLength(2);
  });

  it("honours another gap", () => {
    expect(workingIntervals(rows("garden", [at("10:00"), at("10:08")]), { gapMinutes: 10 })).toHaveLength(1);
  });

  it("makes one run of two sessions of one lane interleaved, planning included", () => {
    const r = workingIntervals([
      ...rows("garden", [at("10:00"), at("10:06")]),
      ...rows("garden", [at("10:03"), at("10:09")], { line: "slice 2" }),
      ...rows("garden", [at("10:12")], { line: "planning" }),
    ]);
    expect(r).toEqual([
      { lane: "garden", topic: "garden", start: Date.parse(at("10:00")), end: Date.parse(at("10:12")) },
    ]);
  });
});

describe("laneHours", () => {
  it("counts a lone message as zero hours", () => {
    const h = laneHours(rows("garden", [at("10:00")]));
    expect(h.total).toBe(0);
    expect(h.byLane).toEqual({ garden: 0 });
  });

  it("takes the caller's word for which line is a hotfix's", () => {
    const list = [
      ...hotfix("mend-a", [at("10:00"), at("10:03")]),
      ...hotfix("hotfix-b", [at("10:00"), at("10:01")]),
    ];
    const h = lanes.laneHours(list, { isHotfix: (line) => line === "mend-a" });
    expect(Object.keys(h.byLane)).toEqual(["mend-a"]);
    expect(h.byClass.hotfix).toBeCloseTo(3 / 60);
  });

  it("counts two hotfix sessions interleaved as two lanes, each with its subagents' rows", () => {
    const h = laneHours([
      ...hotfix("hotfix-a", [at("10:00"), at("10:04"), at("10:08")]),
      ...hotfix("hotfix-b", [at("10:02"), at("10:06")]),
      ...hotfix("hotfix-a", [at("10:12")], true),
    ]);
    expect(Object.keys(h.byLane).sort()).toEqual(["hotfix-a", "hotfix-b"]);
    expect(h.byLane["hotfix-a"]).toBeCloseTo(12 / 60);
    expect(h.byLane["hotfix-b"]).toBeCloseTo(4 / 60);
    expect(h.byClass.hotfix).toBeCloseTo(16 / 60);
  });

  it("splits a run crossing midnight UTC between the days", () => {
    const h = laneHours(
      rows("garden", [at("23:56"), at("23:59"), at("00:02", "2026-03-11"), at("00:06", "2026-03-11")]),
    );
    expect(h.byDay.map((d) => [d.day, Math.round(d.feature * 60)])).toEqual([
      ["2026-03-10", 4],
      ["2026-03-11", 6],
    ]);
    expect(h.total).toBeCloseTo(10 / 60);
  });

  it("adds no lane for standing, side or recovery rows, and skips undated rows", () => {
    const h = laneHours([
      ...rows("backlog", [at("10:00"), at("10:04")], { kind: "backlog" }),
      ...rows("side", [at("10:00"), at("10:04")], { kind: "side", line: "side-x" }),
      ...rows("recovery", [at("10:00"), at("10:04")], { kind: "recovery", line: "recovery-x" }),
      { topic: "garden", line: "orchestration", at: null },
      { topic: "garden", line: "orchestration" },
    ]);
    expect(h).toEqual({
      total: 0,
      byLane: {},
      byClass: { feature: 0, design: 0, fix: 0, hotfix: 0 },
      byDay: [],
    });
  });

  it("takes each topic's class from the kinds passed in", () => {
    const all = [
      ...rows("garden", [at("10:00"), at("10:03")]),
      ...rows("sketch", [at("10:00"), at("10:02")]),
      ...rows("fixes-urgent", [at("10:00"), at("10:01")]),
    ];
    const h = laneHours(all, { kinds: { garden: "design", sketch: "fix", "fixes-urgent": "fix" } });
    expect(Object.fromEntries(Object.entries(h.byClass).map(([k, v]) => [k, Math.round(v * 60)]))).toEqual({
      feature: 0,
      design: 3,
      fix: 3,
      hotfix: 0,
    });
    // With no kinds: a topic is a feature.
    expect(Math.round(laneHours(all).byClass.feature * 60)).toBe(5);
  });
});

describe("laneHours with a range", () => {
  // One lane's run across midnight: two minutes each side of it.
  const run = rows("garden", [
    at("23:58"),
    at("23:59"),
    at("00:00", "2026-03-11"),
    at("00:02", "2026-03-11"),
  ]);
  const minutes = (/** @type {object} */ range) => {
    const h = laneHours(run, range);
    return [Math.round((h.byLane.garden ?? 0) * 60), Math.round(h.byClass.feature * 60)];
  };

  it("counts only the run's part inside the range, and nothing of a run outside it", () => {
    expect(minutes({ since: "2026-03-11" })).toEqual([2, 2]);
    expect(minutes({ until: "2026-03-10" })).toEqual([2, 2]);
    expect(minutes({ since: "2026-03-12" })).toEqual([0, 0]);
    expect(laneHours(run, { until: "2026-03-09" }).byLane).toEqual({});
    expect(minutes({})).toEqual([4, 4]);
  });
});
