// The dispatcher's background launches (offload-runner-0): base.ts's launchHelper starts the push
// helper as a Claude Code background session of its own kind, and resume.ts's wake brings a
// stopped headless session back after a usage limit with `--bg --resume`, neither through
// open-session.sh. Against a stub claude answering `--bg` and `agents --json` (headless-open.test.mjs
// has the same stub) and a stub prompt.sh; the rows' pids are real sleeping processes of the test's.
// All projects, accounts and sessions are fictional.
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
import { carryOnPrompt, projectFolder } from "../sessions/open-session.ts";
import { writeRecord } from "../sessions/sessions.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";

vi.setConfig({ testTimeout: scaledWait(BASE.testTimeout), hookTimeout: scaledWait(BASE.hookTimeout) });

const LOOPS = new URL("..", import.meta.url).pathname;
const SESSION_ID = "cefb5bdd-937a-4c2e-9b1d-5f0a7e3c2d18";

// The stub claude: records each call; `--bg` lists a row on STUB_PID, `agents` prints it.
const STUB = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const S = process.env.STUB_STATE, a = process.argv.slice(2);
fs.appendFileSync(path.join(S, "calls"), JSON.stringify({ args: a, configDir: process.env.CLAUDE_CONFIG_DIR ?? null }) + "\\n");
const rowFile = path.join(S, "row.json");
const v = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "--bg") {
  const sid = v("--session-id") ?? v("--resume"), id = sid.slice(0, 8), name = v("--name") ?? "woken";
  console.log("backgrounded · " + id + " · " + name);
  fs.writeFileSync(rowFile, JSON.stringify({ pid: Number(process.env.STUB_PID), id, cwd: process.cwd(),
    kind: "background", startedAt: Date.now(), sessionId: sid, name, status: "busy", state: "working" }));
} else if (a[0] === "agents") {
  console.log(JSON.stringify(fs.existsSync(rowFile) ? [JSON.parse(fs.readFileSync(rowFile, "utf8"))] : []));
}
`;
// Any open-session.sh call is recorded: none may come.
const OPEN_SH = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB_STATE/open.calls"
`;

