// `risa job --at`, `--rearm` and `tick`: the pure parts, then the CLI against a temp
// RISA_JOBS_DIR (and RISA_ASKS_DIR, with stub notifiers) with short shell commands as
// jobs (no Claude session).
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readRecord, readRecords } from "./job.mjs";
import { due, parseAt, tickActions } from "./job-tick.mjs";
import { processOf } from "./sessions.mjs";

const CLI = new URL("./job.mjs", import.meta.url).pathname;

/** @type {string} */ let root;
/** @type {string} */ let dir;
/** @type {string} */ let asks;
/** @type {string} */ let sessions;
/** @type {Record<string, string | undefined>} */ let env;

const cli = (/** @type {string[]} */ args) => {
  const r = spawnSync("node", [CLI, ...args], { encoding: "utf8", env });
  return { status: r.status, out: r.stdout, err: r.stderr.trim() };
};
const startJob = (/** @type {string[]} */ args) => {
  const r = cli(["start", ...args]);
  expect(r.status, r.err).toBe(0);
  return r.out.trim();
};
const kill = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // gone
  }
};
const settle = () => spawnSync("sleep", ["0.3"]);
const reports = () =>
  readdirSync(asks, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".json"))
    .map((f) => readFileSync(join(asks, f), "utf8"))
    .filter((t) => t.includes('"report"'));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "risa-jobs-tick-"));
  dir = join(root, "jobs");
  asks = join(root, "asks");
  sessions = join(root, "sessions");
  const stubs = join(root, "bin");
  for (const d of [dir, asks, sessions, stubs]) mkdirSync(d);
  for (const name of ["osascript", "notify-send"]) {
    writeFileSync(join(stubs, name), "#!/bin/sh\nexit 0\n");
    chmodSync(join(stubs, name), 0o755);
  }
  env = {
    ...process.env,
    PATH: `${stubs}:${process.env.PATH}`,
    RISA_JOBS_DIR: dir,
    RISA_ASKS_DIR: asks,
    RISA_SESSIONS_DIR: sessions,
    RISA_JOB_POLL_MS: "50",
    RISA_JOB_KILL_GRACE: "2",
  };
  for (const k of ["RISA_SESSION_NAME", "RISA_SESSION", "RISA_ASK_NOTIFY"]) delete env[k];
});
afterEach(() => {
  for (const r of readRecords(dir)) {
    if (r.pid) kill(-r.pid);
    if (r.runnerPid) kill(r.runnerPid);
  }
  rmSync(root, { recursive: true, force: true });
});

describe("parseAt", () => {
  const now = new Date(2026, 5, 1, 12, 30, 0);
  it("reads +<n>m, HH:MM today or tomorrow, and an ISO time", () => {
    expect(parseAt("+0m", now)).toBe(now.toISOString());
    expect(parseAt("+15m", now)).toBe(new Date(2026, 5, 1, 12, 45).toISOString());
    expect(parseAt("13:05", now)).toBe(new Date(2026, 5, 1, 13, 5).toISOString());
    expect(parseAt("9:00", now)).toBe(new Date(2026, 5, 2, 9, 0).toISOString());
    expect(parseAt("2026-06-03T08:00:00Z", now)).toBe("2026-06-03T08:00:00.000Z");
  });
  it("is null for junk", () => {
    for (const junk of ["", "soon", "+5", "+5h", "25:00", "12:61", "tomorrow", "2026-13-40T99:00"])
      expect(parseAt(junk, now)).toBeNull();
  });
  it("due reads a waiting record whose time has come", () => {
    expect(due({ state: "waiting", at: now.toISOString() }, now.getTime())).toBe(true);
    expect(due({ state: "waiting", at: now.toISOString() }, now.getTime() - 1)).toBe(false);
    expect(due({ state: "running", at: now.toISOString() }, now.getTime())).toBe(false);
  });
});

