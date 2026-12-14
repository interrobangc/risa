// risa machine show (machine-show.ts, RISA-3937): the machine config with the hub's password masked.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { machineCommand } from "./machine-show.ts";

const show = (machine) => {
  const path = join(testTempDir("machine-show-"), "machine.json");
  writeFileSync(path, JSON.stringify(machine));
  return machineCommand(["show"], { HOME: "/nowhere", RISA_MACHINE_CONFIG: path });
};

describe("risa machine show", () => {
  it("prints the settings with hub.url's password masked and the rest unchanged", () => {
    const got = show({
      repos: [{ path: "/repos/sample" }],
      lanes: 4,
      hub: { url: "postgres://fleet:s3cr%2Fet@100.64.0.9:5432/fleet" },
    });
    expect(got.code).toBe(0);
    expect(got.out).not.toContain("s3cr");
    expect(JSON.parse(got.out)).toEqual({
      repos: [{ path: "/repos/sample" }],
      lanes: 4,
      hub: { url: "postgres://fleet:***@100.64.0.9:5432/fleet" },
    });
  });

  it("leaves a URL with no password unchanged and masks a password= query value", () => {
    expect(JSON.parse(show({ hub: { url: "postgres://fleet@hub:5432/fleet" } }).out).hub.url).toBe(
      "postgres://fleet@hub:5432/fleet",
    );
    expect(JSON.parse(show({ hub: { url: "postgres://hub/fleet?user=f&password=pw1" } }).out).hub.url).toBe(
      "postgres://hub/fleet?user=f&password=***",
    );
  });

  it("masks a password holding URL punctuation whole", () => {
    for (const pw of ["don't-tell", "a:b@c", 'q"x`y', "sl/ash", "two words"]) {
      const url = `postgres://fleet:${pw}@hub:5432/fleet`;
      const got = show({ hub: { url, alt: `postgres://hub/fleet?password=${pw}` } });
      expect(got.out).not.toContain(pw);
      expect(JSON.parse(got.out).hub.url).toMatch(/^postgres:\/\/fleet:\*\*\*@/);
    }
  });

  it("names only the path of a file that isn't JSON", () => {
    const path = join(testTempDir("machine-show-"), "machine.json");
    writeFileSync(path, '{ "hub": { "url": "postgres://f:pw2@h/f" ');
    const got = machineCommand(["show"], { RISA_MACHINE_CONFIG: path });
    expect(got.code).toBe(2);
    expect(got.err).not.toContain("pw2");
  });
});
