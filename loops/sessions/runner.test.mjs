// The runner seam (offload-runner-0 slice 1): runner.ts's Claude adapter against a stub claude
// (RISA_CLAUDE_BIN) that logs each call with the config folder it ran under, and its Codex
// adapter against a fake codex that prints its first `--json` event and sleeps, with a child,
// until stopped. The row's pid is a real sleeping process of the test's, so `ps` has a start.
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { claudeRunner, codexRunner, runnerFor } from "./runner.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { alive, removeTemp, spawnGroup, tempDir } from "../test-support/test-temp.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });

// The id the stub's fresh `--bg` picks (fictional).
const CHOSEN = "d4c3b2a1-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
// Codex's session id, as its first `--json` event gives it (fictional).
const THREAD = "0199a7c4-2b3e-7f10-9d2c-5e6f7a8b9c0d";

// The stub claude: one row file a config folder; STUB_AGENTS=fail fails `agents --json`.
const STUB = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const S = process.env.STUB_STATE, a = process.argv.slice(2), dir = process.env.CLAUDE_CONFIG_DIR ?? "";
fs.appendFileSync(path.join(S, "calls"), JSON.stringify({ args: a, configDir: dir || null }) + "\\n");
const rowFile = path.join(S, "row-" + Buffer.from(dir).toString("hex") + ".json");
const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "--bg") {
  const sid = v("--resume") ?? "${CHOSEN}", id = sid.slice(0, 8);
  console.log("backgrounded · " + id + " · " + (v("--name") ?? "woken"));
  fs.writeFileSync(rowFile, JSON.stringify({ pid: Number(process.env.STUB_PID), id, kind: "background",
    sessionId: sid, name: v("--name"), status: "idle", waitingFor: "input" }));
} else if (a[0] === "agents") {
  if (process.env.STUB_AGENTS === "fail") { console.error("daemon unreachable"); process.exit(1); }
  console.log(JSON.stringify(fs.existsSync(rowFile) ? [JSON.parse(fs.readFileSync(rowFile, "utf8"))] : []));
} else if (a[0] === "stop") {
  fs.rmSync(rowFile, { force: true });
  console.log("stopped " + a[1]);
}
`;

// The fake codex: its pid and its child's to <state>/codex.json, the first event, then a sleep
// (killed by stop; gone on its own after two minutes, so nothing outlives a killed test).
const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("fs"), path = require("path"), cp = require("child_process");
const child = cp.spawn("sleep", ["120"], { stdio: "ignore" });
fs.writeFileSync(path.join(process.env.FAKE_STATE, "codex.json"), JSON.stringify({ pid: process.pid, child: child.pid }));
console.log(JSON.stringify({ type: "thread.started", thread_id: "${THREAD}" }));
setTimeout(() => process.exit(0), 120000);
`;

let root, state, stub, codex, sleeperPid;
let n = 0;

