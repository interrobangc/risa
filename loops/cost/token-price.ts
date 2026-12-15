// Token use priced by model and cache kind (RISA-883). Token counts hide cost: cache
// writes are a few percent of the tokens a session uses but a large share of what it
// costs. This reads Claude Code's JSONL transcripts (a config folder's `projects/`,
// as host.ts's claudeProjects finds it) and prices every assistant reply's usage by
// its model and by kind (input, output, cache write, cache read), before and after a
// cutoff date, with the totals and the change.
//
//   node loops/cost/token-price.ts --since <date> --cutoff <date> [--dir <projects folder>]
//   node loops/cost/token-price.ts --weights [--json]
//
// Replies from SINCE up to CUTOFF are "before", from CUTOFF on "after". A reply
// Claude Code wrote over several lines (one per content block) counts once, by its
// message id. A model the table doesn't price is counted in tokens and listed as
// unpriced. Not loops/cost* (RISA-560's): this is a one-off reading, no command.
//
// This is also the one weighting (RISA-1666): weightedTokens prices a row at PRICES over
// BASE_MODEL's input price, and `--weights` prints each model's kinds as fractions of
// it. `risa cost` weighs this way, and any analysis takes its weights from here, never a
// ratio of its own.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { claudeProjects } from "../config/host.ts";
import { isMain } from "../shared/is-main.mjs";

/** One model's prices: US dollars per million tokens, by kind. */
export type Price = { input: number; output: number; write5m: number; write1h: number; read: number };

/** A price table: model id to its prices. */
export type Prices = Record<string, Price>;

/** A row to weigh: a model and its token counts (the 1-hour cache write a part of cacheWrite). */
export type WeightRow = {
  model: string;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  cacheWrite1h?: number;
};

/** One assistant reply's use: when, its model and its tokens. */
export type Use = { at: number; model: string; tokens: ReturnType<typeof tokensOf> };

/** When PRICES was read: Anthropic's published pricing page (platform.claude.com/docs/en/about-claude/pricing). */
export const PRICES_READ = "2026-12-05";

/** When PRICES' OpenAI rows were read: OpenAI's published pricing page (developers.openai.com/api/docs/pricing). */
export const OPENAI_PRICES_READ = "2026-12-14";

/** OpenAI's Standard-tier prices (input, cached input, output) as a Price: no cache write is billed. */
const openai = (input: number, read: number, output: number): Price => ({
  input,
  output,
  write5m: input,
  write1h: input,
  read,
});

/**
 * US dollars per million tokens, Anthropic first-party rates: input, output, a
 * 5-minute and a 1-hour cache write, a cache read. Haiku 5.5 is its rate card for
 * prompts of 100K tokens or fewer. A dated id (claude-opus-4-5-20251101) prices as
 * its longest key prefix. The retired Opus 4 and Sonnet 4 are keyed by their dated ids,
 * so that an unknown claude-opus-4-n never prices as Opus 4 by prefix.
 */
