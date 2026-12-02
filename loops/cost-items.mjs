// Weighted tokens per landed item per day (RISA-1543), for `risa cost --items`: did a
// change make items cheaper?
//
//   - weighted(row, prices): a cost row's price at token-price.mjs's PRICES (the 1-hour
//     part of its cache write at write1h, the rest at write5m) over Opus 5.5's input price
//     per token: one Opus 5.5 input token weighs 1. A model PRICES doesn't know counts its
//     raw tokens (costPerItem lists it as unpriced).
//   - landedByDay(repo, trunk, { since, until }): the distinct backlog ids in feat and fix
//     subjects on the trunk's first-parent history, each on the UTC day (the committer's)
//     of the last such commit naming it; the range (UTC days, inclusive) keeps the days
//     in it. [{ day, ids }] by day.
//   - topicKinds(...texts): each registry row's kind, from the backlog's and the archive's
//     registries (parseRegistry): `standing` → fix, `design` → design, else feature.
//   - itemTopics(items): each backlog item's topic (its `prd`), by id.
//   - costPerItem({ rows, landed, itemTopic, kinds, prices }): pure. Per UTC day and kind
//     (a row's by its topic, a landed item's by its item's topic; a topic the registry
//     doesn't name is a feature): the items landed, the weighted tokens of planning,
//     orchestration and slices, their total, and the total per item (null with no items).
//     A day's spend is set against that day's landings; an undated row is in no day and
//     in no total. Also the total over the days, and the unpriced models.
//   - formatItems(result): the text report, a line per day and kind, then the total.
import { execFileSync } from "node:child_process";

import { parseRegistry } from "../backlog/registry.mjs";
import { backlogIds } from "./config.mjs";
import { PRICES, priceOf } from "./token-price.mjs";

/** The model whose input price per token is a weighted token's. */
export const BASE_MODEL = "claude-opus-5-5";
/** The kinds, in report order. */
export const ITEM_KINDS = /** @type {const} */ (["fix", "design", "feature"]);
/** A line's part of the split. */
const PARTS = /** @type {const} */ (["planning", "orchestration", "slices"]);

/**
 * @typedef {{ model: string, input?: number, output?: number, cacheRead?: number,
 *   cacheWrite?: number, cacheWrite1h?: number, line?: string, topic?: string,
 *   at?: string | null }} CostRow
 * @typedef {"fix" | "design" | "feature"} Kind
 */

const n = (/** @type {unknown} */ v) => (typeof v === "number" && v > 0 ? v : 0);

/** ROW's weighted tokens; an unpriced model's raw tokens. @param {CostRow} row */
export function weighted(row, prices = PRICES) {
  const p = priceOf(row.model, prices);
  const base = priceOf(BASE_MODEL, prices) ?? PRICES[BASE_MODEL];
  const write1h = Math.min(n(row.cacheWrite1h), n(row.cacheWrite));
  const write5m = n(row.cacheWrite) - write1h;
  if (!p) return n(row.input) + n(row.output) + n(row.cacheRead) + n(row.cacheWrite);
  return (
    (n(row.input) * p.input +
      n(row.output) * p.output +
      write5m * p.write5m +
      write1h * p.write1h +
      n(row.cacheRead) * p.read) /
    base.input
  );
}

const dayOf = (/** @type {string} */ t) => new Date(Date.parse(t)).toISOString().slice(0, 10);
const FEAT_FIX = /^(?:feat|fix)(?:\([^)]*\))?!?:/;

/**
 * @param {string} repo @param {string} trunk
 * @param {{ since?: string, until?: string, ids?: ReturnType<typeof backlogIds> }} [opts]
 * @returns {{ day: string, ids: string[] }[]}
 */
export function landedByDay(repo, trunk, { since, until, ids = backlogIds() } = {}) {
  const find = new RegExp(ids.lookupPattern, "gi");
  const out = execFileSync("git", ["-C", repo, "log", "--first-parent", "--format=%cI%x09%s", trunk, "--"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 64 * 1024 * 1024,
  });
  /** @type {Map<string, string>} id → its day: the newest feat or fix commit's (log is newest first) */
  const last = new Map();
  for (const line of out.split("\n")) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const subject = line.slice(tab + 1);
    if (!FEAT_FIX.test(subject)) continue;
    const day = dayOf(line.slice(0, tab));
    for (const m of subject.matchAll(find)) {
      const id = ids.normalize(m[0]);
      if (!last.has(id)) last.set(id, day);
    }
  }
  /** @type {Map<string, string[]>} */
  const byDay = new Map();
  for (const [id, day] of last) {
    if ((since && day < since) || (until && day > until)) continue;
    byDay.set(day, [...(byDay.get(day) ?? []), id]);
  }
  return [...byDay.keys()].sort().map((day) => ({ day, ids: (byDay.get(day) ?? []).sort() }));
}

