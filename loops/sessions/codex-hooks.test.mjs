// Risa's hooks on a Codex run (codex-hooks.ts, RISA-3750): the hooks file, the run's
// argv through the adapter, and Codex-shaped hook input through the guard and the
// heartbeat. No live Codex: a fake `codex` (and `claude`) first on PATH.
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runGroup, runShort, testTempDir } from "../test-support/test-temp.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { codexHooks, CODEX_HOOK_EVENTS, CONTEXT_LINK } from "./codex-hooks.ts";
import { DEFAULT_HOOK, oneShot } from "./agent-cli.ts";
import { runHook } from "./context.ts";

const SKEPTIC = fileURLToPath(new URL("../asks/skeptic.ts", import.meta.url));
const PID = 99_999_998;

/** Codex 0.177.4's tool-hook input (its pre-tool-use.command.input schema): Claude's fields and a few of its own. */
const codexInput = (event, command, extra = {}) => ({
  session_id: "01a277cc-0000-7000-8000-000000000001",
  turn_id: "01a277cc-0000-7000-8000-000000000002",
  transcript_path: null,
  cwd: "/fixture/work",
  hook_event_name: event,
  model: "gpt-test",
  permission_mode: "default",
  tool_name: "Bash",
  tool_input: { command },
  tool_use_id: "call_1",
  ...extra,
});

describe("codexHooks", () => {
  it("writes the five events, each running context-link.sh with the hook, Stop's commands after; its args carry the trust bypass", () => {
    const file = join(testTempDir("codex-hooks-"), "run.hooks.json");
    const { args } = codexHooks({ hook: "/r/loops/sessions/context.ts", stop: ["node /r/handoff.ts"], file });
    const { hooks } = JSON.parse(readFileSync(file, "utf8"));
    expect(Object.keys(hooks).sort()).toEqual([...CODEX_HOOK_EVENTS].sort());
    const link = `sh ${CONTEXT_LINK} /r/loops/sessions/context.ts hook`;
    for (const event of CODEX_HOOK_EVENTS)
      expect(hooks[event][0].hooks).toEqual([{ type: "command", command: link, timeout: 10 }]);
    expect(hooks.Stop.map((g) => g.hooks[0].command)).toEqual([link, "node /r/handoff.ts"]);
    expect(args).toContain("--dangerously-bypass-hook-trust");
    // The `-c` override carries the same table, each command in it.
    const table = args[args.indexOf("-c") + 1];
    expect(table.startsWith("hooks=")).toBe(true);
    for (const event of CODEX_HOOK_EVENTS) expect(table).toContain(`${event} = [`);
    expect(table).toContain(JSON.stringify(link));
  });
});

// A fake CLI: records its argv and whether the hooks file beside the last-message file was
// there while it ran, and answers to the last-message file (codex) or stdout (claude).
const FAKE = `#!${process.execPath}
const fs = require("node:fs");
const argv = process.argv.slice(2);
const at = argv.indexOf("--output-last-message");
const hooks = at < 0 ? null : argv[at + 1] + ".hooks.json";
fs.writeFileSync(process.env.FAKE_ARGV, JSON.stringify({ argv, hooks: hooks && fs.existsSync(hooks) }));
if (at < 0) process.stdout.write("decide: keep");
else fs.writeFileSync(argv[at + 1], "decide: keep");
`;

