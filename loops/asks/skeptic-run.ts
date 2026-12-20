// `risa skeptic run`: one skeptic as its own process, on the CLI and model the machine
// config gives the `skeptic` role (sessions/agent-cli.ts), read-only and one-shot.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLAUDE } from "../config/host.ts";
import { MachineConfigError, loadMachineConfig, type Machine } from "../config/machine.ts";
import { agentFor, oneShot } from "../sessions/agent-cli.ts";
import { SkepticError } from "./skeptics.ts";

/** The brief's closing line: a read-only run can't reach the hub. */
const NO_HUB =
  "`risa` reads of the hub aren't available in this run: the evidence holds what they would give.";

/** What makes a hook or a `risa` command act as the session, or the job, it runs in. */
const PARENT_SESSION = [
  "RISA_SESSION",
  "RISA_SESSION_NAME",
  "RISA_SESSION_PID",
  "RISA_SESSION_ID",
  "RISA_JOB_ID",
  "RISA_CONTEXT_HOOK",
];
// The child also gets RISA_NO_SESSION=1: it runs in the parent's checkout, and without the
// marker message.ts callerSession would take it for the session whose record names that dir.

/**
 * The Claude Code session the parent runs in: a claude started with these takes itself for
 * that session's subprocess, and its messaging socket and token are the parent's. The list
 * is session.sh's `unset` before it starts a claude (RISA-1187); CLAUDE_CONFIG_DIR and
 * Claude Code's settings variables stay.
 */
const PARENT_CLAUDE = [
  "CLAUDECODE",
  "CLAUDE_PID",
  "CLAUDE_EFFORT",
  "AI_AGENT",
  "TRACEPARENT",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_CHILD_NOTES_DIR",
  "CLAUDE_CODE_LAUNCHED_BY_SESSION_IDS",
  "CLAUDE_CODE_BRIDGE_SESSION_ID",
  "CLAUDE_CODE_BRIDGE_CHILD_HELD_TO_AUTO",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_STARTER_MAY_HOLD_CONNECTOR_FILE",
  "CLAUDE_CODE_CHROME_MCP_ORG_DENIED",
  "CLAUDE_CODE_EVAL_INTERVIEW_SESSION",
  "CLAUDE_CODE_HOST_WORKTREE",
  "CLAUDE_CODE_HOST_WORKTREE_FENCE",
];

const machineHere = () => {
  try {
    return loadMachineConfig();
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    throw new SkepticError(`machine config: ${e.problems.join("; ")}`);
  }
};

/**
 * Run the BRIEF file's text as the skeptic in CWD and return its answer, writing it to OUT
 * when given. A failed run or an empty answer is a SkepticError.
 * AGENT: the skeptic agent a Claude run is (skeptic-agents.ts: its tools edit nothing).
 * MODEL: a Claude run's, where the machine config names none (default opus).
 * TIMELIMIT: milliseconds, past which the run is killed and is a SkepticError "time-limit"
 * (default none).
 */
export function runSkeptic({
  brief,
  out,
  cwd,
  agent,
  model: given = "opus",
  timeLimit,
  machine = machineHere(),
}: {
  brief: string;
  out?: string;
  cwd: string;
  agent?: string;
  model?: string;
  timeLimit?: number;
  machine?: Machine | null;
}): string {
  let text;
  try {
    text = readFileSync(brief, "utf8");
  } catch {
    throw new SkepticError(`can't read the brief file ${brief}`);
  }
  const { cli, model = cli === CLAUDE ? given : undefined, effort } = agentFor("skeptic", machine);
  const dir = mkdtempSync(join(tmpdir(), "risa-skeptic-"));
  try {
    const lastMessage = join(dir, "last-message");
    const [bin, ...args] = oneShot({
      cli,
      model,
      effort,
      agent,
      prompt: `${text.trimEnd()}\n\n${NO_HUB}\n`,
      cwd,
      sandbox: "read-only",
      lastMessage,
      machine,
    });
    // The child is no Risa session: its hooks and `risa` calls must not act as the one that runs it.
    const env: NodeJS.ProcessEnv = { ...process.env, RISA_NO_SESSION: "1" };
    for (const name of [...PARENT_SESSION, ...PARENT_CLAUDE]) delete env[name];
    const r = spawnSync(bin!, args, {
      cwd,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
      // SIGKILL: spawnSync waits for ever on a child that ignores a gentler signal.
      ...(timeLimit ? { timeout: timeLimit, killSignal: "SIGKILL" as const } : {}),
    });
    if ((r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT")
      throw new SkepticError(
        `the ${cli} skeptic run was ended at its time limit, ${Math.round(timeLimit! / 1000)} s`,
        "time-limit",
      );
    if (r.error || r.status !== 0) {
      const how = r.error?.message ?? (r.signal ? `killed (${r.signal})` : `exit ${r.status}`);
      const said = (r.stderr || r.stdout || "").trim().split("\n").slice(-5).join("\n");
      throw new SkepticError(`the ${cli} skeptic run failed: ${how}${said ? `\n${said}` : ""}`);
    }
    // Codex writes its last message to the file; Claude's is its stdout.
    let answer = cli === CLAUDE ? r.stdout : "";
    if (cli !== CLAUDE) {
      try {
        answer = readFileSync(lastMessage, "utf8");
      } catch {
        throw new SkepticError(`the ${cli} skeptic run left no last message: no answer`);
      }
    }
    if (!answer.trim()) throw new SkepticError(`the ${cli} skeptic run gave an empty answer`);
    if (out) writeFileSync(out, answer);
    return answer;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
