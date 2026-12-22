// Stopping a wait (RISA-1708): `job stop` stamps `watch.stopAsked` before it signals, the
// tick and a starting runner leave a stamped record alone (a stop that died halfway is
// finished), a re-arm slipped in under a stop is stopped too, a shutdown's signal leaves
// the wait for the tick to re-arm, and `job watch --stop-for` / `--stop-from` (commands/rm.sh's
// worktree removals). A temp git repo (the fictional project `sample`) as the main
// checkout, a temp jobs folder, the `cmd` condition polling a flag file.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  groupLive,
  newRecord,
  readRecord,
  readRecords,
  runnerAlive,
  spawnRunner,
  stopJob,
  writeRecord,
} from "../jobs/door.ts";
import { tick, tickActions } from "./job-tick.ts";
import { declare } from "./job-watch.ts";
import { workAlive } from "./job-agent.ts";
import { listMessages, sessionMailbox } from "../asks/messages.ts";
import { alive, removeTemp, runGroup, tempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";

const CLI = new URL("../commands/job-front.ts", import.meta.url).pathname;

/** @type {string} */ let root;
/** @type {string} */ let main;
/** @type {string} */ let dir;
/** @type {Record<string, string | undefined>} */ let env;

const cli = (/** @type {string[]} */ args, cwd = main) => {
  const r = runGroup("node", [CLI, ...args], { cwd, env, encoding: "utf8", limit: 60 });
  return { status: r.status, out: String(r.stdout), err: String(r.stderr).trim() };
};
const git = (/** @type {string[]} */ args, cwd = main) =>
  execFileSync("git", ["-c", "user.name=Sample", "-c", "user.email=sample@example.test", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
/** `job watch`'s arguments: a wait on a flag file that never appears. */
const WATCH = (/** @type {string} */ role, /** @type {string} */ name) => [
  "watch",
  "--for",
  "cmd",
  "--tell",
  role,
  "--",
  "test",
  "-f",
  join(root, `never-${name}`),
];
const declareJob = (role = "orchestrator:sample", name = "a", cwd = main) => {
  const r = cli(WATCH(role, name), cwd);
  expect(r.status, r.err).toBe(0);
  return r.out.trim().split("\n")[0];
};
const kill = (/** @type {number} */ pid, sig = "SIGKILL") => {
  try {
    process.kill(pid, sig);
  } catch {
    // gone
  }
};
const pause = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const until = async (/** @type {() => boolean} */ ok, ms = scaledWait(10_000)) => {
  for (const end = Date.now() + ms; Date.now() < end; await pause(50)) if (ok()) return;
  throw new Error("timed out");
};
/** `until` blocking, for a hook that runs inside a synchronous call. */
const untilSync = (/** @type {() => boolean} */ ok, ms = scaledWait(10_000)) => {
  for (
    const end = Date.now() + ms;
    Date.now() < end;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
  )
    if (ok()) return;
  throw new Error("timed out");
};
const mailbox = (session = "prd-sample") => listMessages(sessionMailbox(main, session, {}));
const real = { now: 0, alive: runnerAlive, groupAlive: (/** @type {any} */ r) => groupLive(r.pid) };
const dead = { now: 0, alive: () => false, groupAlive: () => false };
/** A tick in this process; PROBES default to the real ones. */
const tickNow = (/** @type {object} */ probes = {}) => {
  let text = "";
  tick([], env, main, (s) => (text += s), {
    alive: runnerAlive,
    groupAlive: workAlive(env, main),
    ...probes,
  });
  return text;
};
/** A watch record written by hand (declare's fields) with FIELDS over it. */
const handWatch = (/** @type {string} */ id, /** @type {any} */ fields = {}) => {
  const d = declare(WATCH("orchestrator:sample", id).slice(1), { main });
  writeRecord(dir, {
    ...newRecord({
      id,
      label: d.label,
      cmd: d.cmd,
      cwd: d.cwd,
      owner: "main",
      now: new Date(Date.now() - 60_000),
      then: d.then,
      rearm: true,
      watch: d.watch,
    }),
    ...(d.topic ? { topic: d.topic } : {}),
    ...fields,
  });
};

beforeEach(() => {
  root = realpathSync(tempDir("risa-job-watch-stop-"));
  main = join(root, "sample");
  dir = join(root, "jobs");
  const stubs = join(root, "bin");
  for (const d of [main, dir, stubs]) mkdirSync(d);
  for (const name of ["osascript", "notify-send"]) {
    writeFileSync(join(stubs, name), "#!/bin/sh\nexit 0\n");
    chmodSync(join(stubs, name), 0o755);
  }
  git(["init", "-q", "-b", "main"]);
  git(["commit", "-q", "--allow-empty", "-m", "init"]);
  env = {
    ...process.env,
    PATH: `${stubs}:${process.env.PATH}`,
    RISA_JOBS_DIR: dir,
    RISA_ASKS_DIR: join(root, "asks"),
    RISA_SESSIONS_DIR: join(root, "sessions"),
    RISA_JOB_POLL_MS: "50",
    RISA_WATCH_POLL_MS: "100",
    RISA_JOB_KILL_GRACE: "2",
    RISA_SIGNAL: "off",
  };
  for (const k of ["RISA_SESSION_NAME", "RISA_SESSION", "RISA_ASK_NOTIFY", "RISA_MESSAGES_DIR"])
    delete env[k];
});
afterEach(() => {
  for (const r of readRecords(dir)) {
    if (r.pid) kill(-r.pid);
    if (r.runnerPid) kill(r.runnerPid);
  }
  removeTemp(root);
});

describe("job stop on a wait", () => {
  it("ends a running wait stopped and stamped, tells nobody, and the tick leaves it", () => {
    const id = declareJob();
    const { runnerPid, pid } = readRecord(dir, id);
    const r = cli(["stop", id]);
    expect(r.status, r.err).toBe(0);
    expect(readRecord(dir, id)).toMatchObject({ state: "stopped", watch: { stopAsked: expect.any(String) } });
    expect(alive(runnerPid) || groupLive(pid)).toBe(false);
    expect(tickActions(readRecords(dir), dead)).toEqual([]);
    expect(tickNow()).toBe("");
    expect(mailbox()).toEqual([]);
  });

  it("still ends stopped when a re-arm slipped in under it and wrote over the stamp", () => {
    const id = declareJob();
    const first = readRecord(dir, id);
    /** @type {any} */ let second = null;
    let text = "";
    stopJob(id, {
      env,
      cwd: main,
      out: (s) => (text += s),
      afterSignal: () => {
        // The re-arm comes once the first runner has ended: a runner still ending reads the
        // record before the re-arm's write and writes it back after (RISA-3182).
        untilSync(() => !runnerAlive(first) && !groupLive(first.pid));
        const r = readRecord(dir, id);
        const { stopAsked: _, ...watch } = r.watch;
        writeRecord(dir, { ...r, state: "running", runnerPid: null, runnerCmd: null, pid: null, watch });
        spawnRunner(dir, id, env, main);
        second = readRecord(dir, id);
      },
    });
    expect(second?.runnerPid).toBeTruthy();
    expect(second.runnerPid).not.toBe(first.runnerPid);
    expect(text).toContain(`job ${id}: stopped`);
    expect(readRecord(dir, id)).toMatchObject({ state: "stopped", watch: { stopAsked: expect.any(String) } });
    // The second runner is this process's child: runnerAlive reads its zombie as gone.
    for (const r of [first, second]) expect(runnerAlive(r) || groupLive(r.pid)).toBe(false);
    expect(tickActions(readRecords(dir), dead)).toEqual([]);
  });
});

describe("a stamped wait", () => {
  it("still running with its runner gone (a stop that died halfway) is finished by the tick", () => {
    handWatch("sample-w1", { runnerPid: 999_999, runnerCmd: "job.mjs supervise sample-w1" });
    const r = readRecord(dir, "sample-w1");
    writeRecord(dir, { ...r, watch: { ...r.watch, stopAsked: "2026-12-01T00:00:00.000Z" } });
    expect(tickActions(readRecords(dir), dead).map((a) => a.type)).toEqual(["finish-stop"]);
    expect(tickNow({ alive: () => false })).toMatch(/stopped sample-w1/);
    expect(readRecord(dir, "sample-w1").state).toBe("stopped");
    expect(tickNow({ alive: () => false })).toBe("");
    expect(mailbox()).toEqual([]);
  });

  it("is written stopped by a runner starting on it, which never runs its command", async () => {
    const flag = join(root, "ran");
    handWatch("sample-w2");
    const r = readRecord(dir, "sample-w2");
    writeRecord(dir, {
      ...r,
      cmd: ["sh", "-c", `touch ${flag}`],
      watch: { ...r.watch, stopAsked: new Date().toISOString() },
    });
    spawnRunner(dir, "sample-w2", env, main);
    await until(() => !runnerAlive(readRecord(dir, "sample-w2")));
    await pause(200);
    expect(readRecord(dir, "sample-w2")).toMatchObject({ state: "stopped", pid: null });
    expect(existsSync(flag)).toBe(false);
  });
});

describe("a signal not through job stop (a shutdown)", () => {
  for (const [what, target] of /** @type {const} */ ([
    ["its runner", "runner"],
    ["its poll's group", "group"],
  ]))
    it(`SIGTERM to ${what} leaves the wait for the tick to re-arm, untold`, async () => {
      const id = declareJob();
      const { runnerPid, pid } = readRecord(dir, id);
      kill(target === "runner" ? runnerPid : -pid, "SIGTERM");
      await until(() => !alive(runnerPid) && !groupLive(pid));
      const r = readRecord(dir, id);
      expect(r.state).toBe("running");
      expect(r.watch.stopAsked).toBeUndefined();
      expect(r.then.exit).toBeUndefined();
      expect(mailbox()).toEqual([]);
      expect(tickActions(readRecords(dir), real).map((a) => a.type)).toEqual(["rearm"]);
    });
});

describe("job watch --stop-for and --stop-from", () => {
  it("--stop-for stops the waits that tell the session, a lost one too, and leaves the planner's", async () => {
    const running = declareJob("orchestrator:sample", "a");
    const lost = declareJob("orchestrator:sample", "b");
    const planner = declareJob("planner:sample", "c");
    const { runnerPid, pid } = readRecord(dir, lost);
    kill(runnerPid);
    kill(-pid);
    await until(() => !runnerAlive(readRecord(dir, lost)) && !groupLive(pid));
    const r = cli(["watch", "--stop-for", "prd-sample"]);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain(running);
    expect(r.out).toContain(lost);
    expect(r.out).not.toContain(planner);
    for (const id of [running, lost])
      expect(readRecord(dir, id)).toMatchObject({
        state: "stopped",
        watch: { stopAsked: expect.any(String) },
      });
    expect(readRecord(dir, planner).state).toBe("running");
    expect(runnerAlive(readRecord(dir, planner))).toBe(true);
    const t = tickNow();
    expect(t).not.toContain(running);
    expect(t).not.toContain(lost);
    expect(mailbox()).toEqual([]);
  });

  it("--stop-from stops the wait declared from that worktree exactly, not one from sample-30", () => {
    const trees = ["3", "30"].map((n) => {
      const wt = join(root, `sample-${n}`);
      git(["worktree", "add", "-q", "-b", `slice/sample/${n}`, wt]);
      return wt;
    });
    const [three, thirty] = trees.map((wt, k) => declareJob("orchestrator:sample", `s${k}`, wt));
    const topic = declareJob("orchestrator:sample", "main");
    expect(three.startsWith("sample-3-")).toBe(true);
    const r = cli(["watch", "--stop-from", "sample-3"], root);
    expect(r.status, r.err).toBe(0);
    expect(r.out).toContain(three);
    expect(readRecord(dir, three).state).toBe("stopped");
    for (const id of [thirty, topic]) expect(readRecord(dir, id).state).toBe("running");
  });
});
