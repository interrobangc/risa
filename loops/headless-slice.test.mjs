// Headless slices (RISA-912): a slice's settings (the prd kind's, its hand-off
// Stop hook and its own context hook), the machine config's `slice`, and
// session.sh slice-<topic>-<n> --headless against a stub claude that answers
// `--bg` and `agents --json` as headless.test.mjs's does.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FIXTURE_CONFIG } from "./config-fixture.mjs";
import { HEADLESS_KINDS, settingsFor } from "./headless.mjs";
import { machineProblems } from "./machine.mjs";
import { BASE, scaledWait } from "./test-limits.mjs";
import { copyLoops } from "./test-loops-files.mjs";
import { removeTemp, tempDir } from "./test-temp.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });

const HERE = new URL(".", import.meta.url).pathname;
const LOOPS_COPY = {
  roots: [
    "loops/config.mjs",
    "loops/sessions.mjs",
    "loops/headless.mjs",
    "loops/host.mjs",
    "loops/is-main.mjs",
    "loops/captain.mjs",
    "loops/flavor.mjs",
    "loops/session-names.mjs",
    "loops/machine.mjs",
  ],
  extra: ["lib.sh", "session.sh", "inbox-settings.json", "context-settings.json"],
};

// The stub claude: `--bg` lists a background row with STUB_PID; `agents --json` lists it.
const STUB = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const S = process.env.STUB_STATE, a = process.argv.slice(2);
fs.appendFileSync(path.join(S, "calls"), JSON.stringify({ args: a }) + "\\n");
const rowFile = path.join(S, "row.json");
const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "--bg") {
  const sid = v("--session-id"), id = sid.slice(0, 8), name = v("--name") ?? "slice";
  console.log("backgrounded · " + id + " · " + name);
  fs.writeFileSync(rowFile, JSON.stringify({ pid: Number(process.env.STUB_PID), id, cwd: process.cwd(),
    kind: "background", startedAt: Date.now(), sessionId: sid, name, status: "busy", state: "working" }));
} else if (a[0] === "agents") {
  console.log(JSON.stringify(fs.existsSync(rowFile) ? [JSON.parse(fs.readFileSync(rowFile, "utf8"))] : []));
} else if (a[0] === "stop") {
  fs.rmSync(rowFile, { force: true });
}
`;

const base = JSON.parse(readFileSync(join(HERE, "context-settings.json"), "utf8"));
const env = {
  PATH: "/usr/bin:/bin",
  RISA_SESSION_NAME: "slice-T-2",
  RISA_SESSIONS_DIR: "/tmp/s",
  RISA_CONTEXT_HOOK: "/tool/loops/context.mjs",
  RISA_SESSION_ID: "cefb5bdd-937a-4c2e-9b1d-5f0a7e3c2d18",
};
const handoffHook = (/** @type {any} */ entry) =>
  entry.hooks.some((/** @type {any} */ h) => /slice-handoff\.mjs/.test(h.command));

describe("settingsFor a slice", () => {
  it("keeps the prd base's hooks and status line, adds the hand-off Stop hook beside the base's", () => {
    expect(HEADLESS_KINDS).toContain("slice");
    const s = settingsFor("slice", base, env);
    expect(s.statusLine).toEqual(base.statusLine);
    for (const [event, entries] of Object.entries(base.hooks))
      if (event !== "Stop") expect(s.hooks[event]).toEqual(entries);
    expect(s.hooks.Stop).toHaveLength(base.hooks.Stop.length + 1);
    expect(s.hooks.Stop.slice(0, -1)).toEqual(base.hooks.Stop);
    const added = s.hooks.Stop.at(-1);
    expect(handoffHook(added)).toBe(true);
    expect(added.hooks[0].command).toMatch(/^node ".*\/slice-handoff\.mjs" .*\|\| true$/);
    expect(s.env.RISA_CONTEXT_HOOK).toBe(join(HERE, "slice-context.mjs"));
    expect(s.env).toMatchObject({ RISA_SESSION_NAME: "slice-T-2", RISA_SESSION_PID: "" });
    // The base itself is left as it was.
    expect(base.hooks.Stop.some(handoffHook)).toBe(false);
  });

  it("gives a prd neither, and still refuses a backlog", () => {
    const s = settingsFor("prd", base, env);
    expect(s.hooks).toEqual(base.hooks);
    expect(s.env.RISA_CONTEXT_HOOK).toBe("/tool/loops/context.mjs");
    expect(() => settingsFor("backlog", base, env)).toThrow(/only plan, prd, slice, side and hotfix/);
  });
});

describe("the machine config's headless", () => {
  it("accepts plan and slice, and refuses hotfix", () => {
    expect(machineProblems({ repos: [], headless: ["plan", "slice"] })).toEqual([]);
    expect(machineProblems({ repos: [], headless: ["hotfix"] })).toEqual([
      "headless: must be a list of plan, prd, slice and side (the kinds started headless)",
    ]);
  });
});

describe("session.sh slice-<topic>-<n> --headless", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let tool;
  /** @type {string} */ let project;
  /** @type {string} */ let state;
  /** @type {import("node:child_process").ChildProcess} */ let sleeper;
  /** @type {NodeJS.ProcessEnv} */ let runEnv;

  beforeAll(() => {
    root = realpathSync(tempDir("headless-slice-test-"));
    tool = join(root, "tool");
    project = join(root, "project");
    state = join(root, "state");
    for (const [dir, name] of [
      [tool, "tool"],
      [project, "project"],
    ]) {
      mkdirSync(dir, { recursive: true });
      execFileSync("git", ["init", "-q", "-b", "dev", dir]);
      const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
      writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...config, name }, null, 2));
      for (const f of ["tiers.json", "check-plan-rules.json", "brake-list.txt", "quarantine.txt"])
        if (existsSync(join(FIXTURE_CONFIG, "..", f)))
          copyFileSync(join(FIXTURE_CONFIG, "..", f), join(dir, f));
    }
    mkdirSync(join(tool, "loops"));
    copyLoops(tool, LOOPS_COPY);
    cpSync(join(HERE, "prompts"), join(tool, "loops/prompts"), { recursive: true });
    mkdirSync(state);
    const stub = join(root, "claude-stub");
    writeFileSync(stub, STUB);
    chmodSync(stub, 0o755);
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: tool }, { path: project }] }));
    sleeper = spawn("sleep", ["600"], { stdio: "ignore" });
    runEnv = {
      ...process.env,
      RISA_MACHINE_CONFIG: machine,
      RISA_CLAUDE_BIN: stub,
      STUB_STATE: state,
      STUB_PID: String(sleeper.pid),
      RISA_HEADLESS_WAIT: "2",
    };
    for (const k of [
      "RISA_CONFIG",
      "RISA_CONFIG_FOUND",
      "RISA_MAIN",
      "RISA_SESSIONS_DIR",
      "CLAUDE_CONFIG_DIR",
    ])
      delete runEnv[k];
  }, scaledWait(60_000));
  afterAll(() => {
    sleeper?.kill();
    if (root) removeTemp(root);
  });

  it("records kind slice, topic T, headless, the row's pid and sessionId; its settings hold the prd kind's hooks", () => {
    const r = spawnSync(
      "bash",
      [join(tool, "loops/session.sh"), "slice-T-2", "--headless", "--", "--model", "opus", "a prompt"],
      { cwd: project, encoding: "utf8", env: runEnv },
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const calls = readFileSync(join(state, "calls"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    const bg = calls.find((c) => c.args[0] === "--bg");
    const at = (/** @type {string} */ f) => bg.args[bg.args.indexOf(f) + 1];
    const sessionId = at("--session-id");
    const rec = JSON.parse(readFileSync(join(project, ".loops/.sessions/slice-T-2.json"), "utf8"));
    expect(rec).toMatchObject({
      kind: "slice",
      topic: "T",
      headless: "true",
      pid: sleeper.pid,
      sessionId,
      model: "opus",
      settingsFile: at("--settings"),
    });
    const settings = JSON.parse(readFileSync(at("--settings"), "utf8"));
    for (const [event, entries] of Object.entries(base.hooks))
      expect(settings.hooks[event].slice(0, entries.length)).toEqual(entries);
    expect(settings.hooks.Stop.some(handoffHook)).toBe(true);
    expect(settings.statusLine).toEqual(base.statusLine);
    expect(settings.env).toMatchObject({
      RISA_SESSION_NAME: "slice-T-2",
      RISA_SESSION_ID: sessionId,
      RISA_CONTEXT_HOOK: join(tool, "loops/slice-context.mjs"),
    });
  });
});