export const PRICES: Prices = {
  "claude-fable-5-2": { input: 8, output: 40, write5m: 10, write1h: 16, read: 0.2 },
  "claude-mythos-5-2": { input: 8, output: 40, write5m: 10, write1h: 16, read: 0.2 },
  "claude-fable-5-1": { input: 10, output: 50, write5m: 12.5, write1h: 20, read: 0.25 },
  "claude-mythos-5-1": { input: 10, output: 50, write5m: 12.5, write1h: 20, read: 0.25 },
  "claude-fable-5": { input: 10, output: 50, write5m: 12.5, write1h: 20, read: 1 },
  "claude-mythos-5": { input: 10, output: 50, write5m: 12.5, write1h: 20, read: 1 },
  "claude-opus-5-5": { input: 4, output: 20, write5m: 5, write1h: 8, read: 0.2 },
  "claude-opus-5": { input: 5, output: 25, write5m: 6.25, write1h: 10, read: 0.5 },
  "claude-opus-4-8": { input: 5, output: 25, write5m: 6.25, write1h: 10, read: 0.5 },
  "claude-opus-4-7": { input: 5, output: 25, write5m: 6.25, write1h: 10, read: 0.5 },
  "claude-opus-4-6": { input: 5, output: 25, write5m: 6.25, write1h: 10, read: 0.5 },
  "claude-opus-4-5": { input: 5, output: 25, write5m: 6.25, write1h: 10, read: 0.5 },
  "claude-opus-4-1": { input: 15, output: 75, write5m: 18.75, write1h: 30, read: 1.5 },
  "claude-opus-4-20250514": { input: 15, output: 75, write5m: 18.75, write1h: 30, read: 1.5 },
  "claude-sonnet-5-5": { input: 2, output: 10, write5m: 2.5, write1h: 4, read: 0.1 },
  "claude-sonnet-5": { input: 2, output: 10, write5m: 2.5, write1h: 4, read: 0.2 },
  "claude-sonnet-4-6": { input: 3, output: 15, write5m: 3.75, write1h: 6, read: 0.3 },
  "claude-sonnet-4-5": { input: 3, output: 15, write5m: 3.75, write1h: 6, read: 0.3 },
  "claude-sonnet-4-20250514": { input: 3, output: 15, write5m: 3.75, write1h: 6, read: 0.3 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, write5m: 0.125, write1h: 0.2, read: 0.01 },
  "claude-haiku-4-5": { input: 1, output: 5, write5m: 1.25, write1h: 2, read: 0.1 },
  // The GPT models Codex runs on, OpenAI's Standard tier read OPENAI_PRICES_READ (short-context
  // rates where two are given). A pro model has no cached-input price: its cached input is input.
  // Matched exactly (priceOf): a variant not listed here is unpriced, never its base's rate.
  "gpt-5.6-sol": openai(5, 0.5, 30),
  "gpt-5.6-terra": openai(2, 0.2, 12),
  "gpt-5.6-luna": openai(0.2, 0.02, 1.2),
  "gpt-5.5": openai(5, 0.5, 30),
  "gpt-5.5-pro": openai(30, 30, 180),
  "gpt-5.4": openai(2.5, 0.25, 15),
  "gpt-5.4-pro": openai(30, 30, 180),
  "gpt-5.4-mini": openai(0.75, 0.075, 4.5),
  "gpt-5.4-nano": openai(0.2, 0.02, 1.25),
  "gpt-5.3-codex": openai(1.75, 0.175, 14),
  "gpt-5.2": openai(1.75, 0.175, 14),
  "gpt-5.2-pro": openai(21, 21, 168),
  "gpt-5.1": openai(1.25, 0.125, 10),
};

/** The model whose input price per token is a weighted token's. */
export const BASE_MODEL = "claude-opus-5-5";

const pos = (v: unknown) => (typeof v === "number" && v > 0 ? v : 0);

/**
 * ROW's weighted tokens: its price at PRICES (the 1-hour part of its cache write at
 * write1h, the rest at write5m) over BASE_MODEL's input price, so one Opus 5.5 input
 * token weighs 1; a model PRICES doesn't know is a plain sum of its tokens.
 */
export function weightedTokens(row: WeightRow, prices: Prices = PRICES) {
  const p = priceOf(row.model, prices);
  const base = priceOf(BASE_MODEL, prices) ?? PRICES[BASE_MODEL];
  const write1h = Math.min(pos(row.cacheWrite1h), pos(row.cacheWrite));
  const write5m = pos(row.cacheWrite) - write1h;
  if (!p) return pos(row.input) + pos(row.output) + pos(row.cacheRead) + pos(row.cacheWrite);
  return (
    (pos(row.input) * p.input +
      pos(row.output) * p.output +
      write5m * p.write5m +
      write1h * p.write1h +
      pos(row.cacheRead) * p.read) /
    base.input
  );
}

/** The weight kinds, in print order. */
const WEIGHT_KINDS = ["input", "output", "write5m", "write1h", "read"] as const;

