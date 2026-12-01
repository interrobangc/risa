// check-tooling.mjs's toolingStep under load (RISA-1088): the Vitest limits its run
// and its rerun get, by a stub vitest that works them out as vitest.config.mjs does
// (test-limits.mjs's testLimits of testLoad) and fails a file once. The load is a
// stand-in file (RISA_LOAD_FILE) and an injected reading, never the machine's.
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { toolingStep } from "./check-tooling.mjs";
import { removeTemp, tempDir } from "./test-temp.mjs";

const LIMITS = new URL("./test-limits.mjs", import.meta.url).href;

// Logs "<first|rerun> <testTimeout> <hookTimeout>"; a.test.mjs fails the first run.
const STUB = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const rerun = args.includes("--no-file-parallelism");
const out = args.find((a) => a.startsWith("--outputFile.json=")).split("=")[1];
import(${JSON.stringify(LIMITS)}).then(({ testLimits, testLoad }) => {
  const l = testLimits({ load: testLoad() });
  fs.appendFileSync(process.env.STUB_CALLS, (rerun ? "rerun" : "first") + " " + l.testTimeout + " " + l.hookTimeout + "\\n");
  const failed = rerun ? [] : ["a.test.mjs"];
  fs.writeFileSync(out, JSON.stringify({ testResults: failed.map((f) => ({ name: process.cwd() + "/" + f, status: "failed" })) }));
  process.exit(failed.length ? 1 : 0);
});
`;

let root, calls, loadFile;
const saved = {};
const VARS = ["STUB_CALLS", "RISA_LOAD_FILE", "RISA_TEST_LOAD"];

beforeAll(() => {
  root = realpathSync(tempDir("check-tooling-"));
  mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
  writeFileSync(join(root, "node_modules/.bin/vitest"), STUB);
  chmodSync(join(root, "node_modules/.bin/vitest"), 0o755);
  calls = join(root, "calls");
  loadFile = join(root, "loadavg");
  for (const v of VARS) saved[v] = process.env[v];
});
afterEach(() => {
  for (const v of VARS) {
    if (saved[v] === undefined) delete process.env[v];
    else process.env[v] = saved[v];
  }
});
afterAll(() => removeTemp(root));

/** The step at the machine load LOADAVG ("1m 5m 15m"), its own readings READINGS in turn. */
const step = async (loadavg, readings) => {
  writeFileSync(calls, "");
  writeFileSync(loadFile, loadavg);
  process.env.STUB_CALLS = calls;
  process.env.RISA_LOAD_FILE = loadFile;
  delete process.env.RISA_TEST_LOAD;
  const queue = [...readings];
  const code = await toolingStep({ root, projects: ["t:unit"], load: () => queue.shift() ?? null });
  const lines = readFileSync(calls, "utf8").trim().split("\n");
  return { code, runs: Object.fromEntries(lines.map((l) => l.split(" ")).map(([k, t, h]) => [k, [+t, +h]])) };
};

describe("toolingStep's limits under load", () => {
  it("gives the run and its rerun well over 20 s at a 1-minute load of 50 the 5-minute hasn't caught", async () => {
    // Two full checks overlapping on 16 cores: the 1-minute load at 50, the 5-minute still low.
    const { code, runs } = await step("50.00 14.00 8.00", [50, 18]);
    expect(code).toBe(0);
    expect(runs.first).toEqual([100_000, 50_000]);
    // The load eased by the rerun: it keeps the first run's limits, never lower.
    expect(runs.rerun).toEqual([100_000, 50_000]);
  });

  it("raises the rerun's limits when the load rose after the first run", async () => {
    const { runs } = await step("12.00 10.00 8.00", [12, 45]);
    expect(runs.first).toEqual([20_000, 10_000]);
    expect(runs.rerun).toEqual([100_000, 50_000]);
  });

  it("keeps the 20 s and 10 s limits at an idle load, and an unread reading changes nothing", async () => {
    expect((await step("2.00 3.00 3.00", [3, 2])).runs).toEqual({
      first: [20_000, 10_000],
      rerun: [20_000, 10_000],
    });
    expect((await step("2.00 3.00 3.00", [null, null])).runs).toEqual({
      first: [20_000, 10_000],
      rerun: [20_000, 10_000],
    });
  });
});

// RISA-1369: with --ran, the slice's unit step already ran every --file, so once
// Vitest's list answers, no Vitest run starts. A stub vitest whose list holds the
// files of $STUB_LIST (its exit $STUB_LIST_EXIT) and whose runs it counts in $STUB_RUNS.
const LIST_STUB = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "list") {
  if (process.env.STUB_LIST_EXIT) process.exit(+process.env.STUB_LIST_EXIT);
  const held = process.env.STUB_LIST.split(",").filter((f) => f && args.includes(f));
  const json = args.find((a) => a.startsWith("--json=")).split("=")[1];
  fs.writeFileSync(json, JSON.stringify(held.map((f) => ({ file: process.cwd() + "/" + f, projectName: "t:unit" }))));
  process.exit(0);
}
fs.appendFileSync(process.env.STUB_RUNS, args.filter((a) => !a.startsWith("--reporter=") && !a.startsWith("--outputFile.json=")).join(" ") + "\\n");
const out = args.find((a) => a.startsWith("--outputFile.json=")).split("=")[1];
fs.writeFileSync(out, JSON.stringify({ testResults: [] }));
`;

