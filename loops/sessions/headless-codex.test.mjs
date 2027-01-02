// Headless Codex sessions (offload-codex-app-server-1 slice 3): session.sh --headless --cli codex
// through headless.ts's Codex launch, which starts the session's driver (codex-driver.ts) on the
// fake app-server (test-support/fake-codex-app-server.ts) first on PATH as `codex`: the spec beside
// the log, the record's pid (the driver's) and session id (the thread's), its stop through the
// driver, its liveness (pid and start alone), a driver naming no thread refused, and its hooks'
// heartbeat. And a Claude launch under the same name, against a stub claude, unchanged by it.
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { codexShim, fakeRecord } from "../test-support/fake-codex-app-server.ts";
import { endCodexRun } from "../providers/adapters/codex.ts";
import { findLaunch } from "../providers/door.ts";
import { processTable } from "../shared/processes.ts";
import { chatFacts } from "./chat-facts.ts";
import { readRun } from "./chat-run.ts";
import { LONG_RUN_TURN_LINE } from "./agent-cli.ts";
import { heartbeatDirOf, recordHeartbeat, sessionPidFor } from "./heartbeat.ts";
import { liveState } from "./liveness.ts";
import { writeRecord } from "./record.ts";
import { runningIn } from "../test-support/codex-runs.ts";
import { standIn } from "../test-support/stand-in.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { alive, removeTemp, runShort, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { useCompileCache } from "../test-support/compile-cache.ts";

const compileCache = useCompileCache();

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });

/** MS as whole seconds, scaled for the load now: a child's limit or a script's wait knob. */
const scaledSecs = (/** @type {number} */ ms) => Math.ceil(scaledWait(ms) / 1000);

const LOOPS_COPY = {
  roots: [
    "loops/config/config.ts",
    "loops/sessions/sessions.ts",
    "loops/sessions/headless.ts",
    "loops/config/host.ts",
    "loops/shared/is-main.mjs",
    "loops/sessions/captain.ts",
    "loops/commands/prompt-front.ts",
    "loops/sessions/session-names.ts",
    "loops/config/machine.ts",
  ],
  extra: ["shared/lib.sh", "sessions/session.sh", "inbox-settings.json", "context-settings.json"],
};
const NAME = "slice-T-1";
// Codex's thread id, as the fake app-server's thread/start gives it (fictional).
const THREAD = "0199a7c4-2b3e-7f10-9d2c-5e6f7a8b9c0d";
// The id the stub claude's `--bg` picks.
const CHOSEN = "d4c3b2a1-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

// The fake's cue: an interrupted turn ends at once, as app-server's does.
const INTERRUPTED = {
  on: "turn/interrupt",
  send: [
    { method: "turn/completed", params: { threadId: THREAD, turn: { id: "turn-1", status: "interrupted" } } },
  ],
};

