import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, TestRunner, vi } from "vitest";
import { DEFAULTS, loadScale } from "../check-budget.ts";
import {
  BASE,
  checkSlots,
  CONNECT_BASE,
  caseConnect,
  connectSecs,
  fileLimits,
  FOLLOWS,
  followLoad,
  peakLoad,
  poolCores,
  REF_LOAD,
  scaledWait,
  SPEED_KEPT_MS,
  START_LIMITS,
  STEEP,
  stretchConnect,
  testLimits,
  testLoad,
  testCores,
  testScale,
  testWorkers,
} from "./test-limits.mjs";
import { CONNECT_SECONDS, connectSeconds } from "../store/hub-db.ts";
import { runGroup, tempDir } from "./test-temp.mjs";

// The machine's own CPU speed and cores never reach these cases: each sets its own.
vi.mock("node:child_process", async (original) => {
  const real = /** @type {typeof import("node:child_process")} */ (await original());
  return { ...real, spawnSync: vi.fn(real.spawnSync) };
});
beforeEach(() => {
  vi.stubEnv("RISA_TEST_SPEED", "100");
  vi.stubEnv("RISA_TEST_CORES", "16");
});
afterEach(() => vi.unstubAllEnvs());

const CONFIG = new URL("../../vitest.config.mjs", import.meta.url).href;
const root = tempDir("risa-test-limits-");
afterAll(() => rmSync(root, { recursive: true, force: true }));

/**
 * A nested node, ended with every child it has at the running case's own limit, which its
 * runner set from the real load: a hung one can't block the worker or outlive the test (RISA-4631).
 * @param {string[]} args @param {import("node:child_process").SpawnSyncOptions} opts
 */
const nestedNode = (args, opts) => {
  const limit = Math.ceil((TestRunner.getCurrentTest()?.timeout ?? BASE.testTimeout) / 1000);
  return runGroup(process.execPath, args, { ...opts, encoding: "utf8", limit });
};

// The limits at a scale, from the base: the expected values follow BASE and STEEP.
const at = (/** @type {number} */ scale) => ({
  testTimeout: Math.round(BASE.testTimeout * scale),
  hookTimeout: Math.round(BASE.hookTimeout * scale),
  scale,
});
const DOUBLED = 1 + STEEP.slope; // a load twice the check budget's threshold (30)

describe("testLimits", () => {
  // RISA-2300: a cold PGlite boot and migrate in a beforeAll took up to 21 s on a slow CI shard.
  it("keeps the base test and hook limits at a low or unread load", () => {
    for (const load of [null, undefined, 0, 3, 15]) expect(testLimits({ load })).toEqual(at(1));
    expect(testLimits()).toMatchObject(BASE);
  });

  // RISA-1096: the run adds its own load after the config reads it, so the limits rise twice as steeply.
  it("rises with the load more steeply than the check budget, up to its cap", () => {
    expect(testLimits({ load: 30 })).toEqual(at(DOUBLED));
    expect(testLimits({ load: 22.5 })).toEqual(at(1 + STEEP.slope / 2));
    const { scale: _, ...at38 } = at(1 + STEEP.slope * (loadScale(38) - 1));
    expect(testLimits({ load: 38 })).toMatchObject(at38);
    expect(testLimits({ load: 35 }).testTimeout).toBeGreaterThan(testLimits({ load: 20 }).testTimeout);
    expect(testLimits({ load: 200 })).toEqual(at(STEEP.max));
    for (const load of [20, 22.5, 30, 38])
      expect(testScale(load)).toBeCloseTo(1 + STEEP.slope * (loadScale(load) - 1));
    for (const load of [20, 38, 90]) expect(testScale(load)).toBeGreaterThan(loadScale(load));
  });

  it("starts above the check budget's own reference load", () => {
    expect(REF_LOAD).toBe(DEFAULTS.refLoad);
    for (const load of [16, 22.5, 38])
      expect(testScale(load)).toBeCloseTo(1 + STEEP.slope * (loadScale(load, undefined, Infinity) - 1));
  });

  it("leaves the check budget's own scale as it is", () => {
    expect(loadScale(30)).toBe(2);
    expect(loadScale(200)).toBe(3);
  });
});

