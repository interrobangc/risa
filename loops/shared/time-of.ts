/** A time as ms: Unix seconds, ms (past 1e12), a numeric string or an ISO string; else null. */
export function timeOf(v: unknown): number | null {
  if (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) v = Number(v);
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? (v > 1e12 ? v : v * 1000) : null;
  if (typeof v === "string") {
    const ms = Date.parse(v);
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}
