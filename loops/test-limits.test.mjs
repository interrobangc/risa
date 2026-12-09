import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadScale } from "./check-budget.mjs";
import {
  BASE,
  checkSlots,
  peakLoad,
  scaledWait,
  STEEP,
  testLimits,
  testLoad,
  testScale,
  testWorkers,
} from "./test-limits.mjs";
import { tempDir } from "./test-temp.mjs";

const CONFIG = new URL("../vitest.config.mjs", import.meta.url).href;
const root = tempDir("risa-test-limits-");
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("testLimits", () => {
  // RISA-2300: a cold PGlite boot and migrate in a beforeAll took up to 21 s on a slow CI shard.
  it("keeps the 20 s test and 60 s hook limits at a low or unread load", () => {
    expect(BASE).toEqual({ testTimeout: 20_000, hookTimeout: 60_000 });
    for (const load of [null, undefined, 0, 3, 15]) {
      expect(testLimits({ load })).toEqual({ testTimeout: 20_000, hookTimeout: 60_000, scale: 1 });
    }
    expect(testLimits()).toMatchObject({ testTimeout: 20_000, hookTimeout: 60_000 });
  });

  // RISA-1096: the run adds its own load after the config reads it, so the limits rise twice as steeply.
  it("rises with the load twice as steeply as the check budget, at most five times", () => {
    expect(STEEP).toEqual({ slope: 2, max: 5 });
    expect(testLimits({ load: 30 })).toEqual({ testTimeout: 60_000, hookTimeout: 180_000, scale: 3 });
    expect(testLimits({ load: 22.5 })).toMatchObject({ testTimeout: 40_000, hookTimeout: 120_000 });
    expect(testLimits({ load: 38 })).toMatchObject({ testTimeout: 81_333, hookTimeout: 244_000 });
    expect(testLimits({ load: 35 }).testTimeout).toBeGreaterThan(testLimits({ load: 20 }).testTimeout);
    expect(testLimits({ load: 200 })).toEqual({ testTimeout: 100_000, hookTimeout: 300_000, scale: 5 });
    for (const load of [20, 22.5, 30, 38]) expect(testScale(load)).toBeCloseTo(1 + 2 * (loadScale(load) - 1));
    for (const load of [20, 38, 90]) expect(testScale(load)).toBeGreaterThan(loadScale(load));
  });

  it("leaves the check budget's own scale as it is", () => {
    expect(loadScale(30)).toBe(2);
    expect(loadScale(200)).toBe(3);
  });
});

// RISA-1096: a full check at a load of 33-40 timed out files that pass alone; its own workers were most of that load.
// RISA-1275: two full checks starting on a quiet 16-core machine each took 15 workers (load 35-64).
describe("testWorkers", () => {
  it("shares the cores less one among the check slots at a low load, 7 or 8 for 16 cores and 2 slots", () => {
    for (const load of [null, undefined, 0, 4, 15]) {
      expect([7, 8]).toContain(testWorkers({ load, cores: 16, slots: 2 }));
    }
    expect(testWorkers({ load: 4, cores: 16, slots: 3 })).toBe(5);
    expect(testWorkers({ load: 4, cores: 2, slots: 2 })).toBe(2);
    expect(testWorkers({ load: 4, cores: 16, slots: 20 })).toBe(2);
  });

  it("shrinks that further at a high load, never below 2", () => {
    const low = testWorkers({ load: 4, cores: 16, slots: 2 });
    for (const load of [20, 30, 38, 200]) {
      const n = testWorkers({ load, cores: 16, slots: 2 });
      expect(n).toBeLessThan(low);
      expect(n).toBeGreaterThanOrEqual(2);
    }
    expect(testWorkers({ load: 38, cores: 16, slots: 2 })).toBe(3);
    expect(testWorkers({ load: 200, cores: 16, slots: 2 })).toBe(2);
    expect(testWorkers({ load: 200, cores: 4, slots: 2 })).toBe(2);
  });

  it("leaves Vitest's own count at 1 slot and a load of 15 or under or unread", () => {
    for (const load of [null, undefined, 0, 4, 10, 15])
      expect(testWorkers({ load, cores: 16, slots: 1 })).toBeNull();
  });

  it("at 1 slot divides the cores less one by the check budget's scale above it, at least 2", () => {
    expect(testWorkers({ load: 30, cores: 16, slots: 1 })).toBe(8);
    expect(testWorkers({ load: 38, cores: 16, slots: 1 })).toBe(6);
    expect(testWorkers({ load: 200, cores: 16, slots: 1 })).toBe(5);
    expect(testWorkers({ load: 38, cores: 2, slots: 1 })).toBe(2);
    expect(testWorkers({ load: 20, cores: 16, slots: 1 })).toBeLessThan(15);
  });

  it("reads the slots as lease.sh does: RISA_CHECK_SLOTS when set, else 2", () => {
    expect(checkSlots({})).toBe(2);
    expect(checkSlots({ RISA_CHECK_SLOTS: "" })).toBe(2);
    expect(checkSlots({ RISA_CHECK_SLOTS: "1" })).toBe(1);
    expect(checkSlots({ RISA_CHECK_SLOTS: "5" })).toBe(5);
    for (const bad of ["0", "-1", "two", "1.5"]) expect(checkSlots({ RISA_CHECK_SLOTS: bad })).toBe(2);
  });
});

