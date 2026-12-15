// Headless Codex sessions (codex-adapter-later slice 5): session.sh --headless --cli codex
// through headless.ts's Codex launch, against a fake `codex` first on PATH that records its
// argv and env, prints the session's first `--json` event and sleeps, with a child, until
// killed; its stop, its liveness (pid and start alone) and its hooks' heartbeat. And a
// Claude launch under the same name, against a stub claude, unchanged by it.
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { heartbeatDirOf, recordHeartbeat, sessionPidFor } from "./heartbeat.ts";
import { liveState } from "./sessions.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { alive, removeTemp, runShort, tempDir } from "../test-support/test-temp.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });

const LOOPS_COPY = {
  roots: [
    "loops/config/config.ts",
    "loops/sessions/sessions.ts",
    "loops/sessions/headless.ts",
    "loops/config/host.ts",
    "loops/shared/is-main.mjs",
    "loops/sessions/captain.ts",
    "loops/prompts/flavor-line.ts",
    "loops/sessions/session-names.ts",
    "loops/config/machine.ts",
  ],
  extra: ["shared/lib.sh", "sessions/session.sh", "inbox-settings.json", "context-settings.json"],
};
const NAME = "slice-T-1";
// Codex's session id, as its first `--json` event gives it (fictional).
const THREAD = "0199a7c4-2b3e-7f10-9d2c-5e6f7a8b9c0d";
// The id the stub claude's `--bg` picks.
const CHOSEN = "d4c3b2a1-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

