// Where the facts about sessions lie, from the asks folder alone.
import { dirname, join, sep } from "node:path";
import { CHAT_FOLDER } from "./chat-run.ts";
import { HEARTBEAT_FOLDER, heartbeatDirOf } from "./heartbeat.ts";
import { SESSIONS_FOLDER, sessionsDirOf } from "./record.ts";

/** MAIN's records folder: RISA_SESSIONS_DIR, else its `.loops/.sessions`. */
export const sessionsDirFor = (main: string, env: Record<string, string | undefined> = process.env): string =>
  env.RISA_SESSIONS_DIR || sessionsDirOf(main);

/**
 * Where the ranking's facts are, from the asks folder alone (prd.sh passes only it): the
 * sessions folder (RISA_SESSIONS_DIR, else the asks folder's sibling `.sessions`), the
 * heartbeat folder beside that, and the main checkout (the asks
 * folder's grandparent), whose config names the backlog file.
 */
export function factsPaths(
  asksDir: string,
  env: Record<string, string | undefined> = process.env,
): { sessionsDir: string; heartbeatDir: string; main: string } {
  const sessionsDir = env.RISA_SESSIONS_DIR || join(dirname(asksDir), SESSIONS_FOLDER);
  return {
    sessionsDir,
    heartbeatDir: heartbeatDirOf(sessionsDir),
    main: dirname(dirname(asksDir)),
  };
}

/** Where a checkout keeps what sessions wrote, for whoever moves the checkout: folders under `.loops`, two deep. */
export const SESSION_STATE = {
  folders: [SESSIONS_FOLDER, ".requests", HEARTBEAT_FOLDER, CHAT_FOLDER],
  /** The places in RECORD, read from FILE under the checkout's `.loops` folder LOOPS, that name a transcript: a heartbeat's own, a run file's and its earlier ones'. */
  transcriptsIn(file: string, loops: string, record: unknown): { transcript: string }[] {
    if (![HEARTBEAT_FOLDER, CHAT_FOLDER].some((f) => file.startsWith(join(loops, f) + sep))) return [];
    const r = record as { earlier?: unknown } | null;
    return [r, ...(Array.isArray(r?.earlier) ? r.earlier : [])].filter(
      (place): place is { transcript: string } => typeof place?.transcript === "string",
    );
  },
};
export type SessionState = typeof SESSION_STATE;
