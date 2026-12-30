// The process scan (sessions/state-scan.ts) over made-up process tables and environments, with
// session and heartbeat records written into temp repos of fictional projects. No real
// process is read: the table, environments, process start times and cwds are fakes.
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHAT_FOLDER, readRun, reserveRun } from "./chat-run.ts";
import { readHeartbeats } from "./heartbeat.ts";
import { scanSessions } from "./state-scan.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const NOW = Date.parse("2026-11-22T12:00:00Z");
const at = (/** @type {number} */ min) => new Date(NOW - min * 60_000).toISOString();

const A = 5101;
const B = 5202;
const CHILD = 5303;

/** A table with two top-level claudes, a claude child of A, and other commands. */
const table = () =>
  new Map([
    [1, { ppid: 0, args: "/sbin/launchd" }],
    [400, { ppid: 1, args: "-bash" }],
    [A, { ppid: 400, args: "claude --model opus" }],
    [B, { ppid: 400, args: "/usr/local/bin/claude" }],
    [CHILD, { ppid: A, args: "node /opt/bin/claude -p hello" }],
    [5404, { ppid: A, args: "bash -c pnpm test" }],
    [5505, { ppid: 400, args: "vim notes.txt" }],
  ]);

/** A home with two account folders, and two fictional repos with their sessions folders. */
function world() {
  const root = testTempDir("state-scan-");
  const home = join(root, "home");
  for (const d of [".claude", ".claude-spare", "elsewhere"]) mkdirSync(join(home, d), { recursive: true });
  const repos = { alpha: join(root, "alpha"), beta: join(root, "beta") };
  for (const main of Object.values(repos)) mkdirSync(join(main, ".loops", ".sessions"), { recursive: true });
  const machine = {
    path: join(root, "machine.json"),
    repos: Object.values(repos).map((path) => ({ path })),
    accounts: [
      { name: "main", dir: "~/.claude" },
      { name: "spare", dir: join(home, ".claude-spare") },
    ],
  };
  return { root, home, repos, machine };
}

const record = (/** @type {string} */ main, /** @type {string} */ name, /** @type {object} */ r) =>
  writeFileSync(join(main, ".loops", ".sessions", `${name}.json`), JSON.stringify(r));

const heartbeat = (/** @type {string} */ main, /** @type {string} */ name, /** @type {object} */ r) => {
  const dir = join(main, ".loops", ".heartbeat", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "session.json"), JSON.stringify({ session: name, agent: null, ...r }));
};

/** Each pid started STARTED minutes ago (default 30). */
const procs =
  (/** @type {Record<number, number>} */ started = {}) =>
  (/** @type {number} */ pid) => ({ startedMs: NOW - (started[pid] ?? 30) * 60_000 });

function scan(/** @type {ReturnType<typeof world>} */ w, /** @type {Record<string, any>} */ over = {}) {
  return scanSessions({
    machine: /** @type {any} */ (w.machine),
    repos: w.repos,
    table: table(),
    env: () => ({}),
    cwds: (pids) => new Map(pids.map((pid) => [pid, `/work/${pid}`])),
    proc: procs(),
    now: NOW,
    home: w.home,
    own: {},
    ...over,
  });
}