// A stub claude for the Claude launch: --bg's row (its pid a sleeper of the test's), stop.
const STUB_CLAUDE = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const S = process.env.FAKE_STATE, a = process.argv.slice(2);
fs.appendFileSync(path.join(S, "claude-calls"), JSON.stringify(a) + "\\n");
const rowFile = path.join(S, "row.json");
const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "--bg") {
  console.log("backgrounded · ${CHOSEN.slice(0, 8)} · " + (v("--name") ?? "x"));
  fs.writeFileSync(rowFile, JSON.stringify({ pid: Number(process.env.STUB_PID), id: "${CHOSEN.slice(0, 8)}",
    cwd: process.cwd(), kind: "background", startedAt: Date.now(), sessionId: "${CHOSEN}", name: v("--name") }));
} else if (a[0] === "agents") {
  console.log(JSON.stringify(fs.existsSync(rowFile) ? [JSON.parse(fs.readFileSync(rowFile, "utf8"))] : []));
} else if (a[0] === "stop") {
  fs.rmSync(rowFile, { force: true });
}
`;

let root, tool, project, state, sessions, env, sleeper;

/** A throwaway repo at DIR with the fixture project's config, named NAME. */
function repo(dir, name) {
  mkdirSync(dir, { recursive: true });
  runShort("git", ["init", "-q", "-b", "dev", dir]);
  const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...config, name }, null, 2));
  for (const f of ["tiers.json", "check-plan-rules.json", "brake-list.txt", "quarantine.txt"])
    if (existsSync(join(FIXTURE_CONFIG, "..", f))) copyFileSync(join(FIXTURE_CONFIG, "..", f), join(dir, f));
}

const run = (script, args, extra = {}, cwd = project) =>
  runShort(
    script.endsWith(".sh") ? "bash" : process.execPath,
    [join(tool, "loops/sessions", script), ...args],
    {
      cwd,
      encoding: "utf8",
      // The launch's wait ends as the thread shows, so a long one costs nothing.
      env: { ...env, RISA_HEADLESS_WAIT: String(scaledSecs(30_000)), ...extra },
      limit: scaledSecs(60_000),
    },
  );
const startCodex = (extra = {}, cwd = project) =>
  run(
    "session.sh",
    [NAME, "--headless", "--cli", "codex", "--", "--model", "gpt-test", "a prompt"],
    extra,
    cwd,
  );
const record = () => JSON.parse(readFileSync(join(sessions, `${NAME}.json`), "utf8"));
const headlessFile = (ext) => join(sessions, ".headless", `${NAME}.codex.${ext}`);
const spec = () => JSON.parse(readFileSync(headlessFile("spec.json"), "utf8"));
// The driver's pid, from its state file.
const driverPid = () => JSON.parse(readFileSync(headlessFile("state.json"), "utf8")).pid;
// The driver's own lines in its log, app-server's output left out.
const driverEvents = () =>
  readFileSync(headlessFile("log"), "utf8")
    .split("\n")
    .filter((l) => l.startsWith('{"risa":"codex-driver"'))
    .map((l) => JSON.parse(l));
const received = () => fakeRecord(join(state, "record.jsonl"));
const sent = (method) => received().filter((m) => m.method === method);
const cue = (lines) =>
  writeFileSync(join(state, "script.jsonl"), lines.map((c) => JSON.stringify(c)).join("\n") + "\n");
// Whether any process of the driver's group (it and its app-server) still runs.
const groupAlive = (pid) => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (e) {
    // No such group: every process of it is gone. EPERM is a killed one still exiting, which ps lists for a moment more.
    return /** @type {NodeJS.ErrnoException} */ (e).code === "EPERM";
  }
};
const ended = async (pid) => {
  const end = Date.now() + scaledWait(10_000);
  while (groupAlive(pid) && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  return groupAlive(pid);
};
const killGroup = (pid) => {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // fallback: gone already
  }
};
// A liveState daemon read that fails the test: a Codex record never asks Claude Code's daemon.
const noDaemon = () => {
  throw new Error("a Codex record asked the daemon");
};

beforeAll(() => {
  root = realpathSync(tempDir("headless-codex-"));
  tool = join(root, "tool");
  project = join(root, "project");
  state = join(root, "state");
  sessions = join(project, ".loops/.sessions");
  repo(tool, "tool");
  repo(project, "project");
  mkdirSync(join(tool, "loops"));
  copyLoops(tool, LOOPS_COPY);
  const bins = join(root, "bin");
  mkdirSync(bins);
  codexShim(bins);
  writeFileSync(join(root, "claude-stub"), STUB_CLAUDE);
  chmodSync(join(root, "claude-stub"), 0o755);
  const machine = join(root, "machine.json");
  writeFileSync(
    machine,
    JSON.stringify({
      repos: [{ path: project, claudeConfigDir: "/acct/project" }],
      agents: { slice: { cli: "codex", model: "gpt-test", effort: "high" } },
    }),
  );
  sleeper = standIn();
  env = {
    ...process.env,
    ...compileCache(root),
    PATH: `${bins}:${process.env.PATH}`,
    HOME: join(root, "home"),
    RISA_TMP_ROOT: join(root, "tmp"),
    RISA_MACHINE_CONFIG: machine,
    RISA_CLAUDE_BIN: join(root, "claude-stub"),
    RISA_MEMORY_SYNC: "off",
    FAKE_STATE: state,
    FAKE_CODEX_RECORD: join(state, "record.jsonl"),
    FAKE_CODEX_SCRIPT: join(state, "script.jsonl"),
    FAKE_THREAD_ID: THREAD,
    STUB_PID: String(sleeper.pid),
  };
  for (const k of ["RISA_CONFIG", "RISA_CONFIG_FOUND", "RISA_MAIN", "RISA_SESSIONS_DIR", "CLAUDE_CONFIG_DIR"])
    delete env[k];
}, scaledWait(60_000));
afterAll(() => {
  if (existsSync(headlessFile("state.json"))) killGroup(driverPid());
  removeTemp(root);
});
beforeEach(async () => {
  if (existsSync(headlessFile("state.json"))) {
    const pid = driverPid();
    killGroup(pid);
    await ended(pid);
  }
  rmSync(state, { recursive: true, force: true });
  mkdirSync(state);
  cue([INTERRUPTED]);
  rmSync(join(project, ".loops"), { recursive: true, force: true });
});

describe("session.sh --headless --cli codex", () => {
  it("records the driver's pid, Codex's thread id and cli codex; the spec beside the log carries the launch's env, sandbox, hooks and prompt; its hooks' input is its heartbeat; it reads live, and stop interrupts the turn, ends the driver and records the end", async () => {
    const r = startCodex();
    expect(r.status, r.stderr).toBe(0);
    const rec = record();
    expect(rec).toMatchObject({ headless: "true", cli: "codex", sessionId: THREAD, kind: "slice" });
    expect(rec.pid).toBe(driverPid());
    expect(alive(rec.pid)).toBe(true);
    expect(rec.launchId).not.toBe(THREAD);
    expect(Math.abs(Date.parse(rec.started) - Date.now())).toBeLessThan(60_000);
    expect(rec.bgId).toBeUndefined();

    // The spec: one file beside the log, the env's RISA_SESSION_ID the record's launchId.
    const s = spec();
    expect(s.log).toBe(headlessFile("log"));
    expect(s.env.RISA_SESSION_ID).toBe(rec.launchId);
    expect(s.env).toMatchObject({
      RISA_SESSION_NAME: NAME,
      RISA_SESSIONS_DIR: sessions,
      RISA_CONTEXT_HOOK: join(tool, "loops/sessions/slice-context.ts"),
      RISA_SESSION_PID: "",
    });
    // It takes phone chat: the record says so, and its run file whose program it is.
    expect(rec.chat).toBe("1");
    expect(s.chatFile).toBe(headlessFile(`chat-${rec.launchId}.jsonl`));
    expect(readFileSync(s.chatFile, "utf8")).toBe("");
    expect(readRun({ sessions, name: NAME, launch: rec.launchId })).toMatchObject({ program: "codex" });

    // Found again after its caller died, it says the same; by a spec of an older release, that it takes none.
    const found = () =>
      findLaunch({ name: NAME, cwd: project, files: dirname(s.log), homes: [], table: processTable() });
    expect(found()).toMatchObject({ state: "live", fields: { chat: 1, launchId: rec.launchId } });
    const { chatFile: _, ...older } = s;
    writeFileSync(headlessFile("spec.json"), JSON.stringify(older));
    expect(found()).toMatchObject({ state: "live", fields: { chat: undefined } });
    writeFileSync(headlessFile("spec.json"), JSON.stringify(s));

    // Only app-server ran: never `codex exec` for a long run.
    const argvs = received()
      .filter((m) => m.argv)
      .map((m) => m.argv);
    expect(argvs.length).toBeGreaterThan(0);
    for (const argv of argvs)
      expect(argv.slice(0, 2)).toEqual(["--dangerously-bypass-hook-trust", "app-server"]);
    const [argv] = argvs;
    // The effort the machine config gives the session's role.
    expect(argv).toContain("model_reasoning_effort=high");
    // The slice's own context hook and its hand-off writer, in the hooks app-server loads.
    const hooks = argv.find((a) => a.startsWith("hooks="));
    expect(hooks).toContain(join(tool, "loops/sessions/slice-context.ts"));
    expect(hooks).toContain(join(tool, "loops/build/handoff-hook.ts"));
    expect(argv).toContain("--dangerously-bypass-hook-trust");
    // No Claude flag reaches Codex.
    for (const f of ["--permission-mode", "--agents", "--settings", "--bg"]) expect(argv).not.toContain(f);

    // The thread: the model, the project, and the records, heartbeats and commits writable.
    const [start] = sent("thread/start");
    expect(start.params).toMatchObject({ model: "gpt-test", cwd: realpathSync(project) });
    // A slice keeps the sandbox; what it runs is on the project's one record (RISA-6046).
    expect(start.params.sandbox).toBe("workspace-write");
    expect(s.commands).toBe(join(sessions, ".headless", "codex-commands.jsonl"));
    expect(start.params.config["sandbox_workspace_write.writable_roots"]).toEqual(
      expect.arrayContaining([join(project, ".loops"), join(project, ".git")]),
    );
    // The first turn's prompt, led by the Codex preface.
    const text = sent("turn/start")[0]?.params.input[0].text;
    expect(text.split("\n")[0]).toMatch(/\bCodex CLI\b/);
    expect(text).toContain(LONG_RUN_TURN_LINE);
    expect(text.endsWith("a prompt")).toBe(true);

    // The heartbeat of a Codex PostToolUse under the launch's env: the hook is the recorded session's.
    const input = {
      session_id: THREAD,
      hook_event_name: "PostToolUse",
      tool_name: "Bash",
      tool_input: { command: "git status" },
      tool_use_id: "call_1",
      cwd: project,
    };
    expect(sessionPidFor(s.env, rec, input)).toBe(rec.pid);
    expect(recordHeartbeat(input, s.env, Date.now(), rec)).toBe(true);
    expect(existsSync(join(heartbeatDirOf(sessions), NAME, "session.json"))).toBe(true);
    // Another run's id is not this session's.
    expect(sessionPidFor(s.env, rec, { ...input, session_id: "another" })).toBeNull();

    expect(liveState(rec, { daemon: noDaemon })).toMatchObject({ state: "live", pid: rec.pid });
    const stop = run("headless.ts", ["stop", NAME], { RISA_SESSIONS_DIR: sessions });
    expect(stop.status, stop.stderr).toBe(0);
    expect(sent("turn/interrupt")[0]?.params).toMatchObject({ threadId: THREAD, turnId: "turn-1" });
    expect(await ended(rec.pid)).toBe(false);
    expect(record().ended).toBeTruthy();
    // Never Claude's stop: Claude Code's daemon has no such session.
    expect(existsSync(join(state, "claude-calls"))).toBe(false);
  });

  it("starts a topic's builder, by its row's mark, with full access, and without the mark in the sandbox (RISA-6046)", async () => {
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    const backlog = join(project, config.paths.backlog);
    mkdirSync(dirname(backlog), { recursive: true });
    const headless = join(sessions, ".headless");
    try {
      for (const [topic, flags, full] of /** @type {const} */ ([
        ["quay", "builder", true],
        ["cove", "—", false],
      ])) {
        writeFileSync(
          backlog,
          `# Backlog\n\n${config.backlog?.registryHeading ?? "## PRDs"}\n\n| PRD | Flags | After | Hot files | Doc and notes |\n| --- | --- | --- | --- | --- |\n| \`${topic}\` | ${flags} | — | — | — |\n\n## Items\n`,
        );
        const name = `prd-${topic}`;
        const words = ["--headless", "--cli", "codex", "--", "--model", "gpt-test", "a prompt"];
        const r = run("session.sh", [name, ...words]);
        const state = join(headless, `${name}.codex.state.json`);
        try {
          expect(r.status, r.stderr).toBe(0);
          const s = JSON.parse(readFileSync(join(headless, `${name}.codex.spec.json`), "utf8"));
          expect(s.fullAccess, topic).toBe(full);
        } finally {
          if (existsSync(state)) {
            const { pid } = JSON.parse(readFileSync(state, "utf8"));
            killGroup(pid);
            await ended(pid);
          }
        }
      }
    } finally {
      rmSync(backlog, { force: true });
    }
  });

  it("lets a session in a worktree write its own git folder and Risa's home folders, never the releases (RISA-4381)", () => {
    // Codex keeps a worktree's git folder read-only under a writable .git unless it is named.
    const git = (/** @type {string[]} */ ...args) =>
      expect(runShort("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args]).status).toBe(
        0,
      );
    const tree = join(project, ".loops", "crust-1");
    git("-C", project, "commit", "-q", "--allow-empty", "-m", "start");
    git("-C", project, "worktree", "add", "-q", "--detach", tree);
    try {
      const r = startCodex({}, tree);
      expect(r.status, r.stderr).toBe(0);
      const [start] = sent("thread/start");
      const roots = start.params.config["sandbox_workspace_write.writable_roots"];
      const home = join(env.HOME, ".risa");
      const wanted = [
        join(home, "outbox"),
        // The suite's own clones folder when it names one, as every inbox-store command reads it.
        env.RISA_INBOX_STORE || join(home, "inbox-store"),
        join(home, "workers"),
        join(project, ".loops"),
        join(project, ".git"),
      ];
      expect(roots).toEqual(expect.arrayContaining(wanted));
      // The worktree's git folder, as git itself names it.
      const gitdir = runShort("git", ["-C", tree, "rev-parse", "--absolute-git-dir"], { encoding: "utf8" });
      expect(roots.map((d) => realpathSync(d))).toContain(realpathSync(gitdir.stdout.trim()));
      // Codex refuses a missing root: each is made.
      for (const dir of roots) expect(statSync(dir).isDirectory()).toBe(true);
      for (const dir of roots) {
        expect(join(home, "releases").startsWith(join(dir, ""))).toBe(false);
        expect(join(home, "machine.json").startsWith(join(dir, ""))).toBe(false);
      }
    } finally {
      runShort("git", ["-C", project, "worktree", "remove", "--force", tree]);
    }
  });

  it("stops by the signal when the spec can't be read, and says why", async () => {
    expect(startCodex().status).toBe(0);
    const { pid } = record();
    rmSync(headlessFile("spec.json"));
    const r = run("headless.ts", ["stop", NAME], { RISA_SESSIONS_DIR: sessions });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain(headlessFile("spec.json"));
    expect(await ended(pid)).toBe(false);
    // A socket stop ends the driver with no error. The signal goes to the driver and app-server both, so either's
    // end may come first: the error names one or the other, and a turn/interrupt may be sent or not (RISA-4534).
    expect(driverEvents().find((e) => e.event === "ended")?.error).toEqual(
      expect.stringContaining("SIGTERM"),
    );
    expect(record().ended).toBeTruthy();
  });

  it("is bound by the courier to its thread and its driver's pid, though its first turn's answer never comes; its driver gone, it reads dead with no end recorded", async () => {
    const item = { type: "agentMessage", id: "a1", text: "ready" };
    const params = { threadId: THREAD, turnId: "turn-1", item };
    cue([{ on: "turn/start", before: [{ method: "item/completed", params }], raw: [] }]);
    expect(startCodex().status).toBe(0);
    const { launchId, pid } = record();
    const { chatFile } = spec();
    const end = Date.now() + scaledWait(10_000);
    while (!readFileSync(chatFile, "utf8") && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    // No companion is up before that answer.
    expect(driverEvents().some((e) => e.event === "turn started")).toBe(false);
    const { logs, faults } = chatFacts().logs(sessions);
    expect(faults).toEqual([]);
    expect(logs.map((l) => l.conversation)).toContain(THREAD);
    expect(readRun({ sessions, name: NAME, launch: launchId })).toMatchObject({
      conversation: THREAD,
      transcript: chatFile,
      pid,
    });
    killGroup(pid);
    await ended(pid);
    expect(liveState(record(), { daemon: noDaemon })).toEqual({ state: "dead" });
    expect(record().ended).toBeUndefined();
  });

  it("fails with no record, the driver and its app-server gone, when no thread id comes in time", async () => {
    cue([{ on: "thread/start", raw: [] }]);
    const r = startCodex({ RISA_HEADLESS_WAIT: String(scaledSecs(2_000)) });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("no thread from codex");
    expect(readdirSync(join(sessions, ".headless")).filter((f) => f.includes(".chat-"))).toEqual([]);
    expect(existsSync(join(sessions, `${NAME}.json`)) && record().pid).toBeFalsy();
    // Gone by the time the launch says so: the dispatcher reads the process table next (RISA-4744).
    // A killed one its parent hasn't reaped yet is a zombie, and gone as the launch reads it (RISA-5598).
    const pid = driverPid();
    expect(runningIn([pid]).filter((p) => p.pid === pid)).toEqual([]);
    // Its app-server goes by the same signal, which the launch doesn't wait on.
    const end = Date.now() + scaledWait(10_000);
    while (runningIn([pid]).length && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    expect(runningIn([pid])).toEqual([]);
  });
});

describe("endCodexRun", () => {
  it("with kill, ends a driver that takes no TERM, and without it says that it still runs (RISA-4744)", async () => {
    const deaf = spawnGroup("bash", ["-c", "trap '' TERM; echo up; while :; do sleep 0.1; done"], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    const pid = /** @type {number} */ (deaf.pid);
    onTestFinished(() => killGroup(pid));
    await new Promise((up) => deaf.stdout?.once("data", up));
    expect(endCodexRun(pid, { exitMs: 200 }).left).toBe("it still runs");
    expect(alive(pid)).toBe(true);
    expect(endCodexRun(pid, { kill: true, exitMs: scaledWait(2_000) }).left).toBe(null);
  });
});

describe("a Claude headless launch", () => {
  it("is unchanged: claude --bg with Claude's flags, no codex run, and a former Codex record's cli cleared", () => {
    const former = { kind: "slice", headless: "true", cli: "codex", chat: "1", sessionId: THREAD, pid: 1 };
    writeRecord(sessions, NAME, { ...former, ended: new Date().toISOString() });
    const r = run("session.sh", [NAME, "--headless", "--", "--model", "opus", "a prompt"]);
    expect(r.status, r.stderr).toBe(0);
    const bg = readFileSync(join(state, "claude-calls"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .find((a) => a[0] === "--bg");
    for (const f of ["--permission-mode", "--settings"]) expect(bg).toContain(f);
    const rec = record();
    expect(rec).toMatchObject({
      headless: "true",
      pid: sleeper.pid,
      sessionId: CHOSEN,
      bgId: CHOSEN.slice(0, 8),
    });
    expect(rec.cli).toBeUndefined();
    expect(rec.chat).toBeUndefined();
    expect(existsSync(join(state, "record.jsonl"))).toBe(false);
  });
});