describe("testLoad", () => {
  it("reads RISA_TEST_LOAD first, so the limits follow a given load, not the machine's", () => {
    expect(testLoad({ RISA_TEST_LOAD: "30" })).toBe(30);
    expect(testLoad({ RISA_TEST_LOAD: "1.0 33.5 20" })).toBe(33.5);
    expect(testLoad({ RISA_TEST_LOAD: "50 14 8" })).toBe(50);
    expect(testLoad({ RISA_TEST_LOAD: "busy" })).toBeNull();
    expect(testLimits({ load: testLoad({ RISA_TEST_LOAD: "30" }) }).testTimeout).toBe(60_000);
  });

  it("else reads RISA_LOAD_FILE, the load gate's stand-in for the OS", () => {
    const file = join(root, "loadavg");
    writeFileSync(file, "{ 40.00 25.00 12.00 }");
    expect(testLoad({ RISA_LOAD_FILE: file })).toBe(40);
    expect(testLoad({ RISA_LOAD_FILE: join(root, "none") })).toBeNull();
  });

  // RISA-1088: the 5-minute load lags a second check starting beside this one.
  it("takes the higher of the 1-minute and 5-minute loads, or the one number", () => {
    expect(peakLoad("50.00 14.00 8.00")).toBe(50);
    expect(peakLoad("{ 4.00 12.00 30.00 }")).toBe(12);
    expect(peakLoad("22")).toBe(22);
    for (const bad of ["", "busy", "1 -2 3"]) expect(peakLoad(bad)).toBeNull();
    expect(testLimits({ load: peakLoad("50 14 8") })).toEqual({
      testTimeout: 100_000,
      hookTimeout: 300_000,
      scale: 5,
    });
    expect(testLimits({ load: peakLoad("3 4 5") })).toEqual({
      testTimeout: 20_000,
      hookTimeout: 60_000,
      scale: 1,
    });
  });
});

describe("scaledWait", () => {
  it("keeps a wait as it is at a low or unread load", () => {
    for (const load of [null, 0, 4, 15]) expect(scaledWait(10_000, { load })).toBe(10_000);
  });

  it("rises with the load by the limits' scale, at most five times", () => {
    expect(scaledWait(10_000, { load: 30 })).toBe(30_000);
    expect(scaledWait(5_000, { load: 22.5 })).toBe(10_000);
    expect(scaledWait(15_000, { load: 200 })).toBe(75_000);
    for (const load of [20, 35])
      expect(scaledWait(1_000, { load })).toBe(Math.round(1_000 * testLimits({ load }).scale));
  });

  it("reads the load through RISA_TEST_LOAD when none is given", () => {
    const was = process.env.RISA_TEST_LOAD;
    try {
      process.env.RISA_TEST_LOAD = "30";
      expect(scaledWait(10_000)).toBe(30_000);
      process.env.RISA_TEST_LOAD = "3";
      expect(scaledWait(10_000)).toBe(10_000);
    } finally {
      if (was === undefined) delete process.env.RISA_TEST_LOAD;
      else process.env.RISA_TEST_LOAD = was;
    }
  });

  // RISA-994: their waits failed under load on fixed clocks.
  it.each([
    "test-support/land-unsynced-fixture.mjs",
    "sessions/rotate.test.mjs",
    "rotate-standing.test.mjs",
    "rotate-into.test.mjs",
    "rotate-fixture.mjs",
    "rm-done.test.mjs",
    "rm-session.test.mjs",
    "ask.test.mjs",
    "sessions.test.mjs",
    "bye.test.mjs",
  ])("scales %s's waits", (file) => {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    expect(src).toMatch(/import \{ BASE, scaledWait \} from "\.\.?\/test-limits\.mjs";/);
    // A multiple of the base is still the scaled limit: land-unsynced's landings
    // take twice it, for the load a run builds after the file is collected (RISA-1219).
    expect(src).toMatch(/vi\.setConfig\(\{\s*testTimeout: scaledWait\((\d \* )?BASE\.testTimeout\)/);
    expect(src).not.toMatch(/timeout: \d[\d_]*\b|\}, \d[\d_]*\);/);
  });

  // RISA-1587: land-unsynced's tests split by theme take their limits from the
  // fixture above (useUnsyncedRepo), and set no fixed clock of their own.
  it.each([
    "land-unsynced.test.mjs",
    "land-unsynced-sync.test.mjs",
    "land-unsynced-sync-instead.test.mjs",
    "land-unsynced-brake.test.mjs",
    "land-unsynced-worktree.test.mjs",
  ])("%s takes the fixture's scaled limits", (file) => {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    expect(src).toMatch(/^useUnsyncedRepo\(\);$/m);
    expect(src).not.toMatch(/setConfig|testTimeout|hookTimeout/);
    expect(src).not.toMatch(/timeout: \d[\d_]*\b|\}, \d[\d_]*\);/);
  });

  // test-purge-2: rotate-self's tests, split in two, take their limits from the fixture
  // above (useRotateSelf); a longer wait of their own is still a scaled one.
  it.each(["rotate-self.test.mjs", "rotate-self-sessions.test.mjs"])(
    "%s takes rotate-fixture's scaled limits",
    (file) => {
      const src = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(src).toMatch(/^useRotateSelf\(\);$/m);
      expect(src).not.toMatch(/setConfig/);
      expect(src).not.toMatch(/(?<!scaledWait\()BASE\./);
      expect(src).not.toMatch(/timeout: \d[\d_]*\b|\}, \d[\d_]*\);/);
    },
  );
});

