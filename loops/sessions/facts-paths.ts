// Where the facts about sessions lie, from the asks folder alone.
import { dirname, join } from "node:path";

/** MAIN's records folder: RISA_SESSIONS_DIR, else its `.loops/.sessions`. */
export const sessionsDirOf = (main: string, env: Record<string, string | undefined> = process.env): string =>
  env.RISA_SESSIONS_DIR || join(main, ".loops", ".sessions");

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
