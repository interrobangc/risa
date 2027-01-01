// Session activity (sessions/activity.ts): activityOf over fictional heartbeat records, and
// activityRows and the CLI over temp sessions, heartbeat and jobs dirs. The live
// session is this test process itself (its own pid and start), so it needs no child
// process of its own; every other session sits under a pid past any the OS hands out.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { jobsIn } from "../test-support/job-record.ts";
import { activityOf, activityRows } from "./activity.ts";
import { limitsFor, writeCodexSize } from "./context-size.ts";
import { processOf } from "../shared/processes.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const ACTIVITY = new URL("./activity.ts", import.meta.url).pathname;
const DEAD = 99_999_999;
const LIVE = 4242;
const NOW = Date.parse("2026-11-22T12:00:00Z");
const at = (/** @type {number} */ min) => new Date(NOW - min * 60_000).toISOString();

describe("activityOf", () => {
  it("gives unknown for no record", () => {
    expect(activityOf(null, { now: NOW })).toEqual({
      state: "unknown",
      since: null,
      asking: null,
      commands: [],
      subagents: [],
    });
  });

  it("gives waiting-on-user for an AskUserQuestion in flight, since its start", () => {
    const r = activityOf(
      {
        busyAt: at(10),
        stoppedAt: null,
        running: { t1: { tool: "AskUserQuestion", at: at(4) } },
        waitingAt: null,
      },
      { now: NOW },
    );
    expect(r).toMatchObject({ state: "waiting-on-user", since: at(4) });
  });

  it("gives waiting-on-user for waitingAt, since that time, over a call in flight", () => {
    const r = activityOf(
      {
        busyAt: at(10),
        running: { t1: { tool: "Bash", at: at(8), command: "pnpm install" } },
        waitingAt: at(7),
      },
      { now: NOW },
    );
    expect(r).toMatchObject({ state: "waiting-on-user", since: at(7) });
    expect(r.commands).toEqual([{ text: "pnpm install", startedAt: at(8), background: false }]);
    // A wait is recorded whole, and shown by its start.
    const long = { t1: { tool: "Bash", at: at(8), command: `risa ask "${"x".repeat(300)}" --wait` } };
    expect(activityOf({ busyAt: at(8), running: long }, { now: NOW }).commands[0].text).toHaveLength(200);
  });

  it("gives working since busyAt when it is later than stoppedAt", () => {
    expect(activityOf({ busyAt: at(3), stoppedAt: at(5), running: {} }, { now: NOW })).toMatchObject({
      state: "working",
      since: at(3),
    });
    // A wake or prompt with no stop yet.
    expect(activityOf({ busyAt: at(3), stoppedAt: null, running: {} }, { now: NOW })).toMatchObject({
      state: "working",
      since: at(3),
    });
  });

  it("gives working since busyAt while a call is in flight, whatever stoppedAt says", () => {
    const r = activityOf(
      { busyAt: at(9), stoppedAt: at(2), running: { t1: { tool: "Read", at: at(1) } } },
      { now: NOW },
    );
    expect(r).toMatchObject({ state: "working", since: at(9), commands: [] });
  });

  it("gives idle since stoppedAt, else since firstAt", () => {
    expect(activityOf({ busyAt: at(9), stoppedAt: at(2), running: {} }, { now: NOW })).toMatchObject({
      state: "idle",
      since: at(2),
    });
    expect(
      activityOf({ firstAt: at(30), busyAt: null, stoppedAt: null, running: {} }, { now: NOW }),
    ).toMatchObject({ state: "idle", since: at(30) });
  });

  it("lists the in-flight Bash calls, oldest first, never another tool's", () => {
    const r = activityOf(
      {
        busyAt: at(10),
        running: {
          b: { tool: "Bash", at: at(2), command: "risa check --quick" },
          r: { tool: "Read", at: at(3) },
          a: { tool: "Bash", at: at(5), command: "git status" },
        },
      },
      { now: NOW },
    );
    expect(r.commands).toEqual([
      { text: "git status", startedAt: at(5), background: false },
      { text: "risa check --quick", startedAt: at(2), background: false },
    ]);
    expect(r.subagents).toEqual([]);
  });

  it("lists a foreground call then a background command, each flagged", () => {
    const r = activityOf(
      {
        busyAt: at(10),
        running: { f1: { tool: "Bash", at: at(2), command: "git status" } },
        background: {
          b2: { command: "pnpm dev", at: at(4), taskId: "bg-2" },
          b1: { command: "risa job wait 7", at: at(8), taskId: null },
        },
      },
      { now: NOW },
    );
    expect(r.commands).toEqual([
      { text: "git status", startedAt: at(2), background: false },
      { text: "risa job wait 7", startedAt: at(8), background: true },
      { text: "pnpm dev", startedAt: at(4), background: true },
    ]);
  });

  it("lists the subagents with their fields, oldest first", () => {
    const r = activityOf(
      {
        busyAt: at(10),
        stoppedAt: at(1),
        running: {},
        subagents: {
          s2: {
            label: "Review the diff",
            type: "general-purpose",
            model: null,
            at: at(3),
            background: true,
            taskId: "a-2",
          },
          s1: {
            label: "Find the readers",
            type: "Explore",
            model: "haiku",
            at: at(6),
            background: false,
            taskId: null,
          },
        },
      },
      { now: NOW },
    );
    expect(r.subagents).toEqual([
      { label: "Find the readers", type: "Explore", model: "haiku", startedAt: at(6), background: false },
      { label: "Review the diff", type: "general-purpose", model: null, startedAt: at(3), background: true },
    ]);
    expect(r.state).toBe("idle");
  });

  it("gives empty lists for a record without the new maps", () => {
    const r = activityOf({ busyAt: at(3), stoppedAt: at(1), running: {} }, { now: NOW });
    expect(r).toMatchObject({ commands: [], subagents: [] });
  });
});