/**
 * Each registry row's kind, from TEXTS (the backlog's, the archive's; a later one's row wins).
 * @param {...(string | null | undefined)} texts @returns {Record<string, Kind>}
 */
export function topicKinds(...texts) {
  /** @type {Record<string, Kind>} */
  const kinds = {};
  for (const text of texts) {
    if (!text) continue;
    const reg = parseRegistry(text);
    if (reg.format !== "new") continue;
    for (const r of reg.rows)
      kinds[r.topic] = r.flags.includes("standing")
        ? "fix"
        : r.flags.includes("design")
          ? "design"
          : "feature";
  }
  return kinds;
}

/**
 * Each item's topic by its id (normalized), from backlog ITEMS (format.mjs parse).
 * @param {{ id: string, prd?: string }[]} items @param {ReturnType<typeof backlogIds>} [ids]
 * @returns {Record<string, string>}
 */
export function itemTopics(items, ids = backlogIds()) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const it of items) if (it.prd) out[ids.normalize(it.id)] = it.prd;
  return out;
}

const partOf = (/** @type {string | undefined} */ line) =>
  line === "planning" ? "planning" : /^slice\b/.test(line ?? "") ? "slices" : "orchestration";

const blank = () => ({ items: 0, planning: 0, orchestration: 0, slices: 0 });
/** @param {ReturnType<typeof blank>} t */
const finish = (t) => {
  const w = t.planning + t.orchestration + t.slices;
  return { ...t, weighted: w, perItem: t.items ? w / t.items : null };
};

/**
 * @param {{ rows: CostRow[], landed: { day: string, ids: string[] }[],
 *   itemTopic: Record<string, string>, kinds: Record<string, Kind>, prices?: typeof PRICES }} input
 */
export function costPerItem({ rows, landed, itemTopic, kinds, prices = PRICES }) {
  const kindOf = (/** @type {string | undefined} */ topic) => (topic && kinds[topic]) || "feature";
  /** @type {Map<string, ReturnType<typeof blank>>} "<day> <kind>" → its sums */
  const cells = new Map();
  const cell = (/** @type {string} */ day, /** @type {Kind} */ kind) => {
    const key = `${day} ${kind}`;
    if (!cells.has(key)) cells.set(key, blank());
    return /** @type {ReturnType<typeof blank>} */ (cells.get(key));
  };
  const unpriced = new Set();
  for (const r of rows) {
    if (!r.at) continue;
    if (!priceOf(r.model, prices)) unpriced.add(r.model);
    cell(dayOf(r.at), kindOf(r.topic))[partOf(r.line)] += weighted(r, prices);
  }
  for (const { day, ids } of landed) for (const id of ids) cell(day, kindOf(itemTopic[id])).items++;
  const total = blank();
  const days = [...cells.entries()]
    .map(([key, t]) => {
      const [day = "", kind = "feature"] = key.split(" ");
      total.items += t.items;
      for (const p of PARTS) total[p] += t[p];
      return { day, kind: /** @type {Kind} */ (kind), ...finish(t) };
    })
    .sort((a, b) =>
      a.day < b.day ? -1 : a.day > b.day ? 1 : ITEM_KINDS.indexOf(a.kind) - ITEM_KINDS.indexOf(b.kind),
    );
  return { days, total: finish(total), unpriced: [...unpriced].sort() };
}

const m = (/** @type {number} */ v) => `${(v / 1e6).toFixed(2)}M`;
/** @param {ReturnType<typeof finish>} t */
const figures = (t) =>
  `${t.items} item${t.items === 1 ? "" : "s"}, ${m(t.weighted)} weighted (planning ${m(t.planning)}, orchestration ${m(t.orchestration)}, slices ${m(t.slices)})${t.perItem === null ? "" : `, ${m(t.perItem)} per item`}`;

/** The report: a line per day and kind, the total, and the unpriced models. @param {ReturnType<typeof costPerItem>} r */
export function formatItems(r) {
  if (!r.days.length) return "cost: no dated rows or landings in that range";
  const lines = r.days.map((d) => `${d.day} ${d.kind}: ${figures(d)}`);
  lines.push(`total: ${figures(r.total)}`);
  if (r.unpriced.length) lines.push(`unpriced (raw tokens): ${r.unpriced.join(", ")}`);
  lines.push(
    `Weighted tokens: priced as ${BASE_MODEL} input tokens; a day's spend over that day's landings.`,
  );
  return lines.join("\n");
}
