// Headless sessions (RISA-438): headless.ts's pure parts, and session.sh
// --headless against a stub claude that answers `--bg`, `agents --json`, `stop`
// and `attach` as the spike saw Claude Code 2.1.332 do (`risa research show self-recovery-4-spike`),
// logging every call with the config folder it ran under. The row's pid is a
// real sleeping process of the test's, so `ps -o lstart=` has a start to read.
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
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { parseBg, recordFields, rowFor, settingsFor } from "./headless.ts";
import { sessionPidFor } from "./heartbeat.ts";
import { isLive, processOf, writeRecord } from "./sessions.ts";
import { skepticAgents } from "../asks/skeptic-agents.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { removeTemp, spawnGroup, tempDir } from "../test-support/test-temp.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });

const HERE = new URL("..", import.meta.url).pathname;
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
const SESSION_ID = "cefb5bdd-937a-4c2e-9b1d-5f0a7e3c2d18";
// The id the stub's fresh `--bg` picks, as Claude Code's does, whatever --session-id says (RISA-3012).
const CHOSEN = "d4c3b2a1-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

// The stub claude. STUB_BG=untrusted: `--bg` refused; STUB_ROW=never: no row;
// STUB_PID: the row's pid; STUB_STALE: an older background row of the same name, listed first.
// STUB_PROBE: a script `--bg` starts as the session, under its settings' env; the row shows
// only once the probe has written <state>/probe-first (its first wait began before the row).
const STUB = `#!/usr/bin/env node
const fs = require("fs"), path = require("path"), cp = require("child_process");
const S = process.env.STUB_STATE, a = process.argv.slice(2);
fs.appendFileSync(path.join(S, "calls"), JSON.stringify({ args: a, configDir: process.env.CLAUDE_CONFIG_DIR ?? null }) + "\\n");
const rowFile = path.join(S, "row.json");
const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "--bg") {
  if (process.env.STUB_BG === "untrusted") {
    console.error("Workspace not trusted. Run \`claude\` in " + process.cwd() + " once and accept the trust prompt, then retry.");
    process.exit(1);
  }
  const sid = v("--resume") ?? "${CHOSEN}", id = sid.slice(0, 8), name = v("--name") ?? "woken";
  console.log("Starting background service…");
  console.log("backgrounded · " + id + " · " + name);
  console.log("  claude agents          list sessions");
  console.log("  claude attach " + id + "   open it");
  if (process.env.STUB_PROBE) {
    const own = JSON.parse(fs.readFileSync(v("--settings"), "utf8")).env;
    cp.spawn(process.execPath, [process.env.STUB_PROBE], { env: { ...process.env, ...own }, detached: true, stdio: "ignore" }).unref();
  }
  if (process.env.STUB_ROW !== "never")
    fs.writeFileSync(rowFile, JSON.stringify({ pid: Number(process.env.STUB_PID), id, cwd: process.cwd(),
      kind: "background", startedAt: Date.now(), sessionId: sid, name, status: "busy", waitingFor: null, state: "working" }));
} else if (a[0] === "agents") {
  const rows = [{ pid: 1, cwd: "/", kind: "interactive", startedAt: 0, sessionId: "0f0e0d0c-0000-4000-8000-000000000000", name: "plan-T (project)", status: "idle" }];
  if (fs.existsSync(rowFile) && (!process.env.STUB_PROBE || fs.existsSync(path.join(S, "probe-first")))) {
    const row = JSON.parse(fs.readFileSync(rowFile, "utf8"));
    if (process.env.STUB_STALE) rows.push({ ...row, pid: Number(process.env.STUB_STALE), id: "5ca1ab1e", sessionId: "5ca1ab1e-0000-4000-8000-000000000000" });
    rows.push(row);
  }
  console.log(JSON.stringify(rows));
} else if (a[0] === "auth") {
  console.log(JSON.stringify({ loggedIn: process.env.STUB_LOGIN !== "out" }));
} else if (a[0] === "stop") {
  if (process.env.STUB_STOP === "fail") { console.error("no such session " + a[1]); process.exit(1); }
  fs.rmSync(rowFile, { force: true });
  console.log("stopped " + a[1]);
}
`;

