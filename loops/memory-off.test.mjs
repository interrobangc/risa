// Auto memory off at launch (RISA-1957): a project that retired its memory (the marker in
// its store folder, backlog/memory-retired.ts) gets `autoMemoryEnabled: false` in the
// settings each seam hands its claude: session.sh's (session-settings.ts sessionLines) and a headless
// launch's settings file (headless.ts). A temp bare repo is the store, a fixture project
// with one worktree and one in the `.risa/config.json` form are the projects, and a stub
// claude records its arguments. Nothing reads ~/.claude, ~/.risa or a real store.
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BRANCH } from "./store/private-store-read.ts";
import { storeFor } from "./store/private-store-write.ts";
import { acceptingInbox, memoryOff, memoryOffSettings } from "./config/host.ts";
import { sessionLines, sessionSettings } from "./sessions/session-settings.ts";
import { writeRecord } from "./sessions/sessions.ts";
import { FIXTURE_CONFIG } from "./test-support/config-fixture.mjs";
import { standIn } from "./test-support/stand-in.ts";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { copyLoops } from "./test-support/test-loops-files.mjs";
import { removeTemp, runGroup, tempDir } from "./test-support/test-temp.mjs";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });

/** MS as whole seconds, scaled for the load now: a child's limit or a script's wait knob. */
const scaledSecs = (/** @type {number} */ ms) => Math.ceil(scaledWait(ms) / 1000);

const START = new URL("./sessions/session-settings.ts", import.meta.url).pathname;
const HEADLESS = new URL("./sessions/headless.ts", import.meta.url).pathname;
const IDENTITY = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const OFF = '"autoMemoryEnabled":false';
const VAR = "CLAUDE_CODE_DISABLE_AUTO_MEMORY";
const NAME = "prd-quay";
const SESSION_ID = "cefb5bdd-937a-4c2e-9b1d-5f0a7e3c2d18";

// The stub claude: `--bg` logs its args and whether its env carries VAR, and lists a row
// (the resumed id, else a fresh one) whose pid is STUB_PID; `agents --json` prints it.
const STUB = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const S = process.env.STUB_STATE, a = process.argv.slice(2), rowFile = path.join(S, "row.json");
if (a[0] === "agents") {
  console.log(JSON.stringify(fs.existsSync(rowFile) ? [JSON.parse(fs.readFileSync(rowFile, "utf8"))] : []));
  process.exit(0);
}
if (a[0] === "stop") process.exit(0);
if (a[0] === "--bg") {
  fs.appendFileSync(path.join(S, "calls"), JSON.stringify({ args: a, hasVar: "${VAR}" in process.env }) + "\\n");
  const i = a.indexOf("--resume"), sid = i < 0 ? "d4c3b2a1-5e6f-4a7b-8c9d-0e1f2a3b4c5d" : a[i + 1], id = sid.slice(0, 8);
  console.log("backgrounded · " + id + " · quay");
  fs.writeFileSync(rowFile, JSON.stringify({ pid: Number(process.env.STUB_PID), id, cwd: process.cwd(),
    kind: "background", startedAt: Date.now(), sessionId: sid, name: "quay", status: "busy", state: "working" }));
}
`;

/** @type {string} */ let root;
/** @type {string} */ let project;
/** @type {string} */ let worktree;
/** @type {string} */ let folderForm;
/** @type {string} */ let plain;
/** @type {string} */ let storeRemote;
/** @type {string} */ let clones;
/** @type {string} */ let state;
/** @type {string} */ let sessions;
/** @type {NodeJS.ProcessEnv} */ let env;
/** @type {{ pid: number }} */ let bg;

/** The memory reader's wait and a launch's for its row, scaled once a case: a launch's settings file holds both, and a case compares two. */
let readerMs = 0;
let rowSecs = 0;
/** The env of a seam under test: the memory reader's wait follows the load (host.ts memoryOffMs). */
const seamEnv = () => ({ ...env, RISA_MEMORY_OFF_MS: String(readerMs) });
const sh = (/** @type {string} */ cmd, /** @type {string[]} */ args, opts = {}) => {
  const r = runGroup(cmd, args, { encoding: "utf8", env, ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")}: ${r.stderr}`);
  return String(r.stdout);
};
/** A fixture project's config at FILE, named NAME, plus EXTRA keys. */
function config(/** @type {string} */ file, /** @type {string} */ name, extra = {}) {
  const fixture = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(file, JSON.stringify({ ...fixture, name, ...extra }, null, 2));
}
/** A repo at DIR with one commit. */
function repo(/** @type {string} */ dir) {
  mkdirSync(dir, { recursive: true });
  sh("git", ["init", "-q", "-b", "main", dir]);
  sh("git", ["-C", dir, "commit", "-q", "--allow-empty", "-m", "init"]);
}
/** Writes TEXT to FILE in the store from another clone; this machine sees it once it fetches. */
const storeWrite = (/** @type {string} */ file, /** @type {string} */ text) =>
  storeFor(storeRemote, { env: { ...env, RISA_INBOX_STORE: join(root, "other") } }).write(
    file,
    () => text,
    `write ${file}`,
    { log: () => {} },
  );
