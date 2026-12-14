// `risa job watch` end to end (RISA-1708): a temp git repo (the fictional project
// `sample`) as the main checkout, a temp jobs folder and asks folder, and the `cmd`
// condition polling a flag file. The tick's wait rules (re-arm however often, reap a
// leftover poll, tell an untold wait, give up after three failed tells) and `job wait`
// through a lost runner.
//
// The runners and polls these tests start (job.mjs's spawnRunner and runCommand, and
// the tick's re-arms) are detached groups outside runGroup's watchdog, so a killed
// worker's afterEach never ends them (RISA-1870). Each node process they start loads
// BOUND (NODE_OPTIONS): it SIGKILLs itself within ~200 ms of this worker being gone, so
// nothing polls on after a killed test file.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { groupLive, newRecord, readRecord, readRecords, runnerAlive, writeRecord } from "./job.mjs";
import { tick, tickActions } from "./job-tick.mjs";
import { declare, parseCondition, poll } from "./job-watch.ts";
import { workAlive } from "./job-agent.mjs";
import { listMessages, sessionMailbox } from "../asks/messages.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";

const CLI = new URL("./job.mjs", import.meta.url).pathname;
const BOUND = `const o=${process.pid};setInterval(()=>{try{process.kill(o,0)}catch(e){if(e.code==="ESRCH")process.kill(process.pid,"SIGKILL")}},200).unref();`;
const BOUND_IMPORT = `--import=data:text/javascript,${encodeURIComponent(BOUND)}`;

/** @type {string} */ let root;
/** @type {string} */ let main;
/** @type {string} */ let dir;
/** @type {string} */ let asks;
/** @type {string} */ let flag;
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
const WATCH = (/** @type {string} */ file) => [
  "watch",
  "--for",
  "cmd",
  "--tell",
  "orchestrator:sample",
  "--note",
  "then land",
  "--",
  "test",
  "-f",
  file,
];
const declareJob = (cwd = main, file = flag) => {
  const r = cli(WATCH(file), cwd);
  expect(r.status, r.err).toBe(0);
  const [id, line] = r.out.trim().split("\n");
  expect(line).toBe(`run \`risa job wait ${id}\` in the background`);
  return id;
};
const kill = (/** @type {number} */ pid, sig = "SIGKILL") => {
  try {
    process.kill(pid, sig);
  } catch {
    // gone
  }
};
const pause = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const until = async (/** @type {() => boolean} */ ok, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await pause(50)) if (ok()) return;
  throw new Error("timed out");
};
const mailbox = () => listMessages(sessionMailbox(main, "prd-sample", {}));
const reports = () =>
  readdirSync(asks, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".json"))
    .map((f) => readFileSync(join(asks, f), "utf8"))
    .filter((t) => t.includes('"report"'));
/** Kills a record's runner and its poll's group: a lost wait. */
const lose = (/** @type {string} */ id) => {
  const { runnerPid, pid } = readRecord(dir, id);
  kill(runnerPid);
  kill(-pid);
};
/** A tick in this process with the runner read dead. */
const tickNow = (/** @type {object} */ probes = {}) => {
  let text = "";
  tick([], env, main, (s) => (text += s), { alive: () => false, groupAlive: () => false, ...probes });
  return text;
};
/** An ended watch record written by hand (declare's fields), its follow-up settled. */
const endedWatch = (/** @type {string} */ id, /** @type {object} */ fields = {}) => {
  const d = declare(WATCH(flag).slice(1), { main });
  const started = new Date(Date.now() - 60_000);
  writeRecord(dir, {
    ...newRecord({
      id,
      label: d.label,
      cmd: d.cmd,
      cwd: d.cwd,
      owner: "main",
      now: started,
      then: d.then,
      rearm: true,
      watch: { ...d.watch, result: "flag found" },
      topic: d.topic,
    }),
    state: "done",
    exit: 0,
    signal: null,
    ended: new Date().toISOString(),
    then: { cmd: d.then, exit: 0 },
    ...fields,
  });
};

