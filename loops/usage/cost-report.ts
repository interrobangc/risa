// The cost report's figures and lines: the rows summed by line of a topic, by day and by topic
// (summarise, byDay), the lines printed for them, and one project's report as lines and as JSON
// (reportBody). Pure: it prints nothing. What `--items` needs beyond the rows is handed in (ItemsFacts).
import { costPerItem, formatItems, formatTopicChurn, topicChurn } from "./cost-items.ts";
import type { Churn, Kind, Landed } from "./cost-items.ts";
import { laneHours } from "./lane-hours.ts";
import { formatLanes, laneReport } from "./lane-report.ts";
import type { LanesFacts } from "./lane-report.ts";
import type { IsHotfix } from "./lane-hours.ts";
import type { projectRows } from "./ledger.ts";
import { COUNTS, dayOf } from "./rows.ts";
import type { Counts, Row } from "./rows.ts";
import { unpricedModels } from "./token-price.ts";

export type Summary = ReturnType<typeof summarise>;
/** What the report reads: a topic's or every one's, the rows by day, the CI turns alone. */
export type ReportOf = { topic?: string; byDay?: boolean; ci?: boolean };
/** What the items' report needs that no row says: the landings, the backlog's topics and kinds, the churn. */
export type ItemsFacts = {
  landed: Landed[];
  itemTopic: Record<string, string>;
  kinds: Record<string, Kind>;
  churn: Record<string, Churn>;
  isHotfix: IsHotfix;
};
type Collected = ReturnType<typeof projectRows>;
/** One project's report: the lines printed and the JSON's keys. */
export type ReportBody = { lines: string[]; json: object };

const COUNT_NAMES = { input: "input", output: "output", cacheRead: "cache read", cacheWrite: "cache write" };

const num = (v: unknown) => (typeof v === "number" && v > 0 ? v : 0);

const zero = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
const FIRST_LINES = ["planning", "orchestration", "builder"];
const lineOrder = (line: string) =>
  FIRST_LINES.includes(line)
    ? FIRST_LINES.indexOf(line) - FIRST_LINES.length
    : Number(/\d+/.exec(line)?.[0] ?? 1e9);

/**
 * ROWS (attributed) summed: each line (planning, orchestration, the builder, the slices in
 * order) and the total, as tokens by model and the number of messages; and the
 * CI turns: `ci` (the four counts over rows marked ci), `ciShare` (their share
 * of all tokens, 0 to 1) and `ciRuns` (the runs requested). A row without `ci`
 * isn't a CI turn.
 */
export function summarise(rows: Row[]) {
  const lines = new Map<string, { line: string; messages: number; models: Record<string, Counts> }>();
  const total = { messages: 0, models: {} as Record<string, Counts> };
  const ci = zero();
  let ciRuns = 0;
  let all = 0;
  for (const r of rows) {
    for (const k of COUNTS) all += num(r[k]);
    if (r.ci) for (const k of COUNTS) ci[k] += num(r[k]);
    ciRuns += num(r.runs);
    const name = r.line ?? "orchestration";
    let l = lines.get(name);
    if (!l) lines.set(name, (l = { line: name, messages: 0, models: {} }));
    for (const into of [l, total]) {
      into.messages++;
      const m = (into.models[r.model] ??= zero());
      for (const k of COUNTS) m[k] += num(r[k]);
    }
  }
  return {
    lines: [...lines.values()].sort((a, b) => lineOrder(a.line) - lineOrder(b.line)),
    total,
    ci,
    ciShare: all ? sum(ci) / all : 0,
    ciRuns,
  };
}

const sum = (c: Counts) => COUNTS.reduce((n, k) => n + c[k], 0);

/** SUMMARY's CI turns as one line: their tokens, share, runs and tokens per run. */
export function formatCi(topic: string, s: Summary) {
  const tokens = sum(s.ci);
  const share = Math.round(s.ciShare * 1000) / 10;
  const perRun = s.ciRuns ? Math.round(tokens / s.ciRuns).toLocaleString("en-US") : "-";
  return `${topic}: CI turns ${tokens.toLocaleString("en-US")} (${share}%), ${s.ciRuns} run${s.ciRuns === 1 ? "" : "s"}, ${perRun} per run`;
}

