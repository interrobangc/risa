// The brake on starts over the load (load-brake.ts, RISA-6015): which readings of the machine let one go.
import { describe, expect, it } from "vitest";
import { loadBrake } from "./load-brake.ts";

const T = Date.parse("2027-01-10T12:00:00Z");
const CORES = 10;
/** @type {(load: number) => any} */
const gate = (load) => ({ busy: load > 20, load, threshold: 20, cores: CORES, ceiling: 6 * CORES });
/** The counters S seconds after T's, the CPU IDLE percent idle since. */
const after = (/** @type {number} */ s, /** @type {number} */ idle) => ({
  idle: 5_000_000 + s * 1000 * CORES * (idle / 100),
  total: 9_000_000 + s * 1000 * CORES,
  cores: CORES,
});
const was = { at: T, ...after(0, 0) };
/** The brake S seconds after the last mark. */
const brake = (
  /** @type {any} */ {
    load = 40,
    s = 90,
    idle = 35,
    short = false,
    lastStart = T - 60_000,
    from = was,
    cpu = after(s, idle),
  } = {},
) =>
  loadBrake(gate(load), from, T + s * 1000, {
    cpu: () => cpu,
    memory: () => short,
    lastStart: () => lastStart,
  });

describe("over the load's limit", () => {
  it("lets a start go with the CPU idle over a minute and memory free, and says the numbers", () => {
    const b = brake();
    expect(b.held).toBe(false);
    for (const part of ["40", "20", "35%", "90 s", "memory is free"]) expect(b.words).toContain(part);
    expect(b.mark).toEqual({ at: T + 90_000, ...after(90, 35) });
    expect(brake({ s: 60, idle: 20 }).held).toBe(false);
  });

  it.each([
    ["the CPU is busy", { idle: 19.9 }],
    ["memory is short", { short: true }],
    ["memory can't be read", { short: null }],
    ["the load is over six times the cores, whatever is idle", { load: 60.5, idle: 90 }],
    ["the reading is a short lull", { s: 59 }],
    ["the reading is from long ago", { s: 601 }],
    ["the clock went back", { s: -5, cpu: after(5, 35) }],
    ["the counters began again", { cpu: { idle: 1000, total: 4000, cores: CORES } }],
    ["the machine slept between", { cpu: after(30, 35) }],
    ["a session started after the reading began", { lastStart: T + 5000 }],
    // A record's start is cut to its second.
    ["a session started within the reading's first second", { lastStart: T }],
    ["the sessions can't be read", { lastStart: null }],
    // One core more is counted than this process may use, and it idles (RISA-6141).
    [
      "a core out of reach is counted",
      { from: { ...was, cores: 11 }, cpu: { ...after(90, 35), total: was.total + 990_000, cores: 11 } },
    ],
  ])("holds it when %s", (_, over) => {
    expect(brake(over).held).toBe(true);
  });

  it("holds it on the first reading, and keeps that for the next", () => {
    const machine = { cpu: () => after(0, 0), memory: () => false, lastStart: () => 0 };
    expect(loadBrake(gate(40), undefined, T, machine)).toMatchObject({ held: true, mark: was });
  });

  it("lets one start go a reading: the next waits for one begun after it", () => {
    const first = brake();
    expect(first.held).toBe(false);
    const started = first.mark.at + 20_000;
    const tick = (/** @type {number} */ s, /** @type {any} */ from) => brake({ s, from, lastStart: started });
    const second = tick(180, first.mark);
    expect(second.held).toBe(true);
    expect(second.mark.at).toBe(T + 180_000);
    expect(tick(270, second.mark).held).toBe(false);
  });

  it("keeps a reading too young to use, unless a session has started since", () => {
    expect(brake({ s: 30 }).mark).toBe(was);
    expect(brake({ s: 30, lastStart: T + 10_000 }).mark.at).toBe(T + 30_000);
  });
});

it("under the limit holds nothing, asks no more of the machine and keeps a mark for later", () => {
  const never = () => {
    throw new Error("asked");
  };
  const machine = { cpu: () => after(90, 1), memory: never, lastStart: never };
  expect(loadBrake(gate(12), was, T + 90_000, machine)).toEqual({
    held: false,
    words: null,
    mark: { at: T + 90_000, ...after(90, 1) },
  });
  expect(loadBrake(gate(12), was, T + 30_000, machine).mark).toBe(was);
});

it("holds at six times the cores whatever limit is set, and on an unread load, but never with the gate off", () => {
  const held = (/** @type {object} */ over) =>
    loadBrake({ ...gate(40), busy: false, threshold: 100, off: false, ...over }, was, T + 90_000, {
      cpu: () => after(90, 80),
      memory: () => false,
      lastStart: () => 0,
    }).held;
  expect(held({ load: 59 })).toBe(false);
  expect(held({ load: 61 })).toBe(true);
  expect(held({ load: null })).toBe(true);
  expect(held({ load: 61, off: true })).toBe(false);
});