describe("tickActions", () => {
  const dead = { now: 0, alive: () => false, groupAlive: () => false };
  const rec = (/** @type {object} */ o) => ({ id: "j", kind: "command", state: "running", pid: 42, ...o });
  it("re-arms a waiting record with no runner, and leaves a live one", () => {
    expect(tickActions([rec({ state: "waiting" })], dead)).toEqual([
      { type: "rearm", id: "j", why: expect.any(String) },
    ]);
    expect(tickActions([rec({ state: "waiting" })], { ...dead, alive: () => true })).toEqual([]);
  });
  it("re-arms a lost --rearm job once, only when its command's group is dead, else reports once", () => {
    expect(tickActions([rec({ rearm: true })], dead).map((a) => a.type)).toEqual(["rearm"]);
    expect(tickActions([rec({ rearm: true, rearmed: true })], dead).map((a) => a.type)).toEqual(["report"]);
    expect(tickActions([rec({ rearm: true })], { ...dead, groupAlive: () => true })).toEqual([
      { type: "report", id: "j", why: expect.stringMatching(/still runs/) },
    ]);
    expect(tickActions([rec({ rearm: true, rearmed: true, reported: true })], dead)).toEqual([]);
  });
  it("re-arms no agent job while draining", () => {
    const agent = rec({ kind: "agent", rearm: true });
    expect(tickActions([agent], { ...dead, drain: "draining" })).toEqual([]);
    expect(tickActions([agent], { ...dead, drain: "limited" })).toEqual([]);
    expect(tickActions([agent], { ...dead, drain: "ok" }).map((a) => a.type)).toEqual(["rearm"]);
  });
  it("reports a lost job without --rearm once, and ended ones not at all", () => {
    expect(tickActions([rec({})], dead).map((a) => a.type)).toEqual(["report"]);
    expect(tickActions([rec({ reported: true })], dead)).toEqual([]);
    for (const state of ["done", "failed", "stopped"])
      expect(tickActions([rec({ state })], dead)).toEqual([]);
  });
});

