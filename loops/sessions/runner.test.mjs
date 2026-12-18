// The runner seam (offload-runner-0 slice 1): runner.ts's Claude adapter against a stub claude
// (RISA_CLAUDE_BIN) that logs each call with the config folder it ran under. The row's pid is a
// real sleeping process of the test's, so `ps` has a start. The Codex adapter (the driver's launch
// and stop) is headless-codex.test.mjs's.
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { codexRunner } from "./codex-runner.ts";
import { claudeRunner, runnerFor } from "./runner.ts";
import { childEnv } from "../test-support/test-env.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { removeTemp, runGroup, spawnGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });

// The id the stub's fresh `--bg` picks (fictional).
const CHOSEN = "d4c3b2a1-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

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

let root, state, stub, sleeperPid;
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

  it("keeps a filtered read apart from an unfiltered one of the same config folder (RISA-4090)", () => {
    const dir = configDir();
    const { bgId, sessionId } = claudeRunner.launch(launchSpec(dir));
    const pass = Date.now();
    // The gone-pid filter's stand-in: every row's pid reads gone.
    const goneFilter = (rows) => rows.map((r) => ({ ...r, pid: undefined }));
    expect(claudeRunner.rows(dir, { pass })[0].pid).toBe(sleeperPid);
    expect(claudeRunner.rows(dir, { pass, filter: goneFilter })[0].pid).toBeUndefined();
    expect(claudeRunner.state({ bgId, sessionId, configDir: dir }, { pass, filter: goneFilter })).toEqual({
      state: "gone",
    });
  });

  it("gives the attach line under the record's config folder", () => {
    const dir = configDir();
    expect(claudeRunner.attachLine({ bgId: "d4c3b2a1", configDir: dir })).toBe(
      `CLAUDE_CONFIG_DIR=${dir} ${stub} attach d4c3b2a1`,
    );
  });
});

describe("the Codex adapter's stale sockets (RISA-4148)", () => {
  const driverSpec = (dir, extra = {}) => ({
    log: join(dir, "x.log"),
    state: join(dir, "x.state.json"),
    socket: join(dir, "x.sock"),
    cwd: dir,
    ...extra,
  });

  it("removes a leftover socket before the driver starts", () => {
    const dir = realpathSync(tempDir("runner-sock-"));
    const spec = driverSpec(dir, { cwd: join(dir, "missing") });
    writeFileSync(spec.socket, "");
    // The driver can't start (its folder is missing): the launch is refused, the socket already gone.
    expect(() =>
      codexRunner.launch({
        name: "n",
        spec,
        specFile: join(dir, "x.spec.json"),
        env: process.env,
        running: () => false,
      }),
    ).toThrow();
    expect(existsSync(spec.socket)).toBe(false);
    removeTemp(dir);
  });

  it("leaves no socket after a stop that signalled a driver with no answer", () => {
    const dir = realpathSync(tempDir("runner-sock-"));
    const spec = driverSpec(dir);
    const specFile = join(dir, "x.spec.json");
    writeFileSync(specFile, JSON.stringify(spec));
    writeFileSync(spec.socket, "");
    const driver = spawnGroup("sleep", ["600"], { stdio: "ignore", limit: 600 });
    const said = codexRunner.stop({ pid: driver.pid, codexSpec: specFile });
    expect(said.ok).toBe(true);
    // Removed because the driver is gone: no `ps` stat, or a zombie not yet reaped.
    const stat = runGroup("ps", ["-o", "stat=", "-p", String(driver.pid)], { encoding: "utf8" });
    expect(stat.stdout.trim().replace(/^Z.*/, "")).toBe("");
    expect(existsSync(spec.socket)).toBe(false);
    removeTemp(dir);
  });

  it("stops a driver whose group holds only its unreaped zombie (RISA-4264)", () => {
    const dir = realpathSync(tempDir("runner-sock-"));
    const spec = driverSpec(dir);
    const specFile = join(dir, "x.spec.json");
    writeFileSync(specFile, JSON.stringify(spec));
    writeFileSync(spec.socket, "");
    // The race under load made certain: the driver dies before the group's signal, unreaped (this
    // test holds the event loop), and macOS refuses a signal to a zombie-only group with EPERM.
    const driver = spawnGroup("sleep", ["600"], { stdio: "ignore", limit: 600 });
    process.kill(driver.pid, "SIGKILL");
    const stat = () =>
      runGroup("ps", ["-o", "stat=", "-p", String(driver.pid)], { encoding: "utf8" }).stdout.trim();
    const until = Date.now() + 10_000;
    while (!stat().startsWith("Z") && Date.now() < until)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    const said = codexRunner.stop({ pid: driver.pid, codexSpec: specFile });
    expect(said).toMatchObject({ ok: true });
    expect(existsSync(spec.socket)).toBe(false);
    removeTemp(dir);
  });

  it("leaves the socket to a driver still running after the signal", () => {
    const dir = realpathSync(tempDir("runner-sock-"));
    const spec = driverSpec(dir);
    const specFile = join(dir, "x.spec.json");
    writeFileSync(specFile, JSON.stringify(spec));
    writeFileSync(spec.socket, "");
    // A driver that ignores SIGTERM outlives the stop's wait: its socket isn't the stop's to remove.
    const ready = join(dir, "ready");
    const driver = spawnGroup("bash", ["-c", `trap '' TERM; : > ${ready}; exec sleep 600`], {
      stdio: "ignore",
      limit: 600,
    });
    // The trap set before the stop signals it.
    const until = Date.now() + 10_000;
    while (!existsSync(ready) && Date.now() < until)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    const said = codexRunner.stop({ pid: driver.pid, codexSpec: specFile });
    expect(said.ok).toBe(true);
    expect(existsSync(spec.socket)).toBe(true);
    driver.stopGroup();
    removeTemp(dir);
  });
});

