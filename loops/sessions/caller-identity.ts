// caller-identity.ts: which session a command surely runs in, for what only some sessions may do (hand-over.ts,
// `session open`): by the name or pid it was started with, else by the program above it. Never by its checkout, as
// caller-session.ts's last step does: the user's own terminal in the main checkout is no session, whatever
// session is live there.
import { oursAbove } from "../providers/door.ts";
import { processTable } from "../shared/processes.ts";
import { callerSession } from "./caller-session.ts";
import type { Talker } from "./captain.ts";
import { recordOfClaude } from "./record-target.ts";
import { readRecord, readRecords, sessionsDirOf } from "./record.ts";
import { isSessionName } from "../shared/session-name.ts";

type Env = Record<string, string | undefined>;

/**
 * The live session record, in SESSIONSDIR, of the program the calling shell runs under, by name; null: none
 * above it. Throws when the process table can't be read: that is no answer, never "no session".
 */
export function sessionAbove(sessionsDir: string | undefined): string | null {
  if (!sessionsDir) return null;
  let table: ReturnType<typeof processTable>;
  try {
    table = processTable();
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    throw new Error(`can't tell which session asks: the process table can't be read (${why})`, { cause: e });
  }
  const pid = oursAbove(process.pid, table, { background: true });
  if (!pid) return null;
  return recordOfClaude(pid, readRecords(sessionsDir), { args: table.get(pid)?.args ?? "" })?.name ?? null;
}

/** The session the caller is, by its own identity, in MAIN with ENV; null: none, as the user's own terminal. Throws as sessionAbove does. */
export const callerIdentity = (main: string, env: Env): string | null =>
  callerSession(main, { ...env, RISA_NO_SESSION: "1" }) ??
  sessionAbove(env.RISA_SESSIONS_DIR || sessionsDirOf(main));

/** callerIdentity's session with what its record says of it; one with no record has its name alone. */
export function callingSession(main: string, env: Env): Talker | null {
  const name = callerIdentity(main, env);
  if (name === null) return null;
  const record = isSessionName(name) ? readRecord(env.RISA_SESSIONS_DIR || sessionsDirOf(main), name) : null;
  return { ...record, name };
}
