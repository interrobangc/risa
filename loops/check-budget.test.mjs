// check-budget.ts: the check's budget and silence limit from the passing runs
// of its mode and branch kind. Fictional runs only.
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  budgetBasis,
  checkBudget,
  describeBudget,
  expectedSeconds,
  filesThatFit,
  hardLimit,
  localSeconds,
  timeBySteps,
} from "./check-budget.ts";
import { runGroup, runShort, tempDir } from "./test-support/test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;

let n = 0;
/** A run: seconds, then what differs from a passing slice check on a slice branch at load 10. */
const run = (seconds, extra = {}) => ({
  start: new Date(Date.UTC(2026, 10, 1) + n++ * 60_000).toISOString(),
  worktree: "wt",
  branch: "slice/fictional/1",
  mode: "slice",
  reason: "",
  seconds,
  loadStart: 10,
  loadEnd: 10,
  exit: 0,
  ...extra,
});
const runs = (secs, extra) => secs.map((s) => run(s, extra));
const query = { mode: "slice", branch: "slice/other/3", load: 10, ceiling: 1200 };

describe("checkBudget", () => {
  it("is twice the median when that is the larger", () => {
    // median 400 → 800; slowest 500 × 1.2 = 600
    const b = checkBudget(runs([300, 400, 400, 450, 500]), query);
    expect(b).toMatchObject({ budget: 800, samples: 5, medianSeconds: 400, slowestSeconds: 500, scale: 1 });
    expect(b.from).toBe("history");
  });

  it("is the slowest passing run plus 20% when that is the larger", () => {
    // median 320 → 640; slowest 900 × 1.2 = 1080
    expect(checkBudget(runs([300, 310, 320, 330, 900]), query).budget).toBe(1080);
  });

  it("counts only passing runs of the same mode and branch kind, the last 20", () => {
    const mixed = [
      ...runs([100, 100, 100, 100, 100]), // older: pushed out by the last 20
      ...runs(Array(20).fill(400)),
      ...runs([5000, 5000], { exit: 1 }), // failed
      ...runs([5000, 5000], { mode: "quick" }),
      ...runs([5000, 5000], { branch: "prd/fictional" }),
      ...runs([5000], { exit: 124 }), // stopped
    ];
    const b = checkBudget(mixed, query);
    expect(b).toMatchObject({ samples: 20, medianSeconds: 400, slowestSeconds: 400, budget: 800 });
  });

  it("keeps branch kinds apart: a prd check learns from prd branches", () => {
    const all = [...runs(Array(5).fill(300)), ...runs(Array(5).fill(450), { branch: "prd/x" })];
    expect(checkBudget(all, { ...query, branch: "prd/fictional" }).medianSeconds).toBe(450);
    expect(checkBudget(all, { ...query, branch: "slice/a/1" }).medianSeconds).toBe(300);
    // dev, main and bare names are one kind
    const other = runs(Array(5).fill(350), { branch: "dev" });
    expect(checkBudget(other, { ...query, branch: "main" }).samples).toBe(5);
  });

  it("scales up for a load above the samples' usual one, never down, at most three times", () => {
    const base = runs(Array(5).fill(400)); // median 400 → 800, at load 10
    expect(checkBudget(base, { ...query, load: 15 })).toMatchObject({ scale: 1.5, budget: 1200 });
    expect(checkBudget(base, { ...query, load: 12.5, ceiling: 5000 })).toMatchObject({
      scale: 1.25,
      budget: 1000,
    });
    expect(checkBudget(base, { ...query, load: 2 })).toMatchObject({ scale: 1, budget: 800 });
    expect(checkBudget(base, { ...query, load: 90, ceiling: 9000 })).toMatchObject({
      scale: 3,
      budget: 2400,
    });
    expect(checkBudget(base, { ...query, load: null }).scale).toBe(1);
  });

  it("scales the silence limit the same way", () => {
    const base = runs(Array(5).fill(400));
    expect(checkBudget(base, { ...query, silence: 480 }).silence).toBe(480);
    expect(checkBudget(base, { ...query, silence: 480, load: 20 }).silence).toBe(960);
    // no history: against a load of 15
    expect(checkBudget([], { ...query, silence: 480, load: 30 }).silence).toBe(960);
  });

  it("never goes under the floor", () => {
    expect(checkBudget(runs([60, 60, 70, 80, 90]), query).budget).toBe(600);
    expect(checkBudget(runs([60, 60, 70, 80, 90]), { ...query, floor: 300 }).budget).toBe(300);
  });

  it("never goes over the hard limit, even when the floor would", () => {
    expect(checkBudget(runs([900, 1000, 1100, 1200, 1300]), query).budget).toBe(1200);
    expect(checkBudget(runs([60, 60, 70, 80, 90]), { ...query, ceiling: 2 }).budget).toBe(2);
  });

  it("uses the hard limit with under five samples", () => {
    const b = checkBudget(runs([100, 100, 100, 100]), query);
    expect(b).toMatchObject({ budget: 1200, samples: 4, from: "hard limit" });
    expect(checkBudget([], query)).toMatchObject({ budget: 1200, samples: 0, medianSeconds: null });
  });
});

