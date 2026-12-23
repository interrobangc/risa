// caller-session.ts: the name of the session a command runs in, the one rule for the mail
// (commands/message-facts.ts), a question's asker (commands/ask-filing.ts), the one wait (wait-any.ts) and the
// hand-over to the coordinator (hand-over.ts).
import { realpathSync } from "node:fs";
import { checkoutRoot } from "../config/config.ts";
import { readRecords, sessionsDirOf } from "./record.ts";
import { recordLive } from "./liveness.ts";

type Env = Record<string, string | undefined>;

/** The sessions a checkout's records never stand for by their `dir` alone: the main checkout's own. */
const MAIN_SESSIONS = new Set(["backlog", "coordinator", "tender"]);

/** PATH resolved through links, or null when it doesn't exist. */
function real(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    // fallback: a record's folder may be gone (its worktree removed), and then it matches nothing
    return null;
  }
}

/**
 * The caller's session (RISA-2624): RISA_SESSION_NAME, else RISA_SESSION, else the one record
 * (the records folder: RISA_SESSIONS_DIR, else MAIN's) whose pid is RISA_SESSION_PID, else the one live
 * record whose `dir` is CWD's checkout top, when
 * exactly one is and it isn't `backlog`, `coordinator` or `tender`; else null. A hotfix
 * session runs without RISA_SESSION_NAME (session.sh sets it only for kinds with hooks), so
 * its sends name it and its reads take its own folder by its worktree. RISA_NO_SESSION set
 * skips the checkout step alone: a process that is no session, e.g. a skeptic run's child,
 * never takes its checkout's session (RISA-3760).
 */
export function callerSession(main: string, env: Env, cwd: string = process.cwd()): string | null {
  const named = env.RISA_SESSION_NAME || env.RISA_SESSION || "";
  if (named) return named;
  const records = readRecords(env.RISA_SESSIONS_DIR || sessionsDirOf(main));
  // A tab session's own pid (session.sh's RISA_SESSION_PID) names its record exactly, even
  // once its worktree is gone: a hotfix messages its landing after removing it (RISA-2624).
  const pid = Number(env.RISA_SESSION_PID);
  if (env.RISA_SESSION_PID && Number.isInteger(pid) && pid > 0) {
    const mine = records.filter(
      ({ name, record }) => Number(record?.pid) === pid && !MAIN_SESSIONS.has(name),
    );
    if (mine.length === 1) return mine[0].name;
  }
  if (env.RISA_NO_SESSION) return null;
  const withDir = records.filter((r) => typeof r.record?.dir === "string" && r.record.dir);
  if (!withDir.length) return null;
  // The folder walk, never a git child: a reply reads its session three times (RISA-4482).
  const top = checkoutRoot(cwd);
  const here = top && real(top);
  if (!here) return null;
  const now = Date.now();
  const matches = withDir.filter(({ record }) => {
    if (real(record!.dir as string) !== here) return false;
    return recordLive(record, { now });
  });
  if (matches.length !== 1 || MAIN_SESSIONS.has(matches[0].name)) return null;
  return matches[0].name;
}
