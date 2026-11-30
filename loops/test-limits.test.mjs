import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadScale } from "./check-budget.mjs";
import {
  BASE,
  peakLoad,
  scaledWait,
  STEEP,
  testLimits,
  testLoad,
  testScale,
  testWorkers,
} from "./test-limits.mjs";

const CONFIG = new URL("../vitest.config.mjs", import.meta.url).href;
const root = mkdtempSync(join(tmpdir(), "risa-test-limits-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("testLimits", () => {
  it("keeps today's 20 s test and 10 s hook limits at a low or unread load", () => {
    expect(BASE).toEqual({ testTimeout: 20_000, hookTimeout: 10_000 });
    for (const load of [null, undefined, 0, 3, 15]) {
      expect(testLimits({ load })).toEqual({ testTimeout: 20_000, hookTimeout: 10_000, scale: 1 });
    }
    expect(testLimits()).toMatchObject({ testTimeout: 20_000, hookTimeout: 10_000 });
  });

  // RISA-1096: the run adds its own load after the config reads it, so the limits rise twice as steeply.
  it("rises with the load twice as steeply as the check budget, at most five times", () => {
    expect(STEEP).toEqual({ slope: 2, max: 5 });
    expect(testLimits({ load: 30 })).toEqual({ testTimeout: 60_000, hookTimeout: 30_000, scale: 3 });
    expect(testLimits({ load: 22.5 })).toMatchObject({ testTimeout: 40_000, hookTimeout: 20_000 });
    expect(testLimits({ load: 38 })).toMatchObject({ testTimeout: 81_333, hookTimeout: 40_667 });
    expect(testLimits({ load: 35 }).testTimeout).toBeGreaterThan(testLimits({ load: 20 }).testTimeout);
    expect(testLimits({ load: 200 })).toEqual({ testTimeout: 100_000, hookTimeout: 50_000, scale: 5 });
    for (const load of [20, 22.5, 30, 38]) expect(testScale(load)).toBeCloseTo(1 + 2 * (loadScale(load) - 1));
    for (const load of [20, 38, 90]) expect(testScale(load)).toBeGreaterThan(loadScale(load));
  });

  it("leaves the check budget's own scale as it is", () => {
    expect(loadScale(30)).toBe(2);
    expect(loadScale(200)).toBe(3);
  });
});

// RISA-1096: a full check at a load of 33-40 timed out files that pass alone; its own workers were most of that load.
describe("testWorkers", () => {
  it("leaves Vitest's own count at a load of 15 or under or unread", () => {
    for (const load of [null, undefined, 0, 4, 10, 15]) expect(testWorkers({ load, cores: 16 })).toBeNull();
  });

  it("divides the cores less one by the check budget's scale above it, at least 2", () => {
    expect(testWorkers({ load: 30, cores: 16 })).toBe(8);
    expect(testWorkers({ load: 38, cores: 16 })).toBe(6);
    expect(testWorkers({ load: 200, cores: 16 })).toBe(5);
    expect(testWorkers({ load: 38, cores: 2 })).toBe(2);
    expect(testWorkers({ load: 20, cores: 16 })).toBeLessThan(15);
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
      hookTimeout: 50_000,
      scale: 5,
    });
    expect(testLimits({ load: peakLoad("3 4 5") })).toEqual({
      testTimeout: 20_000,
      hookTimeout: 10_000,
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
    "land-unsynced.test.mjs",
    "rotate.test.mjs",
    "rotate-standing.test.mjs",
    "rotate-into.test.mjs",
    "rotate-self.test.mjs",
    "rm-done.test.mjs",
    "ask.test.mjs",
    "sessions.test.mjs",
    "bye.test.mjs",
  ])("scales %s's waits", (file) => {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    expect(src).toContain('import { BASE, scaledWait } from "./test-limits.mjs";');
    // A multiple of the base is still the scaled limit: land-unsynced's landings
    // take twice it, for the load a run builds after the file is collected (RISA-1219).
    expect(src).toMatch(/vi\.setConfig\(\{\s*testTimeout: scaledWait\((\d \* )?BASE\.testTimeout\)/);
    expect(src).not.toMatch(/timeout: \d[\d_]*\b|\}, \d[\d_]*\);/);
  });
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
      { encoding: "utf8", env: { ...process.env, RISA_TEST_LOAD: load, ...more } },
    );
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout);
  };
  const limits = (load, more) => config(load, more).projects;
  const workers = (load) => config(load).workers;

  it("gives every project today's limits at a low load and raised ones at a high load", () => {
    expect(limits("4")).toEqual([
      ["core:unit", 20_000, 10_000],
      ["tooling:unit", 20_000, 10_000],
      ["tooling:browser", 20_000, 10_000],
    ]);
    expect(limits("30")).toEqual([
      ["core:unit", 60_000, 30_000],
      ["tooling:unit", 60_000, 30_000],
      ["tooling:browser", 60_000, 30_000],
    ]);
  });

  // RISA-1096: at a load of 38, fewer workers as well as the raised limits; at 15 or under, today's of both.
  it("runs fewer workers at a load of 38 than at 10, and Vitest's own count at 15 or under", () => {
    const cores = availableParallelism();
    expect(workers("10")).toBeNull();
    expect(workers("15")).toBeNull();
    expect(workers("38")).toBe(testWorkers({ load: 38, cores }));
    if (cores > 3) expect(workers("38")).toBeLessThan(cores - 1);
    expect(limits("38")[0]).toEqual(["core:unit", 81_333, 40_667]);
    expect(limits("10")[0]).toEqual(["core:unit", 20_000, 10_000]);
  });

  it("raises them at a 1-minute load of 50 on the machine even while the 5-minute is low", () => {
    const file = join(root, "loadavg-config");
    writeFileSync(file, "50.00 14.00 8.00");
    for (const [, t, h] of limits("", { RISA_LOAD_FILE: file })) expect([t, h]).toEqual([100_000, 50_000]);
    writeFileSync(file, "3.00 4.00 5.00");
    for (const [, t, h] of limits("", { RISA_LOAD_FILE: file })) expect([t, h]).toEqual([20_000, 10_000]);
  });
});
