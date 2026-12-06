import { describe, expect, it } from "vitest";
import { churnByTopic } from "./cost-churn.mjs";

// A check log line: start, worktree, branch, mode, reason, seconds, load start,
// load end, exit, files run, files all, load waited, failed step, failed files,
// flaky files, breach, verdict, step times.
const check = (start, branch, exit, { flaky = "", breach = "", verdict = "" } = {}) =>
  [
    start,
    "wt",
    branch,
    "quick",
    "r",
    "60",
    "1",
    "1",
    String(exit),
    "",
    "",
    "",
    "",
    "",
    flaky,
    breach,
    verdict,
    "",
  ].join("\t");
const ev = (fields) => JSON.stringify(fields);

describe("churnByTopic", () => {
  it("splits check failures by kind, counts a passing run with flaky files as flaky, drops topicless runs", () => {
    const checkLog = [
      check("2026-12-02T10:00:00Z", "slice/alpha/1", 1),
      check("2026-12-02T11:00:00Z", "slice/alpha/1", 1, { breach: "budget" }),
      check("2026-12-02T12:00:00Z", "prd/alpha", 1, { breach: "silence" }),
      check("2026-12-02T13:00:00Z", "slice/alpha/2", 1, { verdict: "fail" }),
      check("2026-12-02T14:00:00Z", "slice/alpha/2", 0, { flaky: "a.test.mjs" }),
      check("2026-12-02T15:00:00Z", "slice/alpha/2", 0),
      check("2026-12-02T16:00:00Z", "main", 1),
      check("2026-12-02T17:00:00Z", "scratch", 0, { flaky: "b.test.mjs" }),
    ].join("\n");
    const out = churnByTopic({ checkLog, runLog: "" });
    expect(Object.keys(out)).toEqual(["alpha"]);
    expect(out.alpha.checks).toEqual({ runs: 6, test: 1, budget: 1, silence: 1, time: 1, flaky: 1 });
  });

  it("counts landings, refusals by the summarize rule, and flake reruns", () => {
    const runLog = [
      ev({
        time: "2026-12-02T10:00:00Z",
        kind: "land-end",
        topic: "beta",
        landed: false,
        exit: 1,
        seconds: 5,
      }),
      ev({ time: "2026-12-02T11:00:00Z", kind: "land-end", topic: "beta", landed: true, exit: 0, reruns: 1 }),
      ev({ time: "2026-12-02T12:00:00Z", kind: "land-end", topic: "beta", landed: false, exit: 0 }),
    ].join("\n");
    expect(churnByTopic({ runLog }).beta.landings).toEqual({ runs: 3, refused: 1, flakeReruns: 1 });
  });

  it("counts CI runs, red ones and reruns; skips a topicless browser flake", () => {
    const runLog = [
      ev({
        time: "2026-12-02T10:00:00Z",
        kind: "ci-verdict",
        topic: "gamma",
        verdict: "green",
        reran: false,
      }),
      ev({ time: "2026-12-02T11:00:00Z", kind: "ci-verdict", topic: "gamma", verdict: "file", reran: false }),
      ev({ time: "2026-12-02T12:00:00Z", kind: "ci-verdict", topic: "gamma", verdict: "green", reran: true }),
      ev({ time: "2026-12-02T13:00:00Z", kind: "browser", topic: "gamma", check: "x", result: "flaky" }),
      ev({ time: "2026-12-02T14:00:00Z", kind: "browser", check: "x", result: "flaky" }),
    ].join("\n");
    const out = churnByTopic({ runLog });
    expect(Object.keys(out)).toEqual(["gamma"]);
    expect(out.gamma.ci).toEqual({ runs: 3, red: 1, reruns: 1 });
    expect(out.gamma.checks.flaky).toBe(1);
  });

  it("keeps only lines inside since/until by UTC day, inclusive", () => {
    const checkLog = [
      check("2026-12-01T23:59:00Z", "slice/d/1", 1),
      check("2026-12-02T00:00:00Z", "slice/d/1", 1),
      check("2026-12-03T23:59:00Z", "slice/d/1", 1),
      check("2026-12-04T00:00:00Z", "slice/d/1", 1),
    ].join("\n");
    const runLog = [
      ev({ time: "2026-12-01T12:00:00Z", kind: "ci-verdict", topic: "d", verdict: "file" }),
      ev({ time: "2026-12-03T12:00:00Z", kind: "ci-verdict", topic: "d", verdict: "file" }),
      ev({ time: "2026-12-04T12:00:00Z", kind: "land-end", topic: "d", landed: false, exit: 1 }),
    ].join("\n");
    const out = churnByTopic({ checkLog, runLog, since: "2026-12-02", until: "2026-12-03" });
    expect(out.d.checks.test).toBe(2);
    expect(out.d.ci.runs).toBe(1);
    expect(out.d.landings.runs).toBe(0);
  });

  it("gives {} for empty logs", () => {
    expect(churnByTopic({ runLog: "", checkLog: "" })).toEqual({});
  });
});
