import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  checkSignals,
  failureKind,
  formatSummary,
  parseLog,
  prdOf,
  signalRun,
  summarize,
} from "./check-times.ts";
import { removeTemp, runShort, spawnGroup, tempDir } from "./test-support/test-temp.mjs";

const line = (start, branch, mode, secs, exit, run = "", all = "") =>
  [start, "wt", branch, mode, "why", secs, "10.0", "12.0", exit, run, all].join("\t");

describe("check log summary", () => {
  it("an empty log has no runs", () => {
    const s = summarize("");
    expect(s).toMatchObject({ runs: 0, testFailures: 0, timeBreaches: 0, skipped: 0, byMode: {}, byPrd: {} });
    expect(formatSummary(s)).toBe("Checks: none recorded");
  });

  const log = [
    line("2026-11-20T10:00:00Z", "slice/alpha/1", "full", 600, 0),
    line("2026-11-21T10:00:00Z", "slice/alpha/2", "full", 840, 1),
    line("2026-11-21T11:00:00Z", "prd/beta", "quick", 120, 0, "12", "500"),
    line("2026-11-21T12:00:00Z", "slice/alpha/1", "quick", 60, 0, "3", "500"),
  ].join("\n");

  it("groups a mixed log by mode and by PRD", () => {
    const s = summarize(log);
    expect(s.runs).toBe(4);
    expect(s.testFailures).toBe(1);
    expect(s.totalMinutes).toBeCloseTo(27);
    expect(s.medianMinutes).toBeCloseTo(6); // median of 60, 120, 600, 840 s
    expect(s.byMode.full).toMatchObject({ runs: 2, testFailures: 1 });
    expect(s.byMode.full.medianMinutes).toBeCloseTo(12);
    expect(s.byMode.quick).toMatchObject({ runs: 2, testFailures: 0 });
    expect(s.byPrd.alpha.runs).toBe(3);
    expect(s.byPrd.beta.runs).toBe(1);
    const out = formatSummary(s);
    expect(out).toContain("By mode:");
    expect(out).toContain("By PRD:");
  });

  it("--since leaves out earlier runs", () => {
    const s = summarize(log, { since: "2026-11-21" });
    expect(s.runs).toBe(3);
    expect(s.byMode.full.runs).toBe(1);
    expect(formatSummary(s, { since: "2026-11-21" })).toContain("since 2026-11-21");
    expect(() => summarize(log, { since: "nonsense" })).toThrow(/since/);
  });

  it("skips and counts a malformed line", () => {
    const text = `${log}\nnot a log line\n2026-11-21T12:00:00Z\twt\tb\tfull\twhy\tabc\t1\t1\t0\n`;
    const s = summarize(text);
    expect(s.runs).toBe(4);
    expect(s.skipped).toBe(2);
    expect(formatSummary(s)).toContain("2 malformed lines skipped");
  });

  it("parses the test-file fields, empty for a full run", () => {
    const { runs } = parseLog(log);
    expect(runs[0]).toMatchObject({ filesRun: null, filesAll: null, exit: 0 });
    expect(runs[2]).toMatchObject({ filesRun: 12, filesAll: 500, loadStart: 10, loadEnd: 12 });
  });

  it("parses the seconds waited for the load, none on a line from before the gate", () => {
    const { runs, skipped } = parseLog(
      `${line("2026-11-21T12:00:00Z", "prd/beta", "full", 60, 0)}\t95\n${log}`,
    );
    expect(skipped).toBe(0);
    expect(runs[0]).toMatchObject({ seconds: 60, loadWaited: 95 });
    expect(runs[1].loadWaited).toBeNull();
  });

  it("parses the time gate's verdict and the step times", () => {
    const fields = [...line("2026-11-25T10:00:00Z", "slice/x/2", "quick", 400, 125).split("\t")];
    fields.push("0", "", "", "", "", "fail", "typegen:5,static:80,unit:150,docs:2,tooling:163,bad,x:soon");
    const { runs, skipped } = parseLog(fields.join("\t"));
    expect(skipped).toBe(0);
    expect(runs[0]).toMatchObject({ exit: 125, breach: "", verdict: "fail" });
    expect(runs[0].stepTimes).toEqual([
      { step: "typegen", seconds: 5 },
      { step: "static", seconds: 80 },
      { step: "unit", seconds: 150 },
      { step: "docs", seconds: 2 },
      { step: "tooling", seconds: 163 },
    ]);
  });

  it("still parses a sixteen-field line, with no verdict and no step times", () => {
    const fields = [...line("2026-11-24T10:00:00Z", "prd/x", "slice", 300, 0).split("\t")];
    fields.push("0", "", "", "", "");
    expect(fields).toHaveLength(16);
    const { runs, skipped } = parseLog(fields.join("\t"));
    expect(skipped).toBe(0);
    expect(runs[0]).toMatchObject({ seconds: 300, exit: 0, breach: "", verdict: "", stepTimes: [] });
  });

  it("parses the files that only timed out, none on an eighteen-field line (RISA-3217)", () => {
    const fields = [...line("2026-12-11T10:00:00Z", "slice/x/2", "slice", 300, 1).split("\t")];
    fields.push("0", "unit", "a.test.ts,b.test.ts", "", "", "", "unit:290");
    expect(fields).toHaveLength(18);
    const { runs, skipped } = parseLog(`${fields.join("\t")}\n${[...fields, "b.test.ts"].join("\t")}`);
    expect(skipped).toBe(0);
    expect(runs.map((r) => r.timedOutFiles)).toEqual([[], ["b.test.ts"]]);
  });

  it("reads a gate wait's end loads and rising polls, an unread load as null, none on a twenty-field line (RISA-3935)", () => {
    const fields = [...line("2026-12-14T10:00:00Z", "slice/x/2", "slice", 300, 0).split("\t")];
    fields.push("45", "", "", "", "", "ok", "unit:250", "", "trend");
    expect(fields).toHaveLength(20);
    const text = [fields, [...fields, "78", "83", "4"], [...fields, "unread", "9.5", "0"]]
      .map((f) => f.join("\t"))
      .join("\n");
    const { runs, skipped } = parseLog(text);
    expect(skipped).toBe(0);
    expect(runs.map((r) => r.waitEnd)).toEqual([
      null,
      { load5: 78, load1: 83, risingPolls: 4 },
      { load5: null, load1: 9.5, risingPolls: 0 },
    ]);
    expect(runs[0]).toMatchObject({ loadWaited: 45, loadGate: "trend", verdict: "ok" });
  });

  it("counts failures by step and the most-failed files", () => {
    const failed = (step, files, exit = 1) =>
      [...line("2026-11-22T10:00:00Z", "prd/x", "quick", 60, exit).split("\t"), "0", step, files, ""].join(
        "\t",
      );
    const many = Array.from({ length: 12 }, (_, i) => `f${String(i).padStart(2, "0")}.test.ts`).join(",");
    const text = [
      failed("unit", "a.test.ts,b.test.ts"),
      failed("unit", "a.test.ts"),
      failed("lint", ""),
      failed("integration", many),
      failed("", "ignored.test.ts", 0),
      line("2026-11-20T10:00:00Z", "prd/x", "full", 60, 1),
    ].join("\n");
    const s = summarize(text);
    expect(s.failuresByStep).toEqual([
      { step: "unit", failures: 2 },
      { step: "(not recorded)", failures: 1 },
      { step: "integration", failures: 1 },
      { step: "lint", failures: 1 },
    ]);
    expect(s.topFailedFiles).toHaveLength(10);
    expect(s.topFailedFiles[0]).toEqual({ file: "a.test.ts", failures: 2 });
    expect(s.topFailedFiles.map((x) => x.file)).not.toContain("ignored.test.ts");
    const out = formatSummary(s);
    expect(out).toContain("Test failures by step:");
    expect(out).toContain("Most-failed test files:");
  });

  // An eighteen-field line: the load waited, failed step and files, flaky, stopping limit, verdict, step times.
  const full = (branch, mode, exit, { step = "", files = "", breach = "", verdict = "" } = {}) =>
    [
      ...line("2026-11-25T10:00:00Z", branch, mode, 60, exit).split("\t"),
      "0",
      step,
      files,
      "",
      breach,
      verdict,
      "",
    ].join("\t");

  it("counts test failures, budget stops, silence stops and time breaches apart", () => {
    const text = [
      full("slice/x/1", "slice", 1, { step: "unit", files: "a.test.ts" }),
      full("slice/x/2", "slice", 124, { step: "integration", breach: "budget" }),
      full("prd/y", "quick", 124, { step: "lint", breach: "silence" }),
      full("prd/y", "quick", 125, { verdict: "fail" }),
      full("prd/y", "quick", 0, { verdict: "warn" }),
    ].join("\n");
    const s = summarize(text);
    const one = { testFailures: 1, budgetStops: 1, silenceStops: 1, timeBreaches: 1 };
    expect(s).toMatchObject({ runs: 5, ...one });
    expect(s.byMode.slice).toMatchObject({
      runs: 2,
      testFailures: 1,
      budgetStops: 1,
      silenceStops: 0,
      timeBreaches: 0,
    });
    expect(s.byMode.quick).toMatchObject({
      runs: 3,
      testFailures: 0,
      budgetStops: 0,
      silenceStops: 1,
      timeBreaches: 1,
    });
    expect(s.byPrd.x).toMatchObject({ testFailures: 1, budgetStops: 1 });
    expect(s.byPrd.y).toMatchObject({ silenceStops: 1, timeBreaches: 1 });
    // The stops' and the breach's steps aren't test failures.
    expect(s.failuresByStep).toEqual([{ step: "unit", failures: 1 }]);
    expect(s.topFailedFiles).toEqual([{ file: "a.test.ts", failures: 1 }]);
    const out = formatSummary(s).split("\n");
    expect(out[1]).toMatch(/runs +median m +total m +tests +budget +silence +time$/);
    expect(out[2]).toMatch(/^ {2}all +5 +[\d.]+ +[\d.]+ +1 +1 +1 +1$/);
  });

  it("names each run's kind of failure", () => {
    const run = (exit, breach = "", verdict = "") =>
      parseLog(full("prd/x", "quick", exit, { breach, verdict })).runs[0];
    expect(failureKind(run(0, "", "warn"))).toBeNull();
    expect(failureKind(run(1))).toBe("test");
    expect(failureKind(run(124, "budget"))).toBe("budget");
    expect(failureKind(run(124, "silence"))).toBe("silence");
    expect(failureKind(run(125, "", "fail"))).toBe("time");
  });

  it("names a PRD from the branch, else the worktree", () => {
    expect(prdOf({ branch: "slice/x/3", worktree: "x-3" })).toBe("x");
    expect(prdOf({ branch: "prd/x", worktree: "x" })).toBe("x");
    expect(prdOf({ branch: "", worktree: "odd" })).toBe("odd");
  });
});

