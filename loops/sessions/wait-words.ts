// wait-words.ts: which wait a command's output names. A session that keeps the one wait
// (wait-any.ts) is told that one; a slice, a task, a session of another kind and a shell of none
// keep the wait on the one thing.
import { basename, dirname } from "node:path";
import { checkoutRoot, toolCmd } from "../config/config.ts";
import { gitCommonDir } from "../dispatch/tick-reads.ts";
import { callerSession } from "./caller-session.ts";
import { isSessionName, readRecord, sessionsDirOf } from "./sessions.ts";

/** The sessions whose prompts have them keep the one wait; a task's record tells it from a backlog session. */
const KEEPS_ONE = /^(?:coordinator|backlog(?:-.+)?|(?:hotfix|plan|prd)-.+)$/;

/** Whether the caller is a session that keeps the one wait. */
export function keepsOneWait(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): boolean {
  const common = gitCommonDir(cwd);
  if (!common) return false;
  const main = dirname(common);
  const session = callerSession(main, env, cwd);
  if (!isSessionName(session) || !KEEPS_ONE.test(session)) return false;
  // A slice's agent runs in its own worktree, under its orchestrator's session name.
  const top = checkoutRoot(cwd);
  if (session.startsWith("prd-") && top && basename(top).startsWith(`${session.slice(4)}-`)) return false;
  return readRecord(env.RISA_SESSIONS_DIR || sessionsDirOf(main), session)?.role !== "task";
}

/**
 * The wait to name for ASK's answer: the one wait only for the caller's own question, which is
 * all it waits on; another session's takes `ask --wait`.
 */
export function askWaitCommand(
  ask: { id: string; asker?: string | null; session?: string | null },
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): string {
  const common = gitCommonDir(cwd);
  const caller = common && callerSession(dirname(common), env, cwd);
  const single = `ask --wait ${ask.id}`;
  return caller && (ask.asker ?? ask.session) === caller
    ? waitCommand(single, env, cwd)
    : `${toolCmd.prd} ${single}`;
}

/** The wait to name to the caller: the one wait, else SINGLE, the words of the wait on one thing (`ask --wait a1`). */
export const waitCommand = (single: string, env?: NodeJS.ProcessEnv, cwd?: string): string =>
  `${toolCmd.prd} ${keepsOneWait(env, cwd) ? "wait any" : single}`;