let root, tool, project, state, stub, env, sessions;
/** @type {import("node:child_process").ChildProcess[]} */
const sleepers = [];
let pidA = 0;
let pidB = 0;

/** A throwaway repo at DIR with the fixture project's config, named NAME. */
function repo(dir, name) {
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "dev", dir]);
  const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...config, name }, null, 2));
  for (const f of ["tiers.json", "check-plan-rules.json", "brake-list.txt", "quarantine.txt"])
    if (existsSync(join(FIXTURE_CONFIG, "..", f))) copyFileSync(join(FIXTURE_CONFIG, "..", f), join(dir, f));
}

const sleeper = () => {
  const p = spawn("sleep", ["600"], { stdio: "ignore" });
  sleepers.push(p);
  return /** @type {number} */ (p.pid);
};

const session = (/** @type {string[]} */ args, extra = {}) =>
  spawnSync("bash", [join(tool, "loops/sessions/session.sh"), ...args], {
    cwd: project,
    encoding: "utf8",
    env: { ...env, ...extra },
  });
const headless = (/** @type {string[]} */ args, extra = {}) =>
  spawnSync("node", [join(tool, "loops/sessions/headless.ts"), ...args], {
    cwd: project,
    encoding: "utf8",
    env: { ...env, RISA_SESSIONS_DIR: sessions, ...extra },
  });
