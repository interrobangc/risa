// The process scan (fleet/state-scan.ts) over made-up process tables and environments, with
// session and heartbeat records written into temp repos of fictional projects. No real
// process is read: the table, environments, process start times and cwds are fakes.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { claudeProcesses, envFromPs, scanSessions } from "./state-scan.ts";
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
    cwd: (pid) => `/work/${pid}`,
    proc: procs(),
    now: NOW,
    home: w.home,
    claude: "claude",
    ...over,
  });
}

describe("claudeProcesses", () => {
  it("gives the claudes with no claude ancestor", () => {
    expect(claudeProcesses(table(), "claude")).toEqual([A, B]);
  });
});

describe("scanSessions", () => {
  it("gives one fact per top-level claude, every field present", () => {
    const facts = scan(world());
    expect(facts.map((f) => f.pid)).toEqual([A, B]);
    for (const f of facts)
      expect(Object.keys(f).sort()).toEqual(
        [
          "account",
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

  it("matches the folder with its symlinks resolved", () => {
    const w = world();
    const [a] = scan(w, { env: () => ({ CLAUDE_CONFIG_DIR: join(w.home, "elsewhere", "..", ".claude") }) });
    expect(a.account).toBe("main");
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

  it("matches no record whose pid is reused (its start time differs) or which has ended", () => {
    const w = world();
    record(w.repos.alpha, "old", { pid: A, kind: "prd", topic: "t", started: at(300) });
    record(w.repos.beta, "done", { pid: B, kind: "prd", topic: "t", started: at(30), ended: at(1) });
    const facts = scan(w);
    expect(facts.map((f) => f.risa)).toEqual([false, false]);
    expect(facts[0].name).toBeNull();
  });
});

describe("envFromPs", () => {
  it("reads the three names from a line whose command has arguments with spaces", () => {
    const line =
      "/usr/local/bin/claude --append-system-prompt You are a helper, X=1 is not env --model opus " +
      "TERM=xterm-256color CLAUDE_CONFIG_DIR=/Users/sam/Claude Configs/spare PATH=/usr/bin:/bin " +
      "RISA_SESSION_NAME=alpha-orch RISA_SESSION_PID=5101 HOME=/Users/sam\n";
    const env = envFromPs(line);
    expect(env.CLAUDE_CONFIG_DIR).toBe("/Users/sam/Claude Configs/spare");
    expect(env.RISA_SESSION_NAME).toBe("alpha-orch");
    expect(env.RISA_SESSION_PID).toBe("5101");
    expect(env.HOME).toBe("/Users/sam");
  });

  it("gives a later word over an argument of the same name, and {} for no words", () => {
    expect(envFromPs("claude -p CLAUDE_CONFIG_DIR=/x CLAUDE_CONFIG_DIR=/y").CLAUDE_CONFIG_DIR).toBe("/y");
    expect(envFromPs("")).toEqual({});
  });
});
