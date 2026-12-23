// wait-words.ts: which wait a command's output names. A session that keeps the one wait
// (wait-any.ts) is told that one; a slice, a task, a session of another kind and a shell of none
// keep the wait on the one thing.
import { basename, dirname } from "node:path";
import { checkoutRoot, toolCmd } from "../config/config.ts";
import { gitCommonDir } from "../shared/checkout.ts";
import { callerSession } from "./caller-session.ts";
import { readRecord, sessionsDirOf } from "./sessions.ts";
import { isSessionName } from "../shared/session-name.ts";
import { kindOfName, topicOfName } from "../roles/door.ts";

/** The sessions whose prompts have them keep the one wait; a task's record tells it from a backlog session. */
const KEEPS_ONE = ["coordinator", "backlog", "hotfix", "plan", "prd"];

/** The caller's session name when it keeps the one wait, else null. */
export function oneWaiter(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): string | null {
  const common = gitCommonDir(cwd);
  if (!common) return null;
  const main = dirname(common);
  const session = callerSession(main, env, cwd);
  if (!isSessionName(session) || !KEEPS_ONE.includes(kindOfName(session) ?? "")) return null;
  // A slice's agent runs in its own worktree, under its orchestrator's session name.
  const top = checkoutRoot(cwd);
  const topic = topicOfName(session, "prd");
  if (topic && top && basename(top).startsWith(`${topic}-`)) return null;
  const task = readRecord(env.RISA_SESSIONS_DIR || sessionsDirOf(main), session)?.role === "task";
  return task ? null : session;
}

/** Whether the caller is a session that keeps the one wait. */
export const keepsOneWait = (env?: NodeJS.ProcessEnv, cwd?: string): boolean => oneWaiter(env, cwd) !== null;

/** The wait to name to the caller: the one wait, else SINGLE, the words of the wait on one thing (`ask --wait a1`). */
export const waitCommand = (single: string, env?: NodeJS.ProcessEnv, cwd?: string): string =>
  `${toolCmd.prd} ${keepsOneWait(env, cwd) ? "wait any" : single}`;