// The fake codex: its call to <state>/codex.json, the first event, then a child and a sleep
// (killed by stop; gone on its own after two minutes, so nothing outlives a killed test).
const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("fs"), path = require("path"), cp = require("child_process");
const S = process.env.FAKE_STATE;
const child = cp.spawn("sleep", ["120"], { stdio: "ignore" });
const env = {};
for (const [k, v] of Object.entries(process.env)) if (k.startsWith("RISA_") || k === "TMPDIR") env[k] = v;
fs.writeFileSync(path.join(S, "codex.json"), JSON.stringify({ argv: process.argv.slice(2), env, pid: process.pid, child: child.pid, cwd: process.cwd() }));
if (process.env.FAKE_CODEX !== "silent") console.log(JSON.stringify({ type: "thread.started", thread_id: "${THREAD}" }));
setTimeout(() => process.exit(0), 120000);
`;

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
  execFileSync("git", ["init", "-q", "-b", "dev", dir]);
  const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...config, name }, null, 2));
  for (const f of ["tiers.json", "check-plan-rules.json", "brake-list.txt", "quarantine.txt"])
    if (existsSync(join(FIXTURE_CONFIG, "..", f))) copyFileSync(join(FIXTURE_CONFIG, "..", f), join(dir, f));
}

const run = (script, args, extra = {}) =>
  runShort(
    script.endsWith(".sh") ? "bash" : process.execPath,
    [join(tool, "loops/sessions", script), ...args],
    {
      cwd: project,
      encoding: "utf8",
      env: { ...env, ...extra },
    },
  );
const startCodex = (extra = {}) =>
  run("session.sh", [NAME, "--headless", "--cli", "codex", "--", "--model", "gpt-test", "a prompt"], extra);
const record = () => JSON.parse(readFileSync(join(sessions, `${NAME}.json`), "utf8"));
const fake = () => JSON.parse(readFileSync(join(state, "codex.json"), "utf8"));
const ended = async (pids) => {
  for (let i = 0; i < 100 && pids.some(alive); i++) await new Promise((r) => setTimeout(r, 50));
  return pids.filter(alive);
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
  writeFileSync(join(bins, "codex"), FAKE_CODEX);
  chmodSync(join(bins, "codex"), 0o755);
  writeFileSync(join(root, "claude-stub"), STUB_CLAUDE);
  chmodSync(join(root, "claude-stub"), 0o755);
  const machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: [{ path: project, claudeConfigDir: "/acct/project" }] }));
  sleeper = spawn("sleep", ["600"], { stdio: "ignore" });
  env = {
    ...process.env,
    PATH: `${bins}:${process.env.PATH}`,
    HOME: join(root, "home"),
    RISA_TMP_ROOT: join(root, "tmp"),
    RISA_MACHINE_CONFIG: machine,
    RISA_CLAUDE_BIN: join(root, "claude-stub"),
    RISA_MEMORY_SYNC: "off",
    RISA_HEADLESS_WAIT: "5",
    FAKE_STATE: state,
    STUB_PID: String(sleeper.pid),
  };
  for (const k of ["RISA_CONFIG", "RISA_CONFIG_FOUND", "RISA_MAIN", "RISA_SESSIONS_DIR", "CLAUDE_CONFIG_DIR"])
    delete env[k];
}, scaledWait(60_000));
afterAll(() => {
  sleeper?.kill();
  if (existsSync(join(state, "codex.json")))
    for (const pid of [fake().pid, fake().child])
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // gone already
      }
  removeTemp(root);
});
beforeEach(async () => {
  if (existsSync(join(state, "codex.json"))) {
    const { pid, child } = fake();
    for (const p of [pid, child])
      try {
        process.kill(p, "SIGKILL");
      } catch {
        // gone already
      }
    await ended([pid, child]);
  }
  rmSync(state, { recursive: true, force: true });
  mkdirSync(state);
  rmSync(join(project, ".loops"), { recursive: true, force: true });
});

describe("session.sh --headless --cli codex", () => {
  it("records the run's pid, start, Codex's session id and cli codex, its argv the sandbox, hooks and prompt", () => {
    const r = startCodex();
    expect(r.status, r.stderr).toBe(0);
    const rec = record();
    const call = fake();
    expect(rec).toMatchObject({
      headless: "true",
      cli: "codex",
      pid: call.pid,
      sessionId: THREAD,
      kind: "slice",
    });
    expect(rec.launchId).toBe(call.env.RISA_SESSION_ID);
    expect(rec.launchId).not.toBe(THREAD);
    expect(Math.abs(Date.parse(rec.started) - Date.now())).toBeLessThan(60_000);
    expect(rec.bgId).toBeUndefined();

    const { argv } = call;
    const at = (f) => argv[argv.indexOf(f) + 1];
    expect(argv[0]).toBe("exec");
    expect(at("-m")).toBe("gpt-test");
    expect(at("--sandbox")).toBe("workspace-write");
    expect(at("-C")).toBe(realpathSync(project));
    expect(argv).toContain("--json");
    expect(argv).toContain("sandbox_workspace_write.network_access=true");
    // The records, heartbeats and commits: the main checkout's .loops and .git.
    const added = argv.filter((_, i) => argv[i - 1] === "--add-dir");
    expect(added).toEqual(expect.arrayContaining([join(project, ".loops"), join(project, ".git")]));
    // The slice's own context hook and its hand-off writer, in the hooks the run loads.
    const hooks = argv.find((a) => a.startsWith("hooks="));
    expect(hooks).toContain(join(tool, "loops/sessions/slice-context.ts"));
    expect(hooks).toContain(join(tool, "loops/sessions/slice-handoff.ts"));
    expect(argv).toContain("--dangerously-bypass-hook-trust");
    expect(argv.at(-1).endsWith("a prompt")).toBe(true);
    // No Claude flag reaches Codex.
    for (const f of ["--permission-mode", "--agents", "--settings", "--bg"]) expect(argv).not.toContain(f);

    // The session env a Claude launch's settings carry.
    expect(call.env).toMatchObject({
      RISA_SESSION_NAME: NAME,
      RISA_SESSIONS_DIR: sessions,
      RISA_CONTEXT_HOOK: join(tool, "loops/sessions/slice-context.ts"),
      RISA_SESSION_PID: "",
    });
  });

  it("reads live while the run runs, and dead once stop has ended its process tree and recorded the end", async () => {
    expect(startCodex().status).toBe(0);
    const { pid, child } = fake();
    expect(liveState(record(), { daemon: noDaemon })).toMatchObject({ state: "live", pid });

    const r = run("headless.ts", ["stop", NAME], { RISA_SESSIONS_DIR: sessions });
    expect(r.status, r.stderr).toBe(0);
    expect(await ended([pid, child])).toEqual([]);
    expect(record().ended).toBeTruthy();
    expect(liveState(record(), { daemon: noDaemon })).toEqual({ state: "dead" });
    // Never Claude's stop: Claude Code's daemon has no such session.
    expect(existsSync(join(state, "claude-calls"))).toBe(false);
  });

  it("reads dead once its run is gone, with no end recorded", async () => {
    expect(startCodex().status).toBe(0);
    const { pid, child } = fake();
    process.kill(pid, "SIGKILL");
    process.kill(child, "SIGKILL");
    await ended([pid, child]);
    expect(liveState(record(), { daemon: noDaemon })).toEqual({ state: "dead" });
  });

  it("fails with no record, its run killed, when Codex names no session", async () => {
    const r = startCodex({ FAKE_CODEX: "silent", RISA_HEADLESS_WAIT: "2" });
    expect(r.status).not.toBe(0);
    expect(existsSync(join(sessions, `${NAME}.json`)) && record().pid).toBeFalsy();
    const { pid } = fake();
    expect(await ended([pid])).toEqual([]);
  });

  it("writes the session's heartbeat from a Codex PostToolUse input under the launch's env", () => {
    expect(startCodex().status).toBe(0);
    const rec = record();
    const { env: hookEnv } = fake();
    const input = {
      session_id: THREAD,
      hook_event_name: "PostToolUse",
      tool_name: "Bash",
      tool_input: { command: "git status" },
      tool_use_id: "call_1",
      cwd: project,
    };
    // rotate --self's identity check: the hook is the recorded session's.
    expect(sessionPidFor(hookEnv, rec, input)).toBe(rec.pid);
    expect(recordHeartbeat(input, hookEnv, Date.now(), rec)).toBe(true);
    expect(existsSync(join(heartbeatDirOf(sessions), NAME, "session.json"))).toBe(true);
    // Another run's id is not this session's.
    expect(sessionPidFor(hookEnv, rec, { ...input, session_id: "another" })).toBeNull();
  });
});

describe("a Claude headless launch", () => {
  it("is unchanged: claude --bg with Claude's flags, no codex run, and a former Codex record's cli cleared", () => {
    expect(startCodex().status).toBe(0);
    const r = run("session.sh", [NAME, "--headless", "--", "--model", "opus", "a prompt"]);
    expect(r.status, r.stderr).toBe(0);
    const bg = readFileSync(join(state, "claude-calls"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .find((a) => a[0] === "--bg");
    for (const f of ["--permission-mode", "--agents", "--settings"]) expect(bg).toContain(f);
    const rec = record();
    expect(rec).toMatchObject({
      headless: "true",
      pid: sleeper.pid,
      sessionId: CHOSEN,
      bgId: CHOSEN.slice(0, 8),
    });
    expect(rec.cli).toBeUndefined();
  });
});
