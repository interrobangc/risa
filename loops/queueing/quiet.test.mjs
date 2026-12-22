// A quiet run's wait for its machine, on a clock its sleeps move. Its hold on the others and its
// command are loops/lease-load.test.mjs's.
import { describe, expect, it } from "vitest";
import { quietBounds, quietWait } from "./quiet.ts";

/**
 * A quiet run on 16 cores whose 1-minute load after S seconds is LOAD(S) hundredths, beside HELD:
 * how long it waited, what it starts at and what it said.
 * @param {(s: number) => number | null} load @param {string[]} held @param {Record<string, string>} env
 */
async function run(load, held = [], env = {}) {
  let s = 0;
  /** @type {string[]} */
  const said = [];
  const got = await quietWait({
    kind: "mill",
    bounds: quietBounds(env, 16),
    cores: 16,
    since: 0,
    pollMs: 5000,
    readLoad: () => load(s),
    holders: () => held,
    now: () => s * 1000,
    sleep: async (ms) => (s += ms / 1000),
    say: (line) => said.push(line),
  });
  return { ...got, waited: s, said: said.join("\n") };
}

describe("a quiet run's wait", () => {
  it("ends early when the load shows no way to the bound, naming the load and the holders (RISA-4614)", async () => {
    // Swings between 24 and 31, never nearing 4.
    const r = await run((s) => (Math.floor(s / 60) % 2 ? 2400 : 3100), ["wt: one", "wt: two"]);
    expect(r.waited).toBeLessThan(600);
    expect(r.quiet).toBe(false);
    expect(r.said).toContain(`running at ${r.load}. Leases held: wt: one; wt: two.`);
    expect(r.said).toContain("NOT a quiet timing");
  });

  it("goes on while the load falls to the bound, or its hold stands beside a held lease", async () => {
    // From 30 by 1.50 a minute: at the bound, 4, after 1040 s.
    expect(await run((s) => 3000 - (s * 5) / 2, ["wt: one"])).toMatchObject({
      waited: 1040,
      load: "4.00",
      quiet: true,
    });
    // Level at 7, within twice the bound, until the held check ends at 900 s.
    expect(await run((s) => (s < 900 ? 700 : 300), ["wt: one"])).toMatchObject({
      waited: 900,
      load: "3.00",
      quiet: true,
    });
    // With nobody left whose end would bring it down, it doesn't.
    expect((await run(() => 700)).waited).toBeLessThan(600);
  });

  it("runs at its ceiling anyway, and at once when the load can't be read", async () => {
    const past = await run(() => 700, ["wt: one"], { RISA_LEASE_QUIET_MAX: "60" });
    expect(past).toMatchObject({ waited: 60, load: "7.00", quiet: false });
    expect(past.said).toMatch(/past its ceiling .* at a 1-minute load of 7\.00/);
    expect(await run(() => null)).toMatchObject({ waited: 0, load: "unread", quiet: false });
  });

  it("takes its bounds from the cores, and the settings over them", () => {
    expect(quietBounds({}, 16)).toMatchObject({ load: 400, near: 800, maxMs: 1_200_000, lookMs: 180_000 });
    expect(quietBounds({}, 2)).toMatchObject({ load: 100, near: 200 });
    expect(quietBounds({ RISA_LEASE_QUIET_LOAD: "6", RISA_LEASE_QUIET_NEAR: "5" }, 16)).toMatchObject({
      load: 600,
      near: 1200,
    });
  });
});
