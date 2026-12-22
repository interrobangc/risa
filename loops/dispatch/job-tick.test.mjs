// `risa job --at`, `--rearm` and `tick`: the pure parts, then the CLI against a temp
// RISA_JOBS_DIR (and RISA_ASKS_DIR, with stub notifiers) with short shell commands as
// jobs (no Claude session).
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { alive, removeTemp, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { groupLive, readRecord, readRecords, runnerAlive, writeRecord } from "../jobs/door.ts";
import { lostNext } from "./job.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { SIGNALS_SINCE, due, jobKey, tick, tickActions } from "./job-tick.ts";
import { readRunLog } from "../asks/report.ts";
import { foldLabel } from "../asks/signal.ts";
import { processOf } from "../sessions/sessions.ts";

const CLI = new URL("../commands/job-front.ts", import.meta.url).pathname;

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
/**
 * Waits for OK (at most MS, scaled for the load), letting the event loop reap the
 * test's own exited children meanwhile; WHAT says, at a timeout, what is still unmet.
 */
const waitUntil = async (/** @type {() => unknown} */ ok, what = () => "it", ms = 15_000) => {
  for (const end = Date.now() + scaledWait(ms); Date.now() < end; await new Promise((r) => setTimeout(r, 50)))
    if (ok()) return;
  throw new Error(`timed out waiting for ${what()}`);
};
const reports = () =>
  readdirSync(asks, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".json"))
    .map((f) => readFileSync(join(asks, f), "utf8"))
    .filter((t) => t.includes('"report"'));

beforeEach(() => {
  root = tempDir("risa-jobs-tick-");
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
    RISA_SIGNAL: "off",
  };
  for (const k of ["RISA_SESSION_NAME", "RISA_SESSION", "RISA_ASK_NOTIFY"]) delete env[k];
});
afterEach(() => {
  for (const r of readRecords(dir)) {
    if (r.pid) kill(-r.pid);
    if (r.runnerPid) kill(r.runnerPid);
  }
  removeTemp(root);
});

describe("due and lostNext", () => {
  const now = new Date(2026, 5, 1, 12, 30, 0);
  it("lostNext resumes a landing only when it is the command itself, as typed (RISA-4512)", () => {
    expect(lostNext({ cmd: ["risa", "land", "fixes-bug"] })).toBe("risa land --resume");
    expect(lostNext({ cmd: ["node", "x"], shown: ["risa", "land", "fixes-bug"] })).toBe("risa land --resume");
    for (const cmd of [
      ["risa", "check"],
      ["echo", "risa", "land"],
    ])
      expect(lostNext({ cmd })).toBeNull();
  });
  it("due reads a waiting record whose time has come", () => {
    expect(due({ state: "waiting", at: now.toISOString() }, now.getTime())).toBe(true);
    expect(due({ state: "waiting", at: now.toISOString() }, now.getTime() - 1)).toBe(false);
    expect(due({ state: "running", at: now.toISOString() }, now.getTime())).toBe(false);
  });
});

