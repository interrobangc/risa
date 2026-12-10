// `risa tidy` and old ended jobs (RISA-1202): the pure `oldJobs`, then tidy-cli.mjs
// against a throwaway repo with a temp RISA_JOBS_DIR (stub hooks, a stub lsof; no
// session, stack or GitHub is touched).
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { oldJobs, tick } from "../dispatch/job-tick.mjs";
import { processOf } from "../sessions/sessions.mjs";
import { fixtureTierData, stubHookConfig } from "../test-support/config-fixture.mjs";
import { tempDir } from "../test-support/test-temp.mjs";

const CLI = new URL("./tidy-cli.mjs", import.meta.url).pathname;
const DAY = 86400_000;
const NOW = Date.parse("2026-11-30T12:00:00Z");
const ago = (/** @type {number} */ days, now = NOW) => new Date(now - days * DAY).toISOString();

describe("oldJobs", () => {
  const record = (/** @type {string} */ id, /** @type {string} */ state, /** @type {number} */ days) => ({
    id,
    state,
    started: ago(days + 1),
    ...(["done", "failed", "stopped"].includes(state) ? { ended: ago(days) } : {}),
    pid: 4242,
  });
  const keep = 7 * DAY;

  it("returns the ended jobs past the keep, oldest first, and leaves the newer ones", () => {
    const records = [
      record("done-8", "done", 8),
      record("failed-30", "failed", 30),
      record("stopped-9", "stopped", 9),
      record("done-6", "done", 6),
      record("failed-1", "failed", 1),
    ];
    const old = oldJobs(records, NOW, keep, { alive: () => false, groupAlive: () => false });
    expect(old.map((j) => j.id)).toEqual(["failed-30", "stopped-9", "done-8"]);
    expect(old[2]).toEqual({ id: "done-8", state: "done", endedMs: NOW - 8 * DAY, ageMs: 8 * DAY });
  });

  it("never returns a running or waiting job, whatever its age", () => {
    const records = [record("running-90", "running", 90), record("waiting-90", "waiting", 90)];
    expect(oldJobs(records, NOW, keep, { alive: () => true, groupAlive: () => true })).toEqual([]);
    expect(oldJobs(records, NOW, keep, { alive: () => true, groupAlive: () => false })).toEqual([]);
  });

  it("reads a lost job's end from its record's last write, never one whose group is live", () => {
    const lost = { ...record("lost-90", "running", 90), written: NOW - 10 * DAY };
    const recent = { ...record("lost-new", "waiting", 90), written: NOW - 2 * DAY };
    const both = [lost, recent];
    expect(oldJobs(both, NOW, keep, { alive: () => false, groupAlive: () => false })).toEqual([
      { id: "lost-90", state: "lost", endedMs: NOW - 10 * DAY, ageMs: 10 * DAY },
    ]);
    expect(oldJobs(both, NOW, keep, { alive: () => false, groupAlive: () => true })).toEqual([]);
    // A lost record as written, too.
    const written = { id: "lost-w", state: "lost", started: ago(20), written: NOW - 20 * DAY };
    expect(oldJobs([written], NOW, keep, { alive: () => true, groupAlive: () => true })).toEqual([]);
    expect(
      oldJobs([written], NOW, keep, { alive: () => true, groupAlive: () => false }).map((j) => j.id),
    ).toEqual(["lost-w"]);
  });

  it("keeps a done job whose runner still runs its unsettled --then, however old", () => {
    const busy = { ...record("then-busy", "done", 30), then: { cmd: "risa job wait x" } };
    const settled = { ...record("then-done", "done", 30), then: { cmd: "true", exit: 0 } };
    const ids = (/** @type {boolean} */ live) =>
      oldJobs([busy, settled], NOW, keep, { alive: () => live, groupAlive: () => false }).map((j) => j.id);
    expect(ids(true)).toEqual(["then-done"]);
    expect(ids(false)).toEqual(["then-busy", "then-done"]);
  });

  it("skips what isn't a job record (a result file, a state it doesn't know)", () => {
    const records = [
      { id: "x.result", result: "hi" },
      { ...record("odd", "done", 30), state: "odd" },
    ];
    expect(oldJobs(records, NOW, keep, { alive: () => false, groupAlive: () => false })).toEqual([]);
  });
});

