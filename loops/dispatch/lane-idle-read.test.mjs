// The idle lane's reading (step-lane-idle.ts readLanes) on a temp sessions folder: no real session,
// no dispatcher, the landing journal stood in for. Every topic and session is made up.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../config/config.ts";
import { HANDED } from "../test-support/dispatch-calls.ts";
import { removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { heartbeatEvent } from "../sessions/heartbeat-event.ts";
import { laneWaits } from "./live-work.ts";
import { readLanes } from "./step-lane-idle.ts";

const NOW = Date.parse("2027-01-15T03:00:00Z");
const MIN = 60_000;
const ago = (/** @type {number} */ min) => new Date(NOW - min * MIN).toISOString();

describe("readLanes", () => {
  /** @type {string} */ let dir;
  beforeAll(() => {
    dir = tempDir("lane-idle-");
    mkdirSync(join(dir, "sessions"), { recursive: true });
  });
  afterAll(() => removeTemp(dir));

  /** A session's own heartbeat: its last event MIN minutes ago, RUNNING its unfinished calls. */
  const beat = (
    /** @type {string} */ name,
    /** @type {number} */ pid,
    /** @type {number} */ min,
    running = {},
    more = {},
    file = String(pid),
  ) => {
    const folder = join(dir, ".heartbeat", name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, `${file}.json`),
      JSON.stringify({
        ...{ session: name, pid, running, firstAt: ago(200), lastEnd: ago(min), stoppedAt: ago(min) },
        ...more,
      }),
    );
  };
  const record = (/** @type {string} */ topic, /** @type {number} */ pid, more = {}) => ({
    name: `prd-${topic}`,
    live: true,
    record: { pid, kind: "prd", topic, managed: true, auto: true, started: ago(300), ...more },
  });
  /** @param {any[]} records @param {object} [pick] @param {(b: string) => boolean} [lands] @param {Map<number, any>} [table] @param {string} [jobs] @param {(line: string) => void} [say] */
  const read = (
    records,
    pick = {},
    lands = () => false,
    table = new Map(),
    jobs = join(dir, "jobs"),
    say = () => {},
  ) => {
    const g = {
      records,
      processes: () => table,
      facts: { now: NOW, rows: [], asks: [], worktrees: [], laneWaits: [], ...pick },
    };
    const p = { main: dir, loops: dir, sessions: join(dir, "sessions"), state: join(dir, "state.json") };
    const facts = /** @type {any} */ ({
      p,
      g,
      env: { RISA_JOBS_DIR: jobs },
      every: 60,
      handed: HANDED,
    });
    return readLanes(facts, 5 * MIN, say, lands);
  };

  it("takes a standing lane as idle only when its items can be read and none is claimed (RISA-5272)", () => {
    beat("prd-fixes", 21, 20);
    const flags = ["standing"];
    const rows = [{ topic: "fixes", state: "running", flags, waiting: 0 }];
    /** @type {string[]} */ const said = [];
    const lane = () =>
      read([record("fixes", 21)], { rows }, undefined, undefined, undefined, (line) => said.push(line))[0];
    const idle = () => lane().standingIdle;
    const file = join(dir, loadConfig().config.paths.backlog);
    mkdirSync(join(file, ".."), { recursive: true });
    const item = (/** @type {string} */ owner) =>
      writeFileSync(
        file,
        `# Backlog\n\n## Items\n\n### B-1 · bug · Lamp\n\n- status: in-progress\n- prd: fixes\n- owner: ${owner}\n- commit:\n`,
      );
    item("hotfix/lamp");
    // No git repo: the read fails, so the lane is left, said, not ended as one with work.
    expect(lane().busy).toMatch(/can't be read/);
    expect(said.join()).toMatch(/prd-fixes is left: .*can't be read/);
    runGroup("git", ["init", "-q", "-b", "dev", dir]);
    expect(idle()).toBe(true);
    item("prd/fixes");
    expect(idle()).toBe(false);
  });

  it("reads only live, managed, run-through prd sessions that aren't rotating", () => {
    beat("prd-garden", 11, 20);
    const lanes = read([
      record("garden", 11, { builder: true }),
      record("byhand", 12, { managed: false }),
      record("asked", 13, { auto: false }),
      record("turning", 14, { rotating: true }),
      { ...record("gone", 15), live: false },
      {
        name: "plan-orchard",
        live: true,
        record: { pid: 16, kind: "plan", topic: "orchard", managed: true },
      },
    ]);
    expect(lanes).toEqual([
      expect.objectContaining({
        topic: "garden",
        session: "prd-garden",
        pid: 11,
        builder: true,
        busy: null,
        idleMs: 20 * MIN,
        question: null,
        wait: null,
      }),
    ]);
  });

  it("knows no idle time for a session with no heartbeat or a call running, a call that only waits aside", () => {
    beat("prd-pond", 22, 30, { t1: { tool: "Bash", command: "pnpm test", at: ago(30) } });
    beat("prd-well", 23, 30, { t1: { tool: "Bash", command: "risa wait any", at: ago(30) } });
    const [none, call, waits] = read([record("mill", 21), record("pond", 22), record("well", 23)]);
    expect([none.idleMs, call.idleMs, waits.idleMs]).toEqual([null, null, 30 * MIN]);
  });

  it("knows no idle time for a session with a heartbeat it can't read, and says so: it may hold a call", () => {
    beat("prd-barn", 31, 30);
    writeFileSync(join(dir, ".heartbeat", "prd-barn", "32.json"), "{ cut");
    /** @type {string[]} */
    const said = [];
    const lanes = read([record("barn", 31)], {}, undefined, undefined, undefined, (line) => said.push(line));
    expect(lanes[0].idleMs).toBeNull();
    expect(said).toEqual([expect.stringContaining("32.json")]);
  });

  it("names the open question that holds its topic, never the dispatcher's own stuck or context question", () => {
    beat("prd-garden", 11, 20);
    const asks = [
      { id: "a3", kind: "question", topic: "garden", session: "dispatch-stuck" },
      { id: "a4", kind: "question", topic: "garden", session: "dispatch-context" },
      { id: "a9", kind: "question", topic: "garden", session: "prd-garden" },
    ];
    expect(read([record("garden", 11)], { asks })[0].question).toBe("a9");
    expect(read([record("garden", 11)], { asks: asks.slice(0, 2) })[0].question).toBe(null);
  });

  it("takes a declared wait, bare or named, from the waits' own reader; one past its hold is told apart", () => {
    beat("prd-garden", 11, 20);
    const bare = (/** @type {number} */ min, id = "w1") => ({
      id,
      state: "running",
      runner: { pid: process.pid },
      started: ago(min),
      data: { topic: "garden" },
      watch: { condition: "commit:oven" },
    });
    const wait = (/** @type {any[]} */ records) =>
      read([record("garden", 11)], { laneWaits: laneWaits(records, NOW, () => true) })[0];
    expect(wait([bare(60)])).toMatchObject({
      wait: expect.stringContaining("w1"),
      ranOut: null,
      waits: ["w1"],
    });
    const day = 25 * 60;
    expect(wait([bare(day)])).toMatchObject({
      wait: null,
      ranOut: expect.stringContaining("w1"),
      waits: ["w1"],
    });
    expect(wait([bare(day), bare(60, "w2")]).wait).toContain("w2");
  });

  it("knows no idle time for a lane whose last turn never ended: four of them in a refused login's 81 minutes", () => {
    // Each turn began (a wake, or a call after a stop) and died with no Stop.
    beat("prd-apple", 71, 82, {}, { busyAt: ago(81) });
    beat("prd-pear", 72, 82, {}, { busyAt: ago(74), stoppedAt: ago(82) });
    beat("prd-plum", 73, 79, {}, { busyAt: ago(80), lastStart: ago(80), stoppedAt: null });
    beat("prd-fig", 74, 73, {}, { busyAt: undefined, stoppedAt: undefined });
    const four = [record("apple", 71), record("pear", 72), record("plum", 73), record("fig", 74)];
    expect(read(four).map((l) => l.idleMs)).toEqual([null, null, null, null]);
    // One that did end its turn is idle beside them, and after the login is back so is another, from its clean stop.
    beat("prd-quince", 75, 81, {}, { busyAt: ago(90) });
    beat("prd-apple", 71, 82, {}, { busyAt: ago(12), stoppedAt: ago(9) });
    const lanes = read([record("quince", 75), four[0], four[1]]);
    expect(lanes.map((l) => l.idleMs)).toEqual([81 * MIN, 9 * MIN, null]);
  });

  it("knows none for a session stalled on its own usage limit, the machine not limited: that hook stamps no stop", () => {
    const failed = { hook_event_name: "StopFailure", session_id: "s1", error: "rate_limit" };
    expect(heartbeatEvent(failed, dir)).toBeNull();
    beat("prd-nettle", 76, 40, {}, { busyAt: ago(39) });
    expect(read([record("nettle", 76)])[0].idleMs).toBeNull();
  });

  it("is busy on a background helper agent that says nothing", () => {
    const helper = { label: "read the logs", at: ago(50), background: true, taskId: "h7" };
    beat("prd-fern", 77, 40, {}, { subagents: { toolu_1: helper } });
    const busy = () => read([record("fern", 77)])[0].busy;
    expect(busy()).toBe("a helper agent");
    // Its own record says whether it still runs; the entry stays on the session's after its end.
    const agent = (/** @type {number} */ min, /** @type {object} */ more) =>
      beat("prd-fern", 77, min, {}, { agent: "h7", ...more }, "h7");
    agent(45, { stoppedAt: null });
    expect(busy()).toBe("a helper agent");
    agent(45, {});
    expect(busy()).toBeNull();
    // No stop and silent past the hour: it died.
    beat("prd-fern", 77, 70, {}, { subagents: { toolu_1: { ...helper, at: ago(90) } } });
    agent(65, { stoppedAt: null });
    expect(busy()).toBeNull();
  });

  it("knows none while a command chained on a wait's next line runs", () => {
    const input = {
      ...{ hook_event_name: "PreToolUse", session_id: "s1", tool_name: "Bash", tool_use_id: "t1" },
      tool_input: { command: "risa  wait any\n  pnpm test" },
    };
    const event = /** @type {any} */ (heartbeatEvent(input, dir));
    beat("prd-moss", 78, 40, { t1: { tool: "Bash", command: event.command, at: ago(40) } });
    expect(read([record("moss", 78)])[0].idleMs).toBeNull();
  });

  it("counts a prompt or a wake as activity", () => {
    beat("prd-vane", 41, 30, {}, { busyAt: ago(2), stoppedAt: ago(2) });
    beat("prd-reed", 42, 30, {}, { promptAt: ago(3) });
    const lanes = read([record("vane", 41), record("reed", 42)]);
    expect(lanes.map((l) => l.idleMs)).toEqual([2 * MIN, 3 * MIN]);
  });

  it("is busy on a running job of its topic, a command under it and a helper's call", () => {
    beat("prd-kiln", 51, 30);
    mkdirSync(join(dir, "jobs"), { recursive: true });
    const job = join(dir, "jobs", "kiln-20270115-020000-aa11.json");
    const running = {
      id: "kiln-20270115-020000-aa11",
      state: "running",
      started: new Date().toISOString(),
      data: { topic: "kiln" },
    };
    writeFileSync(job, JSON.stringify({ ...running, watch: { condition: "cmd" } }));
    // A wait's own record is no work; what waits on it is the lane's to say.
    expect(read([record("kiln", 51)])[0].busy).toBeNull();
    for (const state of ["running", "waiting"]) {
      writeFileSync(job, JSON.stringify({ ...running, state }));
      expect(read([record("kiln", 51)])[0].busy).toBe("a job of its topic");
    }
    rmSync(job);
    const table = new Map([
      [51, { ppid: 1, args: "claude" }],
      [52, { ppid: 51, args: "risa land kiln" }],
    ]);
    expect(read([record("kiln", 51)], {}, undefined, table)[0].busy).toBe("a command under it");
    // The one wait and its child for a declared wait are none (RISA-5624): a builder's hour ends one that only waits.
    const front = "/r/loops/commands";
    const waits = new Map([
      [51, { ppid: 1, args: "claude" }],
      [52, { ppid: 51, args: "bash -c eval 'risa wait any' < /dev/null && pwd -P >| /t/cwd" }],
      [53, { ppid: 52, args: "node /r/loops/sessions/wait-any.ts --main /r" }],
      [54, { ppid: 53, args: `node ${front}/job-front.ts wait kiln-20270115-020000-aa11` }],
      [55, { ppid: 53, args: `node ${front}/message-front.ts messages --wait --main /r` }],
    ]);
    expect(read([record("kiln", 51)], {}, undefined, waits)[0].busy).toBeNull();
    beat(
      "prd-kiln",
      51,
      30,
      { t1: { tool: "Bash", command: "pnpm test", at: ago(30) } },
      { agent: "h1" },
      "h1",
    );
    expect(read([record("kiln", 51)])[0].idleMs).toBeNull();
  });

  it("is busy when the jobs, the waits or the landing journal can't be read", () => {
    beat("prd-loft", 61, 30);
    const one = [record("loft", 61)];
    expect(read(one)[0].busy).toBeNull();
    expect(read(one, { laneWaits: undefined })[0].busy).toBe("jobs that can't be read");
    writeFileSync(join(dir, "no-folder"), "");
    expect(read(one, {}, undefined, undefined, join(dir, "no-folder"))[0].busy).toBe(
      "jobs that can't be read",
    );
  });

  it("leaves out a session marked as ended idle and not gone yet", () => {
    beat("prd-garden", 11, 20);
    expect(read([record("garden", 11, { idleEnd: { at: ago(1), items: [] } })])).toEqual([]);
  });

  it("reads a slice worktree, a landing under way and a held row", () => {
    beat("prd-garden", 11, 20);
    const one = [record("garden", 11)];
    expect(read(one, { worktrees: [{ name: "garden-1", branch: "slice/garden/1" }] })[0].busy).toBe(
      "a slice worktree",
    );
    expect(read(one, {}, (branch) => branch === "prd/garden")[0].busy).toBe("a landing under way");
    expect(read(one, { rows: [{ topic: "garden", flags: ["hold"] }] })[0]).toMatchObject({
      held: true,
      busy: null,
    });
  });
});