let root, tool, project, worktree, state, env, sessions, base, resume, runMod, statePaths;
/** @type {import("node:child_process").ChildProcess[]} */
const sleepers = [];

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
const calls = () =>
  existsSync(join(state, "calls"))
    ? readFileSync(join(state, "calls"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
/** Runs F with ENV as the process's, in the project. */
const inProject = (f) => {
  const saved = { ...process.env };
  const cwd = process.cwd();
  for (const k of Object.keys(process.env)) delete process.env[k];
  Object.assign(process.env, env);
  try {
    process.chdir(project);
    return f();
  } finally {
    process.chdir(cwd);
    for (const k of Object.keys(process.env)) delete process.env[k];
    Object.assign(process.env, saved);
  }
};

beforeAll(async () => {
  root = realpathSync(tempDir("dispatch-helper-test-"));
  tool = join(root, "tool");
  project = join(root, "project");
  worktree = join(project, ".loops/plan-T");
  state = join(root, "state");
  const projects = join(root, "claude-projects");
  sessions = join(project, ".loops/.sessions");
  repo(tool, "tool");
  repo(project, "project");
  mkdirSync(join(tool, "loops"));
  copyLoops(tool, {
    roots: [
      "loops/dispatch/base.ts",
      "loops/dispatch/resume.ts",
      "loops/dispatch/run.ts",
      "loops/dispatch/state.ts",
      "loops/sessions/headless.ts",
      "loops/sessions/open-session.ts",
      "loops/shared/run-group.ts",
    ],
    extra: ["shared/lib.sh", "sessions/session.sh", "inbox-settings.json", "context-settings.json"],
  });
  cpSync(join(LOOPS, "prompts"), join(tool, "loops/prompts"), { recursive: true });
  mkdirSync(join(tool, "backlog"), { recursive: true });
  copyBacklog(tool, { cli: false });
  writeFileSync(join(tool, "loops/prompt.sh"), '#!/usr/bin/env bash\necho "resume prompt: $*"\n');
  chmodSync(join(tool, "loops/prompt.sh"), 0o755);
  writeFileSync(join(tool, "loops/sessions/open-session.sh"), OPEN_SH);
  chmodSync(join(tool, "loops/sessions/open-session.sh"), 0o755);
  writeFileSync(join(project, ".gitignore"), ".loops/\n");
  execFileSync("git", ["-C", project, "add", "."]);
  execFileSync("git", ["-C", project, "commit", "-q", "-m", "chore: init"]);
  execFileSync("git", ["-C", project, "worktree", "add", "-q", "-b", "plan/T", worktree, "dev"]);
  const stub = join(root, "claude-stub");
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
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
  env = {
    ...process.env,
    TRUNK: "dev",
    RISA_MACHINE_CONFIG: machine,
    RISA_CLAUDE_BIN: stub,
    RISA_CLAUDE_PROJECTS: projects,
    STUB_STATE: state,
    STUB_PID: String(sleeper()),
    RISA_HEADLESS_WAIT: "2",
  };
  for (const k of ["RISA_CONFIG", "RISA_CONFIG_FOUND", "RISA_MAIN", "RISA_SESSIONS_DIR", "CLAUDE_CONFIG_DIR"])
    delete env[k];
  base = await import(join(tool, "loops/dispatch/base.ts"));
  resume = await import(join(tool, "loops/dispatch/resume.ts"));
  runMod = await import(join(tool, "loops/dispatch/run.ts"));
  statePaths = await import(join(tool, "loops/dispatch/state.ts"));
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

describe("the dispatcher's background launches", () => {
  it("starts the push helper as a background session of the helper kind, on haiku, under the helper's account", () => {
    const r = inProject(() =>
      base.launchHelper({ main: project, sessions, line: "fictional push line", env, run: runMod.run }),
    );
    expect(r.err).toBe("");
    expect(r.ok).toBe(true);
    const bg = calls().filter((c) => c.args[0] === "--bg");
    expect(bg).toHaveLength(1);
    const [call] = bg;
    expect(call.configDir).toBe("/acct/project");
    const args = call.args;
    expect(args[args.indexOf("--name") + 1]).toBe(base.HELPER_SESSION);
    expect(args.slice(-5, -1)).toEqual(["--model", "haiku", "--remote-control", base.HELPER_SESSION]);
    expect(args.at(-1)).toContain("fictional push line");
    // Its settings carry the helper kind's env: its own session name.
    const settings = JSON.parse(readFileSync(args[args.indexOf("--settings") + 1], "utf8"));
    expect(settings.env.RISA_SESSION_NAME).toBe(base.HELPER_SESSION);
    expect(existsSync(join(state, "open.calls"))).toBe(false);
  });

  it("wakes a stopped headless planner after a usage limit with --bg --resume and the carry-on prompt", () => {
    writeRecord(sessions, "plan-T", {
      kind: "plan",
      topic: "T",
      headless: "true",
      // A pid that has exited: the session has stopped.
      pid: spawnSync("true").pid,
      started: new Date(Date.now() - 3_600_000).toISOString(),
      sessionId: SESSION_ID,
      bgId: "cefb5bdd",
      configDir: "/acct/project",
      settingsFile: "/fictional/plan-T.settings.json",
      dir: worktree,
      model: "opus",
      remote: "plan-T",
    });
    const r = inProject(() => resume.wake(statePaths.pathsOf(project, env), "plan-T", env));
    expect(r.err).toBe("");
    expect(r.ok).toBe(true);
    expect(calls().filter((c) => c.args[0] === "--bg")).toEqual([
      { args: ["--bg", "--resume", SESSION_ID, carryOnPrompt("plan", "T")], configDir: "/acct/project" },
    ]);
    const rec = JSON.parse(readFileSync(join(sessions, "plan-T.json"), "utf8"));
    expect(rec).toMatchObject({ headless: "true", pid: Number(env.STUB_PID), sessionId: SESSION_ID });
    expect(existsSync(join(state, "open.calls"))).toBe(false);
  });
});