describe("check signals", () => {
  const STEPS = "static:20,unit:60";
  /** A run as parseLog gives it, from an eighteen-field line. */
  const run = ({
    branch = "slice/garden/2",
    mode = "quick",
    secs = 100,
    exit = 0,
    filesRun = "",
    filesAll = "",
    step = "",
    failed = "",
    flaky = "",
    breach = "",
    verdict = "ok",
    steps = STEPS,
  } = {}) =>
    parseLog(
      [
        ...line("2026-11-25T10:00:00Z", branch, mode, secs, exit, filesRun, filesAll).split("\t"),
        "0",
        step,
        failed,
        flaky,
        breach,
        verdict,
        steps,
      ].join("\t"),
    ).runs[0];
  const keys = (r) => checkSignals(r).map((s) => s.key);

  it("gives a limit signal for each of budget and silence", () => {
    const budget = checkSignals(run({ exit: 124, breach: "budget", step: "unit", verdict: "" }));
    expect(budget).toMatchObject([{ key: "check-limit:quick", kind: "fault" }]);
    expect(budget[0].what).toContain("budget");
    expect(budget[0].evidence).toContain("unit");
    expect(keys(run({ mode: "slice", exit: 124, breach: "silence", verdict: "" }))).toEqual([
      "check-limit:slice",
    ]);
  });

  it("gives one flake signal per flaky file", () => {
    const out = checkSignals(run({ flaky: "loops/a.test.mjs,loops/b.test.mjs" }));
    expect(out.map((s) => s.key)).toEqual(["flake:loops/a.test.mjs", "flake:loops/b.test.mjs"]);
    expect(out.every((s) => s.kind === "fault")).toBe(true);
    expect(out[0].what).toContain("loops/a.test.mjs");
  });

  it("gives none for an ordinary pass, a slow one, or an ordinary test failure", () => {
    expect(keys(run())).toEqual([]);
    // A slow pass is the time gate's to warn of, in every mode it judges (RISA-1933).
    expect(keys(run({ mode: "slice", secs: 161 }))).toEqual([]);
    expect(keys(run({ mode: "slice", secs: 713, verdict: "warn" }))).toEqual([]);
    expect(keys(run({ secs: 500, exit: 1, step: "unit", failed: "loops/a.test.mjs", verdict: "" }))).toEqual(
      [],
    );
  });

  /** An eighteen-field line with its own start and checkout. */
  const full = (start, checkout, { secs = 100, exit = 0, flaky = "", breach = "", verdict = "ok" } = {}) =>
    [start, checkout, "slice/garden/2", "quick", "why", secs, "1.0", "1.0", exit, "", "", "0"]
      .concat(["", "", flaky, breach, verdict, STEPS])
      .join("\t");
  const judged = (text, identity) => {
    const found = signalRun(parseLog(text).runs, identity);
    return found ? keys(found) : null;
  };

  it("judges its own run by start and checkout when another check's line follows it", () => {
    const mine = full("2026-11-25T10:00:00Z", "garden-2", { flaky: "loops/a.test.mjs" });
    const other = full("2026-11-25T10:01:00Z", "garden-3", { exit: 124, breach: "budget", verdict: "" });
    const log = [mine, other].join("\n");
    expect(judged(log, { start: "2026-11-25T10:00:00Z", checkout: "garden-2" })).toEqual([
      "flake:loops/a.test.mjs",
    ]);
    expect(judged(log, { start: "2026-11-25T10:01:00Z", checkout: "garden-3" })).toEqual([
      "check-limit:quick",
    ]);
    // With no identity, the last line as before.
    expect(judged(log, {})).toEqual(["check-limit:quick"]);
  });

  it("judges the last of two lines with the same start and checkout", () => {
    const id = { start: "2026-11-25T10:00:00Z", checkout: "garden-2" };
    const first = full(id.start, id.checkout);
    const again = full(id.start, id.checkout, { flaky: "loops/b.test.mjs" });
    const after = full("2026-11-25T10:01:00Z", "garden-3");
    expect(judged([first, again, after].join("\n"), id)).toEqual(["flake:loops/b.test.mjs"]);
  });

  it("reports nothing for an identity matching no line", () => {
    const log = full("2026-11-25T10:00:00Z", "garden-2", { exit: 124, breach: "budget", verdict: "" });
    expect(judged(log, { start: "2026-11-25T09:00:00Z", checkout: "garden-2" })).toBeNull();
    expect(judged(log, { start: "2026-11-25T10:00:00Z", checkout: "garden-9" })).toBeNull();
  });
});

