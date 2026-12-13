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
} from "./check-times.mjs";
import { runGroup, testTempDir } from "./test-support/test-temp.mjs";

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
  const kindOf = (b) => (b.startsWith("slice/") ? "slice" : b.startsWith("prd/") ? "prd" : null);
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
  const keys = (r, history = []) => checkSignals(r, history, { kindOf }).map((s) => s.key);
  const like = (n, opts = {}) => Array.from({ length: n }, () => run(opts));

  it("gives a limit signal for each of budget and silence", () => {
    const budget = checkSignals(run({ exit: 124, breach: "budget", step: "unit", verdict: "" }), [], {
      kindOf,
    });
    expect(budget).toMatchObject([{ key: "check-limit:quick", kind: "fault" }]);
    expect(budget[0].what).toContain("budget");
    expect(budget[0].evidence).toContain("unit");
    expect(keys(run({ mode: "slice", exit: 124, breach: "silence", verdict: "" }))).toEqual([
      "check-limit:slice",
    ]);
  });

  it("gives a slow signal past twice the median of 5 like runs", () => {
    const out = checkSignals(run({ secs: 201 }), like(5), { kindOf });
    expect(out).toMatchObject([{ key: "check-slow:quick", kind: "inefficiency" }]);
    expect(out[0].evidence).toContain("median of 100 s");
    // Only the latest 20 like runs count: older fast ones don't pull the median down.
    expect(keys(run({ secs: 300 }), [...like(30, { secs: 10 }), ...like(20, { secs: 200 })])).toEqual([]);
  });

  it("gives no slow signal with 4 like runs, at 1.9 times, or against unlike runs", () => {
    expect(keys(run({ secs: 500 }), like(4))).toEqual([]);
    expect(keys(run({ secs: 190 }), like(5))).toEqual([]);
    expect(keys(run({ secs: 500 }), like(5, { mode: "full" }))).toEqual([]);
    expect(keys(run({ secs: 500 }), like(5, { branch: "prd/garden" }))).toEqual([]);
    expect(keys(run({ secs: 500 }), like(5, { steps: "static:20,unit:60,tooling:30" }))).toEqual([]);
    // Unlike runs among the like ones don't count toward the five.
    expect(keys(run({ secs: 500 }), [...like(4), ...like(3, { mode: "slice" })])).toEqual([]);
  });

  it("gives no slow signal for a partial file set, or for an unjudged (loaded) run", () => {
    expect(keys(run({ secs: 500, filesRun: "4", filesAll: "90" }), like(5))).toEqual([]);
    expect(keys(run({ secs: 500, verdict: "unjudged" }), like(5))).toEqual([]);
    // Nor do partial or loaded runs make up the like runs.
    expect(keys(run({ secs: 500 }), like(5, { filesRun: "4", filesAll: "90" }))).toEqual([]);
    expect(keys(run({ secs: 500 }), like(5, { verdict: "unjudged" }))).toEqual([]);
    // A file set run whole is every file.
    const whole = { filesRun: "90", filesAll: "90" };
    expect(keys(run({ secs: 500, ...whole }), like(5, whole))).toEqual(["check-slow:quick"]);
  });

  it("gives one flake signal per flaky file", () => {
    const out = checkSignals(run({ flaky: "loops/a.test.mjs,loops/b.test.mjs" }), [], { kindOf });
    expect(out.map((s) => s.key)).toEqual(["flake:loops/a.test.mjs", "flake:loops/b.test.mjs"]);
    expect(out.every((s) => s.kind === "fault")).toBe(true);
    expect(out[0].what).toContain("loops/a.test.mjs");
  });

  it("gives none for an ordinary pass or an ordinary test failure", () => {
    expect(keys(run(), like(5))).toEqual([]);
    expect(
      keys(run({ secs: 500, exit: 1, step: "unit", failed: "loops/a.test.mjs", verdict: "" }), like(5)),
    ).toEqual([]);
  });

  /** An eighteen-field line with its own start and checkout. */
  const full = (start, checkout, { secs = 100, exit = 0, flaky = "", breach = "", verdict = "ok" } = {}) =>
    [start, checkout, "slice/garden/2", "quick", "why", secs, "1.0", "1.0", exit, "", "", "0"]
      .concat(["", "", flaky, breach, verdict, STEPS])
      .join("\t");
  const judged = (text, identity) => {
    const found = signalRun(parseLog(text).runs, identity);
    return found ? checkSignals(found.run, found.history, { kindOf }).map((s) => s.key) : null;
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

  it("takes as history only the lines before its own", () => {
    const before = Array.from({ length: 4 }, (_, i) => full(`2026-11-24T0${i}:00:00Z`, "garden-1"));
    const mine = full("2026-11-25T10:00:00Z", "garden-2", { secs: 500 });
    const after = full("2026-11-25T10:01:00Z", "garden-3");
    const id = { start: "2026-11-25T10:00:00Z", checkout: "garden-2" };
    // Four like runs before it: too few, though a fifth follows it.
    expect(judged([...before, mine, after].join("\n"), id)).toEqual([]);
    const found = signalRun(parseLog([...before, mine, after].join("\n")).runs, id);
    expect(found?.history.map((r) => r.worktree)).toEqual(["garden-1", "garden-1", "garden-1", "garden-1"]);
    // Five before it: slow.
    const five = [full("2026-11-23T00:00:00Z", "garden-1"), ...before, mine, after].join("\n");
    expect(judged(five, id)).toEqual(["check-slow:quick"]);
    // The same start twice in one checkout: the last such line.
    const again = full("2026-11-25T10:00:00Z", "garden-2", { flaky: "loops/b.test.mjs" });
    expect(judged([mine, again, after].join("\n"), id)).toEqual(["flake:loops/b.test.mjs"]);
  });

  it("reports nothing for an identity matching no line, and exits 0", () => {
    const log = full("2026-11-25T10:00:00Z", "garden-2", { exit: 124, breach: "budget", verdict: "" });
    expect(judged(log, { start: "2026-11-25T09:00:00Z", checkout: "garden-2" })).toBeNull();
    expect(judged(log, { start: "2026-11-25T10:00:00Z", checkout: "garden-9" })).toBeNull();
    const dir = testTempDir("check-times-signals");
    const file = join(dir, "check-times.log");
    writeFileSync(file, `${log}\n`);
    const script = fileURLToPath(new URL("./check-times.mjs", import.meta.url));
    const r = runGroup(
      process.execPath,
      [script, "signals", "--log", file, "--start", "2026-11-25T09:00:00Z", "--checkout", "garden-2"],
      { encoding: "utf8", limit: 30, env: { ...process.env, RISA_SIGNAL: "off" } },
    );
    expect(r.status).toBe(0);
    expect(`${r.stdout}${r.stderr}`).toBe("");
  });
});

describe("a failed full check's record (RISA-2173)", () => {
  it("lists the files its Vitest runs name as failing, and the load at start and end", () => {
    const dir = testTempDir("check-times-full");
    expect(runGroup("git", ["init", "-q", "-b", "prd/alpha", dir], { limit: 30 }).status).toBe(0);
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
    const script = fileURLToPath(new URL("./check-run.sh", import.meta.url));
    const r = runGroup("bash", [script, "full", "wave", "--", "sh", "-c", `cat "${printed}"; exit 1`], {
      cwd: dir,
      encoding: "utf8",
      limit: 60,
      env: {
        ...process.env,
        RISA_CHECK_LOG: log,
        RISA_LOAD_FILE: load,
        RISA_LOAD_GATE: "off",
        RISA_CHECK_POLL: "0.02",
        RISA_CHECK_BUDGET_LOAD: "1",
        RISA_SIGNAL: "off",
      },
    });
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