describe("risa job --at and tick", () => {
  it("a job --at +0m runs to done; one a moment ahead reads waiting first", () => {
    const now = startJob(["--at", "+0m", "--", "bash", "-c", "exit 0"]);
    expect(cli(["wait", now]).status).toBe(0);
    expect(readRecord(dir, now)).toMatchObject({ state: "done", exit: 0 });
    const soon = startJob([
      "--at",
      new Date(Date.now() + 1500).toISOString(),
      "--",
      "bash",
      "-c",
      "echo ran",
    ]);
    expect(readRecord(dir, soon).state).toBe("waiting");
    expect(cli(["list"]).out).toMatch(new RegExp(`${soon}  waiting until `));
    const w = cli(["wait", soon]);
    expect(w.status).toBe(0);
    expect(w.out).toBe("ran\n");
    expect(readRecord(dir, soon).state).toBe("done");
  });

  it("refuses an unreadable --at", () => {
    const r = cli(["start", "--at", "soon", "--", "true"]);
    expect(r.status).toBe(1);
    expect(r.err).toMatch(/--at soon: give HH:MM/);
  });

  it("stop ends a job waiting an hour ahead", () => {
    const id = startJob(["--at", "+60m", "--", "bash", "-c", "echo never"]);
    expect(readRecord(dir, id).state).toBe("waiting");
    expect(cli(["stop", id]).out).toBe(`job ${id}: stopped\n`);
    expect(readRecord(dir, id)).toMatchObject({ state: "stopped", pid: null });
  });

  it("re-arms a --rearm job whose runner and command were killed, and it runs to done", () => {
    const mark = join(root, "ran-once");
    const id = startJob([
      "--rearm",
      "--",
      "bash",
      "-c",
      `if [ -f ${mark} ]; then echo second; else touch ${mark}; sleep 30; fi`,
    ]);
    const { runnerPid, pid } = readRecord(dir, id);
    kill(runnerPid);
    kill(-pid);
    settle();
    const before = readFileSync(join(dir, `${id}.json`), "utf8");
    const dry = cli(["tick", "--dry-run"]);
    expect(dry.out).toMatch(new RegExp(`would re-arm ${id}`));
    expect(readFileSync(join(dir, `${id}.json`), "utf8")).toBe(before);
    const t = cli(["tick"]);
    expect(t.status, t.err).toBe(0);
    expect(t.out).toMatch(new RegExp(`^job tick: re-armed ${id}: `));
    expect(cli(["wait", id]).status).toBe(0);
    expect(readRecord(dir, id)).toMatchObject({ state: "done", rearmed: true });
    expect(readFileSync(join(dir, `${id}.log`), "utf8")).toMatch(/--- re-armed: .*\nsecond\n$/);
    expect(cli(["tick"]).out).toBe("");
  });

  it("re-arms nothing while the command's group lives, and reports it once", () => {
    const id = startJob(["--rearm", "--label", "watch", "--", "sleep", "30"]);
    kill(readRecord(dir, id).runnerPid);
    settle();
    const t = cli(["tick"]);
    expect(t.status, t.err).toBe(0);
    expect(t.out).toMatch(new RegExp(`^job tick: reported ${id}: .*still runs\\n$`));
    expect(readRecord(dir, id)).toMatchObject({ reported: true });
    expect(readRecord(dir, id).rearmed).toBeUndefined();
    const filed = reports();
    expect(filed).toHaveLength(1);
    expect(filed[0]).toContain(`risa job show ${id}`);
    expect(filed[0]).toContain("watch");
    expect(cli(["tick"]).out).toBe("");
  });

  describe("a lost agent job (RISA-1223)", () => {
    /** Writes a lost `agent --rearm` job (runner and launcher gone) and its side session's record. */
    const lostAgent = (/** @type {boolean} */ sessionLive) => {
      const id = "agent-lost";
      writeFileSync(
        join(dir, `${id}.json`),
        JSON.stringify({
          id,
          kind: "agent",
          label: "side",
          owner: "test",
          state: "running",
          started: new Date(Date.now() - 60_000).toISOString(),
          runnerPid: 999999,
          runnerCmd: null,
          pid: 999998,
          rearm: true,
          session: `side-${id}`,
        }),
      );
      writeFileSync(join(dir, `${id}.log`), "");
      const self = processOf(process.pid);
      expect(self).not.toBeNull();
      writeFileSync(
        join(sessions, `side-${id}.json`),
        JSON.stringify({
          name: `side-${id}`,
          pid: process.pid,
          started: new Date(self?.startedMs ?? 0).toISOString(),
          ...(sessionLive ? {} : { ended: new Date().toISOString() }),
        }),
      );
      return id;
    };

    it("re-arms nothing while its side session lives, and reports it once", () => {
      const id = lostAgent(true);
      // The dry run first: a real re-arm would start a side session.
      expect(cli(["tick", "--dry-run"]).out).toMatch(new RegExp(`^job tick: would report ${id}: `));
      const t = cli(["tick"]);
      expect(t.status, t.err).toBe(0);
      expect(t.out).toMatch(
        new RegExp(`^job tick: reported ${id}: .*side session side-${id} still runs\\n$`),
      );
      expect(readRecord(dir, id)).toMatchObject({ reported: true });
      expect(readRecord(dir, id).rearmed).toBeUndefined();
      expect(reports()).toHaveLength(1);
      expect(cli(["tick"]).out).toBe("");
    });

    it("re-arms it once its side session is dead", () => {
      const id = lostAgent(false);
      const dry = cli(["tick", "--dry-run"]);
      expect(dry.status, dry.err).toBe(0);
      expect(dry.out).toMatch(new RegExp(`^job tick: would re-arm ${id}: `));
    });
  });
});
