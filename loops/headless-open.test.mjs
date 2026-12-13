// Opening, ending and reopening a headless session (RISA-438): sessions/open-session.ts's
// choice for a headless record, and open-session.sh and end-session.sh against a
// stub claude answering `--bg`, `agents --json` and `stop` as the spike saw
// Claude Code 2.1.332 do (headless.test.mjs has the same stub), a fake osascript
// standing in for iTerm2 and a stub prompt.sh. The rows' pids are real sleeping
// processes of the test's, so `ps -o lstart=` has a start to read.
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
import { FIXTURE_CONFIG } from "./test-support/config-fixture.mjs";
import { carryOnPrompt, chooseCommand, projectFolder } from "./sessions/open-session.ts";
import { isLive, processOf, writeRecord } from "./sessions/sessions.mjs";
import { BASE, scaledWait } from "./test-support/test-limits.mjs";
import { copyBacklog } from "./test-support/test-backlog-files.mjs";
import { copyLoops } from "./test-support/test-loops-files.mjs";
import { removeTemp, tempDir } from "./test-support/test-temp.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });

const HERE = new URL(".", import.meta.url).pathname;
const SESSION_ID = "cefb5bdd-937a-4c2e-9b1d-5f0a7e3c2d18";

describe("chooseCommand for a headless record", () => {
  const WRAP = "/o/loops/sessions/session.sh";
  const PROMPT = `"$(/o/loops/prompt.sh plan T)"`;
  const record = {
    headless: "true",
    sessionId: SESSION_ID,
    bgId: "cefb5bdd",
    configDir: "/acct/project",
    model: "opus",
  };
  const dead = { live: false, configDir: "/acct/project", transcript: true };
  const choose = (/** @type {any} */ over = {}) =>
    chooseCommand({
      dir: "/w/.loops/plan-T",
      branch: "plan/T",
      conversation: true,
      runThrough: false,
      wrapper: WRAP,
      record,
      headless: dead,
      ...over,
    });

  it("attaches to a live one, by headless.mjs's attach line", () => {
    const line = "CLAUDE_CONFIG_DIR=/acct/project claude attach cefb5bdd";
    const c = choose({ headless: { ...dead, live: true, attachLine: line } });
    expect(c).toMatchObject({ mode: "attach", command: line, session: "plan-T" });
    expect(c.headless).toBeUndefined();
  });

  it("resumes a dead one by its session id with the resume prompt, and no other flag", () => {
    const c = choose({ record: { ...record, managed: true } });
    expect(c.mode).toBe("resume");
    expect(c.headless).toBe(true);
    expect(c.command).toBe(
      `cd /w/.loops/plan-T && ${WRAP} plan-T --headless --resume --managed -- ${PROMPT}`,
    );
    expect(c.command).not.toMatch(/--model|--settings|--remote-control|--continue/);
    expect(c.fallback).toBe(
      `cd /w/.loops/plan-T && ${WRAP} plan-T --managed -- --model opus --permission-mode auto --remote-control plan-T ${PROMPT}`,
    );
  });

  it("gives a resume the carry-on prompt with --carry-on", () => {
    const c = choose({ carryOn: true });
    expect(c.mode).toBe("resume");
    expect(c.command).toBe(
      `cd /w/.loops/plan-T && ${WRAP} plan-T --headless --resume -- '${carryOnPrompt("plan", "T").replace(/'/g, `'\\''`)}'`,
    );
  });

  it("starts fresh and headless when rotating, on another folder (an account swap) or with no transcript", () => {
    const fresh = `cd /w/.loops/plan-T && ${WRAP} plan-T --headless -- --model opus --permission-mode auto --remote-control plan-T ${PROMPT}`;
    for (const over of [
      { record: { ...record, rotating: true } },
      { headless: { ...dead, configDir: "/acct/other" } },
      { headless: { ...dead, transcript: false } },
    ]) {
      const c = choose(over);
      expect(c.mode).toBe("fresh");
      expect(c.headless).toBe(true);
      expect(c.command).toBe(fresh);
      expect(c.fallback).toBe(
        `cd /w/.loops/plan-T && ${WRAP} plan-T -- --model opus --permission-mode auto --remote-control plan-T ${PROMPT}`,
      );
    }
  });

  it("chooses for a tab record as before", () => {
    const tab = { model: "opus" };
    expect(choose({ record: tab, headless: undefined })).toEqual({
      session: "plan-T",
      kind: "plan",
      topic: "T",
      mode: "continue",
      auto: false,
      managed: false,
      command: `cd /w/.loops/plan-T && ${WRAP} plan-T -- --model opus --permission-mode auto --continue --remote-control plan-T '${carryOnPrompt("plan", "T", { usageLimit: false })}'`,
    });
    expect(choose({ record: tab, conversation: false, headless: undefined }).mode).toBe("fresh");
  });
});

// The stub claude. STUB_BG=untrusted: `--bg` refused; STUB_PID: the row's pid.
const STUB = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const S = process.env.STUB_STATE, a = process.argv.slice(2);
fs.appendFileSync(path.join(S, "calls"), JSON.stringify({ args: a, configDir: process.env.CLAUDE_CONFIG_DIR ?? null }) + "\\n");
const rowFile = path.join(S, "row.json");
const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "--bg") {
  if (process.env.STUB_BG === "untrusted") {
    console.error("Workspace not trusted. Run \`claude\` in " + process.cwd() + " once and accept the trust prompt, then retry.");
    process.exit(1);
  }
  const sid = v("--session-id") ?? v("--resume"), id = sid.slice(0, 8), name = v("--name") ?? "woken";
  console.log("Starting background service…");
  console.log("backgrounded · " + id + " · " + name);
  fs.writeFileSync(rowFile, JSON.stringify({ pid: Number(process.env.STUB_PID), id, cwd: process.cwd(),
    kind: "background", startedAt: Date.now(), sessionId: sid, name, status: "busy", state: "working" }));
} else if (a[0] === "agents") {
  const rows = [];
  if (fs.existsSync(rowFile)) rows.push(JSON.parse(fs.readFileSync(rowFile, "utf8")));
  console.log(JSON.stringify(rows));
} else if (a[0] === "stop") {
  fs.rmSync(rowFile, { force: true });
  console.log("stopped " + a[1]);
}
`;
// Records the tab's arguments (one per line): osascript - LINE TITLE BACKGROUND.
const FAKE_OSASCRIPT = `#!/usr/bin/env bash
printf '%s\\n' "$@" > "$STUB_STATE/osascript-args"
cat > /dev/null
`;
const LOOPS_COPY = {
  roots: [
    "loops/config/config.mjs",
    "loops/sessions/sessions.mjs",
    "loops/sessions/headless.mjs",
    "loops/config/host.mjs",
    "loops/shared/is-main.mjs",
    "loops/sessions/captain.mjs",
    "loops/prompts/flavor-line.ts",
    "loops/sessions/session-names.mjs",
    "loops/config/machine.mjs",
    "loops/sessions/open-session.ts",
    "loops/sessions/planner-model.ts",
    "loops/asks/message-pickup.mjs",
  ],
  extra: [
    "shared/lib.sh",
    "sessions/session.sh",
    "inbox-settings.json",
    "context-settings.json",
    "sessions/open-session.sh",
    "sessions/end-session.sh",
  ],
};

let root, tool, project, worktree, state, stub, env, sessions, projects;
/** @type {import("node:child_process").ChildProcess[]} */
const sleepers = [];
let pidA = 0;
let pidB = 0;

/** A throwaway repo at DIR with the fixture project's config, named NAME. */
function repo(dir, name) {
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "dev", dir]);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    execFileSync("git", ["-C", dir, "config", k, v]);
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
const run = (/** @type {string} */ script, /** @type {string[]} */ args, extra = {}) =>
  spawnSync("bash", [join(tool, "loops", script), ...args], {
    cwd: project,
    encoding: "utf8",
    env: { ...env, ...extra },
  });
const record = () => JSON.parse(readFileSync(join(sessions, "plan-T.json"), "utf8"));
const calls = () =>
  existsSync(join(state, "calls"))
    ? readFileSync(join(state, "calls"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
/**
 * A headless record of plan-T: live on PID, its daemon row listed (RISA-3458), else dead (a pid
 * that has exited, started an hour ago).
 */
const headlessRecord = (/** @type {number | null} */ pid) => {
  if (pid)
    writeFileSync(
      join(state, "row.json"),
      JSON.stringify({ pid, id: "cefb5bdd", kind: "background", sessionId: SESSION_ID }),
    );
  return writeRecord(sessions, "plan-T", {
    kind: "plan",
    topic: "T",
    headless: "true",
    pid: pid ?? spawnSync("true").pid,
    started: new Date(pid ? (processOf(pid)?.startedMs ?? 0) : Date.now() - 3_600_000).toISOString(),
    sessionId: SESSION_ID,
    bgId: "cefb5bdd",
    configDir: "/acct/project",
    settingsFile: "/fictional/plan-T.settings.json",
    dir: worktree,
    model: "opus",
    remote: "plan-T",
  });
};

beforeAll(() => {
  root = realpathSync(tempDir("headless-open-test-"));
  tool = join(root, "tool");
  project = join(root, "project");
  worktree = join(project, ".loops/plan-T");
  state = join(root, "state");
  projects = join(root, "claude-projects");
  sessions = join(project, ".loops/.sessions");
  repo(tool, "tool");
  repo(project, "project");
  mkdirSync(join(tool, "loops"));
  copyLoops(tool, LOOPS_COPY);
  cpSync(join(HERE, "prompts"), join(tool, "loops/prompts"), { recursive: true });
  mkdirSync(join(tool, "backlog"), { recursive: true });
  copyBacklog(tool, { cli: false });
  writeFileSync(join(tool, "loops/prompt.sh"), '#!/usr/bin/env bash\necho "resume prompt: $*"\n');
  chmodSync(join(tool, "loops/prompt.sh"), 0o755);
  writeFileSync(join(project, ".gitignore"), ".loops/\n");
  execFileSync("git", ["-C", project, "add", "."]);
  execFileSync("git", ["-C", project, "commit", "-q", "-m", "chore: init"]);
  execFileSync("git", ["-C", project, "worktree", "add", "-q", "-b", "plan/T", worktree, "dev"]);
  stub = join(root, "claude-stub");
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "osascript"), FAKE_OSASCRIPT);
  chmodSync(join(bin, "osascript"), 0o755);
  const iterm = join(root, "Applications/iTerm.app");
  mkdirSync(iterm, { recursive: true });
  mkdirSync(join(projects, projectFolder(worktree)), { recursive: true });
  writeFileSync(join(projects, projectFolder(worktree), `${SESSION_ID}.jsonl`), '{"type":"user"}\n');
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
    PATH: `${bin}:${process.env.PATH}`,
    TRUNK: "dev",
    RISA_MACHINE_CONFIG: machine,
    RISA_CLAUDE_BIN: stub,
    RISA_CLAUDE_PROJECTS: projects,
    RISA_ITERM_APP: iterm,
    STUB_STATE: state,
    STUB_PID: String(pidB),
    RISA_HEADLESS_WAIT: "2",
    // The fake tabs start nothing: no wait for a session (RISA-1470).
    RISA_OPEN_START_WAIT: "0",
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
  rmSync(sessions, { recursive: true, force: true });
});

describe("open-session.sh on a headless record", () => {
  it("prints a live one's attach line with --print, starting nothing", () => {
    headlessRecord(pidA);
    const r = run("sessions/open-session.sh", ["plan-T", "--print"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`  CLAUDE_CONFIG_DIR=/acct/project ${stub} attach cefb5bdd`);
    expect(calls().filter((c) => c.args[0] !== "agents")).toEqual([]);
  });

  it("brings a dead one back with only --bg --resume <id> <prompt>, the record taking the new pid", () => {
    headlessRecord(null);
    const r = run("sessions/open-session.sh", ["plan-T", "--print"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("Reopened plan-T headless (resuming its conversation).");
    expect(calls().filter((c) => c.args[0] === "--bg")).toEqual([
      { args: ["--bg", "--resume", SESSION_ID, "resume prompt: plan T"], configDir: "/acct/project" },
    ]);
    const rec = record();
    expect(rec).toMatchObject({ headless: "true", pid: pidB, sessionId: SESSION_ID, bgId: "cefb5bdd" });
    expect(isLive(rec, processOf(pidB))).toBe(true);
    expect(existsSync(join(state, "osascript-args"))).toBe(false);
  });

  it("opens today's tab command when the headless launch fails, and says why", () => {
    headlessRecord(null);
    const r = run("sessions/open-session.sh", ["plan-T"], { STUB_BG: "untrusted" });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(
      /headless reopen failed \(headless: plan-T didn't start headless: Workspace not trusted\.[^)]*\); opened in a tab/,
    );
    expect(r.stdout).toMatch(/Opened plan-T in a new iTerm2 tab \(a fresh session with the resume prompt\)/);
    // The tab's session is no headless one: the record's headless fields are gone.
    const rec = record();
    for (const k of ["headless", "sessionId", "bgId", "configDir", "settingsFile"])
      expect(rec[k]).toBeUndefined();
    const line = readFileSync(join(state, "osascript-args"), "utf8").split("\n")[1];
    expect(line).toBe(
      `cd ${worktree} && exec ${join(tool, "loops/sessions/session.sh")} plan-T -- --model opus --permission-mode auto --remote-control plan-T "$(${join(tool, "loops/prompt.sh")} plan T)"`,
    );
  });
});

describe("end-session.sh on a headless record", () => {
  it("stops it through claude stop and records its end, sending no signal", () => {
    headlessRecord(pidA);
    const r = run("sessions/end-session.sh", ["plan-T"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(calls().filter((c) => c.args[0] !== "agents")).toEqual([
      { args: ["stop", "cefb5bdd"], configDir: "/acct/project" },
    ]);
    expect(record().ended).toBeTruthy();
    // The sleeper standing in for the session was never signalled.
    expect(() => process.kill(pidA, 0)).not.toThrow();
  });

  it("says a dead one isn't running", () => {
    headlessRecord(null);
    const r = run("sessions/end-session.sh", ["plan-T"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/isn't running/);
    // The live read asks the daemon's rows (RISA-3354); nothing is stopped.
    expect(calls().filter((c) => c.args[0] !== "agents")).toEqual([]);
  });
});