beforeEach(() => {
  root = realpathSync(tempDir("risa-job-watch-run-"));
  main = join(root, "sample");
  dir = join(root, "jobs");
  asks = join(root, "asks");
  flag = join(root, "flag");
  const stubs = join(root, "bin");
  for (const d of [main, dir, asks, stubs]) mkdirSync(d);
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
    RISA_ASKS_DIR: asks,
    RISA_SESSIONS_DIR: join(root, "sessions"),
    RISA_JOB_POLL_MS: "50",
    RISA_WATCH_POLL_MS: "100",
    RISA_JOB_KILL_GRACE: "2",
    RISA_SIGNAL: "off",
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} ${BOUND_IMPORT}`.trim(),
  };
  for (const k of [
    "RISA_SESSION_NAME",
    "RISA_SESSION",
    "RISA_ASK_NOTIFY",
    "RISA_MESSAGES_DIR",
    "RISA_CONFIG",
  ])
    delete env[k];
});
afterEach(() => {
  for (const r of readRecords(dir)) {
    if (r.pid) kill(-r.pid);
    if (r.runnerPid) kill(r.runnerPid);
  }
  removeTemp(root);
});

describe("risa job watch", () => {
  it("declares a wait that ends once the flag exists and tells the role's mailbox once", () => {
    const id = declareJob();
    expect(readRecord(dir, id).state).toBe("running");
    writeFileSync(flag, "");
    expect(cli(["wait", id]).status).toBe(0);
    expect(readRecord(dir, id)).toMatchObject({ state: "done", watch: { toldAt: expect.any(String) } });
    const box = mailbox();
    expect(box).toHaveLength(1);
    expect(box[0].text).toContain("then land");
  });

  it("runs from the main checkout: a wait declared from a removed worktree still ends and tells", () => {
    const wt = join(root, "sample-2");
    git(["worktree", "add", "-q", "-b", "slice/sample/2", wt]);
    const id = declareJob(wt);
    expect(id.startsWith("sample-2-")).toBe(true);
    expect(readRecord(dir, id)).toMatchObject({ cwd: main, topic: "sample" });
    git(["worktree", "remove", "--force", wt]);
    writeFileSync(flag, "");
    expect(cli(["wait", id]).status).toBe(0);
    expect(readRecord(dir, id).state).toBe("done");
    expect(mailbox()).toHaveLength(1);
  });

  it("attaches a second declaration to the first, also once its runner is lost", () => {
    const id = declareJob();
    expect(declareJob()).toBe(id);
    lose(id);
    expect(declareJob()).toBe(id);
    expect(readRecords(dir)).toHaveLength(1);
  });

  it("list and show print a wait's condition and role", () => {
    const id = declareJob();
    expect(cli(["list"]).out).toContain(`for cmd -- test -f ${flag}, tell orchestrator:sample`);
    const shown = cli(["show", id]).out;
    expect(shown).toContain(`watch.condition: cmd -- test -f ${flag}\n`);
    expect(shown).toContain("watch.tell: orchestrator:sample\n");
  });
});

describe("tickActions on waits", () => {
  const dead = { now: 0, alive: () => false, groupAlive: () => false };
  const rec = (/** @type {object} */ o) => ({
    id: "j",
    kind: "command",
    state: "running",
    pid: 42,
    rearm: true,
    ...o,
  });
  const watch = { condition: "time:2026-06-01T10:00:00.000Z", tell: "backlog", note: "" };
  it("re-arms a lost wait however often; a plain --rearm job once", () => {
    expect(tickActions([rec({ watch })], dead).map((a) => a.type)).toEqual(["rearm"]);
    expect(tickActions([rec({ watch, rearmed: true })], dead).map((a) => a.type)).toEqual(["rearm"]);
    expect(tickActions([rec({ rearmed: true })], dead).map((a) => a.type)).toEqual(["report"]);
  });
  it("reaps a lost wait's live poll (hard once stamped), never reports it; a plain job is reported", () => {
    const live = { ...dead, groupAlive: () => true };
    expect(tickActions([rec({ watch })], live)).toEqual([{ type: "reap", id: "j", why: expect.any(String) }]);
    expect(tickActions([rec({ watch: { ...watch, reapAt: "x" } })], live)).toEqual([
      { type: "reap", id: "j", why: expect.any(String), hard: true },
    ]);
    expect(tickActions([rec({})], live).map((a) => a.type)).toEqual(["report"]);
  });
});

describe("the tick on waits", () => {
  it("ends a leftover poll's group, files nothing, then re-arms the wait", async () => {
    const id = declareJob(main, join(root, "never"));
    const { runnerPid, pid } = readRecord(dir, id);
    kill(runnerPid);
    await until(() => !runnerAlive(readRecord(dir, id)));
    const probes = { now: Date.now(), alive: runnerAlive, groupAlive: workAlive(env, main) };
    expect(tickActions(readRecords(dir), probes).map((a) => a.type)).toEqual(["reap"]);
    const t = cli(["tick"]);
    expect(t.status, t.err).toBe(0);
    expect(t.out).toMatch(new RegExp(`ended ${id}'s poll \\(SIGTERM\\)`));
    await until(() => !groupLive(pid));
    expect(reports()).toEqual([]);
    expect(tickActions(readRecords(dir), probes).map((a) => a.type)).toEqual(["rearm"]);
  });

  it("tells an ended wait nobody told, once", () => {
    endedWatch("sample-w1");
    expect(tickNow()).toMatch(/told sample-w1/);
    expect(readRecord(dir, "sample-w1").watch.toldAt).toEqual(expect.any(String));
    expect(mailbox()).toHaveLength(1);
    expect(tickNow()).toBe("");
    expect(mailbox()).toHaveLength(1);
  });

  it("gives up after three failed tells and files one report; a hung tell counts as failed", () => {
    mkdirSync(join(main, ".loops", ".messages-to"), { recursive: true });
    writeFileSync(join(main, ".loops", ".messages-to", "prd-sample"), "not a folder");
    endedWatch("sample-w2");
    for (const n of [1, 2]) {
      expect(tickNow()).toMatch(new RegExp(`couldn't tell sample-w2 \\(try ${n} of 3\\)`));
      expect(readRecord(dir, "sample-w2").watch.tellGaveUp).toBeUndefined();
    }
    expect(tickNow()).toMatch(/gave up telling sample-w2/);
    expect(readRecord(dir, "sample-w2").watch).toMatchObject({
      tellTries: 3,
      tellGaveUp: expect.any(String),
    });
    const filed = reports();
    expect(filed).toHaveLength(1);
    expect(filed[0]).toContain("risa job show sample-w2");
    expect(filed[0]).toContain("flag found");
    expect(tickNow()).toBe("");

    endedWatch("sample-w3");
    const hung = tickNow({ tellCmd: () => ["sleep", "30"], tellLimitMs: 300 });
    expect(hung).toMatch(/couldn't tell sample-w3 \(try 1 of 3\): it ran past/);
    expect(readRecord(dir, "sample-w3").watch.tellTries).toBe(1);
  });
});

