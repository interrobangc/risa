import { span } from "./span.ts";

/** A short age from MS: 42s, 5m, 3h, 2d. */
export function ageOf(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 48 * 3600) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/** Whole seconds S as 3m05s. */
export const minSecs = (s: number): string => `${Math.trunc(s / 60)}m${String(s % 60).padStart(2, "0")}s`;

/** How long since ISO: 45s, 12m, 3h, 2d. */
export const age = (iso: string | null | undefined, now: number = Date.now()): string =>
  span(now - Date.parse(iso ?? ""));