describe("scanSessions", () => {
  it("gives one fact per top-level claude, every field present", () => {
    const facts = scan(world());
    expect(facts.map((f) => f.pid)).toEqual([A, B]);
    for (const f of facts)
      expect(Object.keys(f).sort()).toEqual(
        [
          "account",
          "asking",
          "askingSince",
          "dir",
          "kind",
          "name",
          "pid",
          "project",
          "risa",
          "since",
          "startedAt",
          "state",
          "topic",
        ].sort(),
      );
    expect(facts[0].startedAt).toBe(at(30));
  });

  it("tells a question dialog from a permission prompt, and finds a hotfix's and a subagent's", () => {
    const w = world();
    const main = w.repos.alpha;
    const started = at(29);
    const call = { tool: "AskUserQuestion", at: at(5) };
    const asking = () => scan(w)[0];
    record(main, "backlog", { pid: A, kind: "backlog", started });
    heartbeat(main, "backlog", { pid: A, running: { t1: { tool: "Bash", at: at(5) } }, waitingAt: at(4) });
    expect(asking()).toMatchObject({ state: "busy", asking: false, askingSince: null });
    heartbeat(main, "backlog", { pid: A, running: { t1: call } });
    expect(asking()).toMatchObject({ asking: true, askingSince: at(5) });
    heartbeat(main, "backlog", { pid: A, stoppedAt: at(4) });
    writeFileSync(
      join(main, ".loops", ".heartbeat", "backlog", "ab12.json"),
      JSON.stringify({ session: "backlog", agent: "ab12", pid: A, running: { t2: call } }),
    );
    expect(asking()).toMatchObject({ state: "idle", asking: true });
    // A hotfix writes no heartbeat: its run file tells.
    const v = world();
    const fix = v.repos.beta;
    record(fix, "hotfix-oven", { pid: A, kind: "hotfix", started });
    const run = { sessions: join(fix, ".loops", ".sessions"), name: "hotfix-oven", launch: String(A) };
    reserveRun(run, { now: NOW });
    expect(scan(v)[0].asking).toBe(false);
    // As an older release's hook noted an open question.
    const asks = (/** @type {string} */ call, /** @type {number} */ since) =>
      writeFileSync(
        join(fix, ".loops", CHAT_FOLDER, run.name, `${run.launch}.json`),
        JSON.stringify({ ...readRun(run), asking: { call, at: since } }),
      );
    asks("t3", NOW - 60_000);
    expect(scan(v)[0]).toMatchObject({ state: "unknown", asking: true, askingSince: at(1) });
    // One open too long for that file to vouch for may be there yet: it can't be told.
    asks("t4", NOW - 3 * 3_600_000);
    expect(scan(v)[0].asking).toBeNull();
  });

  it("names the account by the process's config folder", () => {
    const w = world();
    const envs = /** @type {Record<number, Record<string, string>>} */ ({
      [A]: { CLAUDE_CONFIG_DIR: join(w.home, ".claude-spare") },
      [B]: {},
    });
    const [a, b] = scan(w, { env: (/** @type {number} */ pid) => envs[pid] });
    expect(a.account).toBe("spare");
    expect(b.account).toBe("main");
    const [c] = scan(w, { env: () => ({ CLAUDE_CONFIG_DIR: join(w.home, "elsewhere") }) });
    expect(c.account).toMatch(/\/home\/elsewhere$/);
  });

  it("reads a process's folder once for a caller that keeps them, anew for another process of the pid (RISA-5652)", () => {
    const w = world();
    const seen = new Map();
    /** @type {number[]} */ let read = [];
    const env = (/** @type {number} */ pid) => {
      read.push(pid);
      return pid === A ? { CLAUDE_CONFIG_DIR: join(w.home, ".claude-spare") } : {};
    };
    const names = (over = {}) => {
      read = [];
      return scan(w, { seen, env, ...over }).map((f) => f.account);
    };
    expect([names(), read]).toEqual([
      ["spare", "main"],
      [A, B],
    ]);
    // B's environment couldn't be read, so it is asked again.
    expect([names(), read]).toEqual([["spare", "main"], [B]]);
    names({ proc: procs({ [A]: 10 }) });
    expect(read).toEqual([A, B]);
    const other = table().set(A, { ppid: 400, args: "claude --model sonnet" });
    names({ proc: procs({ [A]: 10 }), table: other });
    expect(read).toEqual([A, B]);
    names({ table: new Map([[B, { ppid: 400, args: "claude" }]]) });
    expect([...seen.keys()]).toEqual([]);
  });

  it("matches the folder with its symlinks resolved", () => {
    const w = world();
    const [a] = scan(w, { env: () => ({ CLAUDE_CONFIG_DIR: join(w.home, "elsewhere", "..", ".claude") }) });
    expect(a.account).toBe("main");
  });

  it("reads the folders its records don't name in one read, and starts none for no pid (RISA-5297)", () => {
    const w = world();
    /** @type {number[][]} */
    const reads = [];
    const cwds = (/** @type {number[]} */ pids) => {
      reads.push(pids);
      return new Map(pids.map((pid) => [pid, `/work/${pid}`]));
    };
    expect(scan(w, { cwds }).map((f) => f.dir)).toEqual([`/work/${A}`, `/work/${B}`]);
    for (const pid of [A, B])
      record(w.repos.beta, `beta-${pid}`, { pid, kind: "prd", started: at(30), dir: "/work/beta" });
    expect(scan(w, { cwds }).map((f) => f.dir)).toEqual(["/work/beta", "/work/beta"]);
    expect(reads).toEqual([[A, B]]);
  });

  it("reads an ended session's record once, and with KEEP false notes nothing in its folder (RISA-5647)", () => {
    const w = world();
    const dir = join(w.repos.beta, ".loops", ".sessions");
    /** The ended session's record, of one length and time either way: only a read of it tells. */
    const put = (/** @type {string} */ field) => {
      record(w.repos.beta, "beta-old", { pid: A, kind: "prd", started: at(30), [field]: at(1) });
      utimesSync(join(dir, "beta-old.json"), 1_700_000_000, 1_700_000_000);
    };
    const names = (keep = true) => scan(w, { keep }).map((f) => f.name);
    put("ended");
    expect(names(false)).toEqual([null, null]);
    expect(existsSync(join(dir, ".ended-index"))).toBe(false);
    expect(names()).toEqual([null, null]);
    put("start");
    expect(names()).toEqual([null, null]);
    expect(existsSync(join(dir, ".ended-index"))).toBe(true);
  });

  it("opens the matched session's heartbeat folder alone (RISA-5297)", () => {
    const w = world();
    record(w.repos.beta, "beta-orch", { pid: A, kind: "prd", started: at(30) });
    for (const name of ["beta-orch", "beta-ended", "beta-older"])
      heartbeat(w.repos.beta, name, { pid: A, busyAt: at(5), stoppedAt: null });
    /** @type {string[]} */
    const opened = [];
    const heartbeats = /** @type {typeof readHeartbeats} */ (
      (dir, live, opts) =>
        readHeartbeats(dir, live, {
          sessions: (name) => {
            const asked = opts?.sessions?.(name) ?? true;
            if (asked) opened.push(name);
            return asked;
          },
        })
    );
    expect(scan(w, { heartbeats })[0].state).toBe("busy");
    expect(opened).toEqual(["beta-orch"]);
  });

  it("carries a live record's project, name, kind and topic, busy with a tool running", () => {
    const w = world();
    record(w.repos.beta, "beta-orch", {
      pid: A,
      kind: "prd",
      topic: "widgets",
      started: at(30),
      dir: "/work/beta-widgets",
    });
    heartbeat(w.repos.beta, "beta-orch", {
      pid: A,
      busyAt: at(5),
      stoppedAt: null,
      running: { t1: { tool: "Bash", at: at(2), command: "pnpm test" } },
    });
    const [a, b] = scan(w);
    expect(a).toEqual({
      pid: A,
      asking: false,
      askingSince: null,
      startedAt: at(30),
      account: "main",
      project: "beta",
      name: "beta-orch",
      kind: "prd",
      topic: "widgets",
      dir: "/work/beta-widgets",
      state: "busy",
      since: at(5),
      risa: true,
    });
    expect(b).toMatchObject({ risa: false, state: "unknown" });
  });

  it("is idle since the stop when a stop follows the last start", () => {
    const w = world();
    record(w.repos.beta, "beta-orch", { pid: A, kind: "prd", topic: "widgets", started: at(30) });
    heartbeat(w.repos.beta, "beta-orch", {
      pid: A,
      busyAt: at(9),
      lastStart: at(8),
      stoppedAt: at(4),
      running: {},
    });
    const [a] = scan(w);
    expect(a).toMatchObject({ project: "beta", state: "idle", since: at(4), risa: true });
  });

  it("is unknown with a heartbeat of an earlier pid", () => {
    const w = world();
    record(w.repos.alpha, "alpha-plan", { pid: A, kind: "plan", topic: null, started: at(30) });
    heartbeat(w.repos.alpha, "alpha-plan", { pid: 1234, busyAt: at(5), running: {} });
    const [a] = scan(w);
    expect(a).toMatchObject({
      project: "alpha",
      name: "alpha-plan",
      risa: true,
      state: "unknown",
      since: null,
    });
  });

  it("gives a process with no record risa false, unknown state and null session fields", () => {
    const [, b] = scan(world());
    expect(b).toEqual({
      pid: B,
      asking: false,
      askingSince: null,
      startedAt: at(30),
      account: "main",
      project: null,
      name: null,
      kind: null,
      topic: null,
      dir: `/work/${B}`,
      state: "unknown",
      since: null,
      risa: false,
    });
  });

  it("lists a live Codex session, whose driver no command line tells, by its record (RISA-6029)", () => {
    const w = world();
    const codex = { cli: "codex", kind: "hotfix", pid: 6001, started: at(30), dir: "/work/logo" };
    record(w.repos.alpha, "hotfix-logo", { ...codex, configDir: join(w.home, ".claude-spare") });
    record(w.repos.beta, "hotfix-bare", { ...codex, pid: 6002 });
    // Its pid another's by now, and one that has ended.
    record(w.repos.beta, "hotfix-old", { ...codex, pid: 6003, started: at(300) });
    record(w.repos.beta, "hotfix-done", { ...codex, pid: 6004, ended: at(1) });
    // A Claude session with no process of its own in the table is no driver's.
    record(w.repos.beta, "prd-lost", { ...codex, cli: undefined, pid: 6005 });
    heartbeat(w.repos.alpha, "hotfix-logo", { pid: 6001, stoppedAt: at(4), firstAt: at(9), running: {} });
    const facts = scan(w, { table: new Map() });
    expect(facts.map((f) => [f.pid, f.name, f.account, f.state])).toEqual([
      [6001, "hotfix-logo", "spare", "idle"],
      [6002, "hotfix-bare", null, "unknown"],
    ]);
    expect(facts[0]).toMatchObject({ project: "alpha", kind: "hotfix", dir: "/work/logo", risa: true });
  });

  it("matches no record whose pid is reused (its start time differs) or which has ended", () => {
    const w = world();
    record(w.repos.alpha, "old", { pid: A, kind: "prd", topic: "t", started: at(300) });
    record(w.repos.beta, "done", { pid: B, kind: "prd", topic: "t", started: at(30), ended: at(1) });
    const facts = scan(w);
    expect(facts.map((f) => f.risa)).toEqual([false, false]);
    expect(facts[0].name).toBeNull();
  });
});