describe("vitest.config.mjs", () => {
  // In its own node, as vitest loads it: the config computes its limits once, on load.
  const config = (load, more = {}) => {
    const r = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const { default: c } = await import(${JSON.stringify(CONFIG)});
         console.log(JSON.stringify({ workers: c.test.maxWorkers ?? null,
           projects: c.test.projects.map((p) => [p.test.name, p.test.testTimeout, p.test.hookTimeout]) }));`,
      ],
      // CI's test job sets RISA_TEST_WORKERS; unset here unless a case sets it.
      { encoding: "utf8", env: { ...process.env, RISA_TEST_LOAD: load, RISA_TEST_WORKERS: "", ...more } },
    );
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout);
  };
  const limits = (load, more) => config(load, more).projects;
  const workers = (load, more) => config(load, more).workers;

  it("gives every project today's limits at a low load and raised ones at a high load", () => {
    expect(limits("4")).toEqual([
      ["core:unit", 20_000, 60_000],
      ["tooling:unit", 20_000, 60_000],
      ["tooling:browser", 20_000, 60_000],
    ]);
    expect(limits("30")).toEqual([
      ["core:unit", 60_000, 180_000],
      ["tooling:unit", 60_000, 180_000],
      ["tooling:browser", 60_000, 180_000],
    ]);
  });

  // RISA-1096: at a load of 38, fewer workers as well as the raised limits; at 15 or under, today's of both.
  it("runs fewer workers at a load of 38 than at 10, and Vitest's own count at 1 slot and 15 or under", () => {
    const cores = availableParallelism();
    const one = { RISA_CHECK_SLOTS: "1" };
    expect(workers("10", one)).toBeNull();
    expect(workers("15", one)).toBeNull();
    expect(workers("38", one)).toBe(testWorkers({ load: 38, cores, slots: 1 }));
    if (cores > 3) expect(workers("38", one)).toBeLessThan(cores - 1);
    expect(limits("38")[0]).toEqual(["core:unit", 81_333, 244_000]);
    expect(limits("10")[0]).toEqual(["core:unit", 20_000, 60_000]);
  });

  // RISA-1275: the check slots (else 2) share the cores even at a low load.
  it("shares the cores among the check slots, RISA_CHECK_SLOTS else 2", () => {
    const cores = availableParallelism();
    expect(workers("4", { RISA_CHECK_SLOTS: "" })).toBe(testWorkers({ load: 4, cores, slots: 2 }));
    expect(workers("4", { RISA_CHECK_SLOTS: "3" })).toBe(testWorkers({ load: 4, cores, slots: 3 }));
    expect(workers("38", { RISA_CHECK_SLOTS: "2" })).toBe(testWorkers({ load: 38, cores, slots: 2 }));
  });

  // CI's test job: the runner's cores less one, over the load and the slots.
  it("runs RISA_TEST_WORKERS workers when it is set", () => {
    expect(workers("38", { RISA_TEST_WORKERS: "3", RISA_CHECK_SLOTS: "2" })).toBe(3);
  });

  it("raises them at a 1-minute load of 50 on the machine even while the 5-minute is low", () => {
    const file = join(root, "loadavg-config");
    writeFileSync(file, "50.00 14.00 8.00");
    for (const [, t, h] of limits("", { RISA_LOAD_FILE: file })) expect([t, h]).toEqual([100_000, 300_000]);
    writeFileSync(file, "3.00 4.00 5.00");
    for (const [, t, h] of limits("", { RISA_LOAD_FILE: file })) expect([t, h]).toEqual([20_000, 60_000]);
  });
});