// RISA-1096: a full check at a load of 33-40 timed out files that pass alone; its own workers were most of that load.
// RISA-1275: two full checks starting on a quiet 16-core machine each took 15 workers (load 35-64).
describe("poolCores", () => {
  it("is the physical cores when they are fewer than the threads, else the threads (RISA-5031)", () => {
    const threads = availableParallelism();
    expect(poolCores({ RISA_TEST_CORES: "1" })).toBe(1);
    expect(poolCores({ RISA_TEST_CORES: String(threads * 2) })).toBe(threads);
  });
});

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

  it("is the cores less one at 1 slot and a load of 15 or under or unread, never Vitest's own count (RISA-5031)", () => {
    for (const load of [null, undefined, 0, 4, 10, 15])
      expect(testWorkers({ load, cores: 16, slots: 1 })).toBe(15);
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

// RISA-4294: x1.00 at a check's start, a load of 69 on 16 cores four minutes later, ~20 s timeouts.
describe("a load that rises during the run", () => {
  const idle = testLimits({ load: 4 });
  const { scale: _, ...start } = idle;

  it("lengthens the limits a later file's cases get, up to the cap", () => {
    expect(fileLimits(start, { load: 30 })).toEqual({
      testTimeout: at(DOUBLED).testTimeout,
      hookTimeout: at(DOUBLED).hookTimeout,
    });
    expect(fileLimits(start, { load: 69 })).toEqual({
      testTimeout: at(STEEP.max).testTimeout,
      hookTimeout: at(STEEP.max).hookTimeout,
    });
    expect(fileLimits(start, { load: 4, speed: 50 }).testTimeout).toBe(at(DOUBLED).testTimeout);
  });

  it("keeps today's limits at an idle load, and never goes under the run's own", () => {
    for (const load of [null, 0, 4, 15]) expect(fileLimits(start, { load })).toEqual(BASE);
    const busyStart = { testTimeout: at(DOUBLED).testTimeout, hookTimeout: at(DOUBLED).hookTimeout };
    expect(fileLimits(busyStart, { load: 4 })).toEqual(busyStart);
  });

  it("reads the load again at each file when none is given", () => {
    vi.stubEnv("RISA_TEST_LOAD", "30");
    expect(fileLimits(start).testTimeout).toBe(at(DOUBLED).testTimeout);
    vi.stubEnv("RISA_TEST_LOAD", "4");
    expect(fileLimits(start)).toEqual(BASE);
  });

  it("sets each file's limits from the config's provided ones in the setup step, and none without them", () => {
    const set = vi.fn();
    followLoad(start, set, { load: 30 });
    expect(set).toHaveBeenLastCalledWith({
      testTimeout: at(DOUBLED).testTimeout,
      hookTimeout: at(DOUBLED).hookTimeout,
    });
    followLoad(start, set, { load: 4 });
    expect(set).toHaveBeenLastCalledWith(BASE);
    followLoad(undefined, set, { load: 30 });
    expect(set).toHaveBeenCalledTimes(2);
  });

  // This file's own cases ran through the setup step (test-setup.mjs) and the runner
  // (test-runner.ts): at least the run's limits, and not the limit they are collected with.
  it("reaches this file's own cases", ({ task }) => {
    expect(task.timeout).toBeGreaterThanOrEqual(BASE.testTimeout);
    expect(task.timeout).toBeLessThan(FOLLOWS);
  });
});

// RISA-4623: files started at a load of 5-7 kept 20 s, and their cases timed out as the load rose.
describe("a load that changes while a file runs", () => {
  it("gives each case the limit at its own start, and still ends a hung one", () => {
    const dir = join(root, "cases");
    const load = join(dir, "loadavg");
    const report = join(dir, "report.json");
    mkdirSync(dir);
    writeFileSync(load, "4 4 4");
    symlinkSync(fileURLToPath(new URL("../../node_modules", import.meta.url)), join(dir, "node_modules"));
    // The real runner, its followed limits a tenth as long: the file's 2 s, 6 s at a load of 30.
    writeFileSync(
      join(dir, "runner.mjs"),
      `import LoadRunner from ${JSON.stringify(fileURLToPath(new URL("./test-runner.ts", import.meta.url)))};
       export default class extends LoadRunner { limitNow() { return super.limitNow() / 10; } }`,
    );
    writeFileSync(
      join(dir, "vitest.config.mjs"),
      `export default { test: { runner: "./runner.mjs", testTimeout: ${BASE.testTimeout}, include: ["*.test.mjs"] } };`,
    );
    writeFileSync(
      join(dir, "a.test.mjs"),
      `import { writeFileSync } from "node:fs";
       import { beforeAll, beforeEach, describe, expect, it } from "vitest";
       const load = (n) => writeFileSync(${JSON.stringify(load)}, n + " 4 4");
       beforeEach(({ task }) => load(task.name.startsWith("risen") ? 30 : task.name.startsWith("fallen") ? 1 : 4));
       let hooked = "";
       beforeEach(() => { hooked = process.env.RISA_HUB_CONNECT_SECS; });
       it("risen", async ({ task }) => {
         expect(task.timeout).toBe(${at(DOUBLED).testTimeout / 10});
         expect(process.env.RISA_HUB_CONNECT_SECS).toBe("${CONNECT_SECONDS * DOUBLED}");
         await new Promise((r) => setTimeout(r, ${BASE.testTimeout / 10 + 300}));
       });
       it("fallen", ({ task }) => expect(task.timeout).toBe(${BASE.testTimeout / 10}));
       describe("a hook's own connect", () => {
         beforeAll(() => { load(58); });
         it("highest", () => expect(hooked).toBe("${CONNECT_SECONDS * STEEP.max}"));
       });
       it("risen, its own longer limit", ({ task }) => expect(task.timeout).toBe(90_000), 90_000);
       it("hung", () => new Promise(() => {}));
       it("after the hung one", () => {});`,
    );
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("VITEST")));
    delete env.RISA_TEST_LOAD;
    const vitest = join(dir, "node_modules/vitest/vitest.mjs");
    const r = nestedNode([vitest, "run", "--root", dir, "--reporter=json", `--outputFile=${report}`], {
      cwd: dir,
      env: { ...env, RISA_LOAD_FILE: load, RISA_HUB_CONNECT_SECS: String(CONNECT_SECONDS) },
    });
    expect(r.status, `${r.error ?? ""}${r.stdout}${r.stderr}`).toBe(1);
    const cases = JSON.parse(readFileSync(report, "utf8")).testResults[0].assertionResults;
    expect(
      cases.map((/** @type {any} */ c) => [c.title, c.status, (c.failureMessages[0] ?? "").split("\n")[0]]),
    ).toEqual([
      ["risen", "passed", ""],
      ["fallen", "passed", ""],
      ["highest", "passed", ""],
      ["risen, its own longer limit", "passed", ""],
      ["hung", "failed", `Error: Test timed out in ${BASE.testTimeout / 10}ms.`],
      ["after the hung one", "passed", ""],
    ]);
  });
});