function skeptic(agents) {
  const dir = testTempDir("codex-hooks-run-");
  for (const name of ["codex", "claude"]) {
    writeFileSync(join(dir, name), FAKE);
    chmodSync(join(dir, name), 0o755);
  }
  const machine = join(dir, "machine.json");
  writeFileSync(
    machine,
    JSON.stringify({ repos: [], sessions: { permissionMode: "acceptEdits" }, ...(agents ? { agents } : {}) }),
  );
  const brief = join(dir, "brief.md");
  writeFileSync(brief, "Judge this question.\n");
  const seen = join(dir, "seen.json");
  const r = runShort(process.execPath, [SKEPTIC, "run", "--brief", brief], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${dir}${delimiter}${process.env.PATH}`,
      RISA_CLAUDE_BIN: "",
      RISA_MACHINE_CONFIG: machine,
      FAKE_ARGV: seen,
    },
  });
  expect(r.status, r.stderr).toBe(0);
  return JSON.parse(readFileSync(seen, "utf8"));
}

describe("a one-shot run's hooks", () => {
  it("a Codex skeptic run carries the hooks args, its hooks file beside the last message", () => {
    const { argv, hooks } = skeptic({ skeptic: { cli: "codex", model: "gpt-test" } });
    expect(argv[0]).toBe("exec");
    expect(argv).toContain("--dangerously-bypass-hook-trust");
    const table = argv[argv.indexOf("-c", argv.indexOf("--output-last-message")) + 1];
    expect(table).toContain(JSON.stringify(`sh ${CONTEXT_LINK} ${DEFAULT_HOOK} hook`));
    expect(hooks).toBe(true);
  });

  it("with no `agents` entry, a skeptic runs Claude's line as before: no hooks args, no hooks file", () => {
    const { argv } = skeptic(null);
    expect(argv.slice(0, -1)).toEqual(["-p", "--model", "opus", "--permission-mode", "acceptEdits"]);
    expect(argv.at(-1)).toContain("Judge this question.");
  });

  it("a Claude oneShot (a job's line) is today's, and writes no hooks file", () => {
    const dir = testTempDir("codex-hooks-claude-");
    const lastMessage = join(dir, "last");
    const argv = oneShot({
      cli: "claude",
      prompt: "Do it.",
      cwd: dir,
      sandbox: "workspace-write",
      lastMessage,
      env: { HOME: dir },
      machine: { repos: [], sessions: { permissionMode: "auto" } },
    });
    expect(argv).toEqual(["claude", "-p", "--permission-mode", "auto", "Do it."]);
    expect(existsSync(`${lastMessage}.hooks.json`)).toBe(false);
  });
});

describe("Codex hook input", () => {
  it("a PreToolUse `pkill -f risa` with no session env is denied", () => {
    const out = runHook(JSON.stringify(codexInput("PreToolUse", "pkill -f risa")), {});
    expect(JSON.parse(out).hookSpecificOutput).toMatchObject({
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
    });
    expect(runHook(JSON.stringify(codexInput("PreToolUse", "ls")), {})).toBe("");
  });

  it("a PostToolUse through the hooks file's command, with a job's session env, writes the job's heartbeat", () => {
    const root = realpathSync(testTempDir("codex-hooks-beat-"));
    const loops = join(root, "main", ".loops");
    const sessions = join(loops, ".sessions");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(
      join(sessions, "job-a1.json"),
      JSON.stringify({ pid: PID, started: new Date().toISOString() }),
    );
    const file = join(root, "last.hooks.json");
    codexHooks({ hook: DEFAULT_HOOK, file });
    const command = JSON.parse(readFileSync(file, "utf8")).hooks.PostToolUse[0].hooks[0].command;
    const input = codexInput("PostToolUse", "ls", { cwd: join(loops, "topic"), tool_response: "ok" });
    const r = runGroup("sh", ["-c", command], {
      input: JSON.stringify(input),
      encoding: "utf8",
      env: childEnv({
        PATH: process.env.PATH,
        RISA_SESSIONS_DIR: sessions,
        RISA_SESSION_NAME: "job-a1",
        RISA_SESSION_PID: String(PID),
      }),
    });
    expect(r.status, r.stderr).toBe(0);
    const beat = JSON.parse(readFileSync(join(loops, ".heartbeat", "job-a1", "session.json"), "utf8"));
    expect(beat).toMatchObject({ session: "job-a1", pid: PID, agent: null, worktree: "topic" });
    expect(beat.lastEnd).toBeTruthy();
  });
});
