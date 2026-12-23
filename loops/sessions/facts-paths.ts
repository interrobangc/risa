// Where the facts about sessions lie, from the asks folder alone.
import { dirname, join, sep } from "node:path";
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
  folders: [SESSIONS_FOLDER, ".requests", HEARTBEAT_FOLDER],
  /** Whether FILE, under the checkout's `.loops` folder LOOPS, is a heartbeat: it names its transcript. */
  isHeartbeat: (file: string, loops: string): boolean => file.startsWith(join(loops, HEARTBEAT_FOLDER) + sep),
};
export type SessionState = typeof SESSION_STATE;
