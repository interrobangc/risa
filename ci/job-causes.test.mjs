// Why a verdict's unnamed jobs failed, read from a fake gh (RISA-1624).
import { describe, expect, it } from "vitest";

import { jobCauses, parseUnhandled } from "./job-causes.mjs";

const STAMP = "2026-11-22T10:04:31.1234567Z ";
const PREFIX = `components (2)\tRun tests\t${STAMP}`;
/** A job's failed log: every test passed, then vitest's unhandled-error section. */
const LOG = [
  " \u001b[32m✓\u001b[39m src/plannerSeries.browser.test.tsx (12 tests) 2310ms",
  "",
  "\u001b[31m⎯⎯⎯⎯⎯⎯⎯ Unhandled Errors ⎯⎯⎯⎯⎯⎯⎯\u001b[39m",
  "",
  "Vitest caught 1 unhandled error during the test run.",
  "This might cause false positive tests. Resolve unhandled errors to make sure your tests are not affected.",
  "",
  "\u001b[31m⎯⎯⎯⎯ Unhandled Rejection ⎯⎯⎯⎯⎯\u001b[39m",
  "\u001b[31mError\u001b[39m: Client has already been closed.",
  " ❯ Client._ensureOpen node_modules/pg/lib/client.js:620:11",
  "",
  `This error originated in "src/plannerSeries.browser.test.tsx" test file. It doesn't mean the error was thrown inside the file itself, but while it was running.`,
  "⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯",
  " Test Files  1 passed (1)",
]
  .map((l) => `${PREFIX}${l}`)
  .join("\n");

describe("parseUnhandled", () => {
  it("reads each unhandled error's file and first line, prefixes and colours stripped", () => {
    expect(parseUnhandled(LOG)).toEqual([
      { file: "src/plannerSeries.browser.test.tsx", message: "Error: Client has already been closed." },
    ]);
  });

  it("reads nothing from a log with no unhandled-error section", () => {
    expect(parseUnhandled(`${PREFIX}Error: Process completed with exit code 1.`)).toEqual([]);
  });
});

/** A fake gh: the run's jobs, and each job's failed log by id. */
const ghWith = (/** @type {any[] | null} */ jobs, /** @type {Record<string, string>} */ logs = {}) => {
  /** @type {string[][]} */ const calls = [];
  const io = /** @type {any} */ ({
    gh(/** @type {string[]} */ args) {
      calls.push(args);
      if (args.includes("--json"))
        return jobs ? { ok: true, out: JSON.stringify({ jobs }) } : { ok: false, out: "" };
      const id = args[args.indexOf("--job") + 1] ?? "";
      return id in logs ? { ok: true, out: logs[id] } : { ok: false, out: "" };
    },
  });
  return { io, calls };
};
const step = (/** @type {string} */ name, conclusion = "success", number = 1) => ({
  name,
  conclusion,
  number,
});

describe("jobCauses", () => {
  it("names a failed action step as setup, matching a verdict job to its matrix jobs", () => {
    const { io } = ghWith([
      { databaseId: 31, name: "test (1)", conclusion: "success", steps: [step("Set up job")] },
      {
        databaseId: 33,
        name: "test (3)",
        conclusion: "failure",
        steps: [
          step("Set up job"),
          step("Run pnpm/action-setup@abc", "failure", 2),
          step("Run tests", "skipped", 3),
        ],
      },
    ]);
    expect(jobCauses(io, 9, ["test"])).toEqual([{ job: "test", setup: "Run pnpm/action-setup@abc" }]);
  });

  it("names a service image that couldn't be pulled as setup", () => {
    const steps = [
      step("Set up job"),
      step("Initialize containers", "failure", 2),
      step("Run x", "skipped", 3),
    ];
    const { io } = ghWith([{ databaseId: 5, name: "test (5)", conclusion: "failure", steps }]);
    expect(jobCauses(io, 9, ["test"])).toEqual([{ job: "test", setup: "Initialize containers" }]);
  });

  it("reads a test step's failure from the job's log", () => {
    const { io, calls } = ghWith(
      [
        {
          databaseId: 42,
          name: "components (2)",
          conclusion: "failure",
          steps: [step("Set up job"), step("Run tests", "failure", 2)],
        },
      ],
      { 42: LOG },
    );
    expect(jobCauses(io, 9, ["components"])).toEqual([
      {
        job: "components",
        unhandled: [
          { file: "src/plannerSeries.browser.test.tsx", message: "Error: Client has already been closed." },
        ],
      },
    ]);
    expect(calls.filter((a) => a.includes("--json"))).toHaveLength(1);
  });

  it("gives no cause when gh fails or the log names nothing", () => {
    expect(jobCauses(ghWith(null).io, 9, ["test"])).toEqual([]);
    const failedTests = {
      databaseId: 5,
      name: "test",
      conclusion: "failure",
      steps: [step("Run tests", "failure")],
    };
    expect(jobCauses(ghWith([failedTests]).io, 9, ["test"])).toEqual([]);
    expect(jobCauses(ghWith([failedTests], { 5: "Error: exit code 1" }).io, 9, ["test"])).toEqual([]);
  });
});
