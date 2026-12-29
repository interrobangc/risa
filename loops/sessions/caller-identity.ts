// caller-identity.ts: which session a command surely runs in, for what only some sessions may do (hand-over.ts,
// `session open`): by the name or pid it was started with, else by the program above it. Never by its checkout, as
// caller-session.ts's last step does: the user's own terminal in the main checkout is no session, whatever
// session is live there.
import { oursAbove } from "../providers/door.ts";
import { processTable } from "../shared/processes.ts";
import { callerSession } from "./caller-session.ts";
import { recordOfClaude } from "./record-target.ts";
import { readRecords, sessionsDirOf } from "./record.ts";

type Env = Record<string, string | undefined>;

/** The live session record, in SESSIONSDIR, of the program the calling shell runs under, by name, or null. */
export function sessionAbove(sessionsDir: string | undefined): string | null {
  if (!sessionsDir) return null;
  try {
    const table = processTable();
    const pid = oursAbove(process.pid, table, { background: true });
    if (!pid) return null;
    return recordOfClaude(pid, readRecords(sessionsDir), { args: table.get(pid)?.args ?? "" })?.name ?? null;
  } catch {
    // fallback: no live holder found (no Claude ancestor, no records) is the usual answer
    return null;
  }
}

/** The session the caller is, by its own identity, in MAIN with ENV; null: none, as the user's own terminal. */
export const callerIdentity = (main: string, env: Env): string | null =>
  callerSession(main, { ...env, RISA_NO_SESSION: "1" }) ??
  sessionAbove(env.RISA_SESSIONS_DIR || sessionsDirOf(main));