// The two cases that start scripts, side by side (RISA-3869).
describe.concurrent("the scripts", () => {
  /**
   * CMD with ARGS in a process group of its own, killed at its end or the case's.
   * @param {{ onTestFinished: (fn: () => void) => void }} context
   * @param {string} cmd @param {string[]} args @param {{ cwd?: string, env: NodeJS.ProcessEnv }} opts
   * @returns {Promise<{ status: number | null, output: string }>}
   */
  const script = ({ onTestFinished }, cmd, args, opts) =>
    new Promise((resolve, reject) => {
      const child = spawnGroup(cmd, args, {
        ...opts,
        stdio: ["ignore", "pipe", "pipe"],
        limit: 60,
        onFinished: onTestFinished,
      });
      let output = "";
      child.stdout?.on("data", (d) => (output += d));
      child.stderr?.on("data", (d) => (output += d));
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, output }));
    });
  const tempFor = (/** @type {{ onTestFinished: (fn: () => void) => void }} */ context) => {
    const dir = tempDir("check-times-");
    context.onTestFinished(() => removeTemp(dir));
    return dir;
  };

  it("signals says nothing for an identity matching no line, and exits 0", async (context) => {
    // A budget stop: a signal, were it the run asked for.
    const run = [
      "2026-11-25T10:00:00Z",
      "garden-2",
      "slice/garden/2",
      "quick",
      "why",
      100,
      "1.0",
      "1.0",
      124,
    ];
    const log = run.concat(["", "", "0", "", "", "", "budget", "", ""]).join("\t");
    expect(
      signalRun(parseLog(log).runs, { start: "2026-11-25T10:00:00Z", checkout: "garden-2" }),
    ).not.toBeNull();
    const file = join(tempFor(context), "check-times.log");
    writeFileSync(file, `${log}\n`);
    const signals = fileURLToPath(new URL("./check-times.ts", import.meta.url));
    const r = await script(
      context,
      process.execPath,
      [signals, "signals", "--log", file, "--start", "2026-11-25T09:00:00Z", "--checkout", "garden-2"],
      { env: { ...process.env, RISA_SIGNAL: "off" } },
    );
    expect(r).toEqual({ status: 0, output: "" });
  });

  it("a failed full check's record lists the files its Vitest runs name as failing, and the load at start and end (RISA-2173)", async (context) => {
    const dir = tempFor(context);
    expect(runShort("git", ["init", "-q", "-b", "prd/alpha", dir]).status).toBe(0);
    const log = join(dir, "check-times.log");
    const load = join(dir, "load");
    writeFileSync(load, "30 31.5 29\n");
    // Two Vitest runs (the hook's tiers), so no one summary adds up: what a full check prints.
    const printed = join(dir, "out");
    writeFileSync(
      printed,
      " FAIL  |unit| loops/a.test.mjs > waits\nError: Test timed out in 5000ms.\n\n Test Files  1 failed | 9 passed (10)\n" +
        " FAIL  |tooling| loops/b.test.mjs > adds\nAssertionError: expected 1 to be 2\n\n Test Files  1 failed | 4 passed (5)\n",
    );
    const checkRun = fileURLToPath(new URL("./check-run.sh", import.meta.url));
    const r = await script(
      context,
      "bash",
      [checkRun, "full", "wave", "--", "sh", "-c", `cat "${printed}"; exit 1`],
      {
        cwd: dir,
        env: {
          ...process.env,
          RISA_CHECK_LOG: log,
          RISA_LOAD_FILE: load,
          RISA_LOAD_GATE: "off",
          RISA_CHECK_POLL: "0.02",
          RISA_CHECK_BUDGET_LOAD: "1",
          RISA_SIGNAL: "off",
        },
      },
    );
    expect(r.status).toBe(1);
    const run = parseLog(readFileSync(log, "utf8")).runs.at(-1);
    expect(run).toMatchObject({
      mode: "full",
      exit: 1,
      failedFiles: ["loops/a.test.mjs", "loops/b.test.mjs"],
    });
    expect(run.loadStart).not.toBeNull();
    expect(run.loadEnd).not.toBeNull();
  });
});
