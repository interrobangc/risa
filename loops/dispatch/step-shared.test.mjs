// A change of whether the project shares the main backlog chat (step-shared.ts), told through a fake door: the
// digest first, then its coordinator and the main chat, once each, and again only where a send failed.
import { describe, expect, it } from "vitest";
import { sharedChange, tellShared } from "./step-shared.ts";

const NOW = Date.parse("2027-01-15T12:00:00Z");
const ON = /** @type {const} */ ({ on: true, main: "oven" });
const OFF = /** @type {const} */ ({ on: false });

/** The bakery's dispatcher over ticks: what each wrote and sent, by a hub that keeps one row an id. */
const dispatcher = () => {
  /** @type {any} */ const state = {};
  /** @type {string[]} */ const did = [];
  /** @type {Map<string, any>} */ const rows = new Map();
  const tick = (/** @type {any} */ shared, { now = NOW, digest = true, fails = "" } = {}) => {
    const door = {
      update: (/** @type {(s: any) => void} */ fn) => fn(state),
      digest: () => (did.push("digest"), digest),
      send: (/** @type {any} */ m) => {
        if (m.project === fails) throw new Error("refused");
        did.push(`${m.project}/${m.to}`);
        rows.set(m.storeId, m);
      },
    };
    return tellShared({ last: state.shared, shared, project: "bakery", now }, door, () => {});
  };
  return { state, did, rows, tick };
};

describe("a change of the shared backlog chat", () => {
  it("writes the digest and tells the coordinator and the main chat once, on and off", () => {
    const d = dispatcher();
    expect([d.tick(ON), d.tick(ON, { now: NOW + 60_000 })]).toEqual([true, false]);
    expect(d.did.splice(0)).toEqual(["digest", "bakery/coordinator", "oven/backlog"]);
    expect([d.tick(OFF, { now: NOW + 120_000 }), d.tick(OFF, { now: NOW + 180_000 })]).toEqual([true, false]);
    expect(d.did).toEqual(["digest", "bakery/coordinator", "oven/backlog"]);
    expect(d.rows.size).toBe(4);
  });

  it("tells again when it is turned on once more", () => {
    const d = dispatcher();
    [ON, OFF, ON].forEach((shared, i) => d.tick(shared, { now: NOW + i * 60_000 }));
    expect(d.rows.size).toBe(6);
  });

  it("tells nobody on a first tick with the key off", () => {
    const d = dispatcher();
    expect(d.tick(OFF)).toBe(false);
    expect([d.did, d.state]).toEqual([[], {}]);
  });

  it("tries a failed send again next tick, with no second copy of what got through", () => {
    const d = dispatcher();
    expect(() => d.tick(ON, { fails: "oven" })).toThrow("refused");
    expect(sharedChange(d.state.shared, ON, NOW)).not.toBeNull();
    expect(d.tick(ON, { now: NOW + 60_000 })).toBe(true);
    expect([...d.rows.values()].map((m) => m.project)).toEqual(["bakery", "oven"]);
    expect(d.tick(ON, { now: NOW + 120_000 })).toBe(false);
  });

  it("sends nothing before the digest is written", () => {
    const d = dispatcher();
    expect(d.tick(ON, { digest: false })).toBe(false);
    expect(d.did).toEqual(["digest"]);
    expect(d.tick(ON)).toBe(true);
  });
});
