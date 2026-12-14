// The measure at the tenth lander wave (fix-lander slice 10): measureDue and fileMeasure on a
// temp run log with fake `risa` runners, and the after-landing job's measure part through
// loops/dispatch/lander.ts doJob with the land seam and an in-memory hub. All fictional: a bakery
// project, topics `crust` and `crumb`.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as landSeam from "./lander-land.ts";
import { CHECKPOINT_LINE, fileMeasure, landerTopics, measureDue } from "./lander-measure.ts";
import { newWave, nextSteps, applyResult } from "./lander-plan.ts";
import { readWave, writeWave } from "./lander-store.ts";
import { doJob } from "./lander.ts";
import { appendEvent } from "../landing/run-log.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";

const T0 = Date.parse("2026-12-04T09:00:00.000Z");
const DAY = 86_400_000;

/** A temp run log with N `lander` events of TOPIC(i) on day i (from T0), WAKES(i) wakes. */
function runLog(
  /** @type {number} */ n,
  { topic = (/** @type {number} */ _i) => "crust", wakes = (/** @type {number} */ _i) => 0 } = {},
) {
  const root = testTempDir("lander-measure-");
  const log = join(root, "run-log.jsonl");
  for (let i = 0; i < n; i++)
    appendEvent(
      log,
      "lander",
      { topic: topic(i), wave: i + 1, slices: 2, wakes: wakes(i), exceptions: {}, seconds: 600 },
      { now: new Date(T0 + i * DAY) },
    );
  return { root, log };
}

const events = (/** @type {string} */ log) =>
  readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

/** A fake `risa` runner: cost answers by topic (a number of orchestration messages, or a failing exit). */
function runner(/** @type {Record<string, number | "fail">} */ costs) {
  /** @type {string[][]} */
  const runs = [];
  /** @type {string[]} */
  const reports = [];
  const run = (/** @type {string[]} */ args) => {
    runs.push(args);
    if (args[0] === "cost") {
      const c = costs[args[1]];
      if (c === "fail" || c == null) return { status: 1, stdout: "", stderr: "cost: the hub is down" };
      return {
        status: 0,
        stdout: JSON.stringify({
          topic: args[1],
          lines: [
            { line: "planning", messages: 999, models: {} },
            { line: "orchestration", messages: c, models: {} },
            { line: "slice 1", messages: 500, models: {} },
          ],
          total: { messages: 1499 + c, models: {} },
        }),
        stderr: "",
      };
    }
    if (args[0] === "ask") {
      reports.push(args[args.indexOf("--report") + 1]);
      return { status: 0, stdout: `a${reports.length}\nFiled.\n`, stderr: "" };
    }
    return { status: 0, stdout: "", stderr: "" };
  };
  return { run, runs, reports };
}

describe("measureDue", () => {
  it("is due at ten lander events and no lander-measure, not at nine", () => {
    const lander = { kind: "lander", topic: "crust" };
    expect(measureDue(Array(9).fill(lander))).toBe(false);
    expect(measureDue(Array(10).fill(lander))).toBe(true);
    expect(measureDue([...Array(12).fill(lander), { kind: "lander-measure" }])).toBe(false);
    expect(measureDue([{ kind: "land-end" }, ...Array(10).fill(lander)])).toBe(true);
  });
});

describe("landerTopics", () => {
  it("since is the day the earliest wave started, so a wave crossing midnight keeps its first day", () => {
    const events = [
      {
        kind: "lander",
        topic: "crust",
        time: "2026-12-05T00:20:00.000Z",
        startedAt: "2026-12-04T23:10:00.000Z",
      },
      {
        kind: "lander",
        topic: "crust",
        time: "2026-12-06T10:00:00.000Z",
        startedAt: "2026-12-06T09:00:00.000Z",
      },
      { kind: "lander", topic: "crumb", time: "2026-12-07T08:00:00.000Z" },
    ];
    expect(landerTopics(events).map((t) => [t.topic, t.since])).toEqual([
      ["crust", "2026-12-04"],
      ["crumb", "2026-12-07"],
    ]);
  });
});

