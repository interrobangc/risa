// Why a verdict's unnamed jobs failed, read from a fake gh (RISA-1624).
import { describe, expect, it } from "vitest";

import { hungInSetup, jobCauses, parseUnhandled, readInfra, refusedForBilling } from "./job-causes.mjs";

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

describe("hungInSetup", () => {
  const cut = (/** @type {any[]} */ steps) => ({
    databaseId: 51,
    name: "components (5)",
    conclusion: "cancelled",
    steps,
  });
  const inSetup = cut([step("Set up job"), step("Run actions/setup-node@abc", "cancelled", 2)]);
  const passed = { databaseId: 50, name: "test (1)", conclusion: "success", steps: [step("Run tests")] };
  const LIMIT = '[{"message":"The job has exceeded the maximum execution time of 20m0s"}]';
  /** The run's jobs, and what GitHub says of a cut one. */
  const at = (/** @type {any[]} */ jobs, said = LIMIT) => {
    const { io } = ghWith(jobs);
    const gh = io.gh;
    io.gh = (/** @type {string[]} */ args) => (args[0] === "api" ? { ok: true, out: said } : gh(args));
    return hungInSetup(io, 9);
  };

  it("names a job cut at its time limit in a setup action (RISA-4589)", () => {
    expect(at([passed, inSetup])).toEqual(["components (5) (in Run actions/setup-node@abc)"]);
  });

  it("takes a project's own setup action, never its own test action (RISA-4589)", () => {
    const own = (/** @type {string} */ name) => at([passed, cut([step(name, "cancelled")])]);
    expect(own("Run ./.github/actions/setup")).toEqual(["components (5) (in Run ./.github/actions/setup)"]);
    expect(own("Run ./.github/actions/run-tests")).toBeNull();
    expect(own("Run ./scripts/setup.sh")).toBeNull();
  });

  it("is null for a person's cancel, a job cut in its tests, and an unreadable run", () => {
    expect(at([passed, inSetup], '[{"message":"The operation was canceled."}]')).toBeNull();
    const inTests = cut([step("Set up job"), step("Run tests", "cancelled", 2)]);
    expect(at([inSetup, { ...inTests, databaseId: 52 }])).toBeNull();
    expect(at([passed])).toBeNull();
    expect(hungInSetup(ghWith(null).io, 9)).toBeNull();
  });
});

describe("refusedForBilling (RISA-6077)", () => {
  const job = { databaseId: 51, name: "unit (1)", conclusion: "failure", steps: [] };
  const NOTE =
    "The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check the 'Billing & plans' section in your settings";
  const says = (/** @type {any[] | null} */ jobs, note = NOTE) => {
    const { io } = ghWith(jobs);
    const gh = io.gh;
    io.gh = (/** @type {string[]} */ args) =>
      args[0] === "api" ? { ok: true, out: JSON.stringify([{ message: note }]) } : gh(args);
    return refusedForBilling(io, 9);
  };

  it("holds where GitHub started none of the jobs that didn't pass, and says why", () => {
    expect(says([job, { ...job, databaseId: 52, name: "docs", conclusion: "skipped" }])).toBe(true);
  });

  it.each([
    ["a job that ran a step", [job, { ...job, steps: [step("Run tests", "failure")] }], NOTE],
    ["a job cancelled before it started", [{ ...job, conclusion: "cancelled" }], NOTE],
    ["another reason", [job], "The job was not started because no runner matched its labels"],
    ["a run with nothing failed", [{ ...job, conclusion: "success" }], NOTE],
    ["jobs that can't be read", null, NOTE],
  ])("never for %s", (_, jobs, note) => {
    expect(says(jobs, note)).toBe(false);
  });
});

describe("readInfra", () => {
  it("reads a run whose only failure is a shard's artifact upload as infra (RISA-2836)", () => {
    const upload = step("Run actions/upload-artifact@abc", "failure", 3);
    const { io } = ghWith([
      { databaseId: 8, name: "test (8)", conclusion: "failure", steps: [step("Run tests"), upload] },
    ]);
    const verdict = { kind: "file", failed: { tests: [], files: [], jobs: ["test"] } };
    const read = readInfra(io, verdict, 9);
    expect(read.kind).toBe("infra");
    expect(read.infra.jobs).toEqual(["test (8) (in Run actions/upload-artifact@abc)"]);
  });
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