/** This machine's clone fetched: what its next no-fetch read sees. */
const fetchHere = () => storeFor(storeRemote, { env }).read("acme/preferences.md");
const retire = (/** @type {string} */ name = "acme") =>
  storeWrite(`${name}/memory-retired.json`, JSON.stringify({ at: "2026-12-01T10:00:00.000Z", by: "harbor" }));
const undo = (/** @type {string} */ name = "acme") =>
  storeWrite(
    `${name}/memory-retired.json`,
    JSON.stringify({ undone: "2026-12-02T10:00:00.000Z", by: "harbor" }),
  );

const linesOf = (/** @type {string} */ kind, /** @type {string} */ main = project) =>
  sessionLines(kind, main, seamEnv(), null, null);
/** session.sh's settings line (the second) for KIND in MAIN. */
const settingsLine = (/** @type {string} */ kind, /** @type {string} */ main = project) =>
  linesOf(kind, main).split("\n")[1] ?? "";
const calls = () => {
  try {
    return readFileSync(join(state, "calls"), "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};
/** A launch's env: the stub's pid, a config for its roles (the reader finds its project's by folder), and a wait for its row (it ends as the row shows) that follows the load. */
const launchEnv = () => ({
  ...seamEnv(),
  STUB_PID: String(bg.pid),
  RISA_CONFIG: FIXTURE_CONFIG,
  RISA_HEADLESS_WAIT: String(rowSecs),
});
/** A headless launch of KIND run from CWD: the settings file it wrote, parsed. */
function launch(/** @type {string} */ cwd, kind = "slice") {
  const r = runGroup(
    process.execPath,
    [HEADLESS, "launch", NAME, kind, "--display", "quay", "--", "a prompt"],
    { cwd, encoding: "utf8", env: launchEnv() },
  );
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  const file = /settingsFile=(.*)/.exec(r.stdout)?.[1] ?? "";
  return JSON.parse(readFileSync(file, "utf8"));
}

beforeAll(() => {
  root = realpathSync(tempDir("memory-off-test-"));
  project = join(root, "acme");
  worktree = join(root, "acme-3");
  folderForm = join(root, "bravo");
  plain = join(root, "plain");
  storeRemote = join(root, "store.git");
  clones = join(root, "clones");
  state = join(root, "state");
  sessions = join(root, "sessions");
  const stub = join(root, "claude-stub");
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  const machine = join(root, "machine.json");
  writeFileSync(
    machine,
    JSON.stringify({ repos: [{ path: project }, { path: folderForm }, { path: plain }] }),
  );
  env = {
    ...process.env,
    ...IDENTITY,
    HOME: join(root, "home"),
    RISA_MACHINE_CONFIG: machine,
    RISA_CLAUDE_CONFIG_DIR: join(root, "acct"),
    RISA_CLAUDE_BIN: stub,
    RISA_CLAUDE_PROJECTS: join(root, "acct", "projects"),
    RISA_INBOX_STORE: clones,
    RISA_INBOX_STORE_BACKOFF_MS: "0",
    RISA_MACHINE_NAME: "harbor",
    RISA_SESSIONS_DIR: sessions,
    STUB_STATE: state,
  };
  for (const k of ["RISA_CONFIG", "RISA_CONFIG_FOUND", "RISA_MAIN", "CLAUDE_CONFIG_DIR", VAR]) delete env[k];
  repo(project);
  config(join(project, "risa.json"), "acme", { inbox: { repo: storeRemote, planning: true } });
  sh("git", ["-C", project, "worktree", "add", "-q", "-b", "slice/t/3", worktree]);
  repo(folderForm);
  mkdirSync(join(folderForm, ".risa"));
  config(join(folderForm, ".risa", "config.json"), "bravo", { inbox: { repo: storeRemote, planning: true } });
  repo(plain);
  config(join(plain, "risa.json"), "plain");
  bg = standIn();
}, scaledWait(60_000));
afterAll(() => {
  if (root) removeTemp(root);
});
beforeEach(() => {
  readerMs = scaledWait(30_000);
  rowSecs = scaledSecs(30_000);
  for (const d of [clones, join(root, "other"), storeRemote, state, sessions])
    rmSync(d, { recursive: true, force: true });
  mkdirSync(state);
  sh("git", ["init", "-q", "--bare", "-b", BRANCH, storeRemote]);
  storeWrite("acme/preferences.md", "# Preferences\n");
});

describe("the tab seam: session.sh's settings line", () => {
  it("holds the key with a live marker fetched, and is byte for byte today's without one and once undone", () => {
    const kinds = ["backlog", "plan", "prd", "side"];
    fetchHere();
    const before = Object.fromEntries(kinds.map((k) => [k, linesOf(k)]));
    for (const k of kinds) expect(before[k], k).not.toContain("autoMemoryEnabled");
    expect(JSON.parse(settingsLine("hotfix"))).toEqual(acceptingInbox({}));
    retire();
    // Not fetched yet: the last fetched copy has no marker.
    expect(linesOf("backlog")).toBe(before.backlog);
    fetchHere();
    for (const k of kinds) {
      const [set, settings, hooks] = linesOf(k).split("\n");
      const [wasSet, was, wasHooks] = (before[k] ?? "").split("\n");
      expect([set, hooks], k).toEqual([wasSet, wasHooks]);
      expect(settings, k).toContain(OFF);
      expect(JSON.parse(settings ?? ""), k).toEqual({ ...JSON.parse(was ?? ""), autoMemoryEnabled: false });
      expect(linesOf(k), k).not.toContain(VAR);
    }
    // No settings file and no drops: the key beside the inbox keys alone.
    expect(JSON.parse(settingsLine("hotfix"))).toEqual(acceptingInbox({ autoMemoryEnabled: false }));
    undo();
    fetchHere();
    for (const k of kinds) expect(linesOf(k), k).toBe(before[k]);
    expect(JSON.parse(settingsLine("hotfix"))).toEqual(acceptingInbox({}));
  });

  it("the CLI prints the key from the main checkout and from a worktree's folder; without a marker, the line it printed before", () => {
    fetchHere();
    const cli = (/** @type {string} */ cwd) =>
      sh(process.execPath, [START, "backlog", project, "backlog", cwd], {
        cwd,
        env: seamEnv(),
      });
    const before = cli(project);
    expect(cli(worktree)).toBe(before);
    retire();
    fetchHere();
    for (const cwd of [project, worktree]) {
      const out = cli(cwd);
      expect(out.split("\n")[1], cwd).toContain(OFF);
      expect(out, cwd).not.toContain(VAR);
    }
    undo();
    fetchHere();
    expect(cli(worktree)).toBe(before);
  });

  it("pure: the key only when off, merged over the settings", () => {
    expect(memoryOffSettings(true)).toEqual({ autoMemoryEnabled: false });
    expect(memoryOffSettings(false)).toBeNull();
    expect(JSON.parse(sessionSettings("hotfix", env, { memoryOff: true }))).toEqual(
      acceptingInbox({ autoMemoryEnabled: false }),
    );
    expect(JSON.parse(sessionSettings("hotfix", env))).toEqual(acceptingInbox({}));
  });
});

describe("the headless seam: the settings file a launch writes", () => {
  it("holds the key when retired, not when not, keeping its env block and drops; the spawn env never gains the variable", () => {
    fetchHere();
    const on = launch(project);
    expect(on.autoMemoryEnabled).toBeUndefined();
    retire();
    fetchHere();
    const off = launch(project);
    expect(off.autoMemoryEnabled).toBe(false);
    for (const s of [on, off]) {
      expect(s.env.RISA_SESSION_NAME).toBe(NAME);
      expect(s.disableClaudeAiConnectors).toBe(true);
      expect(s.env[VAR]).toBeUndefined();
    }
    const { autoMemoryEnabled: _, ...rest } = off;
    expect({ ...rest, env: { ...rest.env, RISA_SESSION_ID: "" } }).toEqual({
      ...on,
      env: { ...on.env, RISA_SESSION_ID: "" },
    });
    expect(calls().map((c) => c.hasVar)).toEqual([false, false]);
  });

  it("run from a slice worktree's folder, reads the marker of the worktree's main checkout", () => {
    retire();
    fetchHere();
    expect(launch(worktree).autoMemoryEnabled).toBe(false);
    undo();
    fetchHere();
    expect(launch(worktree).autoMemoryEnabled).toBeUndefined();
  });

  it("a resume's arguments are exactly --bg --resume <id> <prompt>, retired or not", () => {
    for (const retired of [false, true]) {
      if (retired) retire();
      fetchHere();
      // The first run's row would read as the session live again.
      for (const f of ["calls", "row.json"]) rmSync(join(state, f), { force: true });
      writeRecord(sessions, NAME, {
        kind: "slice",
        headless: "true",
        pid: /** @type {number} */ (runGroup("true", []).pid),
        started: new Date(Date.now() - 3_600_000).toISOString(),
        sessionId: SESSION_ID,
        bgId: SESSION_ID.slice(0, 8),
        settingsFile: "/fictional/quay.settings.json",
      });
      const r = runGroup(process.execPath, [HEADLESS, "launch", NAME, "--resume", "--", "carry on"], {
        cwd: project,
        encoding: "utf8",
        env: launchEnv(),
      });
      expect(r.status, r.stderr).toBe(0);
      expect(calls()).toEqual([{ args: ["--bg", "--resume", SESSION_ID, "carry on"], hasVar: false }]);
    }
  });
});

describe("either config form, and the reader's failures", () => {
  it("a retired project in the .risa/config.json form: both seams hold the key", () => {
    retire("bravo");
    fetchHere();
    expect(settingsLine("backlog", folderForm)).toContain(OFF);
    expect(launch(folderForm).autoMemoryEnabled).toBe(false);
    // Its own marker, not another project's.
    expect(settingsLine("backlog", project)).not.toContain("autoMemoryEnabled");
  });

  it("no store, and a store with no clone here: every seam as today", () => {
    retire();
    expect(settingsLine("backlog", plain)).not.toContain("autoMemoryEnabled");
    // The marker is in the store, but this machine never fetched it.
    expect(settingsLine("backlog")).not.toContain("autoMemoryEnabled");
    expect(launch(project).autoMemoryEnabled).toBeUndefined();
    expect(launch(plain).autoMemoryEnabled).toBeUndefined();
  });

  it("an unreadable store folder, a missing reader, a hanging or failing one: memory on, the launch goes on", () => {
    retire();
    fetchHere();
    // The reader's own wait, longer under load, as the seams' launches get theirs from RISA_MEMORY_OFF_MS (seamEnv).
    const timeoutMs = scaledWait(30_000);
    expect(memoryOff(project, env, { timeoutMs })).toBe(true);
    chmodSync(clones, 0o000);
    try {
      expect(settingsLine("backlog")).not.toContain("autoMemoryEnabled");
      expect(launch(project).autoMemoryEnabled).toBeUndefined();
    } finally {
      chmodSync(clones, 0o755);
    }
    const stubs = join(root, "readers");
    mkdirSync(stubs, { recursive: true });
    const reader = (/** @type {string} */ name, /** @type {string} */ body) => {
      writeFileSync(join(stubs, name), body);
      return join(stubs, name);
    };
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const yes = reader("yes.mjs", "process.exit(0);\n");
    expect(memoryOff(project, env, { script: yes, timeoutMs })).toBe(true);
    expect(memoryOff(project, env, { script: reader("no.mjs", "process.exit(2);\n"), timeoutMs })).toBe(
      false,
    );
    expect(memoryOff(project, env, { script: join(stubs, "gone.mjs"), timeoutMs })).toBe(false);
    // Not retired, missing (a host layer with no backlog/) or answered: silent.
    expect(said).not.toHaveBeenCalled();
    expect(
      memoryOff(project, env, { script: reader("boom.mjs", "throw new Error('x');\n"), timeoutMs }),
    ).toBe(false);
    expect(
      memoryOff(project, env, {
        script: reader("kill.mjs", "process.kill(process.pid, 'SIGKILL');\n"),
        timeoutMs,
      }),
    ).toBe(false);
    const hang = reader("hang.mjs", "process.exitCode = 0; setTimeout(() => {}, 60_000);\n");
    expect(memoryOff(project, env, { script: hang, timeoutMs: 300 })).toBe(false);
    expect(memoryOff(null, env, { script: yes, timeoutMs })).toBe(false);
    // A crash, a kill and a hang each leave one line naming the reader.
    const lines = said.mock.calls.map((c) => String(c[0]));
    expect(lines.map((l) => ["boom.mjs", "kill.mjs", "hang.mjs"].find((n) => l.includes(n)))).toEqual([
      "boom.mjs",
      "kill.mjs",
      "hang.mjs",
    ]);
    expect(lines[1]).toContain("SIGKILL");
    said.mockRestore();
  });

  it("a host layer with no backlog/ beside it: the tab seam as today", () => {
    retire();
    fetchHere();
    const tool = join(root, "tool");
    copyLoops(tool, {
      roots: ["loops/sessions/session-settings.ts", "loops/config/config.ts", "loops/config/machine.ts"],
      extra: ["context-settings.json", "inbox-settings.json"],
    });
    // The copy brings the backlog's door, which the asks load on a call: this layer has none.
    rmSync(join(tool, "backlog"), { recursive: true, force: true });
    const out = sh(process.execPath, [join(tool, "loops/sessions/session-settings.ts"), "backlog", project], {
      cwd: project,
      env: seamEnv(),
    });
    expect(out.split("\n")[1]).not.toContain("autoMemoryEnabled");
    expect(out.split("\n")[1]).toContain("disableClaudeAiConnectors");
  });
});