describe("the tick", () => {
  it("the tick neither re-arms nor reports a job whose command wrote its exit (RISA-4407)", () => {
    const dead = { now: 0, alive: () => false, groupAlive: () => false };
    const rec = (/** @type {object} */ o) => ({ id: "j", kind: "command", state: "running", pid: 42, ...o });
    for (const commandExit of [0, 2]) {
      expect(tickActions([rec({ rearm: true, commandExit })], dead)).toEqual([]);
      expect(tickActions([rec({ commandExit })], dead)).toEqual([]);
    }
    expect(tickActions([rec({ rearm: true })], dead).map((a) => a.type)).toEqual(["rearm"]);
    expect(tickActions([rec({})], dead).map((a) => a.type)).toEqual(["report"]);
    // Through the tick itself: the exit file on disk keeps a --rearm job from running again.
    const id = "sample-cut-off";
    writeRecord(dir, { ...rec({ id, rearm: true, cmd: ["true"], started: new Date().toISOString() }) });
    writeFileSync(join(dir, `${id}.exit`), "0\n");
    const lines = [];
    tick([], env, dir, (s) => lines.push(s), { alive: () => false, groupAlive: () => false, bootAt: null });
    expect(lines.some((l) => l.includes(id))).toBe(false);
    expect(readRecord(dir, id)).toMatchObject({ state: "running", commandExit: 0 });
    expect(readRecord(dir, id).rearmed).toBeUndefined();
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
      { type: "report", id: "j", why: expect.stringMatching(/still runs/), signal: "lost" },
    ]);
    expect(tickActions([rec({ rearm: true, rearmed: true, reported: true })], dead)).toEqual([]);
  });
  it("re-arms no waiting agent job while draining", () => {
    const agent = rec({ kind: "agent", state: "waiting" });
    expect(tickActions([agent], { ...dead, drain: "draining" })).toEqual([]);
    expect(tickActions([agent], { ...dead, drain: "limited" })).toEqual([]);
    expect(tickActions([agent], { ...dead, drain: "ok" }).map((a) => a.type)).toEqual(["rearm"]);
  });
  it("stops every lost agent job's side session once, live or not, never re-arming it (RISA-2178)", () => {
    const agent = rec({ kind: "agent", rearm: true, session: "side-j" });
    for (const groupAlive of [() => true, () => false])
      for (const drain of ["ok", "draining"])
        expect(tickActions([agent], { ...dead, groupAlive, drain })).toEqual([
          { type: "stop-lost", id: "j", why: expect.stringContaining("side-j"), signal: "lost" },
        ]);
    expect(tickActions([{ ...agent, reported: true }], dead)).toEqual([]);
  });
  it("reports a lost job without --rearm once, and ended ones not at all", () => {
    expect(tickActions([rec({})], dead).map((a) => a.type)).toEqual(["report"]);
    expect(tickActions([rec({ reported: true })], dead)).toEqual([]);
    for (const state of ["done", "failed", "stopped"])
      expect(tickActions([rec({ state })], dead)).toEqual([]);
  });
});

describe("tickActions: signals (self-healing)", () => {
  const ended = Date.parse("2026-11-30T12:00:00Z");
  const since = ended - 60_000;
  const dead = { now: ended, alive: () => false, groupAlive: () => false, since, bootAt: ended - 86_400_000 };
  const failed = (/** @type {object} */ o) => ({
    id: "f",
    kind: "command",
    label: "nightly build",
    state: "failed",
    exit: null,
    signal: null,
    ended: new Date(ended).toISOString(),
    ...o,
  });
  it("signals a failed record with exit 127 and one killed by a signal, once", () => {
    expect(tickActions([failed({ exit: 127 })], dead)).toEqual([
      { type: "signal", id: "f", why: expect.stringMatching(/exit 127/), signal: "failed" },
    ]);
    expect(tickActions([failed({ signal: "SIGKILL" })], dead)).toEqual([
      { type: "signal", id: "f", why: expect.stringMatching(/SIGKILL/), signal: "failed" },
    ]);
    expect(tickActions([failed({ exit: 127, reported: true })], dead)).toEqual([]);
  });
  it("yields nothing for a command's own exit, a stopped job, or one ended before the cut-off", () => {
    expect(tickActions([failed({ exit: 1 })], dead)).toEqual([]);
    expect(tickActions([failed({ state: "stopped", signal: "SIGKILL" })], dead)).toEqual([]);
    expect(tickActions([failed({ exit: 127, ended: new Date(since - 1).toISOString() })], dead)).toEqual([]);
    expect(tickActions([failed({ exit: 127 })], { ...dead, since: null })).toEqual([]);
  });
  it("a lost record signals beside its report, unless it started before the last boot", () => {
    const lost = { id: "l", kind: "command", state: "running", pid: 42 };
    expect(tickActions([{ ...lost, started: new Date(ended - 1000).toISOString() }], dead)).toEqual([
      { type: "report", id: "l", why: expect.any(String), signal: "lost" },
    ]);
    expect(tickActions([{ ...lost, started: new Date(dead.bootAt - 1000).toISOString() }], dead)).toEqual([
      { type: "report", id: "l", why: expect.any(String) },
    ]);
  });
  it("a lost record re-armed after the last boot signals though it started before it (RISA-1794)", () => {
    const lost = { id: "l", kind: "command", state: "running", pid: 42, rearm: true, rearmed: true };
    const before = new Date(dead.bootAt - 1000).toISOString();
    expect(
      tickActions([{ ...lost, started: before, rearmedAt: new Date(ended - 1000).toISOString() }], dead),
    ).toEqual([{ type: "report", id: "l", why: expect.stringMatching(/lost again/), signal: "lost" }]);
    expect(tickActions([{ ...lost, started: before, rearmedAt: before }], dead)).toEqual([
      { type: "report", id: "l", why: expect.any(String) },
    ]);
    expect(tickActions([{ ...lost, started: before }], dead)).toEqual([
      { type: "report", id: "l", why: expect.any(String) },
    ]);
  });
  it("folds two labels differing only in an id to one key, else keys on the command's first word", () => {
    expect(jobKey("failed", { label: "deploy a3f9c2e to widgets" }, foldLabel)).toBe(
      jobKey("failed", { label: "deploy 00be11f to widgets" }, foldLabel),
    );
    expect(jobKey("lost", { label: "watch ci 41" }, foldLabel)).toBe("job-lost:watch-ci-#");
    expect(jobKey("failed", { label: "", cmd: ["gizmo", "--fast"] }, foldLabel)).toBe("job-failed:gizmo");
  });
});