describe("testLoad", () => {
  it("reads RISA_TEST_LOAD first, so the limits follow a given load, not the machine's", () => {
    expect(testLoad({ RISA_TEST_LOAD: "30" })).toBe(30);
    expect(testLoad({ RISA_TEST_LOAD: "1.0 33.5 20" })).toBe(33.5);
    expect(testLoad({ RISA_TEST_LOAD: "50 14 8" })).toBe(50);
    expect(testLoad({ RISA_TEST_LOAD: "busy" })).toBeNull();
    expect(testLimits({ load: testLoad({ RISA_TEST_LOAD: "30" }) })).toEqual(at(DOUBLED));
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
    expect(testLimits({ load: peakLoad("50 14 8") })).toEqual(at(STEEP.max));
    expect(testLimits({ load: peakLoad("3 4 5") })).toEqual(at(1));
  });
});

describe("scaledWait", () => {
  it("keeps a wait as it is at a low or unread load", () => {
    for (const load of [null, 0, 4, 15]) expect(scaledWait(10_000, { load })).toBe(10_000);
  });

  it("rises with the load by the limits' scale, up to its cap", () => {
    expect(scaledWait(10_000, { load: 30 })).toBe(10_000 * DOUBLED);
    expect(scaledWait(5_000, { load: 22.5 })).toBe(5_000 * (1 + STEEP.slope / 2));
    expect(scaledWait(15_000, { load: 200 })).toBe(15_000 * STEEP.max);
    for (const load of [20, 35])
      expect(scaledWait(1_000, { load })).toBe(Math.round(1_000 * testLimits({ load }).scale));
  });

  it("reads the load through RISA_TEST_LOAD when none is given", () => {
    const was = process.env.RISA_TEST_LOAD;
    try {
      process.env.RISA_TEST_LOAD = "30";
      expect(scaledWait(10_000)).toBe(10_000 * DOUBLED);
      process.env.RISA_TEST_LOAD = "3";
      expect(scaledWait(10_000)).toBe(10_000);
    } finally {
      if (was === undefined) delete process.env.RISA_TEST_LOAD;
      else process.env.RISA_TEST_LOAD = was;
    }
  });
});

