// Waits (waits.ts, RISA-1708), alone: started, polled, stopped and brought back in a temp git repo
// (the fictional project `sample`), a temp jobs folder, their check a flag file. The tick, which
// brings one back and runs its failed follow-up again, is tick.test.mjs's. Who a wait
// tells is messaging/wait-tell.test.mjs's.
//
// The runners and polls these tests start are detached groups outside runGroup's watchdog, so a
// killed worker's afterEach never ends them (RISA-1870). Each node process they start loads BOUND
// (NODE_OPTIONS): it SIGKILLs itself within ~200 ms of this worker being gone.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scaledWait } from "../test-support/test-limits.mjs";
import { alive, removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { stopJob, waitJob } from "./control.ts";
import { groupLive, logPath, readRecord, readRecords, runnerAlive, writeRecord } from "./record.ts";
import { spawnRunner } from "./runner.ts";
import { tick, tickActions } from "./tick.ts";
import { poll, resultOf, startWait } from "./waits.ts";

const BOUND = `const o=${process.pid};setInterval(()=>{try{process.kill(o,0)}catch(e){if(e.code==="ESRCH")process.kill(process.pid,"SIGKILL")}},200).unref();`;
const BOUND_IMPORT = `--import=data:text/javascript,${encodeURIComponent(BOUND)}`;

/** @type {string} */ let root;
/** @type {string} */ let main;
/** @type {string} */ let dir;
/** @type {Record<string, string | undefined>} */ let env;

const git = (/** @type {string[]} */ args, cwd = main) => {
  const who = ["-c", "user.name=Sample", "-c", "user.email=sample@example.test"];
  const r = runGroup("git", [...who, ...args], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
};
const flag = () => join(root, "flag");
const followed = () => join(root, "followed");
/** Starts a wait on the flag file, its follow-up noting the exit it was given, with FIELDS over it. */
const start = (/** @type {object} */ fields = {}, cwd = main) =>
  startWait(
    {
      check: { cmd: ["test", "-f", flag()] },
      condition: "the flag",
      then: `echo "$RISA_JOB_EXIT" >> "${followed()}"`,
      label: "flag",
      ...fields,
    },
    { env, cwd },
  );
const read = (/** @type {string} */ id) => /** @type {any} */ (readRecord(dir, id));
/** ID's record once its poll runs: a null pid would read as a poll that has ended (RISA-5952). */
const polling = (/** @type {string} */ id) => {
  const record = read(id);
  expect(record).toMatchObject({ state: "running", pid: expect.any(Number) });
  expect(record.pid).toBeGreaterThan(0);
  return record;
};
const quiet = { out: () => {}, err: () => {} };
const waitFor = (/** @type {string} */ id) => waitJob(id, { env, cwd: main, ...quiet });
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
const dead = { alive: () => false, groupAlive: () => false };
/** A tick in this process; PROBES default to the real ones. */
const tickNow = (/** @type {object} */ probes = {}) => {
  let text = "";
  tick(["--on-lost", "true"], env, main, (s) => (text += s), {
    ...probes,
  });
  return text;
};
/** Kills a wait's runner and its poll's group, as a crash or a reboot does. */
const lose = async (/** @type {string} */ id) => {
  const { runnerPid, pid } = polling(id);
  kill(runnerPid);
  kill(-pid);
  await until(() => !runnerAlive(read(id)) && !groupLive(pid));
};

beforeEach(() => {
  root = realpathSync(tempDir("risa-waits-"));
  main = join(root, "sample");
  dir = join(root, "jobs");
  for (const d of [main, dir]) mkdirSync(d);
  git(["init", "-q", "-b", "main"]);
  git(["commit", "-q", "--allow-empty", "-m", "init"]);
  env = {
    ...process.env,
    RISA_JOBS_DIR: dir,
    RISA_ASKS_DIR: join(root, "asks"),
    RISA_JOB_POLL_MS: "50",
    RISA_WATCH_POLL_MS: "100",
    RISA_JOB_KILL_GRACE: "2",
    RISA_SIGNAL: "off",
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} ${BOUND_IMPORT}`.trim(),
  };
  for (const k of ["RISA_SESSION_NAME", "RISA_SESSION"]) delete env[k];
});
afterEach(() => {
  for (const r of readRecords(dir)) {
    if (r.pid) kill(-r.pid);
    if (r.runnerPid) kill(r.runnerPid);
  }
  removeTemp(root);
});

describe("a wait", () => {
  it("ends once its command passes, the last line its result, and runs its follow-up", () => {
    const id = start({
      check: { cmd: ["sh", "-c", `test -f "${flag()}" && echo one && echo "  two  words"`] },
    });
    expect(read(id)).toMatchObject({ state: "running", watch: { condition: "the flag" }, cwd: main });
    writeFileSync(flag(), "");
    expect(waitFor(id)).toBe(0);
    expect(read(id)).toMatchObject({ state: "done", then: { exit: 0 } });
    expect(readFileSync(logPath(dir, id), "utf8")).toContain("wait met: two words\n");
    expect(readFileSync(followed(), "utf8")).toBe("0\n");
  });

  it("ends at its time", () => {
    const at = new Date(Date.now() + 200).toISOString();
    const id = start({ check: { at } });
    expect(waitFor(id)).toBe(0);
    expect(Date.now()).toBeGreaterThanOrEqual(Date.parse(at));
    expect(readFileSync(logPath(dir, id), "utf8")).toContain(`wait met: ${at}\n`);
  });

  it("runs from the main checkout, named after the worktree it was started in, and outlives that", () => {
    const wt = join(root, "sample-2");
    git(["worktree", "add", "-q", "-b", "slice/sample/2", wt]);
    const id = start({ check: { cmd: ["test", "-f", flag()], cwd: wt } }, wt);
    expect(id.startsWith("sample-2-")).toBe(true);
    expect(read(id)).toMatchObject({ cwd: main, checkout: wt });
    git(["worktree", "remove", "--force", wt]);
    writeFileSync(flag(), "");
    expect(waitFor(id)).toBe(0);
  });

  it("makes a check from the job's own folder", () => {
    const id = start({ check: { cmd: (/** @type {string} */ folder) => ["echo", folder] } });
    expect(waitFor(id)).toBe(0);
    expect(readFileSync(logPath(dir, id), "utf8")).toContain(`wait met: ${join(dir, `${id}.d`)}\n`);
  });
});

/** Waits until the poll PID and its RUNNERPID have ended by themselves; leaves neither. */
const bothEnd = async (/** @type {{ pid: number, runnerPid: number }} */ { pid, runnerPid }) => {
  try {
    await until(() => !groupLive(pid) && !alive(runnerPid));
  } finally {
    if (pid) kill(-pid);
    if (runnerPid) kill(runnerPid);
  }
};

it("a wait whose jobs folder is gone ends, its runner too, as nobody can hear of it (RISA-5870)", async () => {
  const record = polling(start());
  removeTemp(dir);
  await bothEnd(record);
});

it("so does one whose jobs folder is a file now, and its runner ends without a fault (RISA-5946)", async () => {
  // The folder by a link, moved to a file in one step: the poll never finds nothing there.
  const link = join(root, "jobs-link");
  symlinkSync(dir, link);
  env.RISA_JOBS_DIR = link;
  // The runner's exit code, which nothing else keeps: its stderr is nobody's.
  const exits = join(root, "exits");
  const noted = `import{appendFileSync as a}from"node:fs";if(process.argv[2]==="supervise")process.on("exit",(c)=>a(${JSON.stringify(exits)},c+";"));`;
  env.NODE_OPTIONS += ` --import=data:text/javascript,${encodeURIComponent(noted)}`;
  const record = polling(start());
  writeFileSync(join(root, "file"), "");
  symlinkSync(join(root, "file"), `${link}.next`);
  renameSync(`${link}.next`, link);
  await bothEnd(record);
  expect(readFileSync(exits, "utf8")).toBe("0;");
});

describe("poll", () => {
  /** A script that counts its runs in COUNT, and the count. */
  const counted = (/** @type {string} */ then) => {
    const count = join(testTempDir("risa-waits-poll-"), "count");
    const cmd = ["sh", "-c", `echo x >> "${count}"; n=$(wc -l < "${count}"); ${then}`];
    return { cmd, runs: () => readFileSync(count, "utf8").split("\n").length - 1 };
  };

  it("checks again after any other exit, until one passes", async () => {
    const { cmd, runs } = counted('[ "$n" -ge 3 ] && echo "all green" || exit 7');
    const out = vi.fn();
    await poll({ cmd }, { intervalMs: 1, out });
    expect(runs()).toBe(3);
    expect(out).toHaveBeenCalledWith("wait met: all green\n");
  });

  it("ends a check past its limit with its whole group, reads it as not met, and checks again", async () => {
    const pid = join(root, "pid");
    const { cmd, runs } = counted(`[ "$n" -ge 2 ] || { sleep 60 & echo $! > "${pid}"; wait; }`);
    const out = vi.fn();
    await poll({ cmd }, { intervalMs: 1, limitMs: scaledWait(500), out });
    expect(runs()).toBe(2);
    expect(out).toHaveBeenCalledWith(expect.stringMatching(/^check: ended: it still ran after [\d.]+ s\n$/));
    expect(out).toHaveBeenCalledWith("wait met: exit 0\n");
    await until(() => !alive(Number(readFileSync(pid, "utf8"))));
  });

  it("is met once its command exits, whatever that left running with its stderr (RISA-4794)", async () => {
    const pidFile = join(root, "left");
    const cmd = ["bash", "-c", `sleep 60 >/dev/null & echo $! > "${pidFile}"; echo yes`];
    const limitMs = scaledWait(20_000);
    const from = Date.now();
    const out = vi.fn();
    await poll({ cmd }, { intervalMs: 1, limitMs, out });
    expect(Date.now() - from).toBeLessThan(limitMs);
    expect(out.mock.calls).toEqual([["wait met: yes\n"]]);
    process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL");
  });

  it("logs what a check says on stderr, or why it couldn't start, once until it changes", async () => {
    const { cmd } = counted(
      '[ "$n" -ge 3 ] && echo "wait met: no" >&2 && echo yes || { echo "no sample" >&2; exit 1; }',
    );
    const out = vi.fn();
    await poll({ cmd }, { intervalMs: 1, out });
    const lines = out.mock.calls.flat();
    expect(lines).toEqual(["check: no sample\n", "check: wait met: no\n", "wait met: yes\n"]);
    expect(resultOf(lines.join(""))).toBe("yes");
    expect(resultOf(lines[0])).toBeNull();
  });

  it("runs its command in its folder, and here once that is gone", async () => {
    const [there, gone] = [join(root, "there"), join(root, "gone")];
    mkdirSync(there);
    const out = vi.fn();
    await poll({ cmd: ["pwd"], cwd: there }, { out });
    await poll({ cmd: ["pwd"], cwd: gone }, { out });
    expect(out.mock.calls.flat()).toEqual([`wait met: ${there}\n`, `wait met: ${process.cwd()}\n`]);
  });
});

describe("stopping a wait", () => {
  it("ends it stopped and stamped, its follow-up not run, and the tick leaves it", () => {
    const id = start();
    const { runnerPid, pid } = polling(id);
    stopJob(id, { env, cwd: main, out: () => {} });
    expect(read(id)).toMatchObject({ state: "stopped", watch: { stopAsked: expect.any(String) } });
    // Its runner is this process's child: runnerAlive reads its zombie as gone.
    expect(runnerAlive({ ...read(id), runnerPid }) || groupLive(pid)).toBe(false);
    expect(tickActions(readRecords(dir), dead)).toEqual([]);
    expect(tickNow()).toBe("");
    expect(existsSync(followed())).toBe(false);
  });

  it("still ends stopped when a re-arm slipped in under it and wrote over the stamp", async () => {
    const id = start();
    const first = polling(id);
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
        const r = read(id);
        const { stopAsked: _, ...watch } = r.watch;
        writeRecord(dir, { ...r, state: "running", runnerPid: null, runnerCmd: null, pid: null, watch });
        spawnRunner(dir, id, env, main);
        second = polling(id);
      },
    });
    expect(second?.runnerPid).toBeTruthy();
    expect(second.runnerPid).not.toBe(first.runnerPid);
    expect(text).toContain(`job ${id}: stopped`);
    expect(read(id)).toMatchObject({ state: "stopped", watch: { stopAsked: expect.any(String) } });
    // The second runner is this process's child: runnerAlive reads its zombie as gone. Waited for: past
    // the grace the stop KILLs what is left and returns, and a busy machine takes a moment to end it.
    for (const r of [first, second]) await until(() => !runnerAlive(r) && !groupLive(r.pid));
    expect(tickActions(readRecords(dir), dead)).toEqual([]);
  });

  it("finished by the tick when it died halfway: the stamp there, the runner gone", async () => {
    const id = start();
    await lose(id);
    writeRecord(dir, { ...read(id), watch: { ...read(id).watch, stopAsked: "2026-12-01T00:00:00.000Z" } });
    expect(tickActions(readRecords(dir), dead).map((a) => a.type)).toEqual(["finish-stop"]);
    expect(tickNow()).toMatch(new RegExp(`stopped ${id}`));
    expect(read(id).state).toBe("stopped");
    expect(tickNow()).toBe("");
    expect(existsSync(followed())).toBe(false);
  });

  it("asked before its runner starts: written stopped, its command never run", async () => {
    const id = start();
    await lose(id);
    const ran = join(root, "ran");
    writeRecord(dir, {
      ...read(id),
      runnerPid: null,
      pid: null,
      rearmedAt: new Date().toISOString(),
      cmd: ["touch", ran],
      watch: { ...read(id).watch, stopAsked: new Date().toISOString() },
    });
    spawnRunner(dir, id, env, main);
    await until(() => !runnerAlive(read(id)));
    expect(read(id)).toMatchObject({ state: "stopped", pid: null });
    expect(existsSync(ran)).toBe(false);
  });
});

describe("a wait whose runner is lost", () => {
  it("is brought back each time, and still ends", async () => {
    const id = start();
    for (let n = 0; n < 2; n++) {
      await lose(id);
      expect(tickNow()).toMatch(new RegExp(`re-armed ${id}`));
      expect(runnerAlive(read(id))).toBe(true);
    }
    writeFileSync(flag(), "");
    expect(waitFor(id)).toBe(0);
    expect(readFileSync(followed(), "utf8")).toBe("0\n");
  });

  it("has its leftover poll ended first, and is never reported", async () => {
    const id = start();
    const { runnerPid, pid } = polling(id);
    kill(runnerPid);
    await until(() => !runnerAlive(read(id)));
    expect(tickNow()).toMatch(new RegExp(`ended ${id}'s poll \\(SIGTERM\\)`));
    await until(() => !groupLive(pid));
    expect(tickNow()).toMatch(new RegExp(`re-armed ${id}`));
    expect(existsSync(join(root, "asks"))).toBe(false);
  });

  for (const [what, target] of /** @type {const} */ ([
    ["its runner", "runner"],
    ["its poll's group", "group"],
  ]))
    it(`by a SIGTERM to ${what} (a shutdown) stays for the tick, its follow-up not run`, async () => {
      const id = start();
      const { runnerPid, pid } = polling(id);
      kill(target === "runner" ? runnerPid : -pid, "SIGTERM");
      await until(() => !alive(runnerPid) && !groupLive(pid));
      expect(read(id).state).toBe("running");
      expect(read(id).watch.stopAsked).toBeUndefined();
      expect(read(id).then.exit).toBeUndefined();
      expect(existsSync(followed())).toBe(false);
      expect(tickActions(readRecords(dir), dead).map((a) => a.type)).toEqual(["rearm"]);
    });
});