describe("checkBudget with the steps the check will run (RISA-1073)", () => {
  /** Times for steps, `{ step: seconds }`, as the log's stepTimes. */
  const times = (o) => Object.entries(o).map(([step, seconds]) => ({ step, seconds }));
  // Fast slice runs of the project's check alone, then slower ones that ran the tooling step too.
  const fast = runs([12, 14, 15, 15, 16, 18], { stepTimes: times({ check: 14 }) });
  const slow = runs([300, 320, 340, 360, 400], { stepTimes: times({ check: 15, tooling: 300 }) });
  const log = [...fast, ...slow];

  it("gives a check that will run the tooling step a budget from the runs that ran it", () => {
    const b = checkBudget(log, { ...query, steps: ["check", "tooling"] });
    // median 340 → 680; slowest 400 × 1.2 = 480
    expect(b).toMatchObject({ samples: 5, medianSeconds: 340, budget: 680, from: "history" });
    expect(b.steps).toEqual(["check", "tooling"]);
  });

  it("keeps the fast budget for a check without it", () => {
    const b = checkBudget(log, { ...query, steps: ["check"] });
    expect(b).toMatchObject({ samples: 6, medianSeconds: 15, budget: 600, from: "history" });
  });

  it("matches steps in any order, leaving a project hook's own step names out", () => {
    const own = runs([200, 200, 210, 220, 230], { stepTimes: times({ lint: 9, check: 20, tooling: 150 }) });
    const b = checkBudget(own, { ...query, steps: ["tooling", "check"] });
    expect(b).toMatchObject({ samples: 5, medianSeconds: 210 });
  });

  it("falls back to the hard limit with too few runs of those steps, as before", () => {
    const few = [...fast, ...slow.slice(0, 4)];
    expect(checkBudget(few, { ...query, steps: ["check", "tooling"] })).toMatchObject({
      budget: 1200,
      samples: 4,
      from: "hard limit",
    });
    // runs logged before check-hook.sh timed its own steps (only `tooling`, or none) match no check's
    const old = [
      ...runs(Array(5).fill(15)),
      ...runs(Array(5).fill(14), { stepTimes: times({ tooling: 0 }) }),
    ];
    expect(checkBudget(old, { ...query, steps: ["check", "tooling"] }).samples).toBe(0);
    expect(checkBudget(old, { ...query, steps: ["static", "unit", "tooling"] }).samples).toBe(0);
  });

  it("counts runs of any steps when none are given", () => {
    expect(checkBudget(log, query)).toMatchObject({ samples: 11, steps: null });
    expect(checkBudget(log, { ...query, steps: [] }).samples).toBe(11);
  });

  it("names the steps in its line", () => {
    const at = { mode: "slice", branch: "slice/x/1" };
    expect(describeBudget(checkBudget(log, { ...query, steps: ["check", "tooling"] }), at)).toMatch(
      /^Check budget 11m20s \(from 5 passing slice runs on slice branches that ran check, tooling, median 5m40s/,
    );
    expect(describeBudget(checkBudget([], { ...query, steps: ["check", "tooling"] }), at)).toMatch(
      /the hard limit: 0 passing slice run\(s\) on slice branches that ran check, tooling, under the 5 it needs/,
    );
  });
});

describe("checkBudget with the test files the check will run (RISA-1462)", () => {
  // Ten-file runs at about a second a file: a budget at the floor.
  const ten = [9, 10, 10, 11, 12].map((s) => run(s, { filesRun: 10 }));

  it("grows to twice the files at the samples' median seconds a file", () => {
    const b = checkBudget(ten, { ...query, files: 310 });
    expect(b).toMatchObject({ files: 310, rate: 1, from: "history" });
    expect(b.budget).toBeGreaterThanOrEqual(620);
    expect(b.budget).toBe(620);
  });

  it("stays within the hard limit", () => {
    expect(checkBudget(ten, { ...query, files: 3000 }).budget).toBe(1200);
    expect(checkBudget(ten, { ...query, files: 3000, ceiling: 900 }).budget).toBe(900);
  });

  it("keeps the history's budget for as few files as the samples ran, and without a count", () => {
    expect(checkBudget(ten, { ...query, files: 10 }).budget).toBe(600);
    expect(checkBudget(ten, query)).toMatchObject({ budget: 600, files: null });
    expect(checkBudget(ten, { ...query, files: 10 }).budget).toBe(checkBudget(ten, query).budget);
  });

  it("learns its rate only from samples that logged their files, and needs one", () => {
    const mixed = [...ten, ...runs([300, 300], { filesRun: 0 }), ...runs([300, 300])];
    expect(checkBudget(mixed, { ...query, files: 310 }).rate).toBe(1);
    const none = runs([9, 10, 10, 11, 12]);
    expect(checkBudget(none, { ...query, files: 310 })).toMatchObject({ budget: 600, rate: null });
  });

  it("names the count in its line and its basis", () => {
    const at = { mode: "slice", branch: "slice/x/1" };
    const b = checkBudget(ten, { ...query, files: 310 });
    expect(describeBudget(b, at)).toMatch(
      /, 1\.0 s a test file\); silence limit 8m00s; 310 test files to run\.$/,
    );
    expect(budgetBasis(b)).toBe("budget 620 s from history; 310 files to run");
    expect(budgetBasis(checkBudget([], query))).toBe("budget 1200 s from hard limit");
    expect(describeBudget(checkBudget(ten, query), at)).not.toMatch(/files to run|a test file/);
  });
});

