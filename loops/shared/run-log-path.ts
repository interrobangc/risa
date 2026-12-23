// Where the run log lies, alone here (RISA-5042) because attention and testing read the log and may not
// import landing, whose record it is (loops/landing/run-log.ts writes and reads it). Nobody else builds
// the path.
import { dirname, join } from "node:path";

type Env = Record<string, string | undefined>;

const FILE = ".run-log.jsonl";

/** The run log in the folder LOOPS (a checkout's .loops): RISA_RUN_LOG, else LOOPS/.run-log.jsonl, whatever sessions folder ENV names. */
export const runLogIn = (env: Env, loops: string): string => env.RISA_RUN_LOG || join(loops, FILE);

/**
 * Where the run log is for ENV and the main checkout MAIN: RISA_RUN_LOG, else
 * .run-log.jsonl beside the sessions folder (RISA_SESSIONS_DIR: the inbox runs outside a
 * repo), else <main>/.loops/.run-log.jsonl. The hook's tag writer (heartbeat.ts) and the
 * standing sweep (usage/cost-standing.ts) both find it here.
 */
export function runLogPath(env: Env, main?: string): string {
  const beside = env.RISA_SESSIONS_DIR ? dirname(env.RISA_SESSIONS_DIR) : join(main ?? ".", ".loops");
  return runLogIn(env, beside);
}
