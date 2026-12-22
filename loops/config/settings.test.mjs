// The settings areas declare beside their code: which value wins, and what refuses a wrong one.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testTempDir } from "../test-support/test-temp.mjs";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { configProblems } from "./config.ts";
import { machineProblems } from "./machine.ts";
import { settingOf } from "./setting.ts";

const KEY = "jobs.killGraceSeconds";
const FIXTURE = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));

/** The grace read with JOBS in the project's config and MACHINE in the machine's (undefined: no such file). @param {unknown} [jobs] @param {unknown} [machine] */
const grace = (jobs, machine) => {
  const dir = testTempDir("risa-settings-");
  const [project, own] = [join(dir, "risa.json"), join(dir, "machine.json")];
  writeFileSync(
    project,
    typeof jobs === "string" ? jobs : JSON.stringify({ ...FIXTURE, ...(jobs ? { jobs } : {}) }),
  );
  if (machine) writeFileSync(own, JSON.stringify({ repos: [], jobs: machine }));
  return settingOf(KEY, { RISA_CONFIG: project, RISA_MACHINE_CONFIG: own }, dir);
};

describe("a declared setting", () => {
  it("is the project's, else the machine's, else its default", () => {
    expect(grace({ killGraceSeconds: 3 }, { killGraceSeconds: 5 })).toBe(3);
    expect(grace(undefined, { killGraceSeconds: 5 })).toBe(5);
    expect(grace()).toBe(10);
  });

  it("is its default when the config doesn't load, so a stop still works", () => {
    expect(grace("{ not JSON")).toBe(10);
    expect(grace(undefined, { killGraceSeconds: "soon" })).toBe(10);
  });

  it("is refused under a misspelt key, naming the right one, and with a wrong value", () => {
    const wrong = { jobs: { killGraceSecond: 3 } };
    expect(configProblems({ ...FIXTURE, ...wrong })).toEqual([
      expect.stringContaining(`did you mean ${KEY}?`),
    ]);
    expect(machineProblems({ repos: [], ...wrong })).toEqual([
      expect.stringContaining(`did you mean ${KEY}?`),
    ]);
    for (const problems of [
      configProblems({ ...FIXTURE, jobs: { killGraceSeconds: 0 } }),
      machineProblems({ repos: [], jobs: { killGraceSeconds: 0 } }),
    ])
      expect(problems).toEqual([expect.stringContaining(KEY)]);
  });
});
