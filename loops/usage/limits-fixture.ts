// The usage reading's tests' shared clock, and the inputs and stored readings they make up.

export const NOW = Date.parse("2026-11-22T12:00:00Z");
export const MIN = 60_000;
export const STALE = 15 * MIN;
export const sec = (ms: number): number => Math.floor(ms / 1000);
export const isoAt = (ms: number): string => new Date(ms).toISOString();

type Window = [percent: number, resetsAt: number];

/** A status-line input with the given windows (resets in ms). */
export const input = ({
  five,
  week,
  spend,
}: { five?: Window; week?: Window; spend?: [...Window, Record<string, unknown>?] } = {}) => ({
  session_id: "0000-fictional",
  transcript_path: "/nowhere/t.jsonl",
  cwd: "/nowhere",
  model: { id: "claude-test", display_name: "Test" },
  rate_limits: {
    ...(five && { five_hour: { used_percentage: five[0], resets_at: sec(five[1]) } }),
    ...(week && { seven_day: { used_percentage: week[0], resets_at: sec(week[1]) } }),
    ...(spend && { spend_limit: { used_percentage: spend[0], resets_at: sec(spend[1]), ...spend[2] } }),
  },
});
