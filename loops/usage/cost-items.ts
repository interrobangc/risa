// Weighted tokens per landed item per day (RISA-1543), for `risa cost --items`: did a
// change make items cheaper?
//
//   - weighted(row, prices): token-price.ts's weightedTokens, the one weighting: a cost
//     row's price at PRICES over Opus 5.5's input price per token. A model PRICES doesn't
//     know counts its raw tokens (costPerItem lists it as unpriced).
//   - landedByDay(repo, trunk, { since, until }): the distinct backlog ids in feat and fix
//     subjects on the trunk's first-parent history, each on the UTC day (the committer's)
//     of the last such commit naming it, with that commit's type (feat or fix); the range
//     (UTC days, inclusive) keeps the days in it. [{ day, ids, types }] by day.
//   - topicKinds(rows, changesModel): each registry row's kind, from the backlog's and the archive's
//     registries (rows as backlog gives them): `standing` → fix, flags that change a model (changesModel, the caller's; an archived row's
//     retired `design` too) → design, else feature.
//   - itemTopics(items): each backlog item's topic (its `prd`), by id.
//   - costPerItem({ rows, landed, itemTopic, kinds, hours, prices }): pure. Per UTC day
//     and kind (a row's by its topic, a landed item's by its item's topic; a topic the
//     registry doesn't name: a fix if it is `fixes-*`, else a feature, lane-hours.ts's
//     rule; an item with no topic: a fix if its landing commit is a fix, else a feature):
//     the items landed, the weighted tokens of planning, orchestration, a builder and slices, their total, and the total per item (null with no items).
//     A day's spend is set against that day's landings; an undated row is in no day and
//     in no total. A row with a `kind` is never its topic's: kind `hotfix` or `side` is
//     that line's, any other (the four standing kinds, recovery) standing-session; no item
//     lands as one of those. Also the total over the days (all kinds), the unpriced models
//     and the velocity review over the range (RISA-1896, RISA-1898): feature+design items,
//     their working lane-hours (HOURS, lane-hours.ts's laneHours) and items per hour;
//     fix items, fix hours (fix topics' and hotfix lane-hours) and items per hour (null
//     with no hours); the weighted spend, all and without the four standing kinds.
//   - formatItems(result): the text report, a line per day and kind, the review, then the
//     total.
//   - topicChurn({ rows, churn, prices }): pure. Each topic's weighted spend (its dated rows
//     of ROWS, the collected range's; an undated row is in no topic's spend, as in
//     costPerItem's total, RISA-2318) beside its churn (the caller's,
//     from its logs), the topics with either, highest spend first.
//   - formatTopicChurn(list): a `by topic` line, then one line per topic; none when empty.
import { execFileSync } from "node:child_process";

import { backlogIds } from "../config/config.ts";
import { BASE_MODEL, PRICES, priceOf, weightedTokens } from "./token-price.ts";

export { BASE_MODEL };
/** The kinds, in report order. */
export const ITEM_KINDS = ["fix", "design", "feature", "hotfix", "side", "standing-session"] as const;
/** The four standing kinds: spend the review also shows without. */
const STANDING = new Set(["backlog", "inbox", "coordinator", "tender"]);
/** A line's part of the split. */
const PARTS = ["planning", "orchestration", "builder", "slices"] as const;

/** What a topic's checks, landings and CI runs came to: the caller counts them from its logs. */
export type Churn = {
  checks: { runs: number; test: number; budget: number; silence: number; time: number; flaky: number };
  landings: { runs: number; refused: number; flakeReruns: number };
  ci: { runs: number; red: number; reruns: number };
};

/** A cost row: a model, its token counts, and where and when it ran. */
export type CostRow = {
  model: string;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  cacheWrite1h?: number;
  line?: string;
  topic?: string;
  at?: string | null;
  kind?: string | null;
};
/** A topic's kind. */
export type Kind = "fix" | "design" | "feature";
/** A report line's kind. */
export type ItemKind = (typeof ITEM_KINDS)[number];
/** A landing commit's type. */
export type LandType = "feat" | "fix";
/** One day's landed ids and each one's landing type. */
export type Landed = { day: string; ids: string[]; types: Record<string, LandType> };
/** Working lane-hours by class. */
export type Hours = { byClass: { feature: number; design: number; fix: number; hotfix: number } };

/** ROW's weighted tokens: token-price.ts's one weighting, under its old name. */
export const weighted = weightedTokens;

const dayOf = (t: string) => new Date(Date.parse(t)).toISOString().slice(0, 10);
const FEAT_FIX = /^(feat|fix)(?:\([^)]*\))?!?:/;