// RISA-3885: a Mac held to 70% of its speed took 120-296 s over cases of 10-50 s, at loads of 6-19.
describe("a hub connect's wait under load (RISA-4997)", () => {
  it("is the hub's own at a low or unread load", () => {
    expect(CONNECT_BASE).toBe(CONNECT_SECONDS);
    for (const load of [null, 0, 4, 15]) expect(connectSecs({ load })).toBe(CONNECT_SECONDS);
  });

  it("rises with the load by the limits' scale, up to its cap", () => {
    expect(connectSecs({ load: 30 })).toBe(CONNECT_SECONDS * DOUBLED);
    expect(connectSecs({ load: 58 })).toBe(CONNECT_SECONDS * STEEP.max);
    expect(connectSecs({ load: 4, speed: 50 })).toBe(CONNECT_SECONDS * DOUBLED);
    // A case starting under a higher load waits longer, and never less than the file (RISA-5250).
    const facts = { speed: null, cores: null };
    expect(caseConnect(CONNECT_SECONDS, { RISA_TEST_LOAD: "30" }, facts)).toBe(CONNECT_SECONDS * DOUBLED);
    expect(caseConnect(25, { RISA_TEST_LOAD: "3" }, facts)).toBe(25);
  });

  it("is set in the environment a connect and a started command read", () => {
    /** @type {NodeJS.ProcessEnv} */
    const env = { RISA_TEST_LOAD: "30" };
    stretchConnect(env, { speed: null, cores: null });
    expect(connectSeconds(env)).toBe(CONNECT_SECONDS * DOUBLED);
    stretchConnect(env, { load: 3, speed: null, cores: null });
    expect(connectSeconds(env)).toBe(CONNECT_SECONDS);
  });

  it("reaches this file's own environment through the setup step", () => {
    expect(connectSeconds(process.env)).toBeGreaterThanOrEqual(CONNECT_SECONDS);
    expect(process.env.RISA_HUB_CONNECT_SECS).toBe(String(connectSeconds(process.env)));
  });
});

