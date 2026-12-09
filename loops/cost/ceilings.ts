// The size and speed numbers RISA-2885 turned into warnings, for `risa cost report`
// (RISA-2923): each generic role doc's bytes against its budget (loops/docs-budget.mjs's
// BUDGETS), each CI test tier's seconds against its ceiling (ci/test-times.json, read by
// ci/test-times.mjs's readTable, the tier totals by its tierMap and tierTotals over the
// checkout's `vitest list`), and the prompt lengths. Reads only: the table and the prompt
// ceilings are never written here. A measure that can't be read is listed with its
// reason (`why`) and null numbers, never as zero.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUDGETS } from "../docs-budget.mjs";
import { TABLE_FILE, readTable, tierMap, tierTotals } from "../../ci/test-times.mjs";

export type Measure = {
  kind: "doc-bytes" | "tier-seconds" | "prompt-length";
  name: string;
  value: number | null;
  ceiling: number | null;
  /** null when the value or the ceiling is unknown */
  over: boolean | null;
  /** why the value or the ceiling is unknown */
  why?: string;
};

export type VitestList = () => { ok: boolean; out: string };

const DOCS = join(dirname(fileURLToPath(import.meta.url)), "..", "docs");
const LIST_ARGS = ["exec", "vitest", "list", "--filesOnly", "--json"];
/** Where the prompt ceilings live: assertions in a test file, which no report reads. */
const PROMPT_WHY = "the prompt length ceilings live only in loops/prompt-rules.test.mjs's assertions";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

const measure = (
  kind: Measure["kind"],
  name: string,
  value: number | null,
  ceiling: number | null,
  why = "",
) => ({
  kind,
  name,
  value,
  ceiling,
  over: value === null || ceiling === null ? null : value > ceiling,
  ...(why ? { why } : {}),
});

/** Each role doc in DIR against BUDGET; an unreadable folder is one unknown measure. */
export function docMeasures(dir: string = DOCS, budgets: Record<string, number> = BUDGETS): Measure[] {
  let names: string[];
  try {
    names = readdirSync(dir)
      .filter((f) => f.endsWith(".md"))
      .sort();
  } catch (e) {
    return [measure("doc-bytes", dir, null, null, `can't read the role docs: ${message(e)}`)];
  }
  return names.map((name) => {
    const budget = budgets[name];
    let bytes: number | null = null;
    let why = "";
    try {
      bytes = statSync(join(dir, name)).size;
    } catch (e) {
      why = `can't read it: ${message(e)}`;
    }
    if (budget === undefined) why ||= "no budget in loops/docs-budget.mjs";
    return measure("doc-bytes", name, bytes, budget ?? null, why);
  });
}

/** The checkout's `vitest list` (the file-to-tier map), as test-times.mjs runs it. */
const vitestIn =
  (root: string): VitestList =>
  () => {
    const r = spawnSync("pnpm", LIST_ARGS, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
      timeout: 120_000,
    });
    return { ok: r.status === 0, out: r.stdout ?? "" };
  };

/**
 * Each tier of ROOT's durations table: its files' seconds summed by the file-to-tier map
 * (VITEST's list) against its ceiling. No table, an unreadable one or one without tiers
 * is one unknown measure; an unreadable map leaves each tier's value unknown.
 */
export function tierMeasures(root: string, vitest: VitestList = vitestIn(root)): Measure[] {
  const path = join(root, TABLE_FILE);
  if (!existsSync(path)) return [measure("tier-seconds", TABLE_FILE, null, null, `no ${TABLE_FILE}`)];
  let table: { files: Record<string, number>; tiers?: Record<string, { ceiling?: number }> };
  try {
    table = readTable(path);
  } catch (e) {
    return [measure("tier-seconds", TABLE_FILE, null, null, `can't read it: ${message(e)}`)];
  }
  const tiers = Object.entries(table.tiers ?? {});
  if (!tiers.length) return [measure("tier-seconds", TABLE_FILE, null, null, `${TABLE_FILE} sets no tiers`)];
  let totals: Record<string, number> | null = null;
  let why = "";
  try {
    const r = vitest();
    if (!r.ok) throw new Error("vitest list failed");
    totals = tierTotals(table.files, tierMap(r.out, root));
  } catch (e) {
    why = `can't read the file-to-tier map: ${message(e)}`;
  }
  return tiers.map(([tier, { ceiling }]) => {
    const total = totals?.[tier];
    const tierWhy =
      why ||
      (total === undefined ? `no file of ${tier} in ${TABLE_FILE}` : "") ||
      (ceiling === undefined ? "no ceiling set" : "");
    return measure("tier-seconds", tier, total ?? null, ceiling ?? null, tierWhy);
  });
}

/** The prompt lengths: unknown until their ceilings leave the test (PROMPT_WHY). */
export const promptMeasures = (): Measure[] => [measure("prompt-length", "prompts", null, null, PROMPT_WHY)];

/** Every measure: the docs (DOCS), ROOT's tiers and the prompts. */
export function ceilings(
  root: string,
  { docs = DOCS, vitest }: { docs?: string; vitest?: VitestList } = {},
): Measure[] {
  return [...docMeasures(docs), ...tierMeasures(root, vitest), ...promptMeasures()];
}

const UNIT = { "doc-bytes": "B", "tier-seconds": "s", "prompt-length": "B" } as const;
const LABEL = { "doc-bytes": "doc", "tier-seconds": "tier", "prompt-length": "prompt" } as const;

/** The report's section: a heading, then a line per measure. */
export function formatCeilings(list: Measure[]): string[] {
  const line = (m: Measure) => {
    const u = UNIT[m.kind];
    const value = m.value === null ? "unknown" : `${m.value} ${u}`;
    const ceiling = m.ceiling === null ? "unknown" : `${m.ceiling} ${u}`;
    const state = m.over === null ? "unknown" : m.over ? "OVER" : "under";
    return `  ${LABEL[m.kind]} ${m.name}: ${value} of ${ceiling}, ${state}${m.why ? ` (${m.why})` : ""}`;
  };
  return ["size and speed ceilings (warnings, RISA-2885):", ...list.map(line)];
}
