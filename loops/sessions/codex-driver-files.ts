// A Codex session's driver files (offload-codex-app-server-1): the spec it starts from, the state file it writes
// and the control socket's path limit. Node built-ins only, so the runner (runner.ts) reads them without loading the
// driver (codex-driver.ts) and what it imports.
import { readFileSync } from "node:fs";

export interface DriverSpec {
  /** The session's name (its record's): the log, and the session its size and usage readings are under. */
  session: string;
  cwd: string;
  /**
   * Variables set over the driver's own env for app-server (the session's RISA_SESSION_ID among them); its
   * RISA_SESSIONS_DIR, RISA_USAGE_DIR and CODEX_HOME place the live readings too.
   */
  env?: Record<string, string>;
  /** The model; "" or none leaves Codex its own default. */
  model?: string;
  /** The first turn's text; none leaves the thread idle. */
  prompt?: string;
  /** Risa's hooks (codexHooks's args). */
  hookArgs: string[];
  /** Every folder the thread may write beside CWD (the outbox among them). */
  writable: string[];
  log: string;
  state: string;
  socket: string;
  /** A thread to resume (`thread/resume`) in place of a new one. */
  threadId?: string;
  /** Each request's deadline, ms (default 60 s). */
  requestMs?: number;
  /** How often an idle driver looks at the session's mailbox, ms (default 5 s). */
  mailPollMs?: number;
  /** How long a stop waits for the interrupted turn to end, ms (default 10 s). */
  stopGraceMs?: number;
}

export type DriverStatus = "starting" | "running" | "idle" | "ended";
export interface DriverState {
  pid: number;
  threadId: string | null;
  turnId: string | null;
  status: DriverStatus;
  /** Why the driver ended, or the last request that failed. */
  error?: string;
}

/** The longest control socket path both macOS (104 bytes with its NUL) and Linux (108) take. */
export const SOCKET_PATH_MAX = 103;

/** The state file FILE holds, or null when there is none yet (save writes it whole, by rename). */
export function readDriverState(file: string): DriverState | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as DriverState;
  } catch (e) {
    // fallback: no state file yet (a driver starting or never run); anything else is raised
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}