/** One model's weights: each kind's price over BASE_MODEL's input price. */
export type Weights = Record<(typeof WEIGHT_KINDS)[number], number>;

/** Per model in PRICES: each kind's weight, its price over BASE_MODEL's input price. */
export function weights(prices: Prices = PRICES) {
  const base = priceOf(BASE_MODEL, prices) ?? PRICES[BASE_MODEL];
  const out: Record<string, Weights> = {};
  for (const [model, p] of Object.entries(prices))
    out[model] = Object.fromEntries(WEIGHT_KINDS.map((k) => [k, p[k] / base.input])) as Weights;
  return out;
}

/** The weights as text: a header, then one line per model. */
export function formatWeights(w = weights()) {
  const num = (v: number) => String(Number(v.toFixed(4)));
  const rows = [["model", ...WEIGHT_KINDS]];
  for (const [model, k] of Object.entries(w)) rows.push([model, ...WEIGHT_KINDS.map((x) => num(k[x]))]);
  return [
    `Weighted tokens: each kind's price over ${BASE_MODEL} input (prices read ${PRICES_READ}, OpenAI's ${OPENAI_PRICES_READ}).`,
    table(rows),
  ].join("\n");
}

/** The kinds a reading reports, in order. */
export const KINDS = ["input", "output", "cacheWrite", "cacheRead"] as const;
const KIND_NAMES = { input: "input", output: "output", cacheWrite: "cache write", cacheRead: "cache read" };
const DAY_MS = 86_400_000;

/**
 * MODEL's prices: its own row, else the longest Claude key it starts with (a dated id,
 * claude-haiku-4-5-20251001); null when none. An OpenAI model matches only its own row: its
 * variants (gpt-5.1-codex-mini) are priced apart, so an unlisted one fails as unpriced.
 */
export function priceOf(model: string, prices: Prices = PRICES): Price | null {
  if (prices[model]) return prices[model];
  const key = Object.keys(prices)
    .filter((k) => k.startsWith("claude-") && model.startsWith(`${k}-`))
    .sort((a, b) => b.length - a.length)[0];
  return key ? prices[key] : null;
}

/**
 * The sorted model ids of ROWS that have tokens PRICES can't price (priceOf null). A row
 * with no tokens (Claude Code's own `<synthetic>`) never counts. `risa cost` fails on any.
 */
export function unpricedModels(rows: Omit<WeightRow, "cacheWrite1h">[], prices: Prices = PRICES) {
  const out = new Set();
  for (const r of rows) {
    const tokens = pos(r.input) + pos(r.output) + pos(r.cacheRead) + pos(r.cacheWrite);
    if (tokens > 0 && !priceOf(r.model, prices)) out.add(r.model);
  }
  return [...out].sort();
}

/**
 * One reply's usage as tokens: input, output, the two cache writes (an unsplit
 * cache_creation_input_tokens counts as 5-minute, Claude Code's default), cache read.
 */
export function tokensOf(usage: any) {
  const n = (v: unknown) => (typeof v === "number" && v > 0 ? v : 0);
  const split = usage.cache_creation;
  const write1h = n(split?.ephemeral_1h_input_tokens);
  const write5m = split ? n(split.ephemeral_5m_input_tokens) : n(usage.cache_creation_input_tokens);
  return {
    input: n(usage.input_tokens),
    output: n(usage.output_tokens),
    write5m,
    write1h,
    read: n(usage.cache_read_input_tokens),
  };
}

/** Every .jsonl file under DIR (a session's subagents folder too). */
function transcripts(dir: string, sinceMs: number) {
  const out: string[] = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const path = join(dir, e.name);
    if (e.isDirectory()) out.push(...transcripts(path, sinceMs));
    else if (e.name.endsWith(".jsonl") && statSync(path).mtimeMs >= sinceMs) out.push(path);
  }
  return out;
}

/**
 * The assistant replies in the transcripts under DIR from SINCE (ms) on: { at, model,
 * tokens }, one per message id.
 */