describe("a throttled CPU", () => {
  const platform = process.platform;
  const SLOW = 1 + STEEP.slope * (100 / 70 - 1);
  const therm = (/** @type {number} */ limit) =>
    `2026-12-14 06:10:00 -0500 CPU Power notify\n\tCPU_Scheduler_Limit \t= 100\n\tCPU_Available_CPUs \t= 16\n\tCPU_Speed_Limit \t= ${limit}\n`;

  /** A fresh copy of the module on a machine whose pmset answers STDOUT with STATUS, at a low load. */
  const machine = async (/** @type {string} */ stdout, { status = 0, os = "darwin" } = {}) => {
    vi.stubEnv("RISA_TEST_SPEED", undefined);
    vi.stubEnv("RISA_TEST_LOAD", "4");
    Object.defineProperty(process, "platform", { value: os });
    vi.resetModules();
    const fresh = await import("./test-limits.mjs");
    const run = vi.mocked((await import("node:child_process")).spawnSync);
    run.mockReset().mockReturnValue(/** @type {any} */ ({ status, stdout, stderr: "" }));
    const limits = () => fresh.testLimits({ load: fresh.testLoad(), speed: fresh.testSpeed() });
    return { limits, wait: () => fresh.scaledWait(10_000), run };
  };
  afterEach(async () => {
    Object.defineProperty(process, "platform", { value: platform });
    const real = /** @type {typeof import("node:child_process")} */ (
      await vi.importActual("node:child_process")
    );
    vi.mocked(spawnSync).mockReset().mockImplementation(real.spawnSync);
    vi.restoreAllMocks();
  });

  it("lengthens the test, hook and wait limits at a low load", async () => {
    const { limits, wait } = await machine(therm(70));
    expect(limits()).toEqual(at(SLOW));
    expect(wait()).toBe(Math.round(10_000 * SLOW));
  });

  it.each([
    ["full speed", therm(100), {}],
    ["no speed line", "Note: No thermal warning level has been recorded\n", {}],
    ["a limit of 0", therm(0), {}],
    ["a failed command", therm(70), { status: 1 }],
    ["another OS", therm(70), { os: "linux" }],
  ])("leaves them as they are at %s", async (_, stdout, more) => {
    const { limits, wait } = await machine(stdout, more);
    expect(limits()).toEqual(at(1));
    expect(wait()).toBe(10_000);
  });

  it("multiplies the load's scale, within the same cap", () => {
    expect(testScale(22.5, 70)).toBeCloseTo((1 + STEEP.slope / 2) * SLOW);
    expect(testScale(4, 10)).toBe(STEEP.max);
    expect(testScale(30, 50)).toBe(STEEP.max);
  });

  it("starts the command once for repeated waits, and again once the reading is old", async () => {
    const { wait, run } = await machine(therm(70));
    const clock = vi.spyOn(performance, "now").mockReturnValue(1_000);
    for (let i = 0; i < 5; i++) wait();
    expect(run).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(1_000 + SPEED_KEPT_MS);
    run.mockReturnValue(/** @type {any} */ ({ status: 0, stdout: therm(100), stderr: "" }));
    expect(wait()).toBe(10_000);
    expect(run).toHaveBeenCalledTimes(2);
  });
});

