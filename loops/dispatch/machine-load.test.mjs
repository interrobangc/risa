// What the brake on starts reads of this machine (machine-load.ts, RISA-6015).
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { lastStartOf, machineHere, memoryShort } from "./machine-load.ts";

it("reads memory by each system's own word for it, and says nothing of what it can't read", () => {
  const mac = (/** @type {string} */ level) =>
    memoryShort("darwin", { level: () => level, meminfo: () => "" });
  expect(["1\n", "2\n", "4\n", ""].map(mac)).toEqual([false, true, true, null]);
  const linux = (/** @type {number} */ free) =>
    memoryShort("linux", {
      level: () => "",
      meminfo: () => `MemTotal:       1000 kB\nMemFree:         1 kB\nMemAvailable:   ${free} kB\n`,
    });
  expect([linux(500), linux(99)]).toEqual([false, true]);
  expect(memoryShort("linux", { level: () => "", meminfo: () => "nothing" })).toBeNull();
});

it("finds the last start of a working session in every project of the machine", () => {
  const root = testTempDir("load-brake-");
  const repos = ["lamp", "kite"].map((name) => ({ path: join(root, name) }));
  const record = (/** @type {string} */ repo, /** @type {string} */ name, /** @type {object} */ r) => {
    const dir = join(root, repo, ".loops/.sessions");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${name}.json`), JSON.stringify({ pid: 1, ...r }));
  };
  const machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos }));
  const env = { RISA_MACHINE_CONFIG: machine };
  const own = join(root, "lamp/.loops/.sessions");
  expect(lastStartOf(own, env)).toBe(0);
  record("lamp", "prd-a", { kind: "prd", started: "2027-01-10T11:00:00Z" });
  record("kite", "hotfix-b", { kind: "hotfix", started: "2027-01-10T11:30:00Z" });
  record("kite", "backlog", { kind: "backlog", started: "2027-01-10T11:50:00Z" });
  const last = Date.parse("2027-01-10T11:30:00Z");
  expect(lastStartOf(own, env)).toBe(last);
  // Coming up: its record has no start yet, or an earlier run's. One that never came up counts no more.
  const now = Date.parse("2027-01-10T12:00:00Z");
  const asOf = () => lastStartOf(own, env, now);
  const written = (/** @type {number} */ ms) =>
    utimesSync(join(root, "kite/.loops/.sessions/prd-c.json"), new Date(now - ms), new Date(now - ms));
  record("kite", "prd-c", { kind: "prd" });
  written(60_000);
  expect(asOf()).toBeNull();
  written(11 * 60_000);
  expect(asOf()).toBe(last);
  const earlier = { kind: "prd", started: "2027-01-10T09:00:00Z" };
  record("kite", "prd-c", { ...earlier, accountAt: "2027-01-10T11:59:00.500Z" });
  expect(asOf()).toBeNull();
  record("kite", "prd-c", { ...earlier, accountAt: "2027-01-10T09:00:00.500Z" });
  expect(asOf()).toBe(last);
  // One that can't be read.
  writeFileSync(join(own, "prd-d.json"), "{");
  expect(asOf()).toBeNull();
  expect(machineHere(own, env).cpu().total).toBeGreaterThan(0);
});