export function readUses(dir: string, { since = 0 } = {}) {
  const uses = new Map<string, Use>();
  let anon = 0;
  for (const file of transcripts(dir, since)) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.includes('"usage"')) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      const msg = entry?.message;
      if (entry?.type !== "assistant" || !msg?.usage || typeof msg.model !== "string") continue;
      if (msg.model.startsWith("<")) continue; // <synthetic>: Claude Code's own, not billed
      const at = Date.parse(entry.timestamp);
      if (!Number.isFinite(at) || at < since) continue;
      const id = msg.id ?? entry.requestId ?? `anon-${anon++}`;
      uses.set(id, { at, model: msg.model, tokens: tokensOf(msg.usage) });
    }
  }
  return [...uses.values()];
}

const emptyKinds = () => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0 });

/**
 * USES split at CUTOFF (ms) and summed: for each period, per model and in total,
 * tokens and dollars by kind; unpriced models' tokens are kept, their dollars 0.
 */
export function tally(uses: Use[], { cutoff, prices = PRICES }: { cutoff: number; prices?: Prices }) {
  const period = () => ({
    models: {} as Record<
      string,
      { priced: boolean; tokens: Record<string, number>; cost: Record<string, number> }
    >,
    tokens: emptyKinds(),
    cost: emptyKinds(),
    replies: 0,
  });
  const out = { before: period(), after: period() };
  for (const u of uses) {
    const p = u.at < cutoff ? out.before : out.after;
    const price = priceOf(u.model, prices);
    const m = (p.models[u.model] ??= { priced: !!price, tokens: emptyKinds(), cost: emptyKinds() });
    const t = u.tokens;
    const tokens = { input: t.input, output: t.output, cacheWrite: t.write5m + t.write1h, cacheRead: t.read };
    const cost = price
      ? {
          input: (t.input * price.input) / 1e6,
          output: (t.output * price.output) / 1e6,
          cacheWrite: (t.write5m * price.write5m + t.write1h * price.write1h) / 1e6,
          cacheRead: (t.read * price.read) / 1e6,
        }
      : emptyKinds();
    for (const k of KINDS) {
      m.tokens[k] += tokens[k];
      m.cost[k] += cost[k];
      p.tokens[k] += tokens[k];
      p.cost[k] += cost[k];
    }
    p.replies++;
  }
  return out;
}

const sum = (kinds: Record<string, number>) => KINDS.reduce((s, k) => s + kinds[k], 0);
const usd = (v: number) => `$${v.toFixed(2)}`;
const pct = (part: number, whole: number) => (whole ? `${((100 * part) / whole).toFixed(1)}%` : "-");
const change = (a: number, b: number) =>
  a ? `${b >= a ? "+" : ""}${((100 * (b - a)) / a).toFixed(1)}%` : "-";
const mtok = (v: number) => `${(v / 1e6).toFixed(2)}M`;

/** Fixed-width rows, the first column left-aligned. */
function table(rows: string[][]) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows
    .map((r) => r.map((c, i) => (i ? c.padStart(widths[i]) : c.padEnd(widths[i]))).join("  "))
    .join("\n");
}