describe("job wait on a wait", () => {
  it("waits through a lost runner until the tick re-arms it and the condition is met", async () => {
    const id = declareJob();
    lose(id);
    await until(() => !runnerAlive(readRecord(dir, id)));
    const waiter = spawnGroup("node", [CLI, "wait", id], {
      cwd: main,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      limit: 60,
    });
    let err = "";
    waiter.stderr?.on("data", (d) => (err += d));
    /** @type {number | null} */ let code = null;
    const exited = new Promise((resolve) => waiter.on("exit", (c) => resolve((code = c))));
    await until(() => err.includes("its runner is gone; the dispatcher restarts it"));
    await pause(300);
    expect(code).toBeNull();
    const t = cli(["tick"]);
    expect(t.out).toMatch(new RegExp(`re-armed ${id}`));
    writeFileSync(flag, "");
    await Promise.race([exited, pause(20_000)]);
    expect(code).toBe(0);
    expect(err.match(/the dispatcher restarts it/g)).toHaveLength(1);
  });

  it("still ends on a plain lost job", async () => {
    const r = cli(["start", "--", "sleep", "30"]);
    const id = r.out.trim();
    kill(readRecord(dir, id).runnerPid);
    await until(() => !runnerAlive(readRecord(dir, id)));
    expect(cli(["wait", id]).status).toBe(1);
  });
});

describe("a check's deadline (RISA-1872)", () => {
  it("hands its reader a deadline of now plus the limit", async () => {
    const seen = [];
    /** @type {any} */
    const cmd = (_c, { deadline }) => (seen.push(deadline), "ok");
    await poll(parseCondition("cmd", ["x"]), {
      readers: { cmd },
      now: () => 5000,
      limitMs: 300,
      sleep: async () => {},
      out: () => {},
    });
    expect(seen).toEqual([5300]);
  });
});
