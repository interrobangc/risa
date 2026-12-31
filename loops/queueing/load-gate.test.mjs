// The load gate's decision and words (./load-gate.ts) and the process that prints it
// (./load-reading.ts), on a stubbed load; the wait for it is load-gate-trend.test.mjs's.
import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { machineLeases } from "../shared/lease-root.ts";
import { loadGate, readLoadGate, sayGate, stateOf } from "./load-gate.ts";

describe("loadGate", () => {
  it("is busy above the threshold and not at it", () => {
    expect(loadGate({ load: 20.01, cores: 10 }).busy).toBe(true);
    expect(loadGate({ load: 20, cores: 10 }).busy).toBe(false);
    expect(loadGate({ load: 3, cores: 10 }).busy).toBe(false);
  });

  it("defaults to twice the core count", () => {
    expect(loadGate({ load: 1, cores: 10 })).toMatchObject({ threshold: 20, setting: false });
    expect(loadGate({ load: 1, cores: 4 }).threshold).toBe(8);
    expect(loadGate({ load: 9, cores: 4 }).busy).toBe(true);
    expect(loadGate({ load: 9, cores: 16 }).busy).toBe(false);
  });

  it("takes RISA_LOAD_BUSY over the default, and ignores one that isn't a positive number", () => {
    const env = { RISA_LOAD_BUSY: "30" };
    expect(loadGate({ load: 25, cores: 10, env })).toMatchObject({
      busy: false,
      threshold: 30,
      setting: true,
    });
    expect(loadGate({ load: 31, cores: 10, env }).busy).toBe(true);
    expect(loadGate({ load: 25, cores: 10, env: { RISA_LOAD_BUSY: "5.5" } }).threshold).toBe(5.5);
    for (const bad of ["lots", "0", "-3", ""])
      expect(loadGate({ load: 1, cores: 10, env: { RISA_LOAD_BUSY: bad } }).threshold).toBe(20);
  });

  it("is never busy with RISA_LOAD_GATE=off", () => {
    const g = loadGate({ load: 999, cores: 1, env: { RISA_LOAD_GATE: "off" } });
    expect(g).toMatchObject({ busy: false, off: true });
    expect(stateOf(g)).toBe("off");
  });

  it("isn't busy when the load can't be read", () => {
    for (const load of [null, Number.NaN, Number.POSITIVE_INFINITY]) {
      const g = loadGate({ load, cores: 1 });
      expect(g).toMatchObject({ busy: false, load: null });
      expect(stateOf(g)).toBe("unread");
    }
  });
});

describe("the light lane's threshold (RISA-3331)", () => {
  it("scales with the cores: a 10-core machine at 29.7 holds a quick check that a flat 30 let start", () => {
    const env = { RISA_LOAD_LANE: "light" };
    expect(loadGate({ load: 29.7, cores: 10, env })).toMatchObject({ busy: true, threshold: 20 });
    expect(loadGate({ load: 29.7, cores: 16, env })).toMatchObject({ busy: false, threshold: 32 });
    expect(loadGate({ load: 9, cores: 4, env })).toMatchObject({ busy: true, threshold: 8 });
  });
});

describe("small work, by its caller's word (RISA-2714)", () => {
  it("is never held, however busy the machine; its expected seconds alone let nothing through", () => {
    expect(loadGate({ load: 41.2, cores: 10, small: true })).toMatchObject({ busy: false, small: true });
    expect(loadGate({ load: 41.2, cores: 10, expected: 4 })).toMatchObject({ busy: true, expected: 4 });
    expect(loadGate({ load: 41.2, cores: 10 })).toMatchObject({ busy: true, small: false, expected: null });
  });
});

describe("readLoadGate and the words", () => {
  let dir;
  beforeAll(() => (dir = realpathSync(tempDir("load-gate-"))));
  afterAll(() => removeTemp(dir));

  it("reads RISA_LOAD_FILE, and a missing file is unread", () => {
    writeFileSync(join(dir, "load"), "1 9 1\n");
    const env = { RISA_LOAD_FILE: join(dir, "load"), RISA_LOAD_BUSY: "4" };
    expect(readLoadGate(env)).toMatchObject({ busy: true, load: 9, threshold: 4 });
    expect(readLoadGate({ ...env, RISA_LOAD_FILE: join(dir, "none") })).toMatchObject({
      busy: false,
      load: null,
    });
  });

  it("says the load against the threshold", () => {
    expect(sayGate(loadGate({ load: 3.25, cores: 10 }))).toBe(
      "load gate: 5-minute load 3.25 against 20 (twice 10 cores): not busy",
    );
    const busy = loadGate({ load: 31, cores: 10, env: { RISA_LOAD_BUSY: "30" } });
    expect(sayGate(busy, "bakes wait")).toBe(
      "load gate: 5-minute load 31 over 30 (RISA_LOAD_BUSY): BUSY, bakes wait",
    );
    expect(sayGate(busy)).toMatch(/: BUSY$/);
    expect(sayGate(loadGate({ load: 1, cores: 2, env: { RISA_LOAD_GATE: "off" } }))).toMatch(/off/);
    expect(sayGate(loadGate({ load: null, cores: 2 }))).toMatch(/can't read the load; not busy/);
  });

  it("says that small work doesn't wait over the threshold, with its expected seconds when known", () => {
    const say = (work) => sayGate(loadGate({ load: 41.2, cores: 10, ...work }));
    expect(say({ small: true, expected: 4 })).toMatch(/over 20 .* small \(about 4s\): no wait$/);
    expect(say({ small: true })).toMatch(/ small: no wait$/);
    expect(say({ expected: 4 })).toMatch(/BUSY/);
  });

  it("says that every start waits over the ceiling, whatever the setting", () => {
    const say = (load) => sayGate(loadGate({ load, cores: 10, env: { RISA_LOAD_BUSY: "90" } }));
    expect(say(61)).toMatch(/over 60, .*every start waits$/);
    expect(say(60)).toMatch(/not busy$/);
  });

  it("its process prints one line for scripts", () => {
    writeFileSync(join(dir, "load"), "1 9 1\n");
    const env = {
      ...process.env,
      RISA_LOAD_FILE: join(dir, "load"),
      RISA_LOAD_BUSY: "4",
      RISA_LOAD_GATE: "",
      RISA_LEASE_ROOT: "",
      RISA_MACHINE_CONFIG: join(dir, "my risa", "machine.json"),
    };
    const r = runGroup(process.execPath, [join(import.meta.dirname, "load-reading.ts")], {
      env,
      encoding: "utf8",
    });
    const [, , , cores, ceiling] = r.stdout.trim().split(" ").map(Number);
    expect(ceiling).toBe(6 * cores);
    expect(r.stdout, r.stderr).toMatch(/^busy 9 4 (\d+) \d+ /);
    // Where its command's leases are: the turns over the ceiling are kept there (RISA-6167).
    expect(r.stdout.trim().split(" ").slice(5).join(" ")).toBe(machineLeases(env));
  });
});
