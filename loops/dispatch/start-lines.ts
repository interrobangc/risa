// What a dispatcher's start says, in its log and on its terminal (cut from main.ts, RISA-5075).
import { toolCmd } from "../config/config.ts";

/**
 * The log entry a start (or a re-exec, or a restart) writes: HEAD, then PIN (fleet/pin.ts's
 * warning that the project pins another risa than the release running) when there is one.
 */
export const startLines = (head: string, pin: string | null) => (pin ? [head, pin] : [head]);

/** How this one came to run: re-exec'd from the code REEXECED, restarted from the pid RESTARTED, else started. */
export type Came = { reexeced: string | null; restarted: string | null };

/** The first line of its log entry: how it came to run on code HASH, as PID, ticking EVERY seconds. */
export function startHead({ reexeced, restarted }: Came, hash: string | null, pid: number, every: number) {
  const what = reexeced
    ? reexeced === hash
      ? `started again on the same code ${hash} (`
      : `re-exec'd on new code ${hash} (was ${reexeced}; `
    : restarted !== null
      ? `restarted (was pid ${restarted}; `
      : "started (";
  return `${what}pid ${pid}, every ${every}s)`;
}

/** What it prints as it starts. */
export const runningLine = ({ reexeced }: Came, hash: string | null, pid: number, every: number) =>
  `Dispatcher ${reexeced ? (reexeced === hash ? `started again on the same code ${hash}` : `re-exec'd on new code ${hash}`) : "running"} (pid ${pid}, every ${every}s). --pause, --resume, --stop from any shell.`;

/** What a setting's change says of who reads it: the live dispatcher HOLDER, or none. */
export const readBy = (holder: number | null) =>
  holder ? `the dispatcher (pid ${holder}) reads it on its next tick` : "no dispatcher is running";

/** The refusal of a second dispatcher beside PID. */
export const alreadyRunning = (pid: number | null | undefined) =>
  `${toolCmd.prd}: a dispatcher is already running (pid ${pid}); --stop ends it`;