/** A fresh config folder, so no kept read of another test's serves this one. */
const configDir = () => {
  const dir = join(root, `config-${++n}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};
const calls = () =>
  existsSync(join(state, "calls"))
    ? readFileSync(join(state, "calls"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
const launchEnv = (dir) => ({ ...process.env, CLAUDE_CONFIG_DIR: dir });
const launchSpec = (dir) => ({
  name: "plan-T",
  display: "plan-T (project)",
  launchId: "11111111-2222-4333-8444-555555555555",
  settingsFile: join(root, "plan-T.settings.json"),
  args: ["--model", "opus", "a prompt"],
  env: launchEnv(dir),
});

beforeAll(() => {
  root = realpathSync(tempDir("runner-test-"));
  state = join(root, "state");
  mkdirSync(state);
  stub = join(root, "claude-stub");
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  codex = join(root, "codex");
  writeFileSync(codex, FAKE_CODEX);
  chmodSync(codex, 0o755);
  sleeperPid = spawnGroup("sleep", ["600"], { stdio: "ignore", limit: 600, onFinished: () => {} }).pid;
});

afterAll(() => {
  try {
    process.kill(-sleeperPid, "SIGTERM");
  } catch {
    // already gone
  }
  removeTemp(root);
});

beforeEach(() => {
  writeFileSync(join(state, "calls"), "");
  vi.stubEnv("RISA_CLAUDE_BIN", stub);
  vi.stubEnv("STUB_STATE", state);
  vi.stubEnv("STUB_PID", String(sleeperPid));
  vi.stubEnv("STUB_AGENTS", "");
  vi.stubEnv("RISA_HEADLESS_WAIT", "5");
  return () => vi.unstubAllEnvs();
});

describe("runnerFor", () => {
  it("picks Codex's for a codex record or name, Claude's for any other", () => {
    expect(runnerFor({ cli: "codex" })).toBe(codexRunner);
    expect(runnerFor("codex")).toBe(codexRunner);
    expect(runnerFor({ headless: "true" })).toBe(claudeRunner);
    expect(runnerFor("claude")).toBe(claudeRunner);
  });
});

describe("the Claude adapter", () => {
  it("launches with --bg --name under the launch's config folder and returns the daemon row's ids", () => {
    const dir = configDir();
    const fields = claudeRunner.launch(launchSpec(dir));
    expect(fields).toMatchObject({
      pid: sleeperPid,
      sessionId: CHOSEN,
      bgId: CHOSEN.slice(0, 8),
      configDir: dir,
    });
    const bg = calls().find((c) => c.args[0] === "--bg");
    expect(bg.configDir).toBe(dir);
    expect(bg.args.slice(0, 3)).toEqual(["--bg", "--name", "plan-T (project)"]);
    expect(bg.args).toContain(join(root, "plan-T.settings.json"));
    expect(bg.args.slice(-3)).toEqual(["--model", "opus", "a prompt"]);
  });

  it("resumes with --bg --resume <sessionId> and the prompt alone, under the record's config folder", () => {
    const dir = configDir();
    const sessionId = "abcdef01-2345-4678-9abc-def012345678";
    const fields = claudeRunner.resume({ sessionId, configDir: dir }, "wake up", "plan-T");
    expect(calls().find((c) => c.args[0] === "--bg")).toEqual({
      args: ["--bg", "--resume", sessionId, "wake up"],
      configDir: dir,
    });
    expect(fields).toMatchObject({ pid: sleeperPid, sessionId, bgId: sessionId.slice(0, 8) });
  });

  it("stops with stop <bgId> under the record's config folder", () => {
    const dir = configDir();
    expect(claudeRunner.stop({ bgId: "d4c3b2a1", configDir: dir })).toEqual({ ok: true, said: "" });
    expect(calls()).toEqual([{ args: ["stop", "d4c3b2a1"], configDir: dir }]);
  });

  it("answers live with the row's pid and status, gone with no row, unknown when the call fails", () => {
    const dir = configDir();
    const { bgId, sessionId } = claudeRunner.launch(launchSpec(dir));
    expect(claudeRunner.state({ bgId, sessionId, configDir: dir }, { since: Date.now() })).toEqual({
      state: "live",
      pid: sleeperPid,
      status: "idle",
      waitingFor: "input",
    });
    claudeRunner.stop({ bgId, configDir: dir });
    expect(claudeRunner.state({ bgId, sessionId, configDir: dir }, { since: Date.now() })).toEqual({
      state: "gone",
    });
    vi.stubEnv("STUB_AGENTS", "fail");
    const failed = claudeRunner.state({ bgId, configDir: configDir() });
    expect(failed.state).toBe("unknown");
    expect(failed.cause).toMatch(/daemon unreachable/);
  });

  it("reads agents --json once per config folder per pass", () => {
    const [a, b] = [configDir(), configDir()];
    const pass = Date.now();
    for (const dir of [a, a, b, a, b]) claudeRunner.state({ bgId: "d4c3b2a1", configDir: dir }, { pass });
    claudeRunner.rows(a, { pass });
    const reads = calls().filter((c) => c.args[0] === "agents");
    expect(reads.map((c) => c.configDir).sort()).toEqual([a, b].sort());
  });

  it("gives the attach line under the record's config folder", () => {
    const dir = configDir();
    expect(claudeRunner.attachLine({ bgId: "d4c3b2a1", configDir: dir })).toBe(
      `CLAUDE_CONFIG_DIR=${dir} ${stub} attach d4c3b2a1`,
    );
  });
});

describe("the Codex adapter", () => {
  const ended = async (pids) => {
    for (let i = 0; i < 100 && pids.some(alive); i++) await new Promise((r) => setTimeout(r, 50));
    return pids.filter(alive);
  };

  it("launches to the thread.started id and stops the run's process tree", async () => {
    const log = join(root, "logs", "slice-T-1.codex.log");
    const fields = codexRunner.launch({
      name: "slice-T-1",
      cmd: codex,
      args: ["exec", "--json"],
      cwd: root,
      env: { ...process.env, FAKE_STATE: state },
      log,
      running: alive,
    });
    expect(fields).toMatchObject({ sessionId: THREAD, cli: "codex", bgId: "", configDir: "" });
    const fake = JSON.parse(readFileSync(join(state, "codex.json"), "utf8"));
    expect(fields.pid).toBe(fake.pid);
    expect(codexRunner.state({ cli: "codex", pid: fields.pid })).toMatchObject({ state: "live" });
    expect(codexRunner.stop({ cli: "codex", pid: fields.pid })).toEqual({ ok: true, said: "" });
    expect(await ended([fake.pid, fake.child])).toEqual([]);
    expect(codexRunner.attachLine({ cli: "codex", pid: fields.pid })).toBeNull();
    expect(() => codexRunner.resume({ cli: "codex", sessionId: THREAD }, "again")).toThrow(/never resumes/);
  });
});