// RISA-4416: an 8-core Intel Mac (16 threads) ran rm.sh cases 21-25 s at a load of 7-10 and up to
// 100 s at 11-16, under limits the load against 15 left at 20 s.
describe("a Mac with fewer cores than the reference load", () => {
  const platform = process.platform;
  afterEach(async () => {
    Object.defineProperty(process, "platform", { value: platform });
    const real = /** @type {typeof import("node:child_process")} */ (
      await vi.importActual("node:child_process")
    );
    vi.mocked(spawnSync).mockReset().mockImplementation(real.spawnSync);
  });

  it("scales the load against its cores, so a load of 10 on 8 lengthens the limits", () => {
    expect(testScale(10, null, 8)).toBeCloseTo(1 + STEEP.slope * (10 / 8 - 1));
    expect(testScale(8, null, 8)).toBe(1);
    expect(testScale(10, null, 16)).toBe(1);
    expect(testScale(30, null, 32)).toBe(testScale(30));
    expect(testLimits({ load: 16, cores: 8 })).toEqual(at(DOUBLED));
    expect(scaledWait(10_000, { load: 12, cores: 8 })).toBe(Math.round(10_000 * (1 + STEEP.slope * 0.5)));
    expect(fileLimits(BASE, { load: 16, cores: 8 }).testTimeout).toBe(at(DOUBLED).testTimeout);
  });

  it("reads RISA_TEST_CORES first, else macOS's physical cores once, else none", async () => {
    expect(testCores({ RISA_TEST_CORES: "8" })).toBe(8);
    expect(testCores({ RISA_TEST_CORES: "none" })).toBeNull();
    const at = async (/** @type {string} */ os, /** @type {string} */ stdout) => {
      vi.stubEnv("RISA_TEST_CORES", undefined);
      vi.stubEnv("RISA_TEST_LOAD", "12");
      Object.defineProperty(process, "platform", { value: os });
      vi.resetModules();
      const fresh = await import("./test-limits.mjs");
      const run = vi.mocked((await import("node:child_process")).spawnSync);
      run.mockReset().mockReturnValue(/** @type {any} */ ({ status: 0, stdout, stderr: "" }));
      return { fresh, run };
    };
    const mac = await at("darwin", "8\n");
    expect(mac.fresh.testCores()).toBe(8);
    expect(mac.fresh.scaledWait(10_000)).toBe(20_000);
    expect(mac.fresh.fileLimits(BASE).testTimeout).toBe(40_000);
    expect(mac.run.mock.calls.filter((c) => String(c[0]).endsWith("sysctl"))).toHaveLength(1);
    const linux = await at("linux", "8\n");
    expect(linux.fresh.testCores()).toBeNull();
    expect(linux.fresh.scaledWait(10_000)).toBe(10_000);
    expect((await at("darwin", "")).fresh.testCores()).toBeNull();
  });
});

