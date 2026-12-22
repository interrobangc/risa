// Queueing's core (core.ts) alone, on plain values: no resource, file or clock of its own.
import { describe, expect, it } from "vitest";
import { aheadOf, dropDead, inOrder, mustYield, waitTurn } from "./core.ts";

describe("the order", () => {
  it("compares keys left to right, keeps ties in their order, and leaves its input alone", () => {
    const loaves = [
      { name: "rye", key: [1, 5] },
      { name: "oat", key: [0, 9] },
      { name: "bun", key: [1, 5] },
      { name: "late", key: [1, Infinity] },
      { name: "spelt", key: [1, 2] },
    ];
    const got = inOrder(loaves, (l) => l.key);
    expect(got.map((l) => l.name)).toEqual(["oat", "spelt", "rye", "bun", "late"]);
    expect(loaves[0].name).toBe("rye");
    // Two endless keys tie: the next number decides.
    const ends = [[Infinity, 2], [Infinity, 1]]; // prettier-ignore
    expect(inOrder(ends, (k) => k)).toEqual([[Infinity, 1], [Infinity, 2]]); // prettier-ignore
  });

  it("names those ahead, and tells the first from one that isn't there", () => {
    const line = ["rye", "oat", "bun"];
    expect(aheadOf(line, (l) => l === "bun")).toEqual(["rye", "oat"]);
    expect(aheadOf(line, (l) => l === "rye")).toEqual([]);
    expect(aheadOf(line, (l) => l === "spelt")).toBeNull();
  });

  it("parts the dead from the living, each in order", () => {
    expect(dropDead([1, 2, 3, 4], (n) => n % 2 === 0)).toEqual({ live: [2, 4], dead: [1, 3] });
  });

  it("gives a claimed turn back while someone is ahead, until it is committed", () => {
    expect(mustYield(1)).toBe(true);
    expect(mustYield(0)).toBe(false);
    expect(mustYield(1, { committed: true })).toBe(false);
  });
});

describe("the wait", () => {
  /** A wait of ATTEMPTS (what each try answers, the last again and again) under a clock only its sleeps move. */
  const waiting = async (attempts, more = {}) => {
    let t = 0;
    let tries = 0;
    const ended = await waitTurn({
      attempt: () => attempts[Math.min(tries++, attempts.length - 1)],
      pollMs: 10,
      sleep: async (ms) => void (t += ms),
      now: () => t,
      ...more,
    });
    return { ended, tries, t };
  };

  it("ends with the turn, at once or on a later try", async () => {
    expect(await waiting(["mine"])).toEqual({ ended: { end: "turn", turn: "mine" }, tries: 1, t: 0 });
    expect(await waiting([null, null, "mine"])).toEqual({
      ended: { end: "turn", turn: "mine" },
      tries: 3,
      t: 20,
    });
  });

  it("at its limit refuses, or goes ahead, with a last try at the limit itself", async () => {
    expect(await waiting([null], { limitMs: 25 })).toEqual({ ended: { end: "refused" }, tries: 4, t: 25 });
    const ahead = await waiting([null], { limitMs: 25, atLimit: "proceed" });
    expect(ahead.ended).toEqual({ end: "proceed" });
    expect((await waiting([null, null, null, "mine"], { limitMs: 25 })).ended.end).toBe("turn");
    expect((await waiting([null], { limitMs: 0 })).tries).toBe(1);
  });
});
