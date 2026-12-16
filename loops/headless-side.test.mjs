// Headless side agents (RISA-1202): a side's settings (the prd kind's, its job
// result Stop hook), the machine config's `side`, and session.sh side-<id>
// --headless against a stub claude that answers `--bg` and `agents --json` as
// headless-slice.test.mjs's does, under the folder RISA_CLAUDE_CONFIG_DIR names.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FIXTURE_CONFIG } from "./test-support/config-fixture.mjs";
import { HEADLESS_KINDS, settingsFor } from "./sessions/headless.ts";
import { headlessKinds, loadMachineConfig } from "./config/machine.ts";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { copyLoops } from "./test-support/test-loops-files.mjs";
import { removeTemp, tempDir } from "./test-support/test-temp.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });

const HERE = new URL(".", import.meta.url).pathname;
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
    "loops/config/account.ts",
  ],
  extra: ["shared/lib.sh", "sessions/session.sh", "inbox-settings.json", "context-settings.json"],
};

// The stub claude: `--bg` lists a background row with STUB_PID; `agents --json` lists it.
// Each call is logged with the CLAUDE_CONFIG_DIR it ran under.
const STUB = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const S = process.env.STUB_STATE, a = process.argv.slice(2);
fs.appendFileSync(path.join(S, "calls"), JSON.stringify({ args: a, dir: process.env.CLAUDE_CONFIG_DIR ?? null }) + "\\n");
const rowFile = path.join(S, "row.json");
const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "--bg") {
  const sid = "d4c3b2a1-5e6f-4a7b-8c9d-0e1f2a3b4c5d", id = sid.slice(0, 8), name = v("--name") ?? "side";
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
/** The session env the settings are built from: data, no child's env. */
const SESSION = {
  PATH: "/usr/bin:/bin",
  RISA_SESSION_NAME: "side-x-1",
  RISA_SESSIONS_DIR: "/tmp/s",
  RISA_CONTEXT_HOOK: "/tool/loops/sessions/context.ts",
  RISA_SESSION_ID: "cefb5bdd-937a-4c2e-9b1d-5f0a7e3c2d18",
  RISA_JOB_ID: "x-1",
};
const resultHook = (/** @type {any} */ entry) =>
  entry.hooks.some((/** @type {any} */ h) => /job-agent\.ts" stop-hook/.test(h.command));

describe("settingsFor a side", () => {
  it("keeps the prd base's hooks and status line, adds the job result Stop hook beside the base's", () => {
    expect(HEADLESS_KINDS).toContain("side");
    const s = settingsFor("side", base, SESSION);
    expect(s.statusLine).toEqual(base.statusLine);
    for (const [event, entries] of Object.entries(base.hooks))
      if (event !== "Stop") expect(s.hooks[event]).toEqual(entries);
    expect(s.hooks.Stop).toHaveLength(base.hooks.Stop.length + 1);
    expect(s.hooks.Stop.slice(0, -1)).toEqual(base.hooks.Stop);
    const added = s.hooks.Stop.at(-1);
    expect(resultHook(added)).toBe(true);
    expect(added.hooks[0].command).toBe(
      `node ${JSON.stringify(join(HERE, "dispatch/job-agent.ts"))} stop-hook 2>/dev/null || true`,
    );
    expect(s.env).toMatchObject({
      RISA_JOB_ID: "x-1",
      RISA_SESSION_NAME: "side-x-1",
      RISA_CONTEXT_HOOK: "/tool/loops/sessions/context.ts",
      RISA_SESSION_PID: "",
    });
    // The base itself is left as it was.
    expect(base.hooks.Stop.some(resultHook)).toBe(false);
  });

  it("still refuses an unknown kind", () => {
    expect(() => settingsFor("bogus", base, SESSION)).toThrow(/sessions run headless, not bogus/);
  });
});

describe("the machine config's headless", () => {
  /** @type {string} */ let dir;
  beforeAll(() => {
    dir = tempDir("headless-side-machine-");
  });
  afterAll(() => removeTemp(dir));

  it("accepts side, and headlessKinds returns every kind", () => {
    const file = join(dir, "machine.json");
    writeFileSync(file, JSON.stringify({ repos: [], headless: ["side"] }));
    const machine = loadMachineConfig({ path: file });
    expect(headlessKinds(machine)).toContain("side");
    expect(headlessKinds(machine)).toContain("backlog");
  });
});

describe("session.sh side-<id> --headless", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let tool;
  /** @type {string} */ let project;
  /** @type {string} */ let state;
  /** @type {string} */ let folder;
  /** @type {import("node:child_process").ChildProcess} */ let sleeper;
  /** @type {NodeJS.ProcessEnv} */ let runEnv;

  beforeAll(() => {
    root = realpathSync(tempDir("headless-side-test-"));
    tool = join(root, "tool");
    project = join(root, "project");
    state = join(root, "state");
    folder = join(root, "claude-caller");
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
    mkdirSync(folder);
    const stub = join(root, "claude-stub");
    writeFileSync(stub, STUB);
    chmodSync(stub, 0o755);
    sleeper = spawn("sleep", ["600"], { stdio: "ignore" });
    runEnv = {
      ...process.env,
      RISA_CLAUDE_BIN: stub,
      RISA_CLAUDE_CONFIG_DIR: folder,
      STUB_STATE: state,
      STUB_PID: String(sleeper.pid),
      RISA_HEADLESS_WAIT: "2",
    };
    for (const k of ["RISA_CONFIG", "RISA_CONFIG_FOUND", "RISA_MAIN", "CLAUDE_CONFIG_DIR"]) delete runEnv[k];
  }, scaledWait(60_000));
  afterAll(() => {
    sleeper?.kill();
    if (root) removeTemp(root);
  });

  /** Runs session.sh NAME --headless under the machine config MACHINE, records in SESSIONS. */
  const run = (/** @type {string} */ name, /** @type {unknown} */ machine) => {
    const file = join(root, `${name}.machine.json`);
    writeFileSync(file, JSON.stringify(machine));
    const sessions = join(root, `${name}.sessions`);
    rmSync(join(state, "calls"), { force: true });
    const r = spawnSync(
      "bash",
      [join(tool, "loops/sessions/session.sh"), name, "--headless", "--", "--model", "sonnet", "a side job"],
      {
        cwd: project,
        encoding: "utf8",
        env: { ...runEnv, RISA_MACHINE_CONFIG: file, RISA_SESSIONS_DIR: sessions },
      },
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const calls = readFileSync(join(state, "calls"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    const bg = calls.find((c) => c.args[0] === "--bg");
    const at = (/** @type {string} */ f) => bg.args[bg.args.indexOf(f) + 1];
    const rec = JSON.parse(readFileSync(join(sessions, `${name}.json`), "utf8"));
    return { bg, at, rec };
  };

  /** The record and launch every case expects: kind side, headless, under the caller's folder. */
  const expectSide = (/** @type {ReturnType<typeof run>} */ { bg, at, rec }, /** @type {string} */ name) => {
    expect(bg.dir).toBe(folder);
    expect(rec).toMatchObject({
      kind: "side",
      headless: "true",
      pid: sleeper.pid,
      sessionId: "d4c3b2a1-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
      configDir: folder,
      model: "sonnet",
      settingsFile: at("--settings"),
    });
    const settings = JSON.parse(readFileSync(at("--settings"), "utf8"));
    for (const [event, entries] of Object.entries(base.hooks))
      expect(settings.hooks[event].slice(0, entries.length)).toEqual(entries);
    expect(settings.hooks.Stop.some(resultHook)).toBe(true);
    expect(settings.env).toMatchObject({ RISA_SESSION_NAME: name, RISA_SESSION_ID: rec.launchId });
  };

  it("with a machine config that has accounts: kind side, headless, under RISA_CLAUDE_CONFIG_DIR's folder", () => {
    const accounts = [
      { name: "main", dir: join(root, "claude-main") },
      { name: "spare", dir: join(root, "claude-spare") },
    ];
    expectSide(
      run("side-x-1", {
        repos: [{ path: tool }, { path: project }],
        accounts,
        headless: ["side"],
      }),
      "side-x-1",
    );
  });

  it("with a per-role claudeConfigDir: still under RISA_CLAUDE_CONFIG_DIR's folder", () => {
    expectSide(
      run("side-x-2", {
        repos: [
          { path: tool },
          {
            path: project,
            claudeConfigDir: { side: join(root, "claude-side"), default: join(root, "claude-other") },
          },
        ],
        headless: ["side"],
      }),
      "side-x-2",
    );
  });
});
