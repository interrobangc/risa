// The idle lane's reading (step-lane-idle.ts readLanes) on a temp sessions folder: no real session,
// no dispatcher, the landing journal stood in for. Every topic and session is made up.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HANDED } from "../test-support/dispatch-calls.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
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
      JSON.stringify({ session: name, pid, running, firstAt: ago(200), lastEnd: ago(min), ...more }),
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

  it("names the open question that holds its topic, never the dispatcher's own stuck question", () => {
    beat("prd-garden", 11, 20);
    const asks = [
      { id: "a3", kind: "question", topic: "garden", session: "dispatch-stuck" },
      { id: "a9", kind: "question", topic: "garden", session: "prd-garden" },
    ];
    expect(read([record("garden", 11)], { asks })[0].question).toBe("a9");
    expect(read([record("garden", 11)], { asks: asks.slice(0, 1) })[0].question).toBe(null);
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

  it("counts a prompt or a wake with no call yet as activity", () => {
    beat("prd-vane", 41, 30, {}, { busyAt: ago(2) });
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
