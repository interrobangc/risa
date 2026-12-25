// The idle lane's reading (step-lane-idle.ts readLanes) on a temp sessions folder: no real session,
// no dispatcher, the landing journal stood in for. Every topic and session is made up.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HANDED } from "../test-support/dispatch-calls.ts";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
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
  ) => {
    const folder = join(dir, ".heartbeat", name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, `${pid}.json`),
      JSON.stringify({ session: name, pid, running, firstAt: ago(200), lastEnd: ago(min) }),
    );
  };
  const record = (/** @type {string} */ topic, /** @type {number} */ pid, more = {}) => ({
    name: `prd-${topic}`,
    live: true,
    record: { pid, kind: "prd", topic, managed: true, auto: true, started: ago(300), ...more },
  });
  /** @param {any[]} records @param {object} [pick] @param {(b: string) => boolean} [lands] */
  const read = (records, pick = {}, lands = () => false) => {
    const g = {
      records,
      processes: () => new Map(),
      facts: { now: NOW, rows: [], asks: [], worktrees: [], ...pick },
    };
    const p = { main: dir, loops: dir, sessions: join(dir, "sessions"), state: join(dir, "state.json") };
    const facts = /** @type {any} */ ({
      p,
      g,
      env: { RISA_JOBS_DIR: join(dir, "jobs") },
      every: 60,
      handed: HANDED,
    });
    return readLanes(facts, 5 * MIN, () => {}, lands);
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

  it("knows no idle time for a session with a heartbeat it can't read: it may hold a call", () => {
    beat("prd-barn", 31, 30);
    writeFileSync(join(dir, ".heartbeat", "prd-barn", "32.json"), "{ cut");
    expect(read([record("barn", 31)])[0].idleMs).toBeNull();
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

  it("takes the named wait that holds its topic from the waits' one reader, none past its time", () => {
    beat("prd-garden", 11, 20);
    const line = "its wait w1 holds it";
    const wait = (/** @type {object} */ hold) =>
      read([record("garden", 11)], { waitHolds: { garden: hold } })[0].wait;
    expect(wait({ line })).toBe(line);
    expect(wait({ line, over: true })).toBeNull();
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