/** SUMMARY as a table: a row per line and model, then the total's. */
export function formatSummary(topic: string, s: Summary) {
  const rows = [["", "model", ...COUNTS.map((k) => COUNT_NAMES[k])]];
  for (const l of [...s.lines, { line: "total", ...s.total }])
    for (const [model, c] of Object.entries(l.models).sort())
      rows.push([l.line, model, ...COUNTS.map((k) => c[k].toLocaleString("en-US"))]);
  if (rows.length === 1) return `${topic}: no transcripts or ledger rows`;
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  const body = rows.map((r) =>
    r.map((cell, i) => (i < 2 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]))).join("  "),
  );
  return [`${topic} (${s.total.messages} messages)`, ...body.map((l) => `  ${l.trimEnd()}`)].join("\n");
}

/** A topic's total as one line. */
export function formatTotal(topic: string, s: Summary) {
  const models = Object.entries(s.total.models)
    .sort()
    .map(([m, c]) => `${m} ${COUNTS.map((k) => `${COUNT_NAMES[k]} ${c[k]}`).join(", ")}`);
  return `${topic}: ${s.total.messages} messages${models.length ? `; ${models.join("; ")}` : ""}`;
}

/**
 * ROWS summed per UTC day, the days in order and the undated last (day null).
 */
export function byDay(rows: Row[]) {
  const days = new Map<string | null, Row[]>();
  for (const r of rows) {
    const d = dayOf(r);
    if (!days.has(d)) days.set(d, []);
    days.get(d)?.push(r);
  }
  return [...days.keys()]
    .sort((a, b) => (a === null ? 1 : b === null ? -1 : a < b ? -1 : a > b ? 1 : 0))
    .map((day) => ({ day, ...summarise(days.get(day) ?? []) }));
}

/**
 * The line `risa cost` writes to stderr (then exits 1) after a report over rows with a
 * model id loops/usage/token-price.ts doesn't price (unpricedModels), else "": weighted spend
 * is never silently wrong (RISA-1899). Nothing is looked up at run time.
 */
export function unpricedLine(rows: { model: string }[]) {
  const ids = unpricedModels(rows as any);
  return ids.length
    ? `cost: unpriced model ids: ${ids.join(", ")} (add them to loops/usage/token-price.ts)`
    : "";
}

/**
 * The items' report over ROWS in the range (UTC days, inclusive). WIDE: the lane-hours' rows,
 * collected a day wider each side of a range, so a run crossing its edge is joined whole before
 * laneHours clips it (RISA-2248); without, ROWS.
 */
export function itemsBody(
  rows: Row[],
  { landed, itemTopic, kinds, churn, isHotfix }: ItemsFacts,
  { since, until, wide = rows }: { since?: string; until?: string; wide?: Row[] } = {},
): ReportBody {
  const hours = laneHours(wide, { isHotfix, kinds, since, until });
  const result = costPerItem({ rows, landed, itemTopic, kinds, hours });
  const list = topicChurn({ rows, churn });
  const byTopic = Object.fromEntries(list.map(({ topic, ...t }) => [topic, t]));
  return { lines: [formatItems(result), ...formatTopicChurn(list)], json: { ...result, byTopic } };
}

/** The lanes' report over ROWS between FROM and TO (ms): what each lane built and its idle time. */
export function lanesBody(
  rows: Row[],
  facts: LanesFacts,
  { from, to }: { from: number; to: number },
): ReportBody {
  const report = laneReport({ rows, ...facts, from, to });
  return { lines: formatLanes(report), json: report };
}

/** One project's report body, by topic or by day. */
export function reportBody(
  { rows, malformed, files }: Collected,
  { topic, byDay: daily, ci }: ReportOf = {},
): ReportBody {
  const one = ci ? formatCi : formatTotal;
  if (daily) {
    const days = byDay(rows);
    const label = (d: string | null) => `${topic ? `${topic} ` : ""}${d ?? "undated"}`;
    return {
      lines: days.length ? days.map((d) => one(label(d.day), d)) : ["cost: no rows in that range"],
      json: { ...(topic ? { topic } : {}), days },
    };
  }
  if (topic) {
    const s = summarise(rows);
    const lines = [ci ? formatCi(topic, s) : formatSummary(topic, s)];
    if (malformed && !ci) lines.push(`  ${malformed} malformed line${malformed === 1 ? "" : "s"} skipped`);
    return { lines, json: { topic, ...s, malformed, files } };
  }
  const byTopic = new Map<string, Row[]>();
  for (const r of rows) {
    if (!byTopic.has(r.topic)) byTopic.set(r.topic, []);
    byTopic.get(r.topic)?.push(r);
  }
  const all = [...byTopic.keys()].sort().map((t) => ({ topic: t, ...summarise(byTopic.get(t) ?? []) }));
  return {
    lines: all.length ? all.map((t) => one(t.topic, t)) : ["cost: no topics with cost rows or transcripts"],
    json: { topics: all, malformed },
  };
}