/** The fixture: .loops with .sessions, .heartbeat and .jobs. */
function fixture() {
  const loops = testTempDir("activity-");
  const sessions = join(loops, ".sessions");
  const heartbeat = join(loops, ".heartbeat");
  const jobs = join(loops, ".jobs");
  for (const d of [sessions, heartbeat, jobs]) mkdirSync(d);
  const session = (/** @type {string} */ name, /** @type {any} */ record) =>
    writeFileSync(join(sessions, `${name}.json`), JSON.stringify(record));
  const beat = (/** @type {string} */ name, /** @type {string} */ file, /** @type {any} */ record) => {
    mkdirSync(join(heartbeat, name), { recursive: true });
    writeFileSync(join(heartbeat, name, file), JSON.stringify(record));
  };
  const job = (/** @type {any} */ record) =>
    writeFileSync(join(jobs, `${record.id}.json`), JSON.stringify(record));
  return { loops, sessions, heartbeat, jobs, session, beat, job };
}

describe("activityRows", () => {
  /** @type {ReturnType<typeof fixture>} */
  let f;
  beforeEach(() => {
    f = fixture();
  });

  const rows = (/** @type {any} */ opts = {}) =>
    activityRows(f.sessions, {
      heartbeatDir: f.heartbeat,
      jobs: jobsIn(f.jobs),
      now: NOW,
      flavor: "none",
      proc: (pid) => (pid === LIVE ? { startedMs: Date.parse(at(60)) } : null),
      jobAlive: (j) => j.runnerPid !== DEAD,
      ...opts,
    });

  it("lists live sessions only, with their own state, userAt and waiting or running jobs", () => {
    f.session("prd-busy", {
      pid: LIVE,
      kind: "prd",
      started: at(60),
      sessionId: "5f1c-busy",
      model: "opus",
      configDir: "/home/sisko/.claude-work",
    });
    f.session("prd-quiet", { pid: LIVE, kind: "prd", started: at(60) });
    f.session("prd-new", { pid: LIVE, kind: "prd", started: at(60) });
    f.session("prd-gone", { pid: DEAD, kind: "prd", started: at(60) });
    f.session("prd-ended", { pid: LIVE, kind: "prd", started: at(60), ended: at(5) });
    f.beat("prd-busy", "session.json", {
      pid: LIVE,
      agent: null,
      firstAt: at(50),
      busyAt: at(6),
      stoppedAt: at(8),
      promptAt: at(6),
      transcript: "/home/sisko/.claude/projects/busy.jsonl",
      running: { t1: { tool: "Bash", at: at(4), command: "pnpm test" } },
    });
    // An agent's record never stands for the session.
    f.beat("prd-busy", "agent-1.json", { pid: LIVE, agent: "agent-1", waitingAt: at(1), running: {} });
    // An earlier session's record under the name: another pid, so none.
    f.beat("prd-quiet", "session.json", {
      pid: DEAD,
      agent: null,
      busyAt: at(2),
      promptAt: at(2),
      transcript: "/home/sisko/.claude/projects/earlier.jsonl",
      running: {},
    });
    f.beat("prd-gone", "session.json", { pid: DEAD, agent: null, busyAt: at(2), running: {} });
    f.beat("prd-new", "session.json", {
      pid: LIVE,
      agent: null,
      firstAt: at(40),
      stoppedAt: at(20),
      running: {},
    });
    const base = { kind: "command", cmd: ["true"], cwd: f.loops, runnerPid: LIVE };
    f.job({
      ...base,
      id: "j-run",
      label: "slice check",
      owner: "prd-busy",
      started: at(10),
      state: "running",
    });
    f.job({
      ...base,
      id: "j-wait",
      label: "later",
      owner: "prd-busy",
      started: at(9),
      state: "waiting",
      at: at(-30),
    });
    f.job({
      ...base,
      id: "j-done",
      label: "old",
      owner: "prd-busy",
      started: at(30),
      state: "done",
      exit: 0,
    });
    f.job({
      ...base,
      id: "j-lost",
      label: "lost",
      owner: "prd-busy",
      started: at(30),
      state: "running",
      runnerPid: DEAD,
    });
    f.job({ ...base, id: "j-other", label: "theirs", owner: "prd-gone", started: at(10), state: "running" });
    // Context size records: prd-busy's own; prd-quiet's is an earlier session's (another pid).
    mkdirSync(join(f.loops, ".context"));
    writeFileSync(join(f.loops, ".context", "prd-busy.json"), JSON.stringify({ pid: LIVE, size: 9_000_000 }));
    writeFileSync(
      join(f.loops, ".context", "prd-quiet.json"),
      JSON.stringify({ pid: DEAD, size: 9_000_000 }),
    );
    const { soft, hard } = limitsFor("prd", { config: {} });

    const got = rows({ config: {} });
    expect(got.map((r) => r.name)).toEqual(["prd-busy", "prd-new", "prd-quiet"]);
    const by = Object.fromEntries(got.map((r) => [r.name, r]));
    expect(by["prd-busy"]).toEqual({
      name: "prd-busy",
      pid: LIVE,
      label: null,
      role: "prd",
      interactive: false,
      state: "working",
      since: at(6),
      userAt: at(6),
      commands: [{ text: "pnpm test", startedAt: at(4), background: false }],
      subagents: [],
      jobs: [
        { id: "j-run", name: "slice check", state: "running", startedAt: at(10) },
        { id: "j-wait", name: "later", state: "waiting", startedAt: at(9) },
      ],
      context: { size: 9_000_000, limit: soft, hard, over: true, note: expect.any(String) },
      transcript: "/home/sisko/.claude/projects/busy.jsonl",
      cli: null,
      sessionId: "5f1c-busy",
      model: "opus",
      liveModel: null,
      configDir: "/home/sisko/.claude-work",
    });
    expect(by["prd-quiet"]).toMatchObject({
      state: "unknown",
      since: null,
      userAt: null,
      transcript: null,
      context: { size: null, limit: soft, hard, over: null, note: null },
      commands: [],
      jobs: [],
    });
    expect(by["prd-new"]).toMatchObject({ state: "idle", since: at(20), userAt: null, jobs: [] });
  });

  it("reads a Codex session with no heartbeat by its driver's own state and live size (RISA-6029)", () => {
    const { pid } = process;
    const started = new Date(processOf(pid)?.startedMs ?? 0).toISOString();
    f.session("hotfix-logo", { cli: "codex", kind: "hotfix", pid, started });
    const files = join(f.sessions, ".headless");
    mkdirSync(files);
    const file = (/** @type {string} */ ext, /** @type {object} */ value) =>
      writeFileSync(join(files, `hotfix-logo.codex.${ext}.json`), JSON.stringify(value));
    file("spec", { state: join(files, "hotfix-logo.codex.state.json") });
    const row = () => rows({ proc: undefined, now: Date.now() })[0];
    expect(row()).toMatchObject({ state: "unknown", context: { size: null } });
    writeCodexSize(f.sessions, "hotfix-logo", { pid, size: 31_338 });
    for (const [status, state] of [
      ["running", "working"],
      ["idle", "idle"],
      ["ended", "unknown"],
    ]) {
      file("state", { pid, status });
      expect(row(), status).toMatchObject({ state, since: null, context: { size: 31_338, over: false } });
    }
    // A former driver's word, and a heartbeat's own.
    file("state", { pid: DEAD, status: "idle" });
    expect(row().state).toBe("unknown");
    f.beat("hotfix-logo", "session.json", { pid, agent: null, busyAt: at(3), running: {} });
    file("state", { pid, status: "idle" });
    expect(row()).toMatchObject({ state: "working", since: at(3) });
  });

  it("gives the model each session runs on now, beside the record's (RISA-6329)", () => {
    const log = join(f.loops, "ovens.jsonl");
    const answers = (/** @type {string[]} */ ...models) =>
      writeFileSync(
        log,
        models.map((model) => JSON.stringify({ type: "assistant", message: { model } }) + "\n").join(""),
      );
    f.session("prd-ovens", { pid: LIVE, kind: "prd", started: at(60), model: "opus" });
    f.beat("prd-ovens", "session.json", { pid: LIVE, agent: null, transcript: log, running: {} });
    f.session("hotfix-logo", { cli: "codex", kind: "hotfix", pid: LIVE, started: at(60) });
    mkdirSync(join(f.sessions, ".headless"));
    const driver = (/** @type {number} */ pid) =>
      writeFileSync(
        join(f.sessions, ".headless", "hotfix-logo.codex.state.json"),
        JSON.stringify({ pid, status: "idle", model: "gpt-fake" }),
      );
    const models = () => rows().map((r) => [r.name, r.model, r.liveModel]);
    // No answer yet, and a former driver's word.
    driver(DEAD);
    expect(models()).toEqual([
      ["hotfix-logo", null, null],
      ["prd-ovens", "opus", null],
    ]);
    driver(LIVE);
    answers("claude-opus-5-6", "claude-sonnet-5-6");
    expect(models()).toEqual([
      ["hotfix-logo", null, "gpt-fake"],
      ["prd-ovens", "opus", "claude-sonnet-5-6"],
    ]);
  });

  it("narrows to one session, and gives none for a session that isn't live", () => {
    f.session("prd-a", { pid: LIVE, kind: "prd", started: at(60) });
    f.session("prd-b", { pid: LIVE, kind: "prd", started: at(60) });
    f.session("prd-gone", { pid: DEAD, kind: "prd", started: at(60) });
    expect(rows({ session: "prd-b" }).map((r) => r.name)).toEqual(["prd-b"]);
    expect(rows({ session: "prd-gone" })).toEqual([]);
    expect(rows({ session: "prd-nobody" })).toEqual([]);
  });
});