describe("fileMeasure", () => {
  it("nine events: not due, nothing filed; ten: one report and one lander-measure event; again: none", () => {
    const { log } = runLog(9, { wakes: (i) => (i === 0 ? 3 : 0) });
    const env = { RISA_RUN_LOG: log };
    const f = runner({ crust: 150 });
    expect(fileMeasure({ run: f.run, env, topic: "crust" }).filed).toBe(false);
    expect(f.runs).toEqual([]);

    appendEvent(log, "lander", { topic: "crust", wave: 10, slices: 1, wakes: 2, exceptions: {}, seconds: 1 });
    expect(fileMeasure({ run: f.run, env, topic: "crust" })).toEqual({
      filed: true,
      said: "measure report a1",
    });
    expect(f.reports).toHaveLength(1);
    const text = f.reports[0];
    expect(text).toContain("crust: 15 orchestrator messages per wave (150 over 10)");
    expect(text).toContain("0.5 wakes per wave");
    expect(text).toContain("Targets: 15 orchestrator messages or fewer");
    expect(text).toContain("8 or fewer per wake");
    expect(text).toContain(CHECKPOINT_LINE);
    expect(f.runs.find((a) => a[0] === "ask")?.slice(0, 3)).toEqual(["ask", "--topic", "crust"]);
    expect(events(log).filter((e) => e.kind === "lander-measure")).toHaveLength(1);

    expect(fileMeasure({ run: f.run, env, topic: "crust" }).filed).toBe(false);
    expect(f.reports).toHaveLength(1);
    expect(events(log).filter((e) => e.kind === "lander-measure")).toHaveLength(1);
  });

  it("two topics: a line each, each cost read from its own first event's day", () => {
    // crumb's first wave is on day 3; crust's on day 0.
    const { log } = runLog(10, { topic: (i) => (i >= 3 && i % 2 === 1 ? "crumb" : "crust") });
    const f = runner({ crust: 60, crumb: 30 });
    fileMeasure({ run: f.run, env: { RISA_RUN_LOG: log }, topic: "crumb" });
    const costs = f.runs.filter((a) => a[0] === "cost");
    expect(costs).toEqual([
      ["cost", "crust", "--json", "--since", "2026-12-04"],
      ["cost", "crumb", "--json", "--since", "2026-12-07"],
    ]);
    const text = f.reports[0];
    expect(text).toContain("crust: 10 orchestrator messages per wave (60 over 6)");
    expect(text).toContain("crumb: 7.5 orchestrator messages per wave (30 over 4)");
  });

  it("a failing cost command still files the report, with the command where the number would be", () => {
    const { log } = runLog(10, { topic: (i) => (i < 5 ? "crust" : "crumb") });
    const f = runner({ crust: "fail", crumb: 40 });
    expect(fileMeasure({ run: f.run, env: { RISA_RUN_LOG: log }, topic: "crust" }).filed).toBe(true);
    const text = f.reports[0];
    expect(text).toContain(
      "crust: messages per wave unknown (`risa cost crust --json --since 2026-12-04` failed)",
    );
    expect(text).toContain("crumb: 8 orchestrator messages per wave (40 over 5)");
    expect(events(log).filter((e) => e.kind === "lander-measure")).toHaveLength(1);
  });

  it("two topics' jobs at once: the second, after the first's claim and before its event, files none", () => {
    const { log } = runLog(10, { topic: (i) => (i < 5 ? "crust" : "crumb") });
    const env = { RISA_RUN_LOG: log };
    const f = runner({ crust: 50, crumb: 40 });
    // crust's job claims, then is overtaken while its report is filing: crumb's job runs whole.
    let second;
    const run = (/** @type {string[]} */ args) => {
      if (args[0] === "ask" && !second) second = fileMeasure({ run: f.run, env, topic: "crumb" });
      return f.run(args);
    };
    expect(fileMeasure({ run, env, topic: "crust" }).filed).toBe(true);
    expect(second?.filed).toBe(false);
    expect(f.reports).toHaveLength(1);
    expect(events(log).filter((e) => e.kind === "lander-measure")).toHaveLength(1);
  });

  it("a job killed after its claim files the report when run again; another topic still files none", () => {
    const { log } = runLog(10);
    const env = { RISA_RUN_LOG: log };
    const f = runner({ crust: 50 });
    const dying = (/** @type {string[]} */ args) => {
      if (args[0] === "ask") throw new Error("killed while filing");
      return f.run(args);
    };
    expect(() => fileMeasure({ run: dying, env, topic: "crust" })).toThrow("killed");
    expect(fileMeasure({ run: f.run, env, topic: "crumb" }).filed).toBe(false);
    expect(fileMeasure({ run: f.run, env, topic: "crust" }).filed).toBe(true);
    expect(f.reports).toHaveLength(1);
  });
});

/** The hub's records.put and records.list, in memory. */
function memoryHub() {
  /** @type {Map<string, { kind: string, key: string, record: string }>} */
  const rows = new Map();
  return (/** @type {string} */ op, /** @type {any} */ a) => {
    if (op === "records.put") {
      rows.set(`${a.kind}\0${a.key}`, { kind: a.kind, key: a.key, record: JSON.stringify(a.record) });
      return { written: true };
    }
    if (op === "records.list")
      return [...rows.values()]
        .filter((r) => r.kind === a.kind)
        .sort((x, y) => (x.key < y.key ? -1 : 1))
        .map((r) => ({ key: r.key, record: JSON.parse(r.record) }));
    throw new Error(`no hub op ${op}`);
  };
}

