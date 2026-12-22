// Which ended jobs are old (prune.ts, RISA-1202, RISA-2159), and the tick's removal of them, on a temp
// jobs folder.
import { existsSync, mkdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "../test-support/test-temp.mjs";
import { pastKeep } from "./prune.ts";
import { tick } from "./tick.ts";

const DAY = 86400_000;
const NOW = Date.parse("2026-11-30T12:00:00Z");
const ago = (/** @type {number} */ days, now = NOW) => new Date(now - days * DAY).toISOString();

describe("pastKeep", () => {
  const record = (/** @type {string} */ id, /** @type {string} */ state, /** @type {number} */ days) => ({
    id,
    state,
    started: ago(days + 1),
    ...(["done", "failed", "stopped"].includes(state) ? { ended: ago(days) } : {}),
    pid: 4242,
  });
  const keep = { done: 7, failed: 7, stopped: 7, lost: 7 };

  it("returns the ended jobs past the keep, oldest first, and leaves the newer ones", () => {
    const records = [
      record("done-8", "done", 8),
      record("failed-30", "failed", 30),
      record("stopped-9", "stopped", 9),
      record("done-6", "done", 6),
      record("failed-1", "failed", 1),
    ];
    const old = pastKeep(records, NOW, keep, { alive: () => false, groupAlive: () => false });
    expect(old.map((j) => j.id)).toEqual(["failed-30", "stopped-9", "done-8"]);
    expect(old[2]).toEqual({ id: "done-8", state: "done", endedMs: NOW - 8 * DAY, ageMs: 8 * DAY });
  });

  it("never returns a running or waiting job, whatever its age", () => {
    const records = [record("running-90", "running", 90), record("waiting-90", "waiting", 90)];
    expect(pastKeep(records, NOW, keep, { alive: () => true, groupAlive: () => true })).toEqual([]);
    expect(pastKeep(records, NOW, keep, { alive: () => true, groupAlive: () => false })).toEqual([]);
  });

  it("reads a lost job's end from its record's last write, never one whose group is live", () => {
    const lost = { ...record("lost-90", "running", 90), reported: true, written: NOW - 10 * DAY };
    const recent = { ...record("lost-new", "waiting", 90), reported: true, written: NOW - 2 * DAY };
    const both = [lost, recent];
    expect(pastKeep(both, NOW, keep, { alive: () => false, groupAlive: () => false })).toEqual([
      { id: "lost-90", state: "lost", endedMs: NOW - 10 * DAY, ageMs: 10 * DAY },
    ]);
    expect(pastKeep(both, NOW, keep, { alive: () => false, groupAlive: () => true })).toEqual([]);
    // A lost record as written, too.
    const written = {
      id: "lost-w",
      state: "lost",
      reported: true,
      started: ago(20),
      written: NOW - 20 * DAY,
    };
    expect(pastKeep([written], NOW, keep, { alive: () => true, groupAlive: () => true })).toEqual([]);
    expect(
      pastKeep([written], NOW, keep, { alive: () => true, groupAlive: () => false }).map((j) => j.id),
    ).toEqual(["lost-w"]);
  });

  it("keeps a lost job nobody was told of, however old", () => {
    const untold = { ...record("lost-u", "running", 90), written: NOW - 90 * DAY };
    expect(pastKeep([untold], NOW, keep, { alive: () => false, groupAlive: () => false })).toEqual([]);
  });

  it("keeps a done job whose runner still runs its unsettled --then, however old", () => {
    const busy = { ...record("then-busy", "done", 30), then: { cmd: "risa job wait x" } };
    const settled = { ...record("then-done", "done", 30), then: { cmd: "true", exit: 0 } };
    const ids = (/** @type {boolean} */ live) =>
      pastKeep([busy, settled], NOW, keep, { alive: () => live, groupAlive: () => false }).map((j) => j.id);
    expect(ids(true)).toEqual(["then-done"]);
    expect(ids(false)).toEqual(["then-busy", "then-done"]);
  });

  it("skips what isn't a job record (a result file, a state it doesn't know)", () => {
    const records = [
      { id: "x.result", result: "hi" },
      { ...record("odd", "done", 30), state: "odd" },
    ];
    expect(pastKeep(records, NOW, keep, { alive: () => false, groupAlive: () => false })).toEqual([]);
  });
});

describe("the job tick prunes old ended jobs (RISA-2159)", () => {
  /** @type {string} */ let root;
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("removes only the old ended ones, keeping one a live job or its caller names", () => {
    root = realpathSync(tempDir("tick-prune-"));
    const jobs = join(root, "jobs");
    mkdirSync(jobs, { recursive: true });
    const now = Date.now();
    const job = (/** @type {string} */ id, /** @type {object} */ fields, /** @type {number} */ days) => {
      const rec = {
        id,
        kind: "command",
        label: id,
        cmd: ["true"],
        owner: "loaf",
        started: ago(days + 1, now),
        ...fields,
      };
      writeFileSync(join(jobs, `${id}.json`), JSON.stringify(rec));
      writeFileSync(join(jobs, `${id}.log`), "output\n");
      const at = new Date(now - days * DAY);
      utimesSync(join(jobs, `${id}.json`), at, at);
    };
    const done = (/** @type {number} */ days) => ({ state: "done", exit: 0, ended: ago(days, now) });
    job("old-done", done(8), 8);
    job("old-failed", { state: "failed", exit: 1, ended: ago(5, now) }, 5);
    job("fresh-done", done(0.5), 0.5);
    job("watched", done(8), 8);
    job("wanted", done(8), 8);
    job(
      "live-watch",
      {
        state: "running",
        runnerPid: process.pid,
        cmd: ["risa", "job", "wait", "watched"],
        watch: { condition: "cmd" },
      },
      9,
    );
    /** @type {string[]} */
    const lines = [];
    const env = {
      ...process.env,
      RISA_JOBS_DIR: jobs,
      RISA_JOB_KEEP_DAYS: "",
    };
    tick(["--keep", "wanted"], env, root, (s) => void lines.push(s), {
      alive: (r) => r.runnerPid === process.pid,
      groupAlive: () => false,
      bootAt: 0,
    });
    const left = existsSync(jobs)
      ? ["old-done", "old-failed", "fresh-done", "watched", "wanted", "live-watch"].filter((id) =>
          existsSync(join(jobs, `${id}.json`)),
        )
      : [];
    expect(left).toEqual(["fresh-done", "watched", "wanted", "live-watch"]);
    expect(existsSync(join(jobs, "old-done.log"))).toBe(false);
    expect(lines.join("")).toMatch(/pruned 2 ended jobs/);
  });
});

describe("the job tick keeps an old job it acts on (RISA-2159 review)", () => {
  /** @type {string} */ let root;
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("re-arms a long-lost --rearm job and a stale waiting one instead of pruning them", () => {
    root = realpathSync(tempDir("tick-keep-"));
    const jobs = join(root, "jobs");
    mkdirSync(jobs, { recursive: true });
    const now = Date.now();
    for (const [id, state] of [
      ["lost-rearm", "running"],
      ["stale-wait", "waiting"],
    ]) {
      const rec = {
        id,
        kind: "command",
        label: id,
        cmd: ["true"],
        owner: "loaf",
        state,
        rearm: true,
        started: ago(6, now),
        runnerPid: 999999,
        pid: 999999,
      };
      writeFileSync(join(jobs, `${id}.json`), JSON.stringify(rec));
      const at = new Date(now - 5 * DAY);
      utimesSync(join(jobs, `${id}.json`), at, at);
    }
    /** @type {string[]} */
    const lines = [];
    const env = {
      ...process.env,
      RISA_JOBS_DIR: jobs,
      RISA_JOB_KEEP_DAYS: "",
    };
    tick(["--dry-run"], env, root, (s) => void lines.push(s), {
      alive: () => false,
      groupAlive: () => false,
      bootAt: 0,
    });
    const text = lines.join("");
    expect(text).not.toMatch(/prune/);
    expect(text).toMatch(/would re-arm lost-rearm/);
    expect(text).toMatch(/would re-arm stale-wait/);
  });

  it("keeps an old ended job that a job it re-arms waits on", () => {
    root = realpathSync(tempDir("tick-keep-"));
    const jobs = join(root, "jobs");
    mkdirSync(jobs, { recursive: true });
    const now = Date.now();
    const watch = {
      id: "lost-watch",
      kind: "command",
      label: "lost-watch",
      cmd: ["risa", "job", "wait", "old-done"],
      owner: "loaf",
      state: "running",
      rearm: true,
      started: ago(6, now),
      runnerPid: 999999,
      pid: 999999,
    };
    const done = { ...watch, id: "old-done", label: "old-done", cmd: ["true"], state: "done", rearm: false };
    Object.assign(done, { ended: ago(5, now) });
    for (const rec of [watch, done]) {
      writeFileSync(join(jobs, `${rec.id}.json`), JSON.stringify(rec));
      const at = new Date(now - 5 * DAY);
      utimesSync(join(jobs, `${rec.id}.json`), at, at);
    }
    /** @type {string[]} */
    const lines = [];
    const env = {
      ...process.env,
      RISA_JOBS_DIR: jobs,
      RISA_JOB_KEEP_DAYS: "",
    };
    tick(["--dry-run"], env, root, (s) => void lines.push(s), {
      alive: () => false,
      groupAlive: () => false,
      bootAt: 0,
    });
    const text = lines.join("");
    expect(text).not.toMatch(/prune/);
    expect(text).toMatch(/would re-arm lost-watch/);
  });
});
