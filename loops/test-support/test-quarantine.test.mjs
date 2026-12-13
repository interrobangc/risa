// The quarantine setup's pure parts: the list as keys, and which test it skips.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeEach, describe, expect, it } from "vitest";

import { backlogIds } from "../config/config.mjs";
import { namedRunFiles } from "./quarantine-run.ts";
import { listedTests, quarantineHook, runFiles, skipsTest } from "./test-quarantine.mjs";
import { testTempDir } from "./test-temp.mjs";

const ids = backlogIds();
const list = `# header\n\na/b.test.mjs\tsuite breaks\t${ids.id(1)}\na/c.test.mjs\tother one\t${ids.id(2)}\n`;

describe("the quarantine setup", () => {
  it("lists each entry by file and full name", () => {
    expect([...listedTests(list)]).toEqual(["a/b.test.mjs\tsuite breaks", "a/c.test.mjs\tother one"]);
  });

  it("lists nothing for a missing file or a comments-only one", () => {
    expect(listedTests(null).size).toBe(0);
    expect(listedTests(undefined).size).toBe(0);
    expect(listedTests("# Risa's own known flakes\n").size).toBe(0);
  });

  it("skips a listed test and leaves an unlisted one in the same file", () => {
    const listed = listedTests(list);
    expect(skipsTest(listed, "/repo", "/repo/a/b.test.mjs", "suite breaks")).toBe(true);
    expect(skipsTest(listed, "/repo", "a/b.test.mjs", "suite breaks")).toBe(true);
    expect(skipsTest(listed, "/repo", "/repo/a/b.test.mjs", "suite holds")).toBe(false);
  });

  it("matches the file relative to the root", () => {
    const listed = listedTests(list);
    expect(skipsTest(listed, "/other", "/repo/a/b.test.mjs", "suite breaks")).toBe(false);
    expect(skipsTest(listed, "/repo/a", "/repo/a/b.test.mjs", "suite breaks")).toBe(false);
  });

  it("runs a listed test whose file RISA_QUARANTINE_RUN names, and skips the others (RISA-1409)", () => {
    const listed = listedTests(list);
    const run = runFiles(" a/b.test.mjs  x/y.test.mjs ");
    expect([...run]).toEqual(["a/b.test.mjs", "x/y.test.mjs"]);
    expect(skipsTest(listed, "/repo", "/repo/a/b.test.mjs", "suite breaks", run)).toBe(false);
    expect(skipsTest(listed, "/repo", "/repo/a/c.test.mjs", "other one", run)).toBe(true);
    expect(runFiles(undefined).size).toBe(0);
  });
});

describe("a local run that names files (RISA-3609)", () => {
  const files = () => ["a/b.test.mjs", "a/c.test.mjs", "d/e.test.mjs"];
  const at = (/** @type {string[]} */ args, env = {}, root = "/repo") =>
    namedRunFiles({ argv: ["node", "vitest", ...args], env, files, root, cwd: root });

  it("runs the quarantined cases of the files it names, by path or part of one", () => {
    const root = testTempDir("quarantine-run-");
    mkdirSync(join(root, "a"));
    writeFileSync(join(root, "a/b.test.mjs"), "");
    expect(at(["run", "a/b.test.mjs"], {}, root)).toEqual(["a/b.test.mjs"]);
    expect(at(["run", "a"], {}, root)).toEqual(["a/b.test.mjs", "a/c.test.mjs"]);
    expect(at(["run", "--project", "tooling:unit", "e.test"])).toEqual(["d/e.test.mjs"]);
  });

  it("leaves CI, a check, a nested run, a set RISA_QUARANTINE_RUN and an unnamed run to themselves", () => {
    expect(at(["run", "e.test"], { CI: "true" })).toEqual([]);
    expect(at(["run", "e.test"], { RISA_CHECK_STATE: "/s" })).toEqual([]);
    expect(at(["run", "e.test"], { VITEST_WORKER_ID: "1" })).toEqual([]);
    expect(at(["run", "e.test"], { RISA_QUARANTINE_RUN: "" })).toEqual([]);
    expect(at(["run", "--project", "e.test"])).toEqual([]);
  });
});

// A throwaway describe whose second case leans on its first's side effect, the first
// quarantined (RISA-2549): its skip skips the second too, never turning it red.
const THIS = fileURLToPath(import.meta.url);
const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const REL = THIS.slice(ROOT.length);
describe("a leaning describe", () => {
  const listed = listedTests(`${REL}\ta leaning describe sets the state\t${ids.id(3)}\n`, ids);
  beforeEach(quarantineHook(listed, ROOT));
  let state = 0;
  it("sets the state", () => {
    state = 1;
  });
  it("reads it", () => {
    expect(state).toBe(1);
  });
});

it("a quarantined case's skip skips the later cases that lean on it (RISA-2549)", ({ task }) => {
  const leaning = task.file.tasks.find((t) => t.name === "a leaning describe");
  expect(leaning?.type === "suite" && leaning.tasks.map((t) => t.result?.state)).toEqual(["skip", "skip"]);
});