describe("the after-landing job's measure part", () => {
  /**
   * A crust wave landed, its after-land job (j9) started, on a run log of nine lander
   * events of earlier waves; deps for doJob with the land seam and a fake `risa`.
   */
  function landed() {
    const { root, log } = runLog(9);
    const env = {
      ...process.env,
      RISA_HUB_URL: "",
      RISA_MACHINE_CONFIG: "",
      RISA_MACHINE_NAME: "oven-a",
      RISA_LANDER_DIR: join(root, "lander"),
      RISA_SESSIONS_DIR: join(root, "sessions"),
      RISA_JOBS_DIR: join(root, "jobs"),
      RISA_WATCH_DIR: join(root, "watch"),
      RISA_RUN_LOG: log,
    };
    const hub = { env, dir: join(root, "hub-cache"), log: () => {}, hub: memoryHub() };
    const wave = newWave({
      project: "bakery",
      topic: "crust",
      wave: 10,
      slices: [{ n: 1, id: "BAKE-1", title: "loaf 1" }],
      machine: "oven-a",
      now: T0 + 9 * DAY,
    });
    wave.slices[0].state = "done";
    wave.slices[0].mergeSha = "1111111";
    wave.landing = { ...wave.landing, pr: "PR #7", codex: "clean", landed: true };
    wave.jobs["after-land"] = { id: "j9", lost: 0 };
    writeWave(wave, hub);
    const f = runner({ crust: 120 });
    /** @type {{ crash?: string }} */
    const inject = {};
    let t = T0 + 9 * DAY + 3_600_000;
    const deps = /** @type {any} */ ({
      env,
      now: () => (t += 1000),
      log: () => {},
      mainDir: root,
      project: "bakery",
      machine: "oven-a",
      config: { paths: { plans: "plans" } },
      topicDir: () => join(root, "crust"),
      sliceDir: () => join(root, "gone"),
      landedSha: () => "2222222222",
      run: f.run,
      git: () => ({ status: 0, stdout: "", stderr: "" }),
      hub,
      seams: [landSeam],
      partLockMs: 5_000,
      appendEvent: (/** @type {Parameters<typeof appendEvent>} */ ...a) => {
        const wrote = appendEvent(...a);
        if (inject.crash === "event" && a[1] === "lander") {
          delete inject.crash;
          throw new Error("killed after the lander event's append");
        }
        return wrote;
      },
    });
    const read = () => readWave("bakery", "crust", hub);
    /** The tick reading job j9 ended 0: the record after its step. */
    const tick = () => {
      const w = read();
      const facts = { row: { lander: true }, jobs: { j9: { state: "ended", exit: 0 } }, now: deps.now() };
      const steps = nextSteps(w, facts);
      expect(steps).toHaveLength(1);
      expect(steps[0]).toMatchObject({ kind: "after-land", record: true });
      return applyResult(w, steps[0], {}, deps.now());
    };
    const measureReports = () => f.reports.filter((r) => r.includes(CHECKPOINT_LINE));
    return { log, f, deps, read, tick, inject, measureReports };
  }

  it(
    "files the measure before the record reads landed",
    async () => {
      const x = landed();
      expect(await doJob("crust", "after-land", x.deps)).toBe(0);
      expect(x.read().state).toBe("running");
      expect(x.measureReports()).toHaveLength(1);
      expect(x.measureReports()[0]).toContain("crust: 12 orchestrator messages per wave (120 over 10)");
      const parts = x.read().lines.filter((/** @type {any} */ l) => l.key === "after-land" && l.part);
      expect(parts.map((/** @type {any} */ l) => l.part)).toEqual([
        "report",
        "worktrees",
        "status",
        "save",
        "event",
        "measure",
      ]);
      expect(parts[5].result).toBe("measure report a2");
      expect(events(x.log).at(-2)).toMatchObject({ kind: "lander", wave: 10, startedAt: x.read().startedAt });
      expect(x.tick().state).toBe("landed");
    },
    scaledWait(30_000),
  );

  it(
    "killed before the measure part: the next run files it once, then the record is landed",
    async () => {
      const x = landed();
      x.inject.crash = "event";
      expect(await doJob("crust", "after-land", x.deps)).toBe(1);
      expect(x.measureReports()).toHaveLength(0);
      expect(events(x.log).filter((e) => e.kind === "lander")).toHaveLength(10);
      expect(await doJob("crust", "after-land", x.deps)).toBe(0);
      expect(x.measureReports()).toHaveLength(1);
      expect(events(x.log).filter((e) => e.kind === "lander")).toHaveLength(10);
      expect(events(x.log).filter((e) => e.kind === "lander-measure")).toHaveLength(1);
      expect(await doJob("crust", "after-land", x.deps)).toBe(0);
      expect(x.measureReports()).toHaveLength(1);
      expect(x.tick().state).toBe("landed");
    },
    scaledWait(30_000),
  );
});
