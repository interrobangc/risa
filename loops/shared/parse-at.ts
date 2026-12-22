// A time as someone types it, for a command or a wait that starts later.

/**
 * TEXT's time as an ISO string: `HH:MM` today (tomorrow when already past), an ISO
 * time, or `+<n>m` from NOW; null when unreadable.
 */
export function parseAt(text: string, now: Date) {
  const t = String(text ?? "").trim();
  const rel = /^\+(\d+)m$/.exec(t);
  if (rel) return new Date(now.getTime() + Number(rel[1]) * 60_000).toISOString();
  const clock = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (clock) {
    const [h, m] = [Number(clock[1]), Number(clock[2])];
    if (h > 23 || m > 59) return null;
    const at = new Date(now);
    at.setHours(h, m, 0, 0);
    if (at.getTime() < now.getTime()) at.setDate(at.getDate() + 1);
    return at.toISOString();
  }
  if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(t)) return null;
  const ms = Date.parse(t);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}
