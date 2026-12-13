// The clock and the dead pid both watchdog test files use.
export const MIN = 60_000;
export const NOW = Date.parse("2026-11-24T12:00:00Z");
export const iso = (t: number): string => new Date(t).toISOString();
export const DEAD_PID = 99_999_999;
