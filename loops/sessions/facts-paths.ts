// Where the facts about sessions lie, from the asks folder alone.
import { dirname, join, sep } from "node:path";
import { sessionsDirOf } from "./record.ts";

/** MAIN's records folder: RISA_SESSIONS_DIR, else its `.loops/.sessions`. */
export const sessionsDirFor = (main: string, env: Record<string, string | undefined> = process.env): string =>
  env.RISA_SESSIONS_DIR || sessionsDirOf(main);

/**
 * Where the ranking's facts are, from the asks folder alone (prd.sh passes only it): the
 * sessions folder (RISA_SESSIONS_DIR, else the asks folder's sibling `.sessions`), the
 * heartbeat folder beside that (heartbeat.ts heartbeatDirOf's rule; not imported, to stay light), and the main checkout (the asks
 * folder's grandparent), whose config names the backlog file.
 */
export function factsPaths(
  asksDir: string,
  env: Record<string, string | undefined> = process.env,
): { sessionsDir: string; heartbeatDir: string; main: string } {
  const sessionsDir = env.RISA_SESSIONS_DIR || join(dirname(asksDir), ".sessions");
  return {
    sessionsDir,
    heartbeatDir: join(dirname(sessionsDir), ".heartbeat"),
    main: dirname(dirname(asksDir)),
  };
}

/** Where a checkout keeps what sessions wrote, for whoever moves the checkout: folders under `.loops`, two deep. */
export const SESSION_STATE = {
  folders: [".sessions", ".requests", ".heartbeat"],
  /** Whether FILE, under the checkout's `.loops` folder LOOPS, is a heartbeat: it names its transcript. */
  isHeartbeat: (file: string, loops: string): boolean => file.startsWith(join(loops, ".heartbeat") + sep),
};
export type SessionState = typeof SESSION_STATE;