describe("tick: signals (self-healing)", () => {
  /** @type {string} */ let lonely;
  /** @type {string} */ let runLog;
  /** A fictional project with no backlog session, so a signal can't reach its target. */
  const signalEnv = () => {
    lonely = join(realpathSync(root), "lonely");
    mkdirSync(join(lonely, ".git"), { recursive: true });
    const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    writeFileSync(join(lonely, "risa.json"), JSON.stringify({ ...fixture, name: "lonely" }));
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: lonely }] }));
    runLog = join(root, "run-log.jsonl");
    return {
      ...env,
      HOME: join(root, "home"),
      RISA_SIGNAL: "",
      RISA_CONFIG: join(lonely, "risa.json"),
      RISA_MACHINE_CONFIG: machine,
      RISA_MACHINE_NAME: "mac-a",
      RISA_INBOX_STORE: join(root, "clones"),
      RISA_MESSAGES_DIR: join(root, "box"),
      RISA_RUN_LOG: runLog,
    };
  };
  const runTick = (/** @type {Record<string, string | undefined>} */ e) => {
    let text = "";
    expect(
      tick([], e, lonely, (s) => (text += s), { alive: () => false, groupAlive: () => false, bootAt: 0 }),
    ).toBe(0);
    return text;
  };
  const signals = () => (existsSync(runLog) ? readRunLog(runLog).filter((e) => e.kind === "signal") : []);

  it("writes the cut-off once, on the first tick", () => {
    const e = signalEnv();
    const stamp = join(dir, SIGNALS_SINCE);
    expect(existsSync(stamp)).toBe(false);
    let text = "";
    tick(["--dry-run"], e, lonely, (s) => (text += s), { alive: () => false, groupAlive: () => false });
    expect(existsSync(stamp)).toBe(false);
    runTick(e);
    const first = readFileSync(stamp, "utf8");
    expect(Number.isFinite(Date.parse(first.trim()))).toBe(true);
    settle();
    runTick(e);
    expect(readFileSync(stamp, "utf8")).toBe(first);
  });

  it("a lost and a failed job each leave one signal event against an unreachable target, a second tick none", () => {
    const e = signalEnv();
    runTick(e); // writes the cut-off
    settle();
    const base = { kind: "command", owner: "test", cwd: root, runnerPid: 999999, runnerCmd: null };
    writeRecord(dir, {
      ...base,
      id: "lost-1",
      label: "watch ci 41",
      cmd: ["sleep", "30"],
      state: "running",
      started: new Date(Date.now() - 60_000).toISOString(),
      pid: 999998,
    });
    writeFileSync(join(dir, "lost-1.log"), "waiting on ci\n");
    writeRecord(dir, {
      ...base,
      id: "failed-1",
      label: "",
      cmd: ["no-such-gizmo", "--run"],
      state: "failed",
      started: new Date(Date.now() - 1000).toISOString(),
      ended: new Date().toISOString(),
      exit: 127,
      signal: null,
      pid: null,
    });
    writeFileSync(join(dir, "failed-1.log"), "no-such-gizmo: command not found\n");
    const out = runTick(e);
    expect(out).toMatch(/reported lost-1: .*\(signal refused\)/);
    expect(out).toMatch(/signalled failed-1: .*exit 127\) \(refused\)/);
    expect(
      signals()
        .map((s) => s.key)
        .sort(),
    ).toEqual(["job-failed:no-such-gizmo", "job-lost:watch-ci-#"]);
    for (const s of signals())
      expect(s).toMatchObject({ source: "jobs", why: expect.stringContaining("can't be reached") });
    expect(readRecord(dir, "lost-1")).toMatchObject({ reported: true });
    expect(readRecord(dir, "failed-1")).toMatchObject({ reported: true });
    expect(reports()).toHaveLength(1);
    expect(runTick(e)).toBe("");
    expect(signals()).toHaveLength(2);
  });
});

