// Whether a live session sits idle by its own heartbeat, for the warning a send to one prints.
import { heartbeatDirOf, readHeartbeats } from "./heartbeat.ts";

/**
 * Whether the live session NAME (its RECORD in SESSIONS) sits idle (RISA-3762): its own
 * heartbeat record (under its record's pid) reads `idle` with no call (a Bash command, an ask), no
 * background command (a `messages --wait` among them) and no subagent in flight: its idle start,
 * SINCE (`stoppedAt`, else `firstAt`). No heartbeat, an unreadable one
 * or one under another pid: null, never guessed idle.
 */
export function sliceIdle(
  sessions: string,
  name: string,
  record: { pid?: unknown } | null | undefined,
): { since: string } | null {
  const pid = Number(record?.pid);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const beat = readHeartbeats(heartbeatDirOf(sessions), (_, p) => Number(p) === pid, {
    sessions: (s) => s === name,
  }).find((r) => !r.agent);
  if (!beat) return null;
  const some = (map: unknown) =>
    !!map && typeof map === "object" && Object.values(map).some((v) => v && typeof v === "object");
  if (some(beat.running) || some(beat.background) || some(beat.subagents) || beat.waitingAt) return null;
  const busy = Date.parse(beat.busyAt);
  if (!Number.isNaN(busy) && (beat.stoppedAt == null || busy > Date.parse(beat.stoppedAt))) return null;
  const since = beat.stoppedAt ?? beat.firstAt;
  return typeof since === "string" && since ? { since } : null;
}