describe("risa activity (the CLI)", () => {
  /** @type {ReturnType<typeof fixture>} */
  let f;
  /** @type {Record<string, string>} */
  let env;
  beforeEach(() => {
    f = fixture();
    const machine = join(f.loops, "machine.json");
    writeFileSync(machine, JSON.stringify({ flavor: "none", repos: [] }));
    env = { RISA_SESSIONS_DIR: f.sessions, RISA_JOBS_DIR: f.jobs, RISA_MACHINE_CONFIG: machine };
    // This test process stands for the live session: its own pid, its own start.
    const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
    f.session("prd-me", { pid: process.pid, kind: "prd", started });
    f.session("prd-gone", { pid: DEAD, kind: "prd", started });
    f.beat("prd-me", "session.json", {
      pid: process.pid,
      agent: null,
      busyAt: at(3),
      stoppedAt: at(1),
      promptAt: at(3),
      running: {},
      background: { b1: { command: "pnpm dev", at: at(2), taskId: "bg-1" } },
      subagents: {
        s1: {
          label: "Find the readers",
          type: "Explore",
          model: "haiku",
          at: at(2),
          background: true,
          taskId: null,
        },
      },
    });
    f.job({
      id: "prd-me-job",
      kind: "command",
      label: "slice check",
      cmd: ["true"],
      cwd: f.loops,
      owner: "prd-me",
      started: at(5),
      state: "waiting",
      at: at(-60),
      runnerPid: process.pid,
      runnerCmd: null,
    });
  });

  const run = (/** @type {string[]} */ args) => {
    const r = runGroup("node", [ACTIVITY, ...args], { env: { ...process.env, ...env }, encoding: "utf8" });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    return r.stdout;
  };

  it("--json prints the array of live sessions", () => {
    const rows = JSON.parse(run(["--json"]));
    expect(rows).toEqual([
      {
        name: "prd-me",
        pid: process.pid,
        label: null,
        role: "prd",
        interactive: false,
        state: "idle",
        since: at(1),
        userAt: at(3),
        commands: [{ text: "pnpm dev", startedAt: at(2), background: true }],
        subagents: [
          { label: "Find the readers", type: "Explore", model: "haiku", startedAt: at(2), background: true },
        ],
        jobs: [{ id: "prd-me-job", name: "slice check", state: "waiting", startedAt: at(5) }],
        context: { size: null, limit: expect.any(Number), hard: expect.any(Number), over: null, note: null },
        transcript: null,
        cli: null,
        sessionId: null,
        model: null,
        liveModel: null,
        configDir: null,
      },
    ]);
  });

  it("--session narrows to that one, and gives [] for one that isn't live", () => {
    expect(JSON.parse(run(["--json", "--session", "prd-me"])).map((r) => r.name)).toEqual(["prd-me"]);
    expect(JSON.parse(run(["--json", "--session", "prd-gone"]))).toEqual([]);
    expect(JSON.parse(run(["--session", "prd-nobody", "--json"]))).toEqual([]);
  });

  it("without --json prints one line a session; a stray word is a usage error", () => {
    expect(run([])).toBe(`prd-me idle ${at(1)}\n`);
    const r = runGroup("node", [ACTIVITY, "--bogus"], { env: { ...process.env, ...env }, encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("usage: risa activity");
  });
});