describe("filesThatFit (RISA-3535)", () => {
  const ten = runs([90, 100, 100, 110, 120], { filesRun: 10 }); // 10 s a file, at load 10

  it("is the hard limit over the samples' seconds a file, scaled for the load", () => {
    expect(filesThatFit(ten, query)).toMatchObject({ files: 120, scale: 1 });
    expect(filesThatFit(ten, { ...query, load: 25 })).toMatchObject({ files: 48, scale: 2.5 });
  });

  it("fits the time gate's cutoff when it is below the hard limit, the hard limit else (RISA-3835)", () => {
    expect(filesThatFit(ten, query, 360)).toMatchObject({ files: 36, limit: 360, by: "cutoff" });
    expect(filesThatFit(ten, { ...query, load: 20 }, 360)).toMatchObject({ files: 18 });
    expect(filesThatFit(ten, query, 3600)).toMatchObject({ files: 120, limit: 1200, by: "hard" });
  });

  it("rates a file by its tests' seconds, the static step and the unlogged seconds counted once (RISA-4568, RISA-4471)", () => {
    const stepTimes = [
      { step: "static", seconds: 300 },
      { step: "unit", seconds: 60 },
    ];
    const two = runs(Array(5).fill(380), { filesRun: 2, stepTimes });
    const q = { ...query, steps: ["static", "unit"] };
    expect(checkBudget(two, { ...q, files: 8 })).toMatchObject({ rate: 30, fixed: 320, budget: 1120 });
    const files = Array.from({ length: 40 }, (_, i) => `loops/new-${i}.test.mjs`);
    for (const picks of [null, { must: [], rest: files, seconds: {} }]) {
      // 300 s static and 20 no step logged, then 30 s a file, all doubled at twice the load
      expect(filesThatFit(two, q, 420, picks)).toMatchObject({ files: 3, rate: 30, over: false });
      expect(filesThatFit(two, { ...q, load: 20 }, null, picks)).toMatchObject({ files: 9 });
    }
    const must = files.slice(0, 5); // 150 s of tests pass 420 s only with the fixed part
    expect(filesThatFit(two, q, 420, { must, rest: [], seconds: {} })).toMatchObject({ over: true });
  });

  it("says nothing with too few samples that logged their files, or an unread load", () => {
    expect(filesThatFit([...ten.slice(1), ...runs([100, 100])], query)).toBeNull();
    expect(filesThatFit(ten, { ...query, load: null })).toBeNull();
    expect(filesThatFit(ten, { ...query, load: 0 })).toBeNull();
  });
});

