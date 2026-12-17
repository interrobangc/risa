// The review rates, from the project's skeptic records (skeptics.ts's listRecords):
// since a date, the plan topics, those that took a second plan pass and the rate (its
// alarm past one in ten), and the code-review overrides counted per ISO week.
// Pure over the records; readSkepticRates reads a project's (its folder's, or its hub's).
import { listRecords } from "../asks/skeptics.ts";
import type { SkepticDir } from "../asks/skeptics.ts";

/** The day skeptic-placement landed: earlier records came from the older reviews. */
export const RATES_SINCE = "2026-12-06";

/** Past this share of plan topics taking a second pass, the rate prints its alarm. */
export const ALARM_RATE = 0.1;

type SkepticRecord = {
  kind?: string;
  verdict?: string;
  pass?: number | null;
  topic?: string;
  at?: string;
};
type Rates = {
  since: string;
  planTopics: number;
  secondPass: number;
  rate: number | null;
  alarm: boolean;
  overridesByWeek: Record<string, number>;
};

/** A time's ISO week, as 2026-W49 (weeks start on Monday; week 1 holds the year's first Thursday). */
export function isoWeek(time: string) {
  const d = new Date(time);
  const day = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  day.setUTCDate(day.getUTCDate() + 3 - ((day.getUTCDay() + 6) % 7));
  const year = day.getUTCFullYear();
  const week = Math.ceil(((day.getTime() - Date.UTC(year, 0, 1)) / 86400000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/** The rates since a date Date parses (RATES_SINCE when unset). */
export function skepticRates(
  records: SkepticRecord[],
  { since = RATES_SINCE }: { since?: string } = {},
): Rates {
  const cutoff = Date.parse(since);
  if (Number.isNaN(cutoff)) throw new Error(`skeptic rates: can't read the date "${since}"`);
  const recent = records.filter((r) => Date.parse(r.at ?? "") >= cutoff);
  const plans = recent.filter((r) => r.kind === "plan" && r.topic);
  const planTopics = new Set(plans.map((r) => r.topic)).size;
  const secondPass = new Set(plans.filter((r) => r.pass === 2).map((r) => r.topic)).size;
  const rate = planTopics ? secondPass / planTopics : null;
  const weeks: Record<string, number> = {};
  for (const r of recent)
    if (r.kind === "code" && r.verdict === "override")
      weeks[isoWeek(r.at!)] = (weeks[isoWeek(r.at!)] ?? 0) + 1;
  const overridesByWeek = Object.fromEntries(Object.entries(weeks).sort(([a], [b]) => a.localeCompare(b)));
  return { since, planTopics, secondPass, rate, alarm: rate !== null && rate > ALARM_RATE, overridesByWeek };
}

/** The rates over DIR's project's records; a missing folder has none of its own. */
export function readSkepticRates(dir: SkepticDir, options?: { since?: string }) {
  return skepticRates(listRecords(dir), options);
}

const pct = (r: number | null) => (r === null ? "-" : `${(r * 100).toFixed(1)}%`);

/** The Reviews block of risa metrics; null rates (no folder given) print one line saying so. */
export function formatRates(rates: Rates | null) {
  if (!rates) return "Reviews: no skeptic record folder given (--skeptic-dir)";
  const weeks = Object.entries(rates.overridesByWeek);
  const lines = [
    `Reviews since ${rates.since}:`,
    `  plan second pass: ${rates.secondPass} of ${rates.planTopics} topics (${pct(rates.rate)})`,
    `  code-review overrides: ${weeks.length ? weeks.map(([w, n]) => `${w} ${n}`).join(", ") : "none"}`,
  ];
  if (rates.alarm)
    lines.push(
      `  ALARM: the plan second-pass rate is past one topic in ten (${pct(rates.rate)}): the first plan pass misses too much`,
    );
  return lines.join("\n");
}