describe("vitest.config.mjs", () => {
  /** @typedef {{ workers: number | null, projects: [string, number, number][], provided: any[] }} Read */
  const busy = join(root, "loadavg-busy");
  const eased = join(root, "loadavg-eased");
  // The environments the cases read the config in, each over load, speed and slots as a quiet run has them.
  const ENVS = {
    4: { RISA_TEST_LOAD: "4" },
    10: { RISA_TEST_LOAD: "10" },
    30: { RISA_TEST_LOAD: "30" },
    38: { RISA_TEST_LOAD: "38" },
    slow: { RISA_TEST_LOAD: "4", RISA_TEST_SPEED: "50" },
    "10, 1 slot": { RISA_TEST_LOAD: "10", RISA_CHECK_SLOTS: "1" },
    "15, 1 slot": { RISA_TEST_LOAD: "15", RISA_CHECK_SLOTS: "1" },
    "38, 1 slot": { RISA_TEST_LOAD: "38", RISA_CHECK_SLOTS: "1" },
    "4, slots unset": { RISA_TEST_LOAD: "4", RISA_CHECK_SLOTS: "" },
    "4, 3 slots": { RISA_TEST_LOAD: "4", RISA_CHECK_SLOTS: "3" },
    "38, 2 slots": { RISA_TEST_LOAD: "38", RISA_CHECK_SLOTS: "2" },
    "38, 3 workers set": { RISA_TEST_LOAD: "38", RISA_TEST_WORKERS: "3", RISA_CHECK_SLOTS: "2" },
    busy: { RISA_TEST_LOAD: "", RISA_LOAD_FILE: busy },
    eased: { RISA_TEST_LOAD: "", RISA_LOAD_FILE: eased },
  };
  /** @type {Record<keyof typeof ENVS, Read>} */
  let read;
  // The config computes its limits as it loads: one node loads it afresh in each of them.
  beforeAll(() => {
    writeFileSync(busy, "50.00 14.00 8.00");
    writeFileSync(eased, "3.00 4.00 5.00");
    const r = runGroup(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const was = { ...process.env };
         const read = {};
         for (const [name, more] of Object.entries(${JSON.stringify(ENVS)})) {
           for (const k of Object.keys(process.env)) delete process.env[k];
           Object.assign(process.env, was, more);
           const { default: c } = await import(${JSON.stringify(CONFIG)} + "?" + encodeURIComponent(name));
           read[name] = { workers: c.test.maxWorkers ?? null,
             projects: c.test.projects.map((p) => [p.test.name, p.test.testTimeout, p.test.hookTimeout]),
             provided: c.test.projects.map((p) => p.test.provide?.[${JSON.stringify(START_LIMITS)}] ?? null) };
         }
         console.log(JSON.stringify(read));`,
      ],
      {
        // CI's test job sets RISA_TEST_WORKERS; unset here unless a case sets it.
        env: { ...process.env, RISA_TEST_SPEED: "100", RISA_TEST_CORES: "16", RISA_TEST_WORKERS: "" },
        encoding: "utf8",
        limit: Math.ceil(scaledWait(BASE.testTimeout) / 1000),
      },
    );
    expect(r.status, `${r.error ?? ""}${r.stderr}`).toBe(0);
    read = JSON.parse(String(r.stdout));
  });
  const limits = (/** @type {keyof typeof ENVS} */ name) => read[name].projects;
  const workers = (/** @type {keyof typeof ENVS} */ name) => read[name].workers;

  it("gives every project today's limits at a low load and raised ones at a high load", () => {
    const projects = (/** @type {number} */ scale) =>
      ["core:unit", "tooling:unit", "tooling:browser"].map((name) => [
        name,
        at(scale).testTimeout,
        at(scale).hookTimeout,
      ]);
    expect(limits("4")).toEqual(projects(1));
    expect(limits("30")).toEqual(projects(DOUBLED));
    expect(limits("slow")).toEqual(projects(DOUBLED));
  });

  // RISA-4294: each project's files start from the run's limits, read again as each file starts.
  it("provides every project its start limits for the setup step", () => {
    for (const [load, scale] of /** @type {const} */ ([
      ["4", 1],
      ["30", DOUBLED],
    ])) {
      const { testTimeout, hookTimeout } = at(scale);
      expect(read[load].provided).toEqual([0, 1, 2].map(() => ({ testTimeout, hookTimeout })));
    }
  });

  // RISA-1096: at a load of 38, fewer workers as well as the raised limits; at 15 or under, today's of both.
  it("runs fewer workers at a load of 38 than at 10, and Vitest's own count at 1 slot and 15 or under", () => {
    const cores = poolCores();
    expect(workers("10, 1 slot")).toBe(testWorkers({ load: 10, cores, slots: 1 }));
    expect(workers("15, 1 slot")).toBe(testWorkers({ load: 15, cores, slots: 1 }));
    expect(workers("38, 1 slot")).toBe(testWorkers({ load: 38, cores, slots: 1 }));
    if (cores > 3) expect(workers("38, 1 slot")).toBeLessThan(cores - 1);
    const { testTimeout, hookTimeout } = testLimits({ load: 38 });
    expect(limits("38")[0]).toEqual(["core:unit", testTimeout, hookTimeout]);
    expect(limits("10")[0]).toEqual(["core:unit", BASE.testTimeout, BASE.hookTimeout]);
  });

  // RISA-1275: the check slots (else 2) share the cores even at a low load.
  it("shares the cores among the check slots, RISA_CHECK_SLOTS else 2", () => {
    const cores = poolCores();
    expect(workers("4, slots unset")).toBe(testWorkers({ load: 4, cores, slots: 2 }));
    expect(workers("4, 3 slots")).toBe(testWorkers({ load: 4, cores, slots: 3 }));
    expect(workers("38, 2 slots")).toBe(testWorkers({ load: 38, cores, slots: 2 }));
  });

  // CI's test job: the runner's cores less one, over the load and the slots.
  it("runs RISA_TEST_WORKERS workers when it is set", () => {
    expect(workers("38, 3 workers set")).toBe(3);
  });

  it("raises them at a 1-minute load of 50 on the machine even while the 5-minute is low", () => {
    const top = at(STEEP.max);
    for (const [, t, h] of limits("busy")) expect([t, h]).toEqual([top.testTimeout, top.hookTimeout]);
    for (const [, t, h] of limits("eased")) expect([t, h]).toEqual([BASE.testTimeout, BASE.hookTimeout]);
  });
});