const record = () => JSON.parse(readFileSync(join(sessions, "plan-T.json"), "utf8"));
const calls = () =>
  existsSync(join(state, "calls"))
    ? readFileSync(join(state, "calls"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];

beforeAll(() => {
  root = realpathSync(tempDir("headless-test-"));
  tool = join(root, "tool");
  project = join(root, "project");
  state = join(root, "state");
  sessions = join(project, ".loops/.sessions");
  repo(tool, "tool");
  repo(project, "project");
  mkdirSync(join(tool, "loops"));
  copyLoops(tool, LOOPS_COPY);
  cpSync(join(HERE, "prompts"), join(tool, "loops/prompts"), { recursive: true });
  stub = join(root, "claude-stub");
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  const machine = join(root, "machine.json");
  writeFileSync(
    machine,
    JSON.stringify({
      repos: [
        { path: tool, claudeConfigDir: "/acct/tool" },
        { path: project, claudeConfigDir: "/acct/project" },
      ],
    }),
  );
  pidA = sleeper();
  pidB = sleeper();
  env = {
    ...process.env,
    RISA_MACHINE_CONFIG: machine,
    RISA_CLAUDE_BIN: stub,
    STUB_STATE: state,
    STUB_PID: String(pidA),
    RISA_HEADLESS_WAIT: "2",
  };
  for (const k of ["RISA_CONFIG", "RISA_CONFIG_FOUND", "RISA_MAIN", "RISA_SESSIONS_DIR", "CLAUDE_CONFIG_DIR"])
    delete env[k];
}, scaledWait(60_000));
afterAll(() => {
  for (const p of sleepers) p.kill();
  removeTemp(root);
});
beforeEach(() => {
  rmSync(state, { recursive: true, force: true });
  mkdirSync(state);
  rmSync(join(project, ".loops"), { recursive: true, force: true });
});

describe("settingsFor", () => {
  const base = JSON.parse(readFileSync(join(HERE, "context-settings.json"), "utf8"));
  // The session env the settings are built from: data, no child's env.
  const SESSION = {
    PATH: "/usr/bin:/bin",
    HOME: "/home/fictional",
    CLAUDE_CONFIG_DIR: "/acct/project",
    RISA_SESSION_NAME: "plan-T",
    RISA_SESSIONS_DIR: "/tmp/s",
    RISA_CONTEXT_HOOK: "/tool/loops/sessions/context.ts",
    RISA_SESSION_ID: SESSION_ID,
    RISA_SESSION_PID: "4242",
    RISA_FLEET_NOTE: "kept",
    RISA_SESSION_TMP: "/home/fictional/.risa/tmp/plan-T",
    TMPDIR: "/var/inherited",
    NODE_COMPILE_CACHE: "/home/fictional/.risa/tmp/plan-T/node-compile-cache",
  };

  it("keeps the kind's hooks and status line and carries the env block and its temp folder (RISA-2522), its pid emptied", () => {
    const s = settingsFor("plan", base, SESSION);
    expect(s.hooks).toEqual(base.hooks);
    expect(s.statusLine).toEqual(base.statusLine);
    expect(s.env).toEqual({
      PATH: "/usr/bin:/bin",
      RISA_SESSION_NAME: "plan-T",
      RISA_SESSIONS_DIR: "/tmp/s",
      RISA_CONTEXT_HOOK: "/tool/loops/sessions/context.ts",
      RISA_SESSION_ID: SESSION_ID,
      RISA_SESSION_PID: "",
      RISA_FLEET_NOTE: "kept",
      RISA_SESSION_TMP: "/home/fictional/.risa/tmp/plan-T",
      TMPDIR: "/home/fictional/.risa/tmp/plan-T",
      CLAUDE_CODE_TMPDIR: "/home/fictional/.risa/tmp/plan-T",
      NODE_COMPILE_CACHE: "/home/fictional/.risa/tmp/plan-T/node-compile-cache",
    });
    expect(settingsFor("prd", base, SESSION).env.RISA_SESSION_PID).toBe("");
  });

  it("refuses a kind outside the list", () => {
    expect(() => settingsFor("bogus", base, SESSION)).toThrow(/sessions run headless, not bogus/);
  });
});

describe("settingsFor's worktree isolation", () => {
  it("sets bgIsolation none", () => {
    expect(settingsFor("plan", null, {}).worktree).toEqual({ bgIsolation: "none" });
  });
});

describe("settingsFor's inbound messages (offload-last-hop-3)", () => {
  it("accepts posted messages with or without its own Stop hook, over a base's hold", () => {
    expect(settingsFor("plan", null, {}).crossSessionInbound).toBe("accept");
    expect(settingsFor("slice", null, {}).crossSessionInbound).toBe("accept");
    const hold = { crossSessionInbound: "hold" };
    expect(settingsFor("plan", hold, {}).crossSessionInbound).toBe("accept");
    expect(settingsFor("side", hold, {}).crossSessionInbound).toBe("accept");
  });
});

describe("parseBg", () => {
  it("reads the spike's line, and returns null on others", () => {
    const out = [
      "Starting background service…",
      "backgrounded · cefb5bdd · conversation recall check",
      "  claude agents   list",
      "  claude attach cefb5bdd",
    ].join("\n");
    expect(parseBg(out)).toBe("cefb5bdd");
    expect(parseBg("backgrounded · a027ba87 · spike-two\n")).toBe("a027ba87");
    expect(parseBg("stopped cefb5bdd")).toBeNull();
    expect(
      parseBg("Workspace not trusted. Run `claude` in /x once and accept the trust prompt, then retry."),
    ).toBeNull();
    expect(parseBg("")).toBeNull();
  });
});

describe("rowFor", () => {
  const bg = {
    pid: 501,
    id: "cefb5bdd",
    sessionId: SESSION_ID,
    name: "plan-T (project)",
    kind: "background",
  };
  const other = {
    pid: 502,
    id: "a027ba87",
    sessionId: "a027ba87-0000-4000-8000-000000000000",
    name: "x",
    kind: "background",
  };
  const interactive = {
    pid: 503,
    sessionId: "0f0e0d0c-0000-4000-8000-000000000000",
    name: "x",
    kind: "interactive",
  };

  it("prefers the background id, then the session id, then the name; ignores interactive rows", () => {
    expect(rowFor([other, bg], { bgId: "cefb5bdd", sessionId: other.sessionId, name: "x" })).toBe(bg);
    expect(rowFor([interactive, other, bg], { sessionId: SESSION_ID, name: "x" })).toBe(bg);
    expect(rowFor([interactive, other], { sessionId: SESSION_ID, name: "x" })).toBe(other);
    expect(rowFor([interactive], { sessionId: interactive.sessionId, name: "x" })).toBeNull();
    expect(rowFor([bg], { sessionId: "nope" })).toBeNull();
    expect(rowFor(null, { sessionId: SESSION_ID })).toBeNull();
  });
});

describe("recordFields", () => {
  it("takes the row's pid, ids and the ps start", () => {
    const row = {
      pid: 501,
      id: "cefb5bdd",
      sessionId: SESSION_ID,
      kind: "background",
      startedAt: 1_800_000_059_000,
    };
    expect(recordFields(row, 1_800_000_000_000, "/acct/project")).toEqual({
      pid: 501,
      started: new Date(1_800_000_000_000).toISOString(),
      sessionId: SESSION_ID,
      bgId: "cefb5bdd",
      configDir: "/acct/project",
    });
  });
});

describe("session.sh --headless", () => {
  const launch = (extra = {}) =>
    session(
      ["plan-T", "--headless", "--", "--model", "opus", "--remote-control", "plan-T", "a prompt"],
      extra,
    );

  it("launches in the background, exits 0 at once and records the real session", () => {
    const r = launch();
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const bg = calls().find((c) => c.args[0] === "--bg");
    expect(bg.configDir).toBe("/acct/project");
    const at = (/** @type {string} */ f) => bg.args[bg.args.indexOf(f) + 1];
    expect(bg.args.filter((a) => a === "--name")).toHaveLength(1);
    expect(at("--name")).toMatch(/plan-T \(project\)$/);
    expect(at("--remote-control")).toBe(at("--name"));
    // The stub's --bg ignores the --session-id passed (RISA-3012); the record keeps its own.
    const sessionId = CHOSEN;
    const settingsFile = at("--settings");
    expect(bg.args[0]).toBe("--bg");
    expect(at("--model")).toBe("opus");
    expect(bg.args.at(-3)).toBe("a prompt");
    // Risa's skeptic agents after the prompt (RISA-2324).
    expect(JSON.parse(at("--agents"))).toEqual(skepticAgents());
    const settings = JSON.parse(readFileSync(settingsFile, "utf8"));
    expect(settings.statusLine).toBeTruthy();
    expect(settings.env).toMatchObject({
      RISA_SESSION_NAME: "plan-T",
      RISA_SESSION_ID: record().launchId,
      RISA_SESSION_PID: "",
      RISA_SESSIONS_DIR: sessions,
      RISA_CONTEXT_HOOK: join(tool, "loops/sessions/context.ts"),
    });
    const rec = record();
    expect(rec).toMatchObject({
      headless: "true",
      pid: pidA,
      sessionId,
      bgId: sessionId.slice(0, 8),
      configDir: "/acct/project",
      settingsFile,
      kind: "plan",
      topic: "T",
      model: "opus",
      remote: "plan-T",
    });
    expect(rec.ended).toBeUndefined();
    const proc = processOf(pidA);
    expect(Math.abs(Date.parse(rec.started) - (proc?.startedMs ?? 0))).toBeLessThan(3_000);
    expect(isLive(rec, proc)).toBe(true);
    // No record for the settings file: it isn't beside the records.
    expect(existsSync(join(sessions, "plan-T.settings.json"))).toBe(false);
  });

  it("tracks the id --bg chose, not the launch's, past an older row of the same name (RISA-3012)", () => {
    const r = launch({ STUB_STALE: String(pidB) });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const rec = record();
    expect(rec).toMatchObject({ pid: pidA, sessionId: CHOSEN, bgId: CHOSEN.slice(0, 8) });
    const own = JSON.parse(readFileSync(rec.settingsFile, "utf8")).env.RISA_SESSION_ID;
    expect(rec.launchId).toBe(own);
    expect(own).not.toBe(CHOSEN);
    // The heartbeat's pid rule: the session's hooks carry --bg's id, its env the launch's.
    expect(sessionPidFor({ RISA_SESSION_ID: own }, rec, { session_id: CHOSEN })).toBe(pidA);
    expect(headless(["attach-line", "plan-T"]).stdout).toMatch(
      new RegExp(`attach ${CHOSEN.slice(0, 8)}$`, "m"),
    );
  });

  // RISA-3063: the record is written only once the row shows, so the session's own first
  // named wait, begun before, was refused as a wait with no session.
  it("the session's first named wait, begun before its row shows, waits for its record and keeps it", async () => {
    const probe = join(root, "probe.mjs");
    writeFileSync(
      probe,
      `import { writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { waitedSessionLive } from ${JSON.stringify(join(HERE, "asks", "message.ts"))};
const env = process.env, S = env.STUB_STATE;
const record = join(env.RISA_SESSIONS_DIR, env.RISA_SESSION_NAME + ".json");
const before = existsSync(record);
const live = waitedSessionLive(${JSON.stringify(project)}, env, { session: env.RISA_SESSION_NAME });
const first = live();
writeFileSync(join(S, "probe-first"), "");
for (let i = 0; i < 200 && !existsSync(record); i++) await new Promise((r) => setTimeout(r, 50));
writeFileSync(join(S, "probe.json"), JSON.stringify({ before, first, after: live() }));
`,
    );
    const r = launch({ STUB_PROBE: probe, RISA_HEADLESS_WAIT: "20" });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const out = join(state, "probe.json");
    for (let i = 0; i < 100 && !existsSync(out); i++) await new Promise((res) => setTimeout(res, 50));
    expect(JSON.parse(readFileSync(out, "utf8"))).toEqual({ before: false, first: true, after: true });
  });

  it("exits 1 with claude's line when --bg is refused, and writes no live record", () => {
    const r = launch({ STUB_BG: "untrusted" });
    expect(r.status).toBe(1);
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    expect(r.stderr).toMatch(/plan-T didn't start headless: Workspace not trusted\./);
    expect(existsSync(join(sessions, "plan-T.json"))).toBe(false);
  });

  it("stops a session whose row never appears, and exits 1", () => {
    const r = launch({ STUB_ROW: "never", RISA_HEADLESS_WAIT: "1" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/no agents --json row/);
    const id = CHOSEN.slice(0, 8);
    expect(calls().filter((c) => c.args[0] === "agents").length).toBeGreaterThanOrEqual(1);
    expect(calls().at(-1)).toEqual({ args: ["stop", id], configDir: "/acct/project" });
    expect(existsSync(join(sessions, "plan-T.json"))).toBe(false);
  });

  it.each(["backlog", "inbox", "coordinator"])("launches a %s session with bgIsolation none", (kind) => {
    const r = session([kind, "--headless", "--", "--model", "opus", "--remote-control", kind, "a prompt"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const bg = calls().find((c) => c.args[0] === "--bg");
    const file = bg.args[bg.args.indexOf("--settings") + 1];
    expect(JSON.parse(readFileSync(file, "utf8")).worktree).toEqual({ bgIsolation: "none" });
  });
});

describe("session.sh --headless --resume", () => {
  it("wakes a dead headless record with only --bg --resume <sessionId> <prompt>, under its folder", () => {
    const dead = /** @type {number} */ (spawnSync("true").pid);
    // A settings file from before the inbox mark (offload-last-hop-4): the reopen marks it first.
    const settingsFile = join(root, "plan-T.settings.json");
    const before = {
      hooks: { Stop: [{ hooks: [{ type: "command", command: "true" }] }] },
      worktree: { bgIsolation: "none" },
      env: { RISA_SESSION_NAME: "plan-T", RISA_CONTEXT_HOOK: "/fictional/context.ts" },
    };
    writeFileSync(settingsFile, JSON.stringify(before));
    writeRecord(sessions, "plan-T", {
      kind: "plan",
      topic: "T",
      headless: "true",
      pid: dead,
      started: new Date(Date.now() - 3_600_000).toISOString(),
      sessionId: SESSION_ID,
      bgId: "cefb5bdd",
      configDir: "/acct/record",
      settingsFile,
      model: "opus",
      remote: "plan-T",
    });
    const r = session(["plan-T", "--headless", "--resume", "--", "carry on"], { STUB_PID: String(pidB) });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(JSON.parse(readFileSync(settingsFile, "utf8"))).toEqual({
      ...before,
      crossSessionInbound: "accept",
      env: { ...before.env, RISA_INBOX_ACCEPT: "1" },
    });
    const bg = calls().filter((c) => c.args[0] === "--bg");
    expect(bg).toEqual([{ args: ["--bg", "--resume", SESSION_ID, "carry on"], configDir: "/acct/record" }]);
    expect(
      calls()
        .filter((c) => c.args[0] === "agents")
        .every((c) => c.configDir === "/acct/record"),
    ).toBe(true);
    const rec = record();
    expect(rec).toMatchObject({
      headless: "true",
      pid: pidB,
      sessionId: SESSION_ID,
      bgId: "cefb5bdd",
      configDir: "/acct/record",
      settingsFile,
      model: "opus",
      remote: "plan-T",
    });
    expect(isLive(rec, processOf(pidB))).toBe(true);
  });

  it("takes the prompt as its only claude arg", () => {
    const r = session(["plan-T", "--headless", "--resume", "--", "--model", "opus", "carry on"]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/one claude arg/);
    expect(calls()).toEqual([]);
  });
});

describe("headless.ts stop and attach-line", () => {
  it("stops the session by its background id and writes ended; the attach line runs under its folder", () => {
    expect(
      session(["plan-T", "--headless", "--", "--model", "opus", "--remote-control", "plan-T", "a prompt"])
        .status,
    ).toBe(0);
    const { bgId } = record();
    const line = headless(["attach-line", "plan-T"]);
    expect(line.status).toBe(0);
    expect(line.stdout.trim()).toBe(`CLAUDE_CONFIG_DIR=/acct/project ${stub} attach ${bgId}`);
    const r = headless(["stop", "plan-T"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(calls().at(-1)).toEqual({ args: ["stop", bgId], configDir: "/acct/project" });
    expect(record().ended).toBeTruthy();
    expect(isLive(record(), processOf(pidA))).toBe(false);
  });

  describe("a husk: its daemon row gone, its pid kept by a child it left (RISA-3458)", () => {
    /** A running pid with a child of its own, and the child's pid. */
    const husk = async () => {
      const p = spawnGroup("bash", ["-c", "sleep 600 & echo $!; wait"], {
        stdio: ["ignore", "pipe", "ignore"],
      });
      const child = await new Promise((done) => p.stdout.once("data", (d) => done(Number(String(d).trim()))));
      return { pid: /** @type {number} */ (p.pid), child };
    };
    const huskRecord = (pid, started) =>
      writeRecord(sessions, "plan-T", {
        kind: "plan",
        headless: "true",
        bgId: "abcd1234",
        configDir: "/acct/project",
        pid,
        started,
      });
    const gone = async (pid) => {
      for (let i = 0; i < 50 && processOf(pid); i++) await new Promise((r) => setTimeout(r, 100));
      return processOf(pid) === null;
    };
    const startOf = (pid) =>
      new Date(/** @type {{ startedMs: number }} */ (processOf(pid)).startedMs).toISOString();

    it("a failed stop terminates its pid and the child, and writes ended", async () => {
      const { pid, child } = await husk();
      huskRecord(pid, startOf(pid));
      const r = headless(["stop", "plan-T"], { STUB_STOP: "fail" });
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      expect(await gone(pid)).toBe(true);
      expect(await gone(child)).toBe(true);
      expect(record().ended).toBeTruthy();
    });

    it("leaves a pid whose start differs from the record's alone", async () => {
      const { pid, child } = await husk();
      huskRecord(pid, new Date(Date.parse(startOf(pid)) - 3_600_000).toISOString());
      expect(headless(["stop", "plan-T"], { STUB_STOP: "fail" }).status).toBe(0);
      expect(processOf(pid)).not.toBeNull();
      expect(processOf(child)).not.toBeNull();
    });
  });

  it("refuses a record that isn't headless", () => {
    writeRecord(sessions, "plan-T", { kind: "plan", pid: pidA });
    expect(headless(["stop", "plan-T"]).status).toBe(1);
    expect(headless(["attach-line", "plan-T"]).stderr).toMatch(/no headless record/);
  });
});

describe("a launch on a logged-out account (RISA-4269)", () => {
  const start = (/** @type {Record<string, string>} */ extra) => {
    rmSync(state, { recursive: true, force: true });
    mkdirSync(state, { recursive: true });
    rmSync(sessions, { recursive: true, force: true });
    const r = session(["plan-T", "--headless", "--managed", "--", "hello"], {
      RISA_LOGIN_CHECK: "",
      ...extra,
    });
    return { status: r.status, err: r.stderr, launched: calls().some((c) => c.args[0] === "--bg") };
  };

  it("is refused with the line that logs it in, and starts once it is logged in", () => {
    const out = start({ STUB_LOGIN: "out" });
    expect([out.status === 0, out.launched]).toEqual([false, false]);
    expect(out.err).toContain("CLAUDE_CONFIG_DIR=/acct/project claude auth login");
    expect(start({})).toMatchObject({ status: 0, launched: true });
  });
});