describe("filesThatFit by the picked files' own seconds (RISA-3839)", () => {
  const ten = runs([90, 100, 100, 110, 120], { filesRun: 10 }); // 10 s a file locally, at load 10
  // CI's table: a median of 2 s a file, so 5 s locally a CI second; the picked files take 3 s
  // there (15 s here), slower than the median.
  const slow = Array.from({ length: 40 }, (_, i) => `loops/slow-${i}.test.mjs`);
  const seconds = {
    ...Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`loops/quick-${i}.test.mjs`, 2])),
    ...Object.fromEntries(slow.map((f) => [f, 3])),
  };
  const local = localSeconds(seconds, 10);
  /** The seconds the first N picked files take at SCALE. */
  const spent = (picks, n, scale) =>
    [...picks.must, ...picks.rest].slice(0, n).reduce((s, f) => s + local(f) * scale, 0);

  it("scales a file's CI seconds by the samples' rate over the table's median, the rate for one it lacks", () => {
    expect(local("loops/slow-0.test.mjs")).toBe(15);
    expect(local("loops/quick-0.test.mjs")).toBe(10);
    expect(local("loops/unknown.test.mjs")).toBe(10);
    expect(localSeconds({ ...seconds, "loops/skipped.test.mjs": 0 }, 10)("loops/skipped.test.mjs")).toBe(10);
    expect(localSeconds({}, 10)("loops/slow-0.test.mjs")).toBe(10);
  });

  it("takes fewer files than count times the median when the picked are slower, staying under the cutoff at the load", () => {
    const picks = { must: slow.slice(0, 2), rest: slow.slice(2), seconds };
    for (const [load, scale] of [
      [10, 1],
      [20, 2],
    ]) {
      const byCount = filesThatFit(ten, { ...query, load }, 360);
      const f = filesThatFit(ten, { ...query, load }, 360, picks);
      expect(f).toMatchObject({ limit: 360, by: "cutoff", scale });
      expect(f.files).toBeLessThan(byCount.files);
      expect(spent(picks, f.files, scale)).toBeLessThanOrEqual(360);
      expect(spent(picks, f.files + 1, scale)).toBeGreaterThan(360);
    }
    expect(filesThatFit(ten, query, 360, picks)).toMatchObject({ files: 24 });
    expect(filesThatFit(ten, { ...query, load: 20 }, 360, picks)).toMatchObject({ files: 12 });
  });

  it("estimates a file the table lacks at the median rate", () => {
    const unknown = Array.from({ length: 50 }, (_, i) => `loops/new-${i}.test.mjs`);
    expect(filesThatFit(ten, query, 360, { must: [], rest: unknown, seconds })).toMatchObject({ files: 36 });
    // 10 s for the unknown Check file, then 15 s each: 23 of the rest.
    const mixed = { must: ["loops/new-0.test.mjs"], rest: slow, seconds };
    expect(filesThatFit(ten, query, 360, mixed)).toMatchObject({ files: 24 });
  });

  it("keeps the files the check must run, whatever they cost, and adds the rest in order while they fit", () => {
    const must = slow.slice(0, 30); // 450 s
    expect(filesThatFit(ten, query, 360, { must, rest: slow.slice(30), seconds })).toMatchObject({
      files: 30,
    });
    // the first of the rest passing the cutoff stops it, though a cheaper one follows
    const rest = [...slow.slice(0, 23), "loops/big.test.mjs", "loops/quick-0.test.mjs"];
    const big = { ...seconds, "loops/big.test.mjs": 100 };
    expect(filesThatFit(ten, query, 360, { must: [], rest, seconds: big })).toMatchObject({ files: 23 });
  });

  it("past the hard limit keeps the Check files and the changed tests that fit it, cheapest first (RISA-4640)", () => {
    const [big, ...rest] = slow;
    const times = { ...seconds, [big]: 100 }; // 500 s locally
    const must = [slow[39], big, ...slow.slice(1, 39)]; // 15 + 500 + 38 × 15 s
    const at = (ceiling, checks) =>
      filesThatFit(ten, { ...query, ceiling }, 360, { must, rest, seconds: times, checks });
    // within the hard limit, past the cutoff: all of them
    expect(at(1200, 1)).toMatchObject({ files: 40, limit: 360, by: "cutoff", over: true, left: [] });
    // 1000 s: the costly one, first of the changed, is the one left out
    expect(at(1000, 1)).toMatchObject({ files: 39, limit: 1000, by: "hard", over: true, left: [big] });
    // the Check files alone past it: they run, and nothing else
    expect(at(10, 2)).toMatchObject({ files: 2, left: slow.slice(1, 39) });
    // no Check file: still one test
    expect(at(10, 0)?.files).toBe(1);
  });

  it("shrinks nothing with too few samples, as now", () => {
    const few = [...ten.slice(1), ...runs([100, 100])];
    expect(filesThatFit(few, query, 360, { must: [], rest: slow, seconds })).toBeNull();
    expect(filesThatFit(ten, { ...query, load: null }, 360, { must: [], rest: slow, seconds })).toBeNull();
  });

  it("is the CLI's --fit given --repo, --must and --rest", () => {
    const root = realpathSync(tempDir("check-budget-fit-"));
    try {
      const log = join(root, "log");
      const line = ["2026-11-01T10:00:00Z", "wt", "slice/x/1", "slice", "", "100", "10", "10", "0", "10"];
      writeFileSync(log, `${line.join("\t")}\n`.repeat(5));
      mkdirSync(join(root, "ci"));
      writeFileSync(join(root, "ci/test-times.json"), JSON.stringify({ files: seconds }));
      const fit = (...more) =>
        runShort(
          "node",
          [join(HERE, "check-budget.ts"), "--fit", "1", "--mode", "slice", "--branch", "slice/y/2"].concat([
            "--log",
            log,
            "--load",
            "10",
            ...more,
          ]),
          {
            encoding: "utf8",
            env: { ...process.env, RISA_CHECK_LIMIT: "" },
          },
        ).stdout.trim();
      const [byCount, rate, scale, limit] = fit().split(" ");
      expect([rate, scale]).toEqual(["10.0", "1.00"]);
      const files = Number(limit) / 10;
      expect(byCount).toBe(String(files));
      const own = fit("--repo", root, "--must", slow[0], "--rest", slow.slice(1).join(" ")).split(" ");
      expect(own[0]).toBe(String(Math.min(40, Math.floor(Number(limit) / 15))));
      expect(own.slice(1)).toEqual([rate, scale, limit, expect.stringMatching(/^(hard|cutoff)$/), "0"]);
      // the --must files alone past the limit: over (RISA-3932)
      expect(fit("--repo", root, "--must", slow.join(" ")).split(" ").at(-1)).toBe("1");
      // past the hard limit, those that don't fit it are named after it (RISA-4640)
      const many = Array.from({ length: 90 }, (_, i) => `loops/new-${i}.test.mjs`);
      const past = fit("--repo", root, "--must", [...slow, ...many].join(" "), "--checks", "40").split(" ");
      expect([past[0], past[3], ...past.slice(4, 6)]).toEqual(["100", "1200", "hard", "1"]);
      expect(past.slice(6)).toEqual(many.slice(60));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("hardLimit", () => {
  it("is 20 minutes for slice and quick checks, 40 for full, or RISA_CHECK_LIMIT", () => {
    expect(hardLimit("slice", {})).toBe(1200);
    expect(hardLimit("quick", {})).toBe(1200);
    expect(hardLimit("full", {})).toBe(2400);
    expect(hardLimit("full", { RISA_CHECK_LIMIT: "90" })).toBe(90);
    expect(hardLimit("full", { RISA_CHECK_LIMIT: "soon" })).toBe(2400);
  });
});

describe("describeBudget", () => {
  it("says where the budget came from", () => {
    const at = { mode: "slice", branch: "slice/x/1" };
    expect(describeBudget(checkBudget(runs(Array(5).fill(400)), { ...query, load: 15 }), at)).toBe(
      "Check budget 20m00s (from 5 passing slice runs on slice branches, median 6m40s, slowest 6m40s, ×1.50 for the load); silence limit 12m00s.",
    );
    expect(describeBudget(checkBudget([], query), at)).toMatch(
      /^Check budget 20m00s \(the hard limit: 0 passing slice run\(s\) on slice branches, under the 5 it needs\)/,
    );
  });
});

describe("check-budget.ts CLI", () => {
  const root = realpathSync(tempDir("check-budget-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const cli = (args, env = {}) =>
    spawnSync("node", [join(HERE, "check-budget.ts"), ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        RISA_CHECK_LIMIT: "",
        RISA_CHECK_SILENCE: "",
        RISA_CHECK_BUDGET_FLOOR: "",
        ...env,
      },
    });

  it("prints the two limits, then the description, from the log", () => {
    const log = join(root, "log");
    const line = (secs) =>
      ["2026-11-01T10:00:00Z", "wt", "prd/x", "full", "", secs, "10", "10", "0"].join("\t");
    writeFileSync(log, [700, 800, 800, 900, 1000].map(line).join("\n") + "\n");
    const r = cli(["--mode", "full", "--branch", "prd/y", "--log", log, "--load", "10"]);
    expect(r.status).toBe(0);
    const [limits, said] = r.stdout.trim().split("\n");
    expect(limits).toBe("1600 480");
    expect(said).toMatch(/^Check budget 26m40s \(from 5 passing full runs on prd branches/);
  });

  it("learns only from runs of the steps --steps names", () => {
    const log = join(root, "steps-log");
    const line = (secs, steps) =>
      [
        "2026-11-01T10:00:00Z",
        "wt",
        "slice/x/1",
        "slice",
        "",
        secs,
        "10",
        "10",
        "0",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "ok",
        steps,
      ].join("\t");
    const fast = [12, 14, 15, 15, 16].map((s) => line(s, "check:12"));
    const slow = [300, 320, 340, 360, 400].map((s) => line(s, "check:14,tooling:290"));
    writeFileSync(log, [...fast, ...slow].join("\n") + "\n");
    const at = (steps) =>
      cli(["--mode", "slice", "--branch", "slice/y/2", "--log", log, "--load", "10", "--steps", steps])
        .stdout.trim()
        .split("\n");
    expect(at("check,tooling")[0]).toBe("680 480");
    expect(at("check")[0]).toBe("600 480");
    // no steps: all ten count, and the fast ones hold it at the floor
    expect(at("")).toEqual([
      "600 480",
      expect.stringMatching(/\(from 10 passing slice runs on slice branches, median/),
      "budget 600 s from history",
    ]);
  });

  it("grows with --files, from runs that logged their test files, and prints the basis", () => {
    const log = join(root, "files-log");
    const line = (secs) =>
      ["2026-11-01T10:00:00Z", "wt", "slice/x/1", "slice", "", secs, "10", "10", "0", "10", "300"].join("\t");
    writeFileSync(log, [9, 10, 10, 11, 12].map(line).join("\n") + "\n");
    const at = (...more) =>
      cli(["--mode", "slice", "--branch", "slice/y/2", "--log", log, "--load", "10", ...more])
        .stdout.trim()
        .split("\n");
    expect(at("--files", "310")).toEqual([
      "620 480",
      expect.stringMatching(/; 310 test files to run\.$/),
      "budget 620 s from history; 310 files to run",
    ]);
    expect(at("--files", "10")[0]).toBe("600 480");
    expect(at()).toEqual(["600 480", expect.not.stringMatching(/files to run/), "budget 600 s from history"]);
    expect(at("--files", "")[0]).toBe("600 480");
  });

  it("falls back to the hard limit with no log, and takes the settings from env", () => {
    const r = cli(["--mode", "quick", "--branch", "dev", "--log", join(root, "none"), "--load", "1"], {
      RISA_CHECK_LIMIT: "300",
      RISA_CHECK_SILENCE: "60",
    });
    expect(r.stdout.split("\n")[0]).toBe("300 60");
  });
});

describe("expectedSeconds (the check lease's queue, RISA-1516)", () => {
  const q = { mode: "slice", branch: "slice/short/4", worktree: "short-4" };
  it("is the median of the same topic's passing runs when it has two, else of all with three", () => {
    const long = runs([300, 320, 340], { branch: "slice/long/1" });
    expect(expectedSeconds(long, q)).toBe(320);
    expect(expectedSeconds([...long, ...runs([60, 80], { branch: "slice/short/2" })], q)).toBe(70);
    expect(expectedSeconds(runs([60, 80], { exit: 1, branch: "slice/short/2" }), q)).toBeNull();
  });
  it("with no time of its own is the recorded checks' of its kind: its mode and branch kind, else its mode (RISA-4218)", () => {
    const tooling = { stepTimes: [{ step: "tooling", seconds: 100 }] };
    const other = runs([300, 320], { branch: "slice/long/1", ...tooling });
    const prd = runs([900], { branch: "prd/long" });
    expect(expectedSeconds([...other, ...prd], { ...q, steps: ["static"] })).toBe(310);
    expect(expectedSeconds(prd, { ...q, steps: ["static"] })).toBe(900);
    expect(expectedSeconds(runs([900], { mode: "full" }), q)).toBeNull();
  });
  it("is at least the samples' seconds a test file times the files to run", () => {
    const r = runs([60, 80], { branch: "slice/short/2", filesRun: 10 });
    expect(expectedSeconds(r, { ...q, files: 40 })).toBe(280);
    expect(expectedSeconds(r, { ...q, files: 2 })).toBe(70);
  });
  it("with three samples that logged their test files, is the median of the five nearest in files (RISA-1614)", () => {
    const steps = (s) => [
      { step: "static", seconds: 20 },
      { step: "unit", seconds: s - 20 },
    ];
    const big = [300, 310, 320, 330, 340, 350, 360].map((s, i) =>
      run(s, { branch: `slice/big/${i}`, filesRun: 50, stepTimes: steps(s) }),
    );
    const small = [40, 50, 60, 70].map((s, i) =>
      run(s, { branch: `slice/small/${i}`, filesRun: 5, stepTimes: steps(s) }),
    );
    const all = [...big, ...small];
    const sq = { ...q, steps: ["static", "unit"] };
    // all slice checks' median is long; the nearest five (four of 5 files, one of 50) are short
    expect(expectedSeconds(all, sq)).toBe(310);
    expect(expectedSeconds(all, { ...sq, files: 6 })).toBe(60);
    expect(expectedSeconds(all, { ...sq, files: 50 })).toBe(340);
    // the newest of equally near ones; past the largest sample, scaled by the files
    expect(expectedSeconds(all, { ...sq, files: 100 })).toBe(680);
    // no files to run counts as one
    expect(expectedSeconds(all, { ...sq, files: 0 })).toBe(60);
  });
});

describe("timeBySteps (RISA-4217)", () => {
  it("gives a stop in the unit step the seconds its static step took, and the script that took them", () => {
    // The stalled run: a 600 s budget passed "in the unit step" after a 516 s static step.
    const line = timeBySteps({
      times: "516 static\n",
      scripts: "38 format:check\n440 lint\n1 docs:headings\n0 lines:check\n4 typecheck\n",
      step: "unit",
      total: 603,
    });
    expect(line).toMatch(
      /static 516 s \(lint 440 s, format:check 38 s, typecheck 4 s\); unit 87 s, stopped in it/,
    );
  });

  it("is the CLI's --spent, a missing scripts file read as none", () => {
    const dir = tempDir("check-budget-spent-");
    writeFileSync(join(dir, "times"), "70 static\n21 unit\n");
    const r = runGroup(
      process.execPath,
      [
        join(HERE, "check-budget.ts"),
        "--spent",
        join(dir, "times"),
        "--scripts",
        join(dir, "none"),
        "--step",
        "tooling",
        "--total",
        "600",
      ],
      { encoding: "utf8", limit: 60 },
    );
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/static 70 s; unit 21 s; tooling 509 s, stopped in it/);
  });
});
