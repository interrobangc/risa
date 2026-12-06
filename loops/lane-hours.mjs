// Working lane-hours from cost rows' message times (RISA-1896): velocity read against lanes
// working, not lanes open. Pure, no I/O.
//
//   - laneOf(row): a row's lane, or null. A hotfix session's rows (kind `hotfix`) are its
//     line's lane (`hotfix-<t>`, its subagents' rows included); any other kind (the
//     standing kinds, side, recovery) is no lane; a row with no kind is its topic's lane
//     (a prd topic, every line, planning included; a `fixes-*` topic).
//   - workingIntervals(rows, { gapMinutes = 5 }): each lane's dated rows by `at`, split
//     where two messages are more than the gap apart; a run spans its first to its last
//     message (a lone message: zero long). [{ lane, topic, start, end }] (ms), by lane then
//     start. Undated rows are skipped.
//   - laneHours(rows, { kinds, gapMinutes }): those runs' hours per lane, per class
//     (`hotfix` for a hotfix lane, else KINDS[topic], cost-items.mjs's topicKinds; a
//     topic KINDS doesn't name: `fix` for `fixes-*`, else `feature`) and per UTC day (a
//     run crossing midnight split at it), and the total.

/** The classes, in report order. */
export const LANE_CLASSES = /** @type {const} */ (["feature", "design", "fix", "hotfix"]);

/**
 * @typedef {{ at?: string | null, topic?: string, line?: string, kind?: string | null }} LaneRow
 * @typedef {(typeof LANE_CLASSES)[number]} LaneClass
 * @typedef {{ lane: string, topic: string, start: number, end: number }} Run
 */

const HOUR = 3600e3;
const DAY = 24 * HOUR;

/** ROW's lane, or null. @param {LaneRow} row */
export function laneOf(row) {
  if (row.kind === "hotfix") return row.line && /^hotfix-/.test(row.line) ? row.line : null;
  if (row.kind) return null;
  return row.topic || null;
}

/**
 * @param {LaneRow[]} rows @param {{ gapMinutes?: number }} [opts]
 * @returns {Run[]}
 */
export function workingIntervals(rows, { gapMinutes = 5 } = {}) {
  const gap = gapMinutes * 60e3;
  /** @type {Map<string, { topic: string, t: number[] }>} */
  const lanes = new Map();
  for (const r of rows) {
    const lane = laneOf(r);
    const t = r.at ? Date.parse(r.at) : NaN;
    if (!lane || Number.isNaN(t)) continue;
    const entry = lanes.get(lane) ?? { topic: r.kind === "hotfix" ? "hotfix" : (r.topic ?? lane), t: [] };
    entry.t.push(t);
    lanes.set(lane, entry);
  }
  /** @type {Run[]} */
  const runs = [];
  for (const lane of [...lanes.keys()].sort()) {
    const { topic, t } = /** @type {{ topic: string, t: number[] }} */ (lanes.get(lane));
    t.sort((a, b) => a - b);
    let start = /** @type {number} */ (t[0]);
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

/** A run's class. @param {Run} run @param {Record<string, string>} kinds @returns {LaneClass} */
const classOf = (run, kinds) => {
  if (run.topic === "hotfix") return "hotfix";
  const k = kinds[run.topic];
  if (k === "feature" || k === "design" || k === "fix") return k;
  return /^fixes-/.test(run.topic) ? "fix" : "feature";
};

const blank = () => ({ feature: 0, design: 0, fix: 0, hotfix: 0 });

/**
 * @param {LaneRow[]} rows
 * @param {{ kinds?: Record<string, string>, gapMinutes?: number }} [opts]
 */
export function laneHours(rows, { kinds = {}, gapMinutes = 5 } = {}) {
  /** @type {Record<string, number>} */
  const byLane = {};
  const byClass = blank();
  /** @type {Map<string, ReturnType<typeof blank>>} */
  const days = new Map();
  let total = 0;
  for (const run of workingIntervals(rows, { gapMinutes })) {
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
    const c = /** @type {ReturnType<typeof blank>} */ (days.get(day));
    return { day, ...c, total: c.feature + c.design + c.fix + c.hotfix };
  });
  return { total, byLane, byClass, byDay };
}
