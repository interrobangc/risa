// Working lane-hours from cost rows' message times (RISA-1896): velocity read against lanes
// working, not lanes open. Pure, no I/O.
//
//   - laneOf(row, isHotfix): a row's lane, or null; ISHOTFIX(line), the caller's, says whether a
//     line names a hotfix session. Its rows (kind `hotfix`) are its
//     line's lane (`hotfix-<t>`, its subagents' rows included); any other kind (the
//     standing kinds, side, recovery) is no lane; a row with no kind is its topic's lane
//     (a prd topic, every line, planning included; a `fixes-*` topic).
//   - workingIntervals(rows, { isHotfix, gapMinutes = 5 }): each lane's dated rows by `at`, split
//     where two messages are more than the gap apart; a run spans its first to its last
//     message (a lone message: zero long). [{ lane, topic, start, end }] (ms), by lane then
//     start. Undated rows are skipped.
//   - laneHours(rows, { isHotfix, kinds, gapMinutes, since, until }): those runs' hours per lane, per
//     class (`hotfix` for a hotfix lane, else KINDS[topic], cost-items.ts's topicKinds; a
//     topic KINDS doesn't name: `fix` for `fixes-*`, else `feature`) and per UTC day (a
//     run crossing midnight split at it), and the total. SINCE/UNTIL (UTC days, inclusive)
//     clip each run to the range and drop one left outside it (RISA-2248): the caller
//     passes rows from a wider range, so a run crossing the edge is joined whole first.

/** The classes, in report order. */
export const LANE_CLASSES = ["feature", "design", "fix", "hotfix"] as const;

export type LaneRow = { at?: string | null; topic?: string; line?: string; kind?: string | null };
export type LaneClass = (typeof LANE_CLASSES)[number];
export type Run = { lane: string; topic: string; start: number; end: number };

const HOUR = 3600e3;
const DAY = 24 * HOUR;

/** Whether a line names a hotfix session. */
export type IsHotfix = (line: string) => boolean;

/** ROW's lane, or null. */
export function laneOf(row: LaneRow, isHotfix: IsHotfix) {
  if (row.kind === "hotfix") return row.line && isHotfix(row.line) ? row.line : null;
  if (row.kind) return null;
  return row.topic || null;
}

export function workingIntervals(
  rows: LaneRow[],
  { isHotfix, gapMinutes = 5 }: { isHotfix: IsHotfix; gapMinutes?: number },
): Run[] {
  const gap = gapMinutes * 60e3;
  const lanes: Map<string, { topic: string; t: number[] }> = new Map();
  for (const r of rows) {
    const lane = laneOf(r, isHotfix);
    const t = r.at ? Date.parse(r.at) : NaN;
    if (!lane || Number.isNaN(t)) continue;
    const entry = lanes.get(lane) ?? { topic: r.kind === "hotfix" ? "hotfix" : (r.topic ?? lane), t: [] };
    entry.t.push(t);
    lanes.set(lane, entry);
  }
  const runs: Run[] = [];
  for (const lane of [...lanes.keys()].sort()) {
    const { topic, t } = lanes.get(lane) as { topic: string; t: number[] };
    t.sort((a, b) => a - b);
    let start = t[0] as number;
    let end = start;
    for (const x of t.slice(1)) {
      if (x - end > gap) {
        runs.push({ lane, topic, start, end });
        start = x;
      }
      end = x;
    }
    runs.push({ lane, topic, start, end });
  }
  return runs;
}

/** A run's class. */
const classOf = (run: Run, kinds: Record<string, string>): LaneClass => {
  if (run.topic === "hotfix") return "hotfix";
  const k = kinds[run.topic];
  if (k === "feature" || k === "design" || k === "fix") return k;
  return /^fixes-/.test(run.topic) ? "fix" : "feature";
};

const blank = () => ({ feature: 0, design: 0, fix: 0, hotfix: 0 });

export function laneHours(
  rows: LaneRow[],
  {
    isHotfix,
    kinds = {},
    gapMinutes = 5,
    since,
    until,
  }: {
    isHotfix: IsHotfix;
    kinds?: Record<string, string>;
    gapMinutes?: number;
    since?: string;
    until?: string;
  },
) {
  const lo = since ? Date.parse(`${since}T00:00:00Z`) : -Infinity;
  const hi = until ? Date.parse(`${until}T00:00:00Z`) + DAY : Infinity;
  const byLane: Record<string, number> = {};
  const byClass = blank();
  const days: Map<string, ReturnType<typeof blank>> = new Map();
  let total = 0;
  for (const whole of workingIntervals(rows, { isHotfix, gapMinutes })) {
    if (whole.end < lo || whole.start >= hi) continue;
    const run = { ...whole, start: Math.max(whole.start, lo), end: Math.min(whole.end, hi) };
    const cls = classOf(run, kinds);
    const hours = (run.end - run.start) / HOUR;
    byLane[run.lane] = (byLane[run.lane] ?? 0) + hours;
    byClass[cls] += hours;
    total += hours;
    // Split at each UTC midnight the run crosses.
    for (let from = run.start; from <= run.end;) {
      const midnight = (Math.floor(from / DAY) + 1) * DAY;
      const to = Math.min(run.end, midnight);
      const day = new Date(from).toISOString().slice(0, 10);
      const cell = days.get(day) ?? blank();
      cell[cls] += (to - from) / HOUR;
      days.set(day, cell);
      if (to === run.end) break;
      from = to;
    }
  }
  const byDay = [...days.keys()].sort().map((day) => {
    const c = days.get(day) as ReturnType<typeof blank>;
    return { day, ...c, total: c.feature + c.design + c.fix + c.hotfix };
  });
  return { total, byLane, byClass, byDay };
}