export function landedByDay(
  repo: string,
  trunk: string,
  {
    since,
    until,
    ids = backlogIds(),
  }: { since?: string; until?: string; ids?: ReturnType<typeof backlogIds> } = {},
): Landed[] {
  const find = new RegExp(ids.lookupPattern, "gi");
  const out = execFileSync("git", ["-C", repo, "log", "--first-parent", "--format=%cI%x09%s", trunk, "--"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 64 * 1024 * 1024,
  });
  // id → the newest feat or fix commit's day and type (log is newest first)
  const last = new Map<string, { day: string; type: LandType }>();
  for (const line of out.split("\n")) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const subject = line.slice(tab + 1);
    const type = FEAT_FIX.exec(subject)?.[1];
    if (!type) continue;
    const day = dayOf(line.slice(0, tab));
    for (const m of subject.matchAll(find)) {
      const id = ids.normalize(m[0]);
      if (!last.has(id)) last.set(id, { day, type: type as LandType });
    }
  }
  const byDay = new Map<string, string[]>();
  for (const [id, { day }] of last) {
    if ((since && day < since) || (until && day > until)) continue;
    byDay.set(day, [...(byDay.get(day) ?? []), id]);
  }
  return [...byDay.keys()].sort().map((day) => {
    const dayIds = (byDay.get(day) ?? []).sort();
    const types: Record<string, LandType> = {};
    for (const id of dayIds) types[id] = (last.get(id) as { type: LandType }).type;
    return { day, ids: dayIds, types };
  });
}

/** Each registry row's kind, from ROWS (the backlog's, then the archive's; a later row wins); CHANGESMODEL: whether flags change a role's model. */
export function topicKinds(
  rows: { topic: string; flags: string[] }[],
  changesModel: (flags: string[]) => boolean,
): Record<string, Kind> {
  const kinds: Record<string, Kind> = {};
  for (const r of rows)
    kinds[r.topic] = r.flags.includes("standing")
      ? "fix"
      : changesModel(r.flags) || r.flags.includes("design")
        ? "design"
        : "feature";
  return kinds;
}

/** Each item's topic by its id (normalized), from backlog ITEMS (as backlog gives them). */
export function itemTopics(
  items: { id: string; prd?: string }[],
  ids: ReturnType<typeof backlogIds> = backlogIds(),
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const it of items) if (it.prd) out[ids.normalize(it.id)] = it.prd;
  return out;
}

const partOf = (line: string | undefined) =>
  line === "planning" || line === "builder" ? line : /^slice\b/.test(line ?? "") ? "slices" : "orchestration";

const blank = () => ({ items: 0, planning: 0, orchestration: 0, builder: 0, slices: 0 });
const finish = (t: ReturnType<typeof blank>) => {
  const w = PARTS.reduce((n, p) => n + t[p], 0);
  return { ...t, weighted: w, perItem: t.items ? w / t.items : null };
};

const NO_HOURS = { byClass: { feature: 0, design: 0, fix: 0, hotfix: 0 } };
const perHour = (items: number, hours: number) => (hours > 0 ? items / hours : null);

export function costPerItem({
  rows,
  landed,
  itemTopic,
  kinds,
  hours = NO_HOURS,
  prices = PRICES,
}: {
  rows: CostRow[];
  landed: { day: string; ids: string[]; types?: Record<string, LandType> }[];
  itemTopic: Record<string, string>;
  kinds: Record<string, Kind>;
  hours?: Hours;
  prices?: typeof PRICES;
}) {
  const kindOf = (topic: string | undefined): Kind =>
    !topic ? "feature" : kinds[topic] || (/^fixes-/.test(topic) ? "fix" : "feature");
  const rowKind = (r: CostRow): ItemKind =>
    !r.kind ? kindOf(r.topic) : r.kind === "hotfix" || r.kind === "side" ? r.kind : "standing-session";
  // "<day> <kind>" → its sums
  const cells = new Map<string, ReturnType<typeof blank>>();
  const cell = (day: string, kind: ItemKind) => {
    const key = `${day} ${kind}`;
    if (!cells.has(key)) cells.set(key, blank());
    return cells.get(key) as ReturnType<typeof blank>;
  };
  const unpriced = new Set();
  let standing = 0;
  for (const r of rows) {
    if (!r.at) continue;
    if (!priceOf(r.model, prices)) unpriced.add(r.model);
    const w = weighted(r, prices);
    cell(dayOf(r.at), rowKind(r))[partOf(r.line)] += w;
    if (r.kind && STANDING.has(r.kind)) standing += w;
  }
  let featureItems = 0;
  let fixItems = 0;
  for (const { day, ids, types = {} } of landed)
    for (const id of ids) {
      const topic = itemTopic[id];
      const kind = topic ? kindOf(topic) : types[id] === "fix" ? "fix" : "feature";
      cell(day, kind).items++;
      if (kind === "fix") fixItems++;
      else featureItems++;
    }
  const total = blank();
  const days = [...cells.entries()]
    .map(([key, t]) => {
      const [day = "", kind = "feature"] = key.split(" ");
      total.items += t.items;
      for (const p of PARTS) total[p] += t[p];
      return { day, kind: kind as ItemKind, ...finish(t) };
    })
    .sort((a, b) =>
      a.day < b.day ? -1 : a.day > b.day ? 1 : ITEM_KINDS.indexOf(a.kind) - ITEM_KINDS.indexOf(b.kind),
    );
  const done = finish(total);
  const { feature, design, fix, hotfix } = hours.byClass;
  const review = {
    featureItems,
    featureHours: feature + design,
    featurePerHour: perHour(featureItems, feature + design),
    fixItems,
    fixHours: fix + hotfix,
    fixPerHour: perHour(fixItems, fix + hotfix),
    weighted: done.weighted,
    withoutStanding: done.weighted - standing,
  };
  return { days, total: done, review, unpriced: [...unpriced].sort() };
}

