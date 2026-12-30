// caller-identity.ts: which session a command surely runs in, for what only some sessions may do (hand-over.ts,
// `session open`): by the name or pid it was started with, else by the program above it. Never by its checkout, as
// caller-session.ts's last step does: the user's own terminal in the main checkout is no session, whatever
// session is live there.
import { basename, dirname } from "node:path";
import { loadMachineConfig } from "../config/machine.ts";
import { oursAbove } from "../providers/door.ts";
import { processTable } from "../shared/processes.ts";
import { callerSession } from "./caller-session.ts";
import type { Talker } from "./captain.ts";
import { sessionPidFor } from "./heartbeat.ts";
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

/** A calling session: what its record says, and its own project's main checkout; null: none that can be found. */
export type Calling = Talker & { main: string | null; leadRequest?: string };

/** The main checkout whose records are in DIR, else MAIN. */
const mainOf = (dir: string, main: string) =>
  basename(dirname(dir)) === ".loops" ? dirname(dirname(dir)) : main;

/** The records folders of this machine's projects. */
const otherFolders = (env: Env) =>
  (loadMachineConfig({ env })?.repos ?? []).map((r) => sessionsDirOf(r.path));

/**
 * The session the caller is, in its own project, whichever project's checkout MAIN is: a command run in another's has
 * that one's folders and still its own session's name (commands/here.ts), so the name alone would take that project's
 * session of the same name for it. Known by its launch; null: no session, as the user's own terminal. Throws as
 * sessionAbove does.
 */
export function callingSession(main: string, env: Env): Calling | null {
  const here = env.RISA_SESSIONS_DIR || sessionsDirOf(main);
  const { RISA_SESSION_NAME: named, RISA_SESSION_ID: id } = env;
  if (env.RISA_SESSION_PID || id) {
    for (const dir of new Set([here, ...otherFolders(env)])) {
      const own = readRecords(dir).find(
        ({ name, record }) =>
          (!named || name === named) &&
          sessionPidFor(env as NodeJS.ProcessEnv, record, { session_id: id ?? "" }),
      );
      if (own) return { ...own.record, name: own.name, main: mainOf(dir, main) };
    }
    return { name: named || "a session with no record", main: null };
  }
  const name = callerIdentity(main, env);
  if (name === null) return null;
  return { ...(isSessionName(name) ? readRecord(here, name) : null), name, main: mainOf(here, main) };
}
