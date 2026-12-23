// The home gate between ticks (RISA-1083): a running dispatcher stats its config each
// tick and gates a project moved to an inbox store. Pure: no dispatch fixture repo.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadHome, optionalImport, refreshHome, runLoop } from "../dispatch.mjs";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { tempDir } from "../test-support/test-temp.mjs";

describe("the home gate between ticks (RISA-1083)", () => {
  const STOP = new Error("stop");
  /** @type {string} */
  let dir;
  /** @type {string} */
  let cfg;
  /** @type {NodeJS.ProcessEnv} */
  let env;
  const writeConfig = (/** @type {boolean} */ inbox) => {
    const c = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    if (inbox) c.inbox = { repo: "git@example.invalid:fictional/inbox.git" };
    else delete c.inbox;
    writeFileSync(cfg, JSON.stringify(c, null, 2));
  };
  /** Ticks the loop TICKS times; CHANGE(n) runs in the sleep after tick n; each tick's home and the reads. */
  const drive = async (ticks, change = (/** @type {number} */ _n) => {}) => {
    const homes = [];
    let reads = 0;
    const load = (/** @type {NodeJS.ProcessEnv} */ e) => (reads++, loadHome(e));
    const end = await runLoop({
      every: 60,
      started: null,
      current: () => null,
      step: async () => void homes.push(await refreshHome(env, load)),
      sleep: async () => {
        if (homes.length >= ticks) throw STOP;
        change(homes.length);
      },
    }).catch((e) => (e === STOP ? "ran on" : Promise.reject(e)));
    expect(end).toBe("ran on");
    return { homes, reads };
  };
  beforeEach(() => {
    dir = realpathSync(tempDir("dispatch-home-"));
    cfg = join(dir, "risa.json");
    env = { ...process.env, RISA_CONFIG: cfg };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("a dispatcher started with no inbox group gates from the first tick after it appears", async () => {
    writeConfig(false);
    expect(await loadHome(env)).toBeNull();
    const { homes, reads } = await drive(4, (n) => n === 2 && writeConfig(true));
    expect(homes.slice(0, 2)).toEqual([null, null]);
    expect(typeof homes[2]?.homeTick).toBe("function");
    expect(homes[3]).toBe(homes[2]);
    // Read once: the tick after the change; the unchanged ticks only stat the file.
    expect(reads).toBe(1);
    // The group gone again: the gate drops the same way.
    writeConfig(false);
    expect(await refreshHome(env)).toBeNull();
  });

  it("one whose group was there at start stays gated, reading nothing again", async () => {
    writeConfig(true);
    const home = await loadHome(env);
    expect(typeof home?.homeTick).toBe("function");
    const { homes, reads } = await drive(3);
    expect(homes).toEqual([home, home, home]);
    expect(reads).toBe(0);
  });

  it("a config that doesn't load keeps the gate, says so once naming the file, and is read again next tick", async () => {
    writeConfig(true);
    const home = await loadHome(env);
    writeFileSync(cfg, "{ half");
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await refreshHome(env)).toBe(home);
      expect(await refreshHome(env)).toBe(home);
      // Read again each tick, told once for the one stamp (RISA-3460).
      expect(err.mock.calls.filter((c) => String(c[0]).includes(cfg))).toHaveLength(1);
    } finally {
      err.mockRestore();
    }
    writeConfig(false);
    expect(await refreshHome(env)).toBeNull();
  });

  it("gives the tick every step of the fleet's and scheduling's, none left out unsaid (RISA-5063)", async () => {
    const loaded = async () =>
      /** @type {Record<string, unknown> | null} */ ((await import("./run.ts")).fleetModule);
    writeConfig(false);
    await loadHome(env);
    expect(await loaded()).toBeNull();
    writeConfig(true);
    await loadHome(env);
    const steps = await loaded();
    const named = [
      ...["digestOf", "digestStep", "charterOf", "targetOf", "digestBuilds", "digestsNow", "answersStep"],
      ...["machineStep", "machineRecordOf", "machinesNow", "readyAll", "readinessOf"],
      ...["applyRanks", "ranksNow", "applyBudget", "budgetsNow"],
      ...["applyClaims", "claimsNow", "claimIn", "renewIn", "landIn", "dropIn"],
      ...["homeStep", "laneStep", "runningHere", "liveBackend"],
      ...["awayFacts", "placeTick", "queueNow", "hereOf"],
    ];
    expect(named.filter((name) => typeof steps?.[name] !== "function")).toEqual([]);
  });

  it("optionalImport: null for a module that isn't there, a syntax error in one that is throws (RISA-3460)", async () => {
    expect(await optionalImport(() => import(join(dir, "gone.mjs")), "gone.mjs")).toBeNull();
    const bad = join(dir, "broken.mjs");
    writeFileSync(bad, "export const = ;\n");
    await expect(optionalImport(() => import(bad), "broken.mjs")).rejects.toThrow();
    // A module that is there but imports one that isn't throws too: the missing one isn't it.
    const outer = join(dir, "outer.mjs");
    // The import line is built at run time: a literal one reads as a dangling import of this file.
    writeFileSync(outer, `import ${JSON.stringify(pathToFileURL(join(dir, "gone.mjs")).href)};\n`);
    await expect(optionalImport(() => import(outer), "outer.mjs")).rejects.toThrow();
  });
});