describe("toolingStep with --ran (RISA-1369)", () => {
  let dir, vitest, runs;
  const LIST_VARS = ["STUB_LIST", "STUB_LIST_EXIT", "STUB_RUNS"];
  const kept = {};
  beforeAll(() => {
    dir = realpathSync(tempDir("check-tooling-ran-"));
    vitest = join(dir, "vitest");
    writeFileSync(vitest, LIST_STUB);
    chmodSync(vitest, 0o755);
    runs = join(dir, "runs");
    for (const v of LIST_VARS) kept[v] = process.env[v];
  });
  afterEach(() => {
    for (const v of LIST_VARS) {
      if (kept[v] === undefined) delete process.env[v];
      else process.env[v] = kept[v];
    }
  });
  afterAll(() => removeTemp(dir));

  /** The step on FILES with --ran, the list holding LIST (null: the list fails): its code, its runs and its lines. */
  const ranStep = async (files, list) => {
    writeFileSync(runs, "");
    process.env.STUB_RUNS = runs;
    process.env.STUB_LIST = (list ?? []).join(",");
    if (list) delete process.env.STUB_LIST_EXIT;
    else process.env.STUB_LIST_EXIT = "1";
    const lines = [];
    const log = console.log;
    console.log = (/** @type {string} */ l) => lines.push(l);
    try {
      const code = await toolingStep({
        root: dir,
        projects: ["t:unit"],
        files,
        ran: true,
        vitest,
        load: () => null,
      });
      return { code, runs: readFileSync(runs, "utf8").split("\n").filter(Boolean), lines };
    } finally {
      console.log = log;
    }
  };

  it("starts no Vitest when the projects hold every file the unit step ran, and passes in one line", async () => {
    const r = await ranStep(
      ["loops/a.test.mjs", "loops/b.test.mjs"],
      ["loops/a.test.mjs", "loops/b.test.mjs"],
    );
    expect(r.code).toBe(0);
    expect(r.runs).toEqual([]);
    expect(r.lines).toEqual([
      "tooling: the slice's unit step already ran and passed every one of loops/a.test.mjs loops/b.test.mjs, so the tooling step starts no Vitest",
    ]);
  });

  it("starts no Vitest for a file the projects don't hold: a run would find no test file", async () => {
    const r = await ranStep(["loops/browser.test.mjs"], []);
    expect(r.code).toBe(0);
    expect(r.runs).toEqual([]);
    expect(r.lines).toHaveLength(1);
  });

  it("runs a file the list can't say the unit step covered, as before", async () => {
    const r = await ranStep(["loops/a.test.mjs"], null);
    expect(r.code).toBe(0);
    expect(r.runs).toEqual(["run --project t:unit --passWithNoTests loops/a.test.mjs"]);
    expect(r.lines).toEqual([]);
  });

  it("runs the files as before without --ran", async () => {
    writeFileSync(runs, "");
    process.env.STUB_RUNS = runs;
    process.env.STUB_LIST = "loops/a.test.mjs";
    const code = await toolingStep({
      root: dir,
      projects: ["t:unit"],
      files: ["loops/a.test.mjs"],
      vitest,
      load: () => null,
    });
    expect(code).toBe(0);
    expect(readFileSync(runs, "utf8")).toBe("run --project t:unit --passWithNoTests loops/a.test.mjs\n");
  });
});