describe("the Codex adapter's state (RISA-4091)", () => {
  it("reads a running driver live and a zombie one gone", () => {
    expect(codexRunner.state({ cli: "codex", pid: sleeperPid })).toEqual({ state: "live", pid: sleeperPid });
    // Killed and left unreaped (this test holds the event loop): a zombie, which ps still lists.
    const driver = spawnGroup("sleep", ["600"], { stdio: "ignore", limit: 600 });
    process.kill(driver.pid, "SIGKILL");
    const stat = () =>
      runGroup("ps", ["-o", "stat=", "-p", String(driver.pid)], { encoding: "utf8" }).stdout.trim();
    const until = Date.now() + 10_000;
    while (!stat().startsWith("Z") && Date.now() < until)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    expect(stat()).toMatch(/^Z/);
    expect(codexRunner.state({ cli: "codex", pid: driver.pid })).toEqual({ state: "gone" });
  });
});

describe("codexRunner.resume on a logged-out Codex home (RISA-4269)", () => {
  it("is refused by the saved spec's home, not the caller's", () => {
    const dir = testTempDir("codex-resume-login-");
    const home = join(dir, "out");
    writeFileSync(
      join(dir, "codex"),
      `#!/bin/sh\n[ "$CODEX_HOME" = "${home}" ] && echo "Not logged in" && exit 1\necho "Logged in"\n`,
    );
    chmodSync(join(dir, "codex"), 0o755);
    const codexSpec = join(dir, "spec.json");
    const env = childEnv({ PATH: `${dir}:${process.env.PATH}`, CODEX_HOME: home, RISA_LOGIN_CHECK: "" });
    writeFileSync(codexSpec, JSON.stringify({ env }));
    expect(() => codexRunner.resume({ codexSpec, sessionId: "t-1" }, "go on", "prd-dawn")).toThrow(
      `CODEX_HOME=${home} codex login`,
    );
  });
});
