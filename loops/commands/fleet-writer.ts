// The one-shot writer of the fleet brief (RISA-794) and of a ship's changelog draft (RISA-1800). A module
// of its own, so a ship loads no brief.
//
// runClaude: one print run of the Claude CLI (claudeBin, so RISA_CLAUDE_BIN), on
// the account a new backlog session here would open on (accountChoice), with
// the prompt on stdin and a 5-minute timeout. Its flags, as the installed CLI's --help
// names them: `-p` (--print: print the reply and exit), `--model sonnet` (its `model`
// option, sonnet by default), `--tools ""` (no
// built-in tools), `--strict-mcp-config` (no MCP servers: none are given) and
// `--no-session-persistence` (no session saved to disk), then `--settings` with what the
// tender drops (roles/table.ts: claude.ai connectors, plugins, skills). It runs in the temp folder, so no
// project's CLAUDE.md is read.
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { accountChoice, accountEnv, accountsProgram } from "../providers/door.ts";
import { describe } from "../roles/door.ts";
import { drainDecision, drainSettings, planOf } from "../scheduling/door.ts";
import { CONTEXT_LINK, DEFAULT_HOOK, ONE_SHOT_TURN_LINE, projectRoles } from "../sessions/door.ts";
import { span } from "../shared/span.ts";
import { envAccount, readUsage, staleMsOf, usageFolderFor } from "../usage/door.ts";

const GETS = describe("fleet-brief", { when: "job" });

/** The writer's model (a print run's default). */
export const MODEL = GETS.model.claude ?? "";

/**
 * The writer's command line on MODEL ("": the account's own default), under its ENV: one run that reads
 * the prompt on its stdin, has the tools its role names and no server, leaves no conversation behind, and
 * drops what its role does.
 */
export const writerLine = (env: Record<string, string | undefined>, model = MODEL) =>
  accountsProgram().oneShot({
    prompt: null,
    cwd: tmpdir(),
    model,
    turnLine: ONE_SHOT_TURN_LINE,
    sandbox: "read-only",
    only: GETS.tools.claude?.only ?? undefined,
    drops: describe("fleet-brief", { when: "job", roles: projectRoles(env) }).drops,
    alone: true,
    hook: DEFAULT_HOOK,
    hookLink: CONTEXT_LINK,
    env: env as NodeJS.ProcessEnv,
  });

/** The print run's timeout. */
export const RUN_TIMEOUT_MS = 5 * 60_000;

/** The env a claude started for a new backlog session in MAIN gets. */
const writerEnv = (main: string, env: Record<string, string | undefined>) =>
  accountEnv(env, accountChoice({ main, pin: GETS.as.login, env })?.dir);

/** The drain state of the account a new backlog session in MAIN opens on, as the tick reads it. */
export function writerDrain(main: string, env: Record<string, string | undefined>, now: number) {
  const account = envAccount(writerEnv(main, env));
  return drainDecision(readUsage(usageFolderFor(main, env), { now, env, account }), {
    ...drainSettings(env, planOf(account, env)),
    now,
    staleMs: staleMsOf(env),
  });
}

/**
 * One print run of the Claude CLI on PROMPT, on MODEL (the brief's by default); its reply.
 * Throws an Error naming the failure.
 */
export function runClaude(
  prompt: string,
  {
    env = process.env,
    main,
    model = MODEL,
  }: { env?: Record<string, string | undefined>; main: string; model?: string },
) {
  const run = writerEnv(main, env);
  const [bin = "", ...args] = writerLine(run, model);
  const r = spawnSync(bin, args, {
    input: prompt,
    encoding: "utf8",
    env: run,
    cwd: tmpdir(),
    timeout: RUN_TIMEOUT_MS,
    killSignal: "SIGKILL",
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
  if (r.error) {
    const code = (r.error as NodeJS.ErrnoException).code;
    throw new Error(code === "ETIMEDOUT" ? `timed out after ${span(RUN_TIMEOUT_MS)}` : r.error.message);
  }
  if (r.signal) throw new Error(`${bin} was killed (${r.signal})`);
  if (r.status !== 0) {
    const why = (r.stderr || r.stdout || "").trim().split("\n")[0];
    throw new Error(`${bin} exited ${r.status}${why ? `: ${why}` : ""}`);
  }
  return r.stdout;
}
