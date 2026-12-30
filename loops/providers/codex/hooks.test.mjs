// Risa's hooks on a Codex run (hooks.ts, RISA-3750): the `-c hooks=` table, the run's
// argv through the adapter, and Codex-shaped hook input through the guard and the
// heartbeat. No live Codex: a fake `codex` (and `claude`) first on PATH.
import { chmodSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runGroup, runShort, testTempDir } from "../../test-support/test-temp.mjs";
import { childEnv } from "../../test-support/test-env.mjs";
import { codexHooks, CODEX_HOOK_EVENTS } from "./hooks.ts";
import { adapterFor } from "../door.ts";
import { CONTEXT_LINK, DEFAULT_HOOK, homeFolders } from "../../sessions/agent-cli.ts";
import { runHook } from "../../sessions/context.ts";

const SKEPTIC = fileURLToPath(new URL("../../commands/skeptic-front.ts", import.meta.url));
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

/** The commands the `-c hooks=` table in ARGS gives EVENT, in order: what Codex loads. */
function commandsOf(args, event) {
  const table = args[args.indexOf("-c", args.indexOf("--dangerously-bypass-hook-trust") - 2) + 1];
  expect(table.startsWith("hooks=")).toBe(true);
  const at = (e) => table.indexOf(`${e} = [`);
  const next = CODEX_HOOK_EVENTS.map(at).filter((i) => i > at(event));
  if (at(event) < 0) return [];
  const part = table.slice(at(event), next.length ? Math.min(...next) : undefined);
  return [...part.matchAll(/command = ("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]));
}

describe("codexHooks", () => {
  it("gives the five events, each running context-link.sh with the hook, Stop's commands after, with the trust bypass", () => {
    const { args } = codexHooks({
      hook: "/r/loops/sessions/context.ts",
      link: CONTEXT_LINK,
      stop: ["node /r/handoff.ts"],
    });
    expect(args).toContain("--dangerously-bypass-hook-trust");
    const link = `sh ${CONTEXT_LINK} /r/loops/sessions/context.ts hook`;
    for (const event of ["PreToolUse", "PostToolUse", "SubagentStop", "UserPromptSubmit"])
      expect(commandsOf(args, event)).toEqual([link]);
    expect(commandsOf(args, "Stop")).toEqual([link, "node /r/handoff.ts"]);
  });
});

// A fake CLI: records its argv and answers to the last-message file (codex) or stdout (claude).
const FAKE = `#!${process.execPath}
const fs = require("node:fs");
const argv = process.argv.slice(2);
const at = argv.indexOf("--output-last-message");
fs.writeFileSync(process.env.FAKE_ARGV, JSON.stringify({ argv }));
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
  const r = runShort(process.execPath, [SKEPTIC, "run", "--kind", "ask", "--brief", brief], {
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
  it("a Codex skeptic run carries the hooks args", () => {
    const { argv } = skeptic({ skeptic: { cli: "codex", model: "gpt-test" } });
    expect(argv[0]).toBe("exec");
    expect(commandsOf(argv, "PreToolUse")).toEqual([`sh ${CONTEXT_LINK} ${DEFAULT_HOOK} hook`]);
  });

  it("a Codex oneShot (a job's) writes nothing beside its last message: no file the job list would read", () => {
    const jobs = testTempDir("codex-hooks-jobs-");
    adapterFor("codex").oneShot({
      model: "gpt-test",
      prompt: "Do it.",
      cwd: jobs,
      sandbox: "workspace-write",
      lastMessage: join(jobs, "a1.last.md"),
      homeFolders: homeFolders({ HOME: jobs }),
      turnLine: "",
      permissionMode: "auto",
      hook: DEFAULT_HOOK,
      hookLink: CONTEXT_LINK,
    });
    expect(readdirSync(jobs)).toEqual([]);
  });

  it("a skeptic the machine puts on Claude runs Claude's line as before: no hooks args", () => {
    const { argv } = skeptic({ skeptic: { cli: "claude" } });
    expect(argv.slice(0, 3)).toEqual(["-p", "--model", "opus"]);
    expect(argv[argv.indexOf("--permission-mode") + 1]).toBe("acceptEdits");
    expect(argv).not.toContain("--settings");
    expect(argv.at(-1)).toContain("Judge this question.");
  });

  it("a Claude oneShot (a job's line) is today's", () => {
    const dir = testTempDir("codex-hooks-claude-");
    const lastMessage = join(dir, "last");
    const argv = adapterFor("claude").oneShot({
      prompt: "Do it.",
      cwd: dir,
      sandbox: "workspace-write",
      lastMessage,
      env: { HOME: dir },
      turnLine: "",
      permissionMode: "auto",
      hook: DEFAULT_HOOK,
      hookLink: CONTEXT_LINK,
    });
    expect(argv).toEqual(["claude", "-p", "--permission-mode", "auto", "Do it."]);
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

  // RISA-6020: a heavy check waits in the check queue, whatever program types it.
  it("a PreToolUse heavy check is denied, in the folder it is typed in, and runs with leases off", () => {
    const root = realpathSync(testTempDir("codex-hooks-heavy-"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { types: "tsc --noEmit" } }));
    const typed = (/** @type {string} */ command, env = {}) =>
      runHook(JSON.stringify(codexInput("PreToolUse", command, { cwd: root })), {
        RISA_CONFIG: join(root, "none.json"),
        ...env,
      });
    expect(JSON.parse(typed("pnpm types")).hookSpecificOutput).toMatchObject({
      permissionDecision: "deny",
      permissionDecisionReason: expect.stringContaining("job start -- pnpm types\n"),
    });
    expect(typed("pnpm other")).toBe("");
    expect(typed("pnpm types", { RISA_LEASES: "off" })).toBe("");
  });

  it("a PostToolUse through the `-c` table's command, with a job's session env, writes the job's heartbeat", () => {
    const root = realpathSync(testTempDir("codex-hooks-beat-"));
    const loops = join(root, "main", ".loops");
    const sessions = join(loops, ".sessions");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(
      join(sessions, "job-a1.json"),
      JSON.stringify({ pid: PID, started: new Date().toISOString() }),
    );
    const [command] = commandsOf(codexHooks({ hook: DEFAULT_HOOK, link: CONTEXT_LINK }).args, "PostToolUse");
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