describe("the tick's rules for waits", () => {
  const rec = (/** @type {object} */ o) => ({
    id: "j",
    kind: "command",
    state: "running",
    pid: 42,
    rearm: true,
    ...o,
  });
  const watch = { condition: "time:2026-06-01T10:00:00.000Z" };
  const types = (/** @type {object} */ o, probes = dead) => tickActions([rec(o)], probes).map((a) => a.type);

  it("re-arms a lost wait however often; a plain --rearm job once", () => {
    expect(types({ watch })).toEqual(["rearm"]);
    expect(types({ watch, rearmed: true })).toEqual(["rearm"]);
    expect(types({ rearmed: true })).toEqual(["lost"]);
  });

  it("reaps a lost wait's live poll, hard once stamped; a plain job is reported", () => {
    const live = { ...dead, groupAlive: () => true };
    expect(tickActions([rec({ watch })], live)).toEqual([{ type: "reap", id: "j", why: expect.any(String) }]);
    expect(tickActions([rec({ watch: { ...watch, reapAt: "x" } })], live)).toEqual([
      { type: "reap", id: "j", why: expect.any(String), hard: true },
    ]);
    expect(types({}, live)).toEqual(["lost"]);
  });

  it("runs an ended wait's follow-up again when it failed or was cut off, not when it ran, runs or was given up", () => {
    const up = { ...dead, alive: () => true };
    const ended = { watch, state: "done", exit: 0 };
    const then = { cmd: "tell" };
    expect(types({ ...ended, then: { ...then, exit: 1 } }, up)).toEqual(["then"]);
    expect(types({ ...ended, state: "failed", exit: 2, then: { ...then, exit: 1 } }, up)).toEqual(["then"]);
    expect(types({ ...ended, then })).toEqual(["then"]);
    expect(types({ ...ended, then }, up)).toEqual([]);
    expect(types({ ...ended, then: { ...then, exit: 0 } })).toEqual([]);
    expect(types({ ...ended, then: { ...then, exit: 1, gaveUp: "x" } })).toEqual([]);
    expect(types({ ...ended, watch: { ...watch, stopAsked: "x" }, then: { ...then, exit: 1 } })).toEqual([]);
    expect(types({ ...ended, watch: undefined, then: { ...then, exit: 1 } })).toEqual([]);
  });

  it("counts a follow-up that hangs as a failed one, and ends its whole group", () => {
    const pid = join(root, "then-pid");
    const then = { cmd: `sleep 30 & echo $! > "${pid}"; wait`, exit: 1 };
    writeRecord(dir, rec({ id: "sample-w3", label: "x", watch, state: "done", exit: 0, cwd: main, then }));
    expect(tickNow({ thenLimitMs: scaledWait(500) })).toMatch(
      /sample-w3's follow-up failed again \(try 1 of 3\): it ran past/,
    );
    expect(read("sample-w3").then).toMatchObject({ exit: 1, tries: 1 });
    expect(alive(Number(readFileSync(pid, "utf8")))).toBe(false);
  });
});
