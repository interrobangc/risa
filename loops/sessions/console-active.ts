// Whether the user is in the console rather than at a session's own tab (RISA-6062): a question dialog waits in the
// tab, the console doesn't show it, nothing outside the session can close it, and until it is answered there the
// session takes no message. So away.ts's guard opens none while they are.
import { dirname } from "node:path";
import { lastConsoleFiled } from "../messaging/door.ts";
import { heartbeatDirOf, readHeartbeats } from "./heartbeat.ts";

/** How long after their last console message, to any session of the fleet, the user counts as there: they read and think between two. */
export const CONSOLE_MINUTES = 120;

/** When the user last typed in the tab of the session NAME, run by PID, in ms (heartbeat.ts's typedAt); 0: never. */
function typedInTab(sessions: string, name: string, pid: number): number {
  const own = readHeartbeats(heartbeatDirOf(sessions), (s, p) => s === name && p === pid, {
    sessions: (s) => s === name,
  }).find((r) => !r.agent);
  return Date.parse(own?.typedAt ?? "") || 0;
}

/**
 * When the user last wrote from the console, where that keeps shut a dialog of the session NAME, run by PID, of the
 * records' folder SESSIONS; else null. HUB: a call to it, which knows of every project's messages but those a
 * checkout of this machine keeps as files (its own, or one of MAINS); null: none is configured. Throws when one of them can't be read.
 */
export function writingFromConsole(
  hub: ((op: string, args?: any) => any) | null,
  { sessions, name, pid }: { sessions: string; name: string; pid: number },
  mains: readonly string[],
): string | null {
  const filed = [...new Set([dirname(dirname(sessions)), ...mains])]
    .map(lastConsoleFiled)
    .filter((at) => at !== null && Date.now() - Date.parse(at) < CONSOLE_MINUTES * 60_000);
  const sent: unknown = hub?.("console.lastSent", { minutes: CONSOLE_MINUTES });
  const at = [...filed, sent]
    .filter((t) => typeof t === "string")
    .sort()
    .at(-1);
  return at !== undefined && Date.parse(at) >= typedInTab(sessions, name, pid) ? at : null;
}