describe("the job tick prunes old ended jobs (RISA-2159)", () => {
  /** @type {string} */ let root;
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("removes only the old ended ones, keeping one a live watch or a lander record names", () => {
    root = realpathSync(tempDir("tick-prune-"));
    const jobs = join(root, "jobs");
    const lander = join(root, "lander");
    for (const d of [jobs, lander]) mkdirSync(d, { recursive: true });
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
    job("landed-on", done(8), 8);
    job("lander-gone", done(8), 8);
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
    // The lander's record names landed-on beside its live marker; lander-gone's topic has no marker.
    writeFileSync(join(lander, "loaf.json"), JSON.stringify({ topic: "loaf", wave: 3 }));
    writeFileSync(join(lander, "loaf.jobs"), "landed-on\n");
    writeFileSync(join(lander, "crumb.jobs"), "lander-gone\n");
    /** @type {string[]} */
    const lines = [];
    const env = {
      ...process.env,
      RISA_JOBS_DIR: jobs,
      RISA_LANDER_DIR: lander,
      RISA_JOB_KEEP_DAYS: "",
      RISA_SIGNAL: "off",
    };
    tick([], env, root, (s) => void lines.push(s), {
      alive: (r) => r.runnerPid === process.pid,
      groupAlive: () => false,
      bootAt: 0,
    });
    const left = existsSync(jobs)
      ? ["old-done", "old-failed", "fresh-done", "watched", "landed-on", "lander-gone", "live-watch"].filter(
          (id) => existsSync(join(jobs, `${id}.json`)),
        )
      : [];
    expect(left).toEqual(["fresh-done", "watched", "landed-on", "live-watch"]);
    expect(existsSync(join(jobs, "old-done.log"))).toBe(false);
    expect(lines.join("")).toMatch(/pruned 3 ended jobs/);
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
      RISA_LANDER_DIR: join(root, "lander"),
      RISA_JOB_KEEP_DAYS: "",
      RISA_SIGNAL: "off",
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
      RISA_LANDER_DIR: join(root, "lander"),
      RISA_JOB_KEEP_DAYS: "",
      RISA_SIGNAL: "off",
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

describe("tidy-cli.mjs and old jobs", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let main;
  /** @type {string} */ let jobs;
  /** @type {Record<string, string | undefined>} */ let env;

  const tidy = (/** @type {string[]} */ args, extra = {}) => {
    const r = spawnSync(process.execPath, [CLI, ...args], {
      cwd: main,
      encoding: "utf8",
      env: { ...env, ...extra },
    });
    if (r.status !== 0) throw new Error(`tidy ${args.join(" ")} failed:\n${r.stdout}\n${r.stderr}`);
    return r.stdout;
  };
  const safeJobs = (extra = {}) =>
    JSON.parse(tidy(["--json"], extra))
      .safe.filter((/** @type {{ kind: string }} */ f) => f.kind === "job")
      .map((/** @type {{ target: string, why: string }} */ f) => `${f.target}: ${f.why}`);
  const files = (/** @type {string} */ id) => [`${id}.json`, `${id}.log`, `${id}.result.json`];
  /** Writes a job's three files, its record last written DAYS ago. */
  const job = (/** @type {string} */ id, /** @type {object} */ fields, /** @type {number} */ days) => {
    const now = Date.now();
    writeFileSync(
      join(jobs, `${id}.json`),
      JSON.stringify({ id, kind: "command", label: id, started: ago(days + 1, now), ...fields }),
    );
    writeFileSync(join(jobs, `${id}.log`), "output\n");
    writeFileSync(join(jobs, `${id}.result.json`), JSON.stringify({ id: `${id}-result`, message: "hi" }));
    const at = new Date(now - days * DAY);
    utimesSync(join(jobs, `${id}.json`), at, at);
  };

  beforeEach(() => {
    root = realpathSync(tempDir("tidy-jobs-"));
    main = join(root, "repo");
    jobs = join(root, "jobs");
    const bin = join(root, "bin");
    const state = join(root, "stack-state");
    for (const d of [main, jobs, bin, state]) mkdirSync(d, { recursive: true });
    // No process works anywhere; no notifier pops up.
    writeFileSync(join(bin, "lsof"), "#!/bin/sh\nexit 1\n");
    writeFileSync(join(bin, "osascript"), "#!/bin/sh\nexit 0\n");
    for (const f of ["lsof", "osascript"]) chmodSync(join(bin, f), 0o755);
    execFileSync("git", ["init", "-q", "-b", "dev", main]);
    const git = (/** @type {string[]} */ a) => execFileSync("git", ["-C", main, ...a], { stdio: "pipe" });
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test"]);
    git(["config", "commit.gpgsign", "false"]);
    env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      TRUNK: "dev",
      RISA_MAIN: main,
      RISA_JOBS_DIR: jobs,
      RISA_JOB_KEEP_DAYS: "",
      RISA_SESSIONS_DIR: join(root, "sessions"),
      RISA_ASKS_DIR: join(root, "asks"),
      RISA_ASK_NOTIFY: "",
      RISA_LEASE_ROOT: join(root, "leases"),
      RISA_TMP_ROOT: join(root, "tmp"),
      SAMPLE_STACK_STATE: state,
      SAMPLE_STACK_LOG: join(root, "stack.log"),
    };
    env.RISA_CONFIG = stubHookConfig(main);
    fixtureTierData(main);
    writeFileSync(join(main, ".gitignore"), ".loops/\n");
    git(["add", "."]);
    git(["commit", "-q", "-m", "chore: init"]);

    job("old-done", { state: "done", ended: ago(8, Date.now()), exit: 0 }, 8);
    job("new-failed", { state: "failed", ended: ago(2, Date.now()), exit: 1 }, 2);
    // Running for a month under a live runner (this test's own process).
    job("live-running", { state: "running", runnerPid: process.pid, runnerCmd: null, pid: null }, 30);
    // Lost ten days ago: its runner and its command are gone.
    job("old-lost", { state: "running", runnerPid: 999999, runnerCmd: null, pid: 999998 }, 10);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("keeps each ended state for its own keep: just inside stays, just past goes", () => {
    const keeps = { done: 1, failed: 3, stopped: 3, lost: 3 };
    for (const [state, days] of Object.entries(keeps))
      for (const [side, age] of /** @type {const} */ ([
        ["in", days - 0.1],
        ["past", days + 0.1],
      ])) {
        const fields =
          state === "lost"
            ? { state: "running", runnerPid: 999999, runnerCmd: null, pid: 999998 }
            : { state, ended: ago(age, Date.now()) };
        job(`${state}-${side}`, fields, age);
      }
    const ids = safeJobs().map((l) => l.split(":")[0]);
    expect(ids.filter((id) => /-(in|past)$/.test(id)).sort()).toEqual([
      "done-past",
      "failed-past",
      "lost-past",
      "stopped-past",
    ]);
  });

  it("RISA_JOB_KEEP_DAYS sets one keep for every state", () => {
    expect(safeJobs({ RISA_JOB_KEEP_DAYS: "9" })).toEqual(["old-lost: lost, ended 10d ago"]);
    expect(safeJobs({ RISA_JOB_KEEP_DAYS: "1" })).toEqual([
      "old-lost: lost, ended 10d ago",
      "old-done: done, ended 8d ago",
      "new-failed: failed, ended 2d ago",
    ]);
  });

  it("prints them in the safe list, and --yes removes their three files and leaves the others", () => {
    expect(tidy([])).toMatch(/^ {2}job +old-done \(done, ended 8d ago\)$/m);
    const out = tidy(["--yes"]);
    expect(out).toMatch(/^removed job old-done$/m);
    expect(out).toMatch(/^removed job old-lost$/m);
    for (const id of ["old-done", "old-lost"])
      for (const f of files(id)) expect(existsSync(join(jobs, f)), f).toBe(false);
    for (const id of ["new-failed", "live-running"])
      for (const f of files(id)) expect(existsSync(join(jobs, f)), f).toBe(true);
  });

  it("never lists a lost agent job whose side session lives (RISA-1223)", () => {
    const sessions = join(root, "sessions");
    mkdirSync(sessions, { recursive: true });
    const self = processOf(process.pid);
    expect(self).not.toBeNull();
    const side = (/** @type {string} */ id, /** @type {boolean} */ live) => {
      job(id, { kind: "agent", state: "running", runnerPid: 999999, pid: 999998, session: `side-${id}` }, 10);
      writeFileSync(
        join(sessions, `side-${id}.json`),
        JSON.stringify({
          name: `side-${id}`,
          pid: process.pid,
          started: new Date(self?.startedMs ?? 0).toISOString(),
          ...(live ? {} : { ended: new Date().toISOString() }),
        }),
      );
    };
    side("agent-live", true);
    side("agent-dead", false);
    const listed = safeJobs();
    expect(listed).toContain("agent-dead: lost, ended 10d ago");
    expect(listed.some((l) => l.startsWith("agent-live"))).toBe(false);
  });
});