describe("risa job --at and tick", () => {
  it("a job --at +0m runs to done; one a moment ahead reads waiting first", () => {
    const now = startJob(["--at", "+0m", "--", "bash", "-c", "exit 0"]);
    expect(cli(["wait", now]).status).toBe(0);
    expect(readRecord(dir, now)).toMatchObject({ state: "done", exit: 0 });
    // The case sets the lead, not a start's speed under load: the job waits an hour
    // ahead until it has been read waiting, then its `at` moves to now; the runner
    // rereads the record each poll and runs it.
    const soon = startJob(["--at", "+60m", "--", "bash", "-c", "echo ran"]);
    expect(readRecord(dir, soon).state).toBe("waiting");
    expect(cli(["list"]).out).toMatch(new RegExp(`${soon}  waiting until `));
    writeRecord(dir, { ...readRecord(dir, soon), at: new Date().toISOString() });
    const w = cli(["wait", soon]);
    expect(w.status).toBe(0);
    expect(w.out).toBe("ran\n");
    expect(readRecord(dir, soon).state).toBe("done");
  });

  it("removes an old ended job with every file it left, a Codex run's last message too", () => {
    const files = [".json", ".log", ".result.json", ".last.md"].map((ext) => join(dir, `old-1${ext}`));
    for (const f of files) writeFileSync(f, "");
    writeRecord(dir, {
      id: "old-1",
      kind: "agent",
      state: "stopped",
      started: "2026-01-02T03:04:05Z",
      ended: "2026-01-02T03:05:05Z",
      reported: true,
    });
    const t = cli(["tick"]);
    expect(t.status, t.err).toBe(0);
    expect(files.filter((f) => existsSync(f))).toEqual([]);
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

  it("re-arms a --rearm job whose runner and command were killed, and it runs to done", async () => {
    const mark = join(root, "ran-once");
    const id = startJob([
      "--rearm",
      "--",
      "bash",
      "-c",
      `if [ -f ${mark} ]; then echo second; else touch ${mark}; sleep 30; fi`,
    ]);
    const rec = readRecord(dir, id);
    // Under load the kill can land before bash has run its first line: the re-armed run
    // would then sleep too, never printing "second". Kill only once the mark is there.
    await waitUntil(
      () => existsSync(mark),
      () => `the first run's mark ${mark}`,
    );
    kill(rec.runnerPid);
    kill(-rec.pid);
    // A killed process lingers (still listed, then a zombie until reaped) for a while
    // under load: wait for what tick reads, the runner gone and the group empty.
    await waitUntil(
      () => !runnerAlive(rec) && !groupLive(rec.pid),
      () =>
        `runner ${rec.runnerPid} gone and group ${rec.pid} empty (alive: ${runnerAlive(rec)}, ${groupLive(rec.pid)})`,
    );
    const before = readFileSync(join(dir, `${id}.json`), "utf8");
    const dry = cli(["tick", "--dry-run"]);
    expect(dry.out).toMatch(new RegExp(`would re-arm ${id}`));
    expect(readFileSync(join(dir, `${id}.json`), "utf8")).toBe(before);
    const t = cli(["tick"]);
    expect(t.status, t.err).toBe(0);
    expect(t.out).toMatch(new RegExp(`^job tick: re-armed ${id}: `));
    expect(cli(["wait", id]).status).toBe(0);
    expect(readRecord(dir, id)).toMatchObject({ state: "done", rearmed: true });
    expect(Date.parse(readRecord(dir, id).rearmedAt)).toBeGreaterThan(Date.parse(JSON.parse(before).started));
    expect(readFileSync(join(dir, `${id}.log`), "utf8")).toMatch(/--- re-armed: .*\nsecond\n$/);
    expect(cli(["tick"]).out).toBe("");
  });

  it("re-arms nothing while the command's group lives, and reports it once", async () => {
    const id = startJob(["--rearm", "--label", "watch", "--", "sleep", "30"]);
    const rec = readRecord(dir, id);
    kill(rec.runnerPid);
    // Under load the killed runner can still be listed when tick reads it (tick then
    // does nothing): wait for tick's own probe to read it gone.
    await waitUntil(
      () => !runnerAlive(rec),
      () => `runner ${rec.runnerPid} gone`,
    );
    expect(groupLive(rec.pid)).toBe(true);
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

  describe("a lost agent job (RISA-1223, RISA-2178)", () => {
    /** @type {string} */ let fake;
    /** @type {string} */ let pids;
    // The job's id, its side session's name in it: a stop looks the session up machine-wide
    // (the live claude under `session.sh <name>`) and refuses two, so each copy of this file
    // running at once needs its own.
    const LOST = `agent-lost-${process.pid}`;
    const groupGone = (/** @type {number} */ pgid) => {
      try {
        process.kill(-pgid, 0);
        return false;
      } catch {
        return true;
      }
    };
    const startedOf = (/** @type {number} */ pid) => new Date(processOf(pid)?.startedMs ?? 0).toISOString();
    const pidIn = (/** @type {string} */ file) =>
      existsSync(join(pids, file)) ? Number(readFileSync(join(pids, file), "utf8").trim()) || 0 : 0;

    beforeEach(() => {
      fake = join(realpathSync(root), "fake");
      pids = join(fake, "pids");
      mkdirSync(pids, { recursive: true });
      // A stub claude (`claude` in ps) under a fake wrapper (`session.sh <name>` in ps).
      writeFileSync(join(fake, "claude"), "#!/bin/bash\ntrap 'exit 0' TERM\nwhile :; do sleep 0.2; done\n");
      chmodSync(join(fake, "claude"), 0o755);
      writeFileSync(
        join(fake, "session.sh"),
        'echo $$ > "$FAKE_PIDS/$1.wrapper"; "$FAKE_CLAUDE" & echo $! > "$FAKE_PIDS/$1"; wait\n',
      );
      // A fake session.sh start still waiting: on TERM it revokes its launcher, then lingers.
      mkdirSync(join(fake, "opener"), { recursive: true });
      writeFileSync(
        join(fake, "opener", "session.sh"),
        `trap 'mv "$1" "$1.revoked"; sleep 4; exit 143' TERM\nsleep 60 & wait $!\n`,
      );
      env = {
        ...env,
        RISA_CLAUDE_BIN: join(fake, "claude"),
        FAKE_CLAUDE: join(fake, "claude"),
        FAKE_PIDS: pids,
      };
    });

    /**
     * Writes a lost agent job (its runner gone) whose side session is SIDE: `live` (a
     * record of a running stub claude), `claim` (only a start claim, held by a fake
     * wrapper) or `none`; OPENER is a still-waiting opener's group, else a dead pid.
     * The wrapper runs under a shell of its own (its reaper) in a managed group.
     * @param {"live" | "claim" | "none"} side @param {number} [opener]
     */
    const lostAgent = async (side, opener = 999998) => {
      const id = LOST;
      const name = `side-${id}`;
      writeRecord(dir, {
        id,
        kind: "agent",
        label: "side",
        owner: "test",
        state: "running",
        started: new Date(Date.now() - 60_000).toISOString(),
        runnerPid: 999999,
        runnerCmd: null,
        pid: opener,
        rearm: true,
        session: name,
      });
      writeFileSync(join(dir, `${id}.log`), "");
      if (side === "none") return { id, wrapper: 0, claude: 0 };
      spawnGroup("bash", ["-c", 'bash "$0" "$1" & wait', join(fake, "session.sh"), name], {
        env,
        stdio: "ignore",
        limit: 60,
      });
      await waitUntil(() => pidIn(name) && pidIn(`${name}.wrapper`));
      const [claude, wrapper] = [pidIn(name), pidIn(`${name}.wrapper`)];
      if (side === "live")
        writeFileSync(
          join(sessions, `${name}.json`),
          JSON.stringify({ name, pid: claude, started: startedOf(claude) }),
        );
      else
        writeFileSync(
          join(sessions, `${name}.pending`),
          JSON.stringify({ pid: wrapper, started: startedOf(wrapper) }),
        );
      return { id, wrapper, claude };
    };

    it("stops a running side session, reports it once, and a second tick does nothing", async () => {
      const { id, claude } = await lostAgent("live");
      const t = cli(["tick"]);
      expect(t.status, t.err).toBe(0);
      expect(t.out).toMatch(
        new RegExp(`^job tick: stopped ${id}: its runner is gone; stopped its side session side-${id} \\(`),
      );
      await waitUntil(() => !alive(claude));
      expect(readRecord(dir, id)).toMatchObject({ reported: true });
      expect(readRecord(dir, id).rearmed).toBeUndefined();
      expect(reports()).toHaveLength(1);
      expect(cli(["tick"]).out).toBe("");
    });

    it("stops a wrapper that holds only its start claim before stamping the job reported", async () => {
      const { id, wrapper } = await lostAgent("claim");
      const t = cli(["tick"]);
      expect(t.out).toMatch(new RegExp(`^job tick: stopped ${id}: .*starting wrapper`));
      expect(alive(wrapper)).toBe(false);
      expect(readRecord(dir, id)).toMatchObject({ reported: true });
    });

    it("reports one with nothing running as not running", async () => {
      const { id } = await lostAgent("none");
      expect(cli(["tick"]).out).toBe(
        `job tick: reported ${id}: its runner is gone; its side session side-${id} isn't running\n`,
      );
      expect(readRecord(dir, id)).toMatchObject({ reported: true });
    });

    it("stops a still-waiting opener (its launcher revoked) and reports only on the tick after it is gone", async () => {
      const launcher = join(sessions, `side-${LOST}.1.launch`);
      writeFileSync(launcher, "exit 0\n");
      // The opener leads its managed group, as a job's opener does.
      const opener = Number(
        spawnGroup("bash", [join(fake, "opener", "session.sh"), launcher], {
          env,
          stdio: "ignore",
          limit: 60,
        }).pid,
      );
      await waitUntil(() => processOf(opener));
      const { id } = await lostAgent("none", opener);
      expect(cli(["tick"]).out).toMatch(
        new RegExp(`^job tick: stopping ${id}: .*left for the next tick\\n$`),
      );
      expect(existsSync(launcher)).toBe(false);
      expect(existsSync(`${launcher}.revoked`)).toBe(true);
      expect(readRecord(dir, id).reported).toBeUndefined();
      await waitUntil(() => groupGone(opener));
      expect(cli(["tick"]).out).toMatch(new RegExp(`^job tick: reported ${id}: `));
      expect(readRecord(dir, id)).toMatchObject({ reported: true });
    });

    it("risa job stop on it stops its running side session", async () => {
      const { id, claude } = await lostAgent("live");
      const r = cli(["stop", id]);
      expect(r.status, r.err).toBe(0);
      await waitUntil(() => !alive(claude));
      expect(readRecord(dir, id).state).toBe("stopped");
    });

    it("--dry-run says it would stop it and stops nothing", async () => {
      const { id, claude } = await lostAgent("live");
      expect(cli(["tick", "--dry-run"]).out).toMatch(new RegExp(`^job tick: would stop ${id}: `));
      expect(alive(claude)).toBe(true);
      expect(readRecord(dir, id).reported).toBeUndefined();
    });
  });
});
