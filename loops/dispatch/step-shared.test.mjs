// A change of whether the project shares the main backlog chat (step-shared.ts), told through a fake door: the
// digest first, then its coordinator and the main chat, once each, and again only where a send failed.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { digestStep } from "./step-digest.ts";
import { sharedChange, tellShared } from "./step-shared.ts";

const NOW = Date.parse("2027-01-15T12:00:00Z");
const ON = /** @type {const} */ ({ on: true, main: "oven" });
const OFF = /** @type {const} */ ({ on: false });
/** All a change does: published as still to tell, told, then published as told. */
const TOLD = ["digest", "bakery/coordinator", "oven/backlog", "digest"];

/** The bakery's dispatcher over ticks: what each wrote and sent, by a hub that keeps one row an id. */
const dispatcher = () => {
  /** @type {any} */ const state = {};
  /** @type {string[]} */ const did = [];
  /** @type {Map<string, any>} */ const rows = new Map();
  const tick = (
    /** @type {any} */ shared,
    {
      now = NOW,
      digest = true,
      fails = "",
      term = "",
      published = /** @type {any} */ (OFF),
      unread = false,
    } = {},
  ) => {
    const door = {
      update: (/** @type {(s: any) => void} */ fn) => fn(state),
      digest: () => (did.push("digest"), digest),
      published: () => {
        if (unread) throw new Error("no digests");
        return published;
      },
      send: (/** @type {any} */ m) => {
        if (m.project === fails) throw new Error("refused");
        did.push(`${m.project}/${m.to}`);
        // One row an id only where the id names no machine: the next lead sends it again (RISA-5844).
        rows.set(m.anyMachine ? m.storeId : `${m.storeId} ${rows.size}`, m);
      },
    };
    return tellShared({ last: state.shared, shared, project: "bakery", now, term }, door, () => {});
  };
  return { state, did, rows, tick };
};

describe("a change of the shared backlog chat", () => {
  it("writes the digest and tells the coordinator and the main chat once, on and off", () => {
    const d = dispatcher();
    expect([d.tick(ON), d.tick(ON, { now: NOW + 60_000 })]).toEqual([true, false]);
    expect(d.did.splice(0)).toEqual(TOLD);
    expect([d.tick(OFF, { now: NOW + 120_000 }), d.tick(OFF, { now: NOW + 180_000 })]).toEqual([true, false]);
    expect(d.did).toEqual(TOLD);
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

  it("takes back a change told to one of them alone, and leaves nothing pending", () => {
    for (const [was, next] of [
      [OFF, ON],
      [ON, OFF],
    ]) {
      const d = dispatcher();
      d.tick(was);
      d.did.length = 0;
      expect(() => d.tick(next, { now: NOW + 60_000, fails: "oven" })).toThrow("refused");
      expect(d.tick(was, { now: NOW + 120_000 })).toBe(true);
      expect(d.did).toEqual([...["digest", "bakery/coordinator"], ...TOLD]);
      expect(d.state.shared.on).toBe(was.on);
      expect(d.tick(was, { now: NOW + 180_000 })).toBe(false);
    }
  });

  describe("on a machine that has just taken the lead", () => {
    const told = { on: true, main: "oven" };

    it("tells what changed since the last lead's digest, once, whatever its own state holds", () => {
      const d = dispatcher();
      expect(d.tick(OFF, { term: "t1", published: told })).toBe(true);
      expect(d.did.splice(0)).toEqual(TOLD);
      expect(d.tick(OFF, { term: "t1", published: told })).toBe(false);
      // Another machine led meanwhile and told it on.
      expect(d.tick(OFF, { term: "t2", now: NOW + 60_000, published: told })).toBe(true);
    });

    it("tells nothing the last lead has told", () => {
      const d = dispatcher();
      expect(d.tick(ON, { term: "t1", published: told })).toBe(false);
      expect(d.did).toEqual([]);
      expect(d.tick(OFF, { term: "t1" })).toBe(true);
    });

    it("goes on with a change the last lead published and didn't tell whole, back too", () => {
      const half = { on: false, main: "oven", telling: { on: true, at: NOW - 60_000 } };
      const d = dispatcher();
      expect(d.tick(ON, { term: "t1", published: half })).toBe(true);
      expect(d.did).toEqual(TOLD);
      expect([...d.rows.keys()][0]).toContain(String(NOW - 60_000));
      const back = dispatcher();
      expect(back.tick(OFF, { term: "t1", published: half })).toBe(true);
      expect(back.did).toEqual(TOLD);
    });

    it("takes over what was published where its own setting can't be read, and tells it once it can", () => {
      const d = dispatcher();
      expect(d.tick(null, { term: "t1", published: told })).toBe(false);
      expect([d.did, d.state.shared]).toEqual([[], { ...told, term: "t1" }]);
      expect(d.tick(OFF, { term: "t1" })).toBe(true);
    });

    it("keeps nothing of its own where what was published can't be read", () => {
      const d = dispatcher();
      expect(() => d.tick(ON, { term: "t1", unread: true })).toThrow("no digests");
      expect([d.did, d.state]).toEqual([[], {}]);
      // So the tick's own digest isn't written over it.
      const p = { state: join(testTempDir("step-shared-"), "state.json") };
      const fleet = { targetOf: () => expect.fail("the digest was to be written") };
      const facts = /** @type {any} */ ({ p, env: {}, mode: { dryRun: false } });
      expect(digestStep.step(facts, /** @type {any} */ ({ fleet, term: "t1" }), () => {})).toBeUndefined();
    });
  });

  it("sends nothing before the digest is written", () => {
    const d = dispatcher();
    expect(d.tick(ON, { digest: false })).toBe(false);
    expect(d.did).toEqual(["digest"]);
    expect(d.tick(ON)).toBe(true);
  });
});