/** The report: each period by model and by kind, then the change, totals and per day. */
export function format(
  t: ReturnType<typeof tally>,
  { since, cutoff, now }: { since: number; cutoff: number; now: number },
) {
  const days = { before: (cutoff - since) / DAY_MS, after: Math.max(now - cutoff, 0) / DAY_MS };
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const lines = [`Prices read ${PRICES_READ} (US$ per million tokens, first-party rates).`];
  for (const name of ["before", "after"] as const) {
    const p = t[name];
    const span = name === "before" ? `${day(since)} to ${day(cutoff)}` : `${day(cutoff)} on`;
    lines.push("", `${name} (${span}, ${days[name].toFixed(1)} days, ${p.replies} replies)`);
    const rows = [["model", ...KINDS.map((k) => KIND_NAMES[k]), "total"]];
    for (const [model, m] of Object.entries(p.models).sort((a, b) => sum(b[1].cost) - sum(a[1].cost)))
      rows.push(
        m.priced
          ? [model, ...KINDS.map((k) => usd(m.cost[k])), usd(sum(m.cost))]
          : [`${model} (unpriced)`, ...KINDS.map((k) => mtok(m.tokens[k])), "-"],
      );
    rows.push(["all", ...KINDS.map((k) => usd(p.cost[k])), usd(sum(p.cost))]);
    rows.push(["tokens", ...KINDS.map((k) => mtok(p.tokens[k])), mtok(sum(p.tokens))]);
    rows.push(["share of tokens", ...KINDS.map((k) => pct(p.tokens[k], sum(p.tokens))), ""]);
    rows.push(["share of cost", ...KINDS.map((k) => pct(p.cost[k], sum(p.cost))), ""]);
    lines.push(table(rows));
  }
  const perDay = (v: number, d: number) => (d > 0 ? v / d : 0);
  const rows = [["change", ...KINDS.map((k) => KIND_NAMES[k]), "total"]];
  const b = t.before.cost;
  const a = t.after.cost;
  rows.push(["before", ...KINDS.map((k) => usd(b[k])), usd(sum(b))]);
  rows.push(["after", ...KINDS.map((k) => usd(a[k])), usd(sum(a))]);
  rows.push(["change", ...KINDS.map((k) => change(b[k], a[k])), change(sum(b), sum(a))]);
  const bd = (v: number) => perDay(v, days.before);
  const ad = (v: number) => perDay(v, days.after);
  rows.push(["before per day", ...KINDS.map((k) => usd(bd(b[k]))), usd(bd(sum(b)))]);
  rows.push(["after per day", ...KINDS.map((k) => usd(ad(a[k]))), usd(ad(sum(a)))]);
  rows.push([
    "change per day",
    ...KINDS.map((k) => change(bd(b[k]), ad(a[k]))),
    change(bd(sum(b)), ad(sum(a))),
  ]);
  lines.push("", table(rows));
  return lines.join("\n");
}

/**
 * ARGS parsed: { since, cutoff, dir } (ms, ms, a folder), or { weights: true, json }
 * for `--weights [--json]`; throws with the usage.
 */
export function parseArgs(
  args: string[],
  env = process.env,
):
  | { weights: true; json: boolean; since?: never; cutoff?: never; dir?: never }
  | { weights?: false; json?: never; since: number; cutoff: number; dir: string } {
  const usage =
    "usage: node loops/cost/token-price.ts --since <date> --cutoff <date> [--dir <projects folder>]\n" +
    "       node loops/cost/token-price.ts --weights [--json]";
  if (args[0] === "--weights") {
    const rest = args.slice(1);
    if (rest.some((a) => a !== "--json"))
      throw new Error(`token-price: unknown argument ${rest.find((a) => a !== "--json")}\n${usage}`);
    return { weights: true, json: rest.includes("--json") };
  }
  const got: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i].replace(/^--/, "");
    if (!["since", "cutoff", "dir"].includes(flag) || args[i + 1] === undefined)
      throw new Error(`token-price: unknown argument ${args[i]}\n${usage}`);
    got[flag] = args[++i];
  }
  const since = Date.parse(got.since);
  const cutoff = Date.parse(got.cutoff);
  if (!Number.isFinite(since) || !Number.isFinite(cutoff))
    throw new Error(`token-price: needs two dates\n${usage}`);
  if (cutoff <= since) throw new Error("token-price: the cutoff must be after --since");
  return { since, cutoff, dir: got.dir || claudeProjects(env) };
}

if (isMain(import.meta.url)) {
  try {
    const parsed = parseArgs(process.argv.slice(2));
    if (parsed.weights) {
      console.log(parsed.json ? JSON.stringify(weights(), null, 2) : formatWeights());
      process.exit(0);
    } else {
      const { since, cutoff, dir } = parsed;
      const now = Date.now();
      console.log(format(tally(readUses(dir, { since }), { cutoff }), { since, cutoff, now }));
    }
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
