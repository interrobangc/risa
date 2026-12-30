// Whether the user is in the console rather than at a session's own tab (RISA-6062): a question dialog waits in the
// tab, the console doesn't show it, nothing outside the session can close it, and until it is answered there the
// session takes no message. So away.ts's guard opens none while they are.
import { heartbeatDirOf, readHeartbeats } from "./heartbeat.ts";

/** How long after their last console message, to any session of the fleet, the user counts as there: they read and think between two. */
export const CONSOLE_MINUTES = 120;

/**
 * When the user last typed in the tab of the session NAME, run by PID, in ms; null: never. The first prompt of a run
 * is what it was started with, a hand-off's brief, though its hook tells it as typed.
 */
export function typedInTab(sessions: string, name: string, pid: number): number | null {
  const own = readHeartbeats(heartbeatDirOf(sessions), (s, p) => s === name && p === pid, {
    sessions: (s) => s === name,
  }).find((r) => !r.agent);
  if (!own?.promptAt || own.promptAt === own.firstAt) return null;
  const at = Date.parse(own.promptAt);
  return Number.isNaN(at) ? null : at;
}

/** When the user last wrote from the console, where that keeps shut the dialog of a session whose tab was last typed in at TYPED; else null. HUB: a call to it. */
export function writingFromConsole(
  hub: (op: string, args?: any) => any,
  typed: number | null,
): string | null {
  const at: unknown = hub("console.lastSent", { minutes: CONSOLE_MINUTES });
  return typeof at !== "string" || (typed !== null && typed > Date.parse(at)) ? null : at;
}
