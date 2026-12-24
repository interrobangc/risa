// The dispatcher's background launches (offload-runner-0): session-line.ts's launchHelper starts the push
// helper as a Claude Code background session of its own kind, and wake.ts's wake brings a
// stopped headless session back after a usage limit with `--bg --resume`, neither through
// open-session.sh. Against the shared stub claude (bg-claude-stub.ts) and a stub prompt.sh; the
// row's pid is a real sleeping process of the test's.
// All projects, accounts and sessions are fictional.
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
import { carryOnPrompt } from "../sessions/open-choice.ts";
import { projectFolder } from "../test-support/transcripts.ts";
import { writeRecord } from "../sessions/record.ts";
import { bgCalls, bgClaudeStub } from "../test-support/bg-claude-stub.ts";
import { standIn } from "../test-support/stand-in.ts";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { copyBacklog } from "../test-support/test-backlog-files.mjs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { removeTemp, runShort, tempDir } from "../test-support/test-temp.mjs";
import { HELPER_SESSION } from "./names.ts";

vi.setConfig({ hookTimeout: scaledWait(BASE.hookTimeout) });

const SESSION_ID = "cefb5bdd-937a-4c2e-9b1d-5f0a7e3c2d18";

// Any open-session.sh call is recorded: none may come.
const OPEN_SH = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB_STATE/open.calls"
`;

let root, tool, project, worktree, state, env, sessions, base, helpers, resume, runMod, statePaths;

/** git ARGS, failing loudly. */
const git = (/** @type {string[]} */ args) => {
  const r = runShort("git", args);
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
};

/** A throwaway repo at DIR with the fixture project's config, named NAME. */
function repo(dir, name) {
  mkdirSync(dir, { recursive: true });
  git(["init", "-q", "-b", "dev", dir]);
  for (const [k, v] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test"],
    ["commit.gpgsign", "false"],
  ])
    git(["-C", dir, "config", k, v]);
  const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
  writeFileSync(join(dir, "risa.json"), JSON.stringify({ ...config, name }, null, 2));
  for (const f of ["tiers.json", "check-plan-rules.json", "brake-list.txt", "quarantine.txt"])
    if (existsSync(join(FIXTURE_CONFIG, "..", f))) copyFileSync(join(FIXTURE_CONFIG, "..", f), join(dir, f));
}

const sleeper = () => standIn().pid;
const calls = () => bgCalls(state);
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
      "loops/dispatch/session-line.ts",
      "loops/dispatch/wake.ts",
      "loops/dispatch/run.ts",
      "loops/dispatch/state.ts",
      "loops/sessions/headless.ts",
      "loops/sessions/open-session.ts",
      "loops/shared/run-group.ts",
    ],
    extra: ["shared/lib.sh", "sessions/session.sh", "inbox-settings.json", "context-settings.json"],
  });
  mkdirSync(join(tool, "backlog"), { recursive: true });
  copyBacklog(tool, { cli: false });
  writeFileSync(join(tool, "loops/prompt.sh"), '#!/usr/bin/env bash\necho "resume prompt: $*"\n');
  chmodSync(join(tool, "loops/prompt.sh"), 0o755);
  writeFileSync(join(tool, "loops/sessions/open-session.sh"), OPEN_SH);
  chmodSync(join(tool, "loops/sessions/open-session.sh"), 0o755);
  writeFileSync(join(project, ".gitignore"), ".loops/\n");
  git(["-C", project, "add", "."]);
  git(["-C", project, "commit", "-q", "-m", "chore: init"]);
  git(["-C", project, "worktree", "add", "-q", "-b", "plan/T", worktree, "dev"]);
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
    // The stub is written afresh into STATE before each test (beforeEach); its path stays the same.
    RISA_CLAUDE_BIN: join(state, "claude-bg-stub"),
    RISA_CLAUDE_PROJECTS: projects,
    STUB_STATE: state,
    STUB_PID: String(sleeper()),
    RISA_HEADLESS_WAIT: "2",
  };
  for (const k of ["RISA_CONFIG", "RISA_CONFIG_FOUND", "RISA_MAIN", "RISA_SESSIONS_DIR", "CLAUDE_CONFIG_DIR"])
    delete env[k];
  base = await import(join(tool, "loops/dispatch/session-line.ts"));
  helpers = await import(join(tool, "loops/dispatch/push-helpers.ts"));
  resume = await import(join(tool, "loops/dispatch/wake.ts"));
  runMod = await import(join(tool, "loops/dispatch/run.ts"));
  statePaths = await import(join(tool, "loops/dispatch/state.ts"));
}, scaledWait(60_000));
afterAll(() => {
  removeTemp(root);
});
beforeEach(() => {
  rmSync(state, { recursive: true, force: true });
  mkdirSync(state);
  bgClaudeStub(state);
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
    expect(args[args.indexOf("--name") + 1]).toBe(HELPER_SESSION);
    expect(args[args.indexOf("--model") + 1]).toBe("haiku");
    expect(args[args.indexOf("--remote-control") + 1]).toBe(HELPER_SESSION);
    expect(args.at(-1)).toContain("fictional push line");
    // Its settings carry the helper kind's env: its own session name.
    const settings = JSON.parse(readFileSync(args[args.indexOf("--settings") + 1], "utf8"));
    expect(settings.env.RISA_SESSION_NAME).toBe(HELPER_SESSION);
    expect(existsSync(join(state, "open.calls"))).toBe(false);
  });

  it("starts the push helper from a pinned older release, with no option that one refuses", () => {
    // What v0.34.0's headless.ts takes for a fresh launch: the kind, --display and its name, then the words.
    const bin = join(root, "older/loops");
    mkdirSync(join(bin, "sessions"), { recursive: true });
    writeFileSync(
      join(bin, "sessions/headless.ts"),
      `const [cmd, name, ...rest] = process.argv.slice(2);
const opts = rest.slice(0, rest.indexOf("--"));
if (cmd !== "launch" || opts.length !== 3 || opts[1] !== "--display") {
  console.error("usage");
  process.exit(1);
}
console.log("pid=1");
`,
    );
    const r = inProject(() =>
      base.launchHelper({ main: project, sessions, line: "fictional push line", env, run: runMod.run, bin }),
    );
    expect(r.err).toBe("");
    expect(r.ok).toBe(true);
  });

  it("removes an ended push helper under the account it was launched under", () => {
    inProject(() => {
      base.launchHelper({ main: project, sessions, line: "fictional push line", env, run: runMod.run });
      const { id } = JSON.parse(readFileSync(join(state, "claude-bg.row.json"), "utf8"));
      rmSync(join(state, "claude-bg.row.json"));
      helpers.removeEndedHelpers(sessions, () => {});
      expect(calls().filter((c) => c.args[0] === "rm")).toEqual([
        { args: ["rm", id], configDir: "/acct/project" },
      ]);
    });
  });

  it("wakes a stopped headless planner after a usage limit with --bg --resume and the carry-on prompt", () => {
    // Already marked to take posts (offload-last-hop-4): the reopen leaves it as it is.
    const settingsFile = join(root, "plan-T.settings.json");
    writeFileSync(settingsFile, JSON.stringify({ env: { RISA_INBOX_ACCEPT: "1" } }));
    writeRecord(sessions, "plan-T", {
      kind: "plan",
      topic: "T",
      headless: "true",
      // A pid that has exited: the session has stopped.
      pid: runShort("true").pid,
      started: new Date(Date.now() - 3_600_000).toISOString(),
      sessionId: SESSION_ID,
      bgId: "cefb5bdd",
      configDir: "/acct/project",
      settingsFile,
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