const m = (v: number) => `${(v / 1e6).toFixed(2)}M`;
const figures = (t: ReturnType<typeof finish>) =>
  `${t.items} item${t.items === 1 ? "" : "s"}, ${m(t.weighted)} weighted (${PARTS.map((p) => `${p} ${m(t[p])}`).join(", ")})${t.perItem === null ? "" : `, ${m(t.perItem)} per item`}`;

const h = (v: number) => v.toFixed(2);
const rate = (v: number | null) => (v === null ? "—" : h(v));
const items = (n: number) => `${n} item${n === 1 ? "" : "s"}`;

/** The report: a line per day and kind, the review, the total, and the unpriced models. */
export function formatItems(r: ReturnType<typeof costPerItem>) {
  if (!r.days.length) return "cost: no dated rows or landings in that range";
  const v = r.review;
  const lines = r.days.map((d) => `${d.day} ${d.kind}: ${figures(d)}`);
  lines.push(
    `review, feature+design: ${items(v.featureItems)} in ${h(v.featureHours)} working lane-hours, ${rate(v.featurePerHour)} per hour`,
    `review, fix: ${items(v.fixItems)} in ${h(v.fixHours)} fix hours (fix topics and hotfixes), ${rate(v.fixPerHour)} per hour`,
    `review, spend: ${m(v.weighted)} weighted, ${m(v.withoutStanding)} without standing sessions`,
  );
  lines.push(`total: ${figures(r.total)}`);
  if (r.unpriced.length) lines.push(`unpriced (raw tokens): ${r.unpriced.join(", ")}`);
  lines.push(
    `Weighted tokens: priced as ${BASE_MODEL} input tokens; a day's spend over that day's landings.`,
  );
  return lines.join("\n");
}

/** No churn: a topic with spend the logs never name. */
const noChurn = (): Churn => ({
  checks: { runs: 0, test: 0, budget: 0, silence: 0, time: 0, flaky: 0 },
  landings: { runs: 0, refused: 0, flakeReruns: 0 },
  ci: { runs: 0, red: 0, reruns: 0 },
});

/** Each topic's weighted spend beside its churn, highest spend first (then by name). */
export function topicChurn({
  rows,
  churn,
  prices = PRICES,
}: {
  rows: CostRow[];
  churn: Record<string, Churn>;
  prices?: typeof PRICES;
}): ({ topic: string; weighted: number } & Churn)[] {
  const spend = new Map<string, number>();
  for (const r of rows)
    if (r.topic && r.at) spend.set(r.topic, (spend.get(r.topic) ?? 0) + weighted(r, prices));
  const topics = new Set([...spend.keys(), ...Object.keys(churn)]);
  return [...topics]
    .map((topic) => ({ topic, weighted: spend.get(topic) ?? 0, ...(churn[topic] ?? noChurn()) }))
    .sort((a, b) => b.weighted - a.weighted || (a.topic < b.topic ? -1 : a.topic > b.topic ? 1 : 0));
}

/** The topic lines under a `by topic` line; none for an empty list. */
export function formatTopicChurn(list: ReturnType<typeof topicChurn>) {
  if (!list.length) return [];
  return [
    "by topic",
    ...list.map(
      ({ topic, weighted: w, checks: c, landings: l, ci }) =>
        `${topic}: ${m(w)} weighted; checks ${c.runs} (test ${c.test}, budget ${c.budget}, silence ${c.silence}, time ${c.time}), flaky ${c.flaky}; landings ${l.runs}, refused ${l.refused}, flake reruns ${l.flakeReruns}; CI runs ${ci.runs}, red ${ci.red}, reruns ${ci.reruns}`,
    ),
  ];
}
