#!/usr/bin/env node
// status-trim: keep a plan's _Status_ short by moving finished-wave
// history into plans/<topic>-history.md (B-598). An orchestrator runs it after
// each landing, once the docs are folded, and commits both files.
//
//   node loops/planning/status-trim.ts <topic> [--dry-run] [--base <ref>] [--repo <dir>] [--date YYYY-MM-DD]
//       Moves out of plans/<topic>-plan.md's _Status_:
//         - every hand-off paragraph (its bold lead says hand-off or hand-over)
//           and, for a fixes-<cat> plan, every paragraph led by "Wave <n>" of
//           a landed wave (one at or below the highest landed wave, this trim's
//           or a Wave cell of the history's tables; RISA-1950), but the latest:
//           two leads compare by their dates (then an HH:MM after them) only
//           when both carry one, then by their waves (the one a "Wave <n>" lead
//           leads with, else the highest it names) only when both name one,
//           else the later in the file wins (RISA-1454). A list whose items
//           lead with "**Wave <n>" splits into its items for this, the kept
//           ones rejoining as one list;
//         - for a fixes-<cat> plan, the slice table's rows of landed waves whose
//           slice is done: its merge SHA is in the trunk, or with no SHA its State
//           says merged or no commits. A stopped, asking or in-flight row
//           stays in the table, and the report counts only the moved rows
//           (RISA-1373).
//         - for a fixes-<cat> plan, each "## Slice <n>" section of a landed
//           slice: its row moved, this trim or an earlier one (a row of the
//           history's tables), or with no row anywhere (a hand edit took it out)
//           the trunk has a commit naming it ("feat(<topic>): … (slice <n>, …)",
//           RISA-4721); any other slice with no row is unstarted and
//           stays, whatever its number; the history gets them
//           in slice order, a level deeper, under the trim's section
//           (RISA-2546). A non-fixes plan keeps its slices.
//         - for a fixes-<cat> plan, each landed wave's "## Wave <n>" section with no
//           slice left between it and the next wave's, after the slices (RISA-4721).
//         - a fixes-<cat> plan a builder ran (RISA-4689) holds parts: a table headed
//           Part and the "## Part <n>" sections count as a slice's do, in the one
//           numbering, and a Part row also leaves when its State says landed. A Part
//           table with no row left gets the slice table's header back (the newest in the
//           history, else plan-copy.ts's fixesColumns), so the next orchestrator's rows
//           are trimmed. A non-fixes plan keeps its parts.
//       A list right after a moved paragraph that ends in ":" moves with it.
//       A fixes plan's slice table keeps its header and separator even when
//       every row moves out, and a _Status_ that lost its table (a hand-written
//       idle hand-over, B-807) gets an empty one back, in the history's columns
//       or SLICE_COLUMNS.
//       The landing mode, other paragraphs, lists and open rows stay. The
//       history file gets a "## Trimmed <date>" section at its top (newest
//       first: paragraphs, then the rows in a table of the plan's columns),
//       and _Status_ a one-line pointer to it. Both files go through Prettier,
//       the project's (--repo's node_modules) or else Risa's own; a release
//       install has neither, so they're written unformatted and it says so.
//       A rerun with nothing to move changes nothing.
//       A wave has landed when its rows with a merge SHA all are in --base
//       (default: the configured trunk, branches.trunk, or its origin/ form;
//       RISA-1419) and it has one, or a later wave has. A PR landing merges
//       prd/<topic> into the trunk, so the rows' SHAs (merges into prd/<topic>)
//       are in it once the PR is merged.
//       Waves come from the plan's "## Wave <n>" headings over its "### Slice
//       <n>" ones (or a Wave column). --dry-run prints what would move.
//       Then it reads the doc budget as land does (hooks.ts docBudgetHook, the
//       config's docBudget hook): on the tip (HEAD), or, when the ref (--base, else
//       origin/<trunk> when it resolves, else the trunk) isn't in it, on the tip's
//       merge with the ref, built only to measure (RISA-3212; a conflicting or
//       unbuildable merge reads the tip): its lines name each doc, its size and its
//       budget, and a breach or a hook that didn't run adds a warning, so a doc over
//       its budget shows before the landing queue (RISA-2720). Within budget, or
//       with no hook: no line.
//   node loops/planning/status-trim.ts <topic> --next [--repo <dir>]
//       Prints the next slice number: one past the highest in the plan and
//       its history (headings and table rows), so a trim never reuses one.
//
// Pure parts (trimStatus, nextSlice, statusBytes) take text; the CLI reads and
// writes the files and asks git. `pnpm docs:budget` (doc-budget.mjs) warns
// when a running topic's _Status_ passes STATUS_WARN_BYTES.
import "../config/config-or-exit.ts";
import { fixesColumns, withCopies } from "./plan-copy.ts";
import { planFile } from "./plan-home.ts";
import { branchKinds, configPath, loadConfig, toolCmd } from "../config/config.ts";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import { fenceReader, headingsOf } from "../shared/headings.ts";
import { mergedSlices } from "./slice-fields.ts";
import { statusAt } from "./status.ts";
import { docBudgetHook } from "../config/hooks.ts";
import { loadPrettier } from "../shared/prettier.ts";

/** Past this many bytes, a plan's _Status_ draws a warning. */
export const STATUS_WARN_BYTES = 6 * 1024;

/** A slice's heading; with PARTS (a fixes plan's) a part's too. */
const unitHeading = (parts: boolean) =>
  parts ? /^#{2,4}\s+(?:Slice|Part)\s+(\d+)\b/i : /^#{2,4}\s+Slice\s+(\d+)\b/i;
const WAVE_HEADING = /^##\s+Wave\s+(\d+)\b/i;
/** A fixes plan's slice table columns, when neither the plan nor its history has a table. */
export const SLICE_COLUMNS = ["Slice", "Item", "State", "Merge"];
/** A State of a done slice with no merge SHA: only such a row leaves with its landed wave (RISA-1373). */
const DONE = /^merged\b|\bno commits\b/i;
/** A part's State once its wave is in the trunk (a builder's table only, RISA-4689). */
const PART_LANDED = /^landed\b/i;
const unitSection = (parts: boolean) =>
  parts ? /^##[ \t]+(?:Slice|Part)[ \t]+(\d+)\b/i : /^##[ \t]+Slice[ \t]+(\d+)\b/i;

/**
 * Cut a plan's "## Slice <n>" sections whose number `goes` names out of the text.
 * A section runs to the next "## " heading outside a fence, or the end. With PARTS, its
 * "## Part <n>" sections too.
 */
export function cutSliceSections(
  text: string,
  goes: (n: number) => boolean,
  parts = false,
): { text: string; sections: { n: number; text: string }[] } {
  const lines = text.split("\n");
  const sections: { n: number; text: string }[] = [];
  const kept = [];
  let cur: { n: number; lines: string[] } | null = null;
  const heads = headingsOf(lines);
  const section = unitSection(parts);
  const close = () => {
    if (cur) sections.push({ n: cur.n, text: cur.lines.join("\n").trimEnd() });
    cur = null;
  };
  for (const [i, line] of lines.entries()) {
    if (heads[i] && /^## /.test(line)) {
      close();
      const m = section.exec(line);
      if (m && goes(Number(m[1]))) cur = { n: Number(m[1]), lines: [] };
    }
    if (cur) cur.lines.push(line);
    else kept.push(line);
  }
  close();
  if (!sections.length) return { text, sections };
  // A cut section at the end leaves the blank lines before it: end on one newline.
  const out = kept.join("\n").replace(/\n{3,}/g, (m, i, all) => (i + m.length === all.length ? "\n" : m));
  return { text: out.endsWith("\n") ? out : `${out}\n`, sections: sections.sort((a, b) => a.n - b.n) };
}

/**
 * Cut the "## Wave <n>" sections of waves up to HIGHEST out of the text, but one with a slice's
 * or part's heading still between it and the next wave's.
 */
function cutWaveSections(text: string, highest: number): { text: string; sections: string[] } {
  const lines = text.split("\n");
  const heads = headingsOf(lines);
  const unit = unitHeading(true);
  const at = lines.flatMap((l, i) => (heads[i] && /^## /.test(l) ? [i] : []));
  const isWave = (i: number) => WAVE_HEADING.test(lines[i]!);
  const gone = new Set<number>();
  const sections: string[] = [];
  for (const from of at.filter(isWave)) {
    const next = at.find((i) => i > from && isWave(i)) ?? lines.length;
    const open = lines.slice(from, next).some((l, i) => heads[from + i] && unit.test(l));
    if (open || Number(WAVE_HEADING.exec(lines[from]!)![1]) > highest) continue;
    const to = at.find((i) => i > from) ?? lines.length;
    for (let i = from; i < to; i++) gone.add(i);
    sections.push(lines.slice(from, to).join("\n").trimEnd());
  }
  if (!sections.length) return { text, sections };
  return {
    text: `${lines
      .filter((_, i) => !gone.has(i))
      .join("\n")
      .trimEnd()}\n`,
    sections,
  };
}

/** A moved section a level deeper, so it sits under the history's "## Trimmed" heading. */
const deeper = (section: string) => {
  const lines = section.split("\n");
  const heads = headingsOf(lines);
  return lines.map((l, i) => (heads[i] && /^#{2,5} /.test(l) ? `#${l}` : l)).join("\n");
};

/** The _Status_ section's size in bytes (0 when it has none). */
export function statusBytes(text: string) {
  const at = statusAt(text);
  return at ? Buffer.byteLength(at.body) : 0;
}

/** Blank-line separated blocks; a fenced block stays whole. */
export function splitBlocks(body: string) {
  const blocks = [];
  let cur = [];
  const fenced = fenceReader();
  for (const line of body.split("\n")) {
    if (!fenced(line) && line.trim() === "") {
      if (cur.length) blocks.push(cur.join("\n"));
      cur = [];
    } else cur.push(line);
  }
  if (cur.length) blocks.push(cur.join("\n"));
  return blocks;
}

/** "| a | b |" → ["a", "b"]. */
const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());
const isTable = (b: string) => b.split("\n").every((l) => l.trim().startsWith("|"));
const isList = (b: string) => /^\s*([-*+]|\d+\.)\s/.test(b);
/** A table's first column head is `slice`, or `part` with PARTS. */
const unitHead = (cell: string | undefined, parts: boolean) =>
  (parts ? /^(?:slice|part)$/i : /^slice$/i).test(cell ?? "");
const isSliceTable = (b: string, parts = false) => isTable(b) && unitHead(cells(b.split("\n")[0])[0], parts);
/** A paragraph's bold lead ("**Hand-off (…).**" → "Hand-off (…)."), or "". */
const leadOf = (b: string) => /^\*\*(.+?)\*\*/.exec(b)?.[1] ?? "";
const isHandOff = (lead: string) => /\bhand-?(off|over)\b/i.test(lead);
const isLandingMode = (lead: string) => /landing mode/i.test(lead);
const firstSha = (cell: string) => /\b[0-9a-f]{4,40}\b/.exec(cell)?.[0] ?? null;

/** Every slice (with PARTS, part) number the text names: headings (unless rowsOnly) and rows of their tables. */
function sliceNumbers(text: string, parts: boolean, rowsOnly = false) {
  const heading = unitHeading(parts);
  const out = [];
  let inTable = false;
  const lines = text.split("\n");
  const heads = headingsOf(lines);
  for (const [i, line] of lines.entries()) {
    const h = heads[i] && heading.exec(line);
    if (h && !rowsOnly) out.push(Number(h[1]));
    if (!line.trim().startsWith("|")) {
      inTable = false;
      continue;
    }
    const c = cells(line);
    if (!inTable) inTable = unitHead(c[0], parts);
    else if (/^\d+$/.test(c[0] ?? "")) out.push(Number(c[0]));
  }
  return out;
}

/** The next slice number: one past the highest in the plan and its history, its PARTS' too when given. */
export function nextSlice(planText: string, historyText = "", parts = false) {
  return Math.max(0, ...sliceNumbers(planText, parts), ...sliceNumbers(historyText, parts)) + 1;
}

/** slice (with PARTS, part) → wave, from "## Wave <n>" headings over their headings. */
function wavesOf(planText: string, parts: boolean) {
  const heading = unitHeading(parts);
  const map = new Map<number | null, number>();
  let wave = null;
  const lines = planText.split("\n");
  const heads = headingsOf(lines);
  for (const [i, line] of lines.entries()) {
    if (!heads[i]) continue;
    const w = WAVE_HEADING.exec(line);
    if (w) wave = Number(w[1]);
    else if (/^##\s/.test(line) && !heading.test(line)) wave = null;
    const s = heading.exec(line);
    if (s && wave !== null) map.set(Number(s[1]), wave);
  }
  return map;
}

type Rank = { date: string; time: string; wave: number; pos: number };

/**
 * The newest-first key of a hand-off or a wave's paragraph: its date, an HH:MM after it,
 * its wave and its position. A "Wave <n>" lead's wave is its own <n>, not a later one it
 * names ("wave 84 next", RISA-1454); another lead's is the highest it names.
 */
function rankOf(lead: string, pos: number): Rank {
  const d = /\d{4}-\d{2}-\d{2}/.exec(lead);
  const t = d ? /\b(\d{1,2}):(\d{2})\b/.exec(lead.slice(d.index + d[0].length)) : null;
  const own = /^Wave\s+(\d+)\b/i.exec(lead);
  const waves = [...lead.matchAll(/\bwaves?\s+(\d+)/gi)].map((m) => Number(m[1]));
  return {
    date: d?.[0] ?? "",
    time: t ? `${t[1].padStart(2, "0")}:${t[2]}` : "",
    wave: own ? Number(own[1]) : waves.length ? Math.max(...waves) : -1,
    pos,
  };
}
/**
 * Whether A is newer than B, pairwise (RISA-1454): the dates only when both carry one (then
 * the times when both do), the waves only when both name one, else the later in the file.
 * An undated lead never loses to a dated one for its date alone.
 */
const newer = (a: Rank, b: Rank) => {
  if (a.date && b.date && a.date !== b.date) return a.date > b.date;
  if (a.date && b.date && a.time && b.time && a.time !== b.time) return a.time > b.time;
  if (a.wave >= 0 && b.wave >= 0 && a.wave !== b.wave) return a.wave > b.wave;
  return a.pos > b.pos;
};

const WAVE_ITEM = /^([-*+]|\d+\.)\s+\*\*Wave\s+\d+/i;
/**
 * A list block with a top-level item led by "**Wave <n>" split into its items (RISA-1950),
 * else null. An item runs to the next top-level marker; a list of one item is still a wave list.
 */
function listItems(block: string) {
  const lines = block.split("\n");
  if (!isList(block) || !lines.some((l) => WAVE_ITEM.test(l))) return null;
  const items: string[][] = [];
  for (const l of lines) {
    if (/^([-*+]|\d+\.)\s/.test(l) || !items.length) items.push([l]);
    else items[items.length - 1].push(l);
  }
  return items.map((i) => i.join("\n"));
}
/** Kept blocks joined: a blank line between, a newline between items of one split list. */
const joinBlocks = (kept: { text: string; list?: number }[]) =>
  kept
    .map(
      (b, i) => (i && b.list !== undefined && b.list === kept[i - 1].list ? "\n" : i ? "\n\n" : "") + b.text,
    )
    .join("");

/** An empty table's header and separator for COLS. */
const headerOf = (cols: string[]) => [
  `| ${cols.join(" | ")} |`,
  `| ${cols.map((c) => "-".repeat(c.length)).join(" | ")} |`,
];

/**
 * Trim a plan's _Status_. COLUMNS gives a fixes plan's own slice table columns (default: the
 * project's, fixesColumns), read only when a table of parts empties with no slice table in the history.
 * INTRUNK: the slices the trunk has a commit of, which land a section with no row.
 */
export function trimStatus(
  planText: string,
  {
    topic,
    historyText = "",
    isLanded = () => false,
    date = "",
    columns = () => fixesColumns(loadConfig().config, topic),
    inTrunk = new Set(),
    historyPath = planFile({}, topic, "history"),
  }: {
    topic: string;
    historyText?: string;
    isLanded?: (sha: string) => boolean;
    date?: string;
    columns?: () => string[];
    inTrunk?: Set<number>;
    /** The history's path in the repo, as the plan points to it. */
    historyPath?: string;
  },
): {
  plan: string;
  history: string;
  paragraphs: number;
  rows: number;
  slices: number;
  waves: number;
  landedWaves: number[];
  restored: boolean;
} {
  const unchanged = {
    plan: planText,
    history: historyText,
    paragraphs: 0,
    rows: 0,
    slices: 0,
    waves: 0,
    landedWaves: [] as number[],
    restored: false,
  };
  // One kind of line end in what is written: a CRLF plan comes out with LF, as Prettier writes it.
  planText = planText.replace(/\r\n/g, "\n");
  const at = statusAt(planText);
  if (!at) return unchanged;
  const fixes = topic.startsWith("fixes-");
  // A fixes plan's lists of "**Wave <n>" items split into their items, each with its list.
  const blocks: string[] = [];
  const listOf: (number | undefined)[] = [];
  for (const [n, b] of splitBlocks(at.body).entries()) {
    const items = fixes ? listItems(b) : null;
    for (const item of items ?? [b]) {
      blocks.push(item);
      listOf.push(items ? n : undefined);
    }
  }
  const split = (i: number) => listOf[i] !== undefined;
  /** A block's lead; a split item's only when it is a wave's, read after its marker. */
  const leadAt = (i: number) => {
    if (!split(i)) return leadOf(blocks[i]);
    const lead = leadOf(blocks[i].replace(/^([-*+]|\d+\.)\s+/, ""));
    return /^Wave\s+\d+/i.test(lead) ? lead : "";
  };
  const moved = new Set<number>();

  // Hand-offs and, in a fixes plan, landed waves' paragraphs: all but the latest.
  const leads = blocks
    .map((_, i) => ({ i, lead: leadAt(i) }))
    .filter((x) => x.lead && !isLandingMode(x.lead));
  const handOffs = leads.filter((x) => isHandOff(x.lead));

  // A fixes plan: landed waves and their table rows.
  let tableIdx = fixes ? blocks.findIndex((b) => isSliceTable(b, true)) : -1;
  /** The newest slice table's header and separator in the history, never a builder's parts'. */
  const oldHeader = () =>
    splitBlocks(historyText)
      .find((b) => isSliceTable(b))
      ?.split("\n")
      .slice(0, 2);
  const partTable = tableIdx >= 0 && !isSliceTable(blocks[tableIdx]);
  /** A builder's table with no part left is a slice table again, for the next orchestrator. */
  const sliceHeader = () => (oldHeader() ?? headerOf(columns())).join("\n");
  // A fixes plan's _Status_ always has its table: put back an empty one a hand edit dropped,
  // or one whose parts were all taken out by hand.
  let restored = fixes && tableIdx < 0;
  if (restored) {
    tableIdx = blocks.push((oldHeader() ?? headerOf(SLICE_COLUMNS)).join("\n")) - 1;
    listOf.push(undefined);
  } else if (partTable && blocks[tableIdx].split("\n").length <= 2) {
    blocks[tableIdx] = sliceHeader();
    restored = true;
  }
  let movedRows: string[] = [];
  /** Slice numbers of the rows that stay in the table, and of those this trim moves. */
  let stayRows: number[] = [];
  let goneRows: number[] = [];
  let header: string[] = [];
  let landedWaves: number[] = [];
  if (tableIdx >= 0) {
    const lines = blocks[tableIdx].split("\n");
    header = lines.slice(0, 2);
    const head = cells(lines[0]);
    const stateCol = head.findIndex((c) => /^state$/i.test(c));
    const mergeCol = head.findIndex((c) => /^merge/i.test(c));
    const waveCol = head.findIndex((c) => /^wave$/i.test(c));
    const waveOf = wavesOf(planText, true);
    const rows = lines.slice(2).map((line) => {
      const c = cells(line);
      const slice = /^\d+$/.test(c[0] ?? "") ? Number(c[0]) : null;
      const wave = waveCol >= 0 && /^\d+$/.test(c[waveCol] ?? "") ? Number(c[waveCol]) : waveOf.get(slice);
      const sha = mergeCol >= 0 ? firstSha(c[mergeCol] ?? "") : null;
      const state = stateCol >= 0 ? (c[stateCol] ?? "").replace(/[*_`]/g, "").trim() : "";
      return { line, slice, wave: wave ?? null, sha, state, landed: sha ? isLanded(sha) : false };
    });
    const waves = [...new Set<number>(rows.map((r) => r.wave).filter((w) => w !== null))].sort(
      (a, b) => b - a,
    );
    let later = false;
    const landed = new Set<number>();
    for (const w of waves) {
      const withSha = rows.filter((r) => r.wave === w && r.sha);
      const own = withSha.length > 0 && withSha.every((r) => r.landed);
      if (own || later) landed.add(w);
      later ||= own;
    }
    landedWaves = [...landed].sort((a, b) => a - b);
    const done = (state: string) => DONE.test(state) || (partTable && PART_LANDED.test(state));
    const goes = (r: (typeof rows)[number]) =>
      r.slice !== null && r.wave !== null && landed.has(r.wave) && (r.sha ? r.landed : done(r.state));
    movedRows = rows.filter(goes).map((r) => r.line);
    goneRows = rows.filter(goes).map((r) => r.slice as number);
    stayRows = rows.filter((r) => r.slice !== null && !goes(r)).map((r) => r.slice as number);
    const kept = rows.filter((r) => !goes(r)).map((r) => r.line);
    if (movedRows.length)
      blocks[tableIdx] = partTable && !kept.length ? sliceHeader() : [...header, ...kept].join("\n");
  }
  // The one kept is the newest: a landed wave's paragraph ranks by the wave it leads with,
  // so "Wave 84 landed" outranks "Wave 83 … hand-off … wave 84 next" (RISA-1454).
  // A wave is landed at or below the highest landed one, this trim's or one whose rows an
  // earlier trim moved (the history tables' Wave cells; RISA-1950).
  const historyWaves = splitBlocks(historyText)
    .filter((b) => isSliceTable(b, true))
    .flatMap((t) => {
      const lines = t.split("\n");
      const col = cells(lines[0]).findIndex((c) => /^wave$/i.test(c));
      return col < 0
        ? []
        : lines
            .slice(2)
            .map((l) => Number(cells(l)[col]))
            .filter(Number.isInteger);
    });
  const highest = fixes ? Math.max(-1, ...landedWaves, ...historyWaves) : -1;
  const landedParas = leads.filter((x) => {
    const w = /^Wave\s+(\d+)\b/i.exec(x.lead);
    return w && Number(w[1]) <= highest;
  });
  const candidates = [...new Map([...handOffs, ...landedParas].map((x) => [x.i, x])).values()];
  let latest = null;
  for (const c of candidates) {
    const r = rankOf(c.lead, c.i);
    if (!latest || newer(r, latest.r)) latest = { i: c.i, r };
  }
  for (const c of candidates) if (c.i !== latest?.i) moved.add(c.i);

  // A list after a moved paragraph ending in ":" goes with it; a split list's items take no part.
  for (let i = 1; i < blocks.length; i++) {
    if (!isList(blocks[i]) || moved.has(i) || split(i)) continue;
    let owner = i - 1;
    while (owner > 0 && isList(blocks[owner]) && !split(owner) && moved.has(owner)) owner--;
    if (moved.has(owner) && !split(owner) && !isList(blocks[owner]) && /:\s*$/.test(blocks[owner]))
      moved.add(i);
  }

  // A fixes plan's landed slices' sections (RISA-2546): those whose row moved, now or in an
  // earlier trim (a row of the history's tables), and those with no row the trunk has a commit
  // of (RISA-4721). Any other slice with no row is planned and unstarted, whatever its
  // number: waves take slices out of order.
  const tail = planText.slice(at.end).replace(/^\n+/, "");
  const landedRows = new Set([
    ...goneRows,
    ...(fixes ? [...sliceNumbers(historyText, true, true), ...inTrunk] : []),
  ]);
  const cut = fixes
    ? cutSliceSections(tail, (n) => landedRows.has(n) && !stayRows.includes(n), true)
    : { text: tail, sections: [] };
  const cutWaves = cutWaveSections(cut.text, highest);

  if (!moved.size && !movedRows.length && !cut.sections.length && !cutWaves.sections.length) {
    if (!restored) return { ...unchanged, landedWaves };
    const plan = `${planText.slice(0, at.start)}\n${joinBlocks(blocks.map((text, i) => ({ text, list: listOf[i] })))}\n\n${tail}`;
    return { ...unchanged, plan, landedWaves, restored };
  }

  const paras = [...moved]
    .sort((a, b) => a - b)
    .map((i) => ({ i, text: blocks[i], r: rankOf(leadAt(i), i) }));
  // Newest first, a list staying after its paragraph: rank each run of lists by its owner.
  // A split list's item ranks by its own lead.
  const groups: { r: Rank; texts: string[] }[] = [];
  for (const p of paras) {
    const last = groups.at(-1);
    if (isList(p.text) && !split(p.i) && last) last.texts.push(p.text);
    else groups.push({ r: p.r, texts: [p.text] });
  }
  groups.sort((a, b) => (newer(a.r, b.r) ? -1 : newer(b.r, a.r) ? 1 : 0));

  const pointer = `**History:** earlier hand-offs and landed waves' rows and slices are in [\`${historyPath}\`](${topic}-history.md) (\`${toolCmd.prd} status-trim\`).`;
  const kept: { text: string; list?: number }[] = blocks
    .map((text, i) => ({ text, list: listOf[i] }))
    .filter((_, i) => !moved.has(i));
  if (!kept.some((b) => b.text.includes(`${topic}-history.md`))) {
    const mode = kept.findIndex((b) => isLandingMode(leadOf(b.text)) || /^\*\*Landing mode/i.test(b.text));
    kept.splice(mode + 1, 0, { text: pointer });
  }
  const plan = `${planText.slice(0, at.start)}\n${joinBlocks(kept)}\n\n${cutWaves.text}`;

  const section = [`## Trimmed${date ? ` ${date}` : ""}`, ...groups.flatMap((g) => g.texts)];
  if (movedRows.length) {
    const bySlice = (l: string) => Number(cells(l)[0]);
    section.push([...header, ...[...movedRows].sort((a, b) => bySlice(b) - bySlice(a))].join("\n"));
  }
  for (const s of cut.sections) section.push(deeper(s.text));
  for (const w of cutWaves.sections) section.push(deeper(w));
  const intro =
    `# History: ${topic}\n\n` +
    `Finished-wave history moved out of [the plan](${topic}-plan.md)'s _Status_ by \`${toolCmd.prd} status-trim ${topic}\`, the newest trim first.`;
  const base = historyText.trim() ? historyText : `${intro}\n`;
  const first = /^## /m.exec(base);
  const history = first
    ? `${base.slice(0, first.index)}${section.join("\n\n")}\n\n${base.slice(first.index)}`
    : `${base.trimEnd()}\n\n${section.join("\n\n")}\n`;
  return {
    plan,
    history,
    paragraphs: moved.size,
    rows: movedRows.length,
    slices: cut.sections.length,
    waves: cutWaves.sections.length,
    landedWaves,
    restored,
  };
}

// ---- CLI -------------------------------------------------------------------------

const git = (repo: string, ...args: string[]) =>
  execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

/** sha → whether it's in any of the refs (an unknown or ambiguous sha isn't). */
function landedIn(repo: string, refs: string[]) {
  const cache = new Map();
  const reported = new Set<string>();
  return (sha: string) => {
    if (!cache.has(sha)) {
      let yes = false;
      try {
        const full = git(repo, "rev-parse", "--verify", "-q", `${sha}^{commit}`);
        yes = refs.some((ref) => {
          try {
            git(repo, "merge-base", "--is-ancestor", full, ref);
            return true;
          } catch (e) {
            if ((e as { status?: number }).status === 1) {
              // fallback: not in that ref
            } else if (!(ref.startsWith("origin/") && refs.length > 1) && !reported.has(ref)) {
              reported.add(ref);
              console.error(`status-trim: couldn't check ${ref}: ${(e as Error).message}`);
            }
            return false;
          }
        });
      } catch (e) {
        if ((e as { status?: number }).status === 1) {
          // fallback: an unknown or ambiguous sha: not landed
        } else {
          console.error(`status-trim: couldn't resolve ${sha}: ${(e as Error).message}`);
        }
      }
      cache.set(sha, yes);
    }
    return cache.get(sha);
  };
}

/** The slices and parts of PLANTEXT that a commit of TOPIC's in any of the REFS names. */
function slicesIn(repo: string, refs: string[], topic: string, planText: string): Set<number> {
  const found = refs.filter((ref) => {
    try {
      git(repo, "rev-parse", "--verify", "-q", `${ref}^{commit}`);
      return true;
    } catch {
      // fallback: a ref this checkout hasn't got; a trunk with neither ref lands nothing
      return false;
    }
  });
  if (!found.length) return new Set();
  const subjects = execFileSync(
    "git",
    ["-C", repo, "log", "--format=%s", "-F", `--grep=(${topic})`, ...found, "--"],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
  // Each section alone, so that its own items, a slice's or a part's, tell an old run's number from its own.
  const { sections } = cutSliceSections(planText, () => true, true);
  return new Set(
    sections.filter((s) => mergedSlices([s.text], { subjects, topic }).has(s.n)).map((s) => s.n),
  );
}

/** The text through Prettier, or as it is when there's none. */
async function format(prettier: any, text: string, file: string) {
  if (!prettier) return text;
  const config = (await prettier.resolveConfig(file)) ?? {};
  return prettier.format(text, { ...config, filepath: file });
}

const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;

/**
 * HEAD's merge with REF, built only to measure (landing-lib.sh's budget_merge), when REF isn't in
 * HEAD; null when it is, or the merge conflicts or can't be built (RISA-3212).
 */
function budgetMerge(repo: string, ref: string) {
  try {
    git(repo, "merge-base", "--is-ancestor", ref, "HEAD");
    return null;
  } catch (e) {
    // fallback: a ref that won't resolve reads the tip, as before
    if ((e as { status?: number }).status !== 1) return null;
  }
  try {
    const tree = git(repo, "merge-tree", "--write-tree", "--no-messages", "HEAD", ref).split("\n")[0];
    const who = { NAME: "risa", EMAIL: "risa@localhost" };
    return execFileSync(
      "git",
      ["-C", repo, "commit-tree", tree, "-p", "HEAD", "-p", ref, "-m", `doc budget: merge ${ref} into HEAD`],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: who.NAME,
          GIT_AUTHOR_EMAIL: who.EMAIL,
          GIT_COMMITTER_NAME: who.NAME,
          GIT_COMMITTER_EMAIL: who.EMAIL,
        },
      },
    ).trim();
  } catch {
    // fallback: a conflict, or a git without merge-tree --write-tree: read the tip
    return null;
  }
}

/**
 * The doc budget as land reads it (docBudgetHook): on REPO's tip against TRUNK, or, when
 * REF (--base, else origin/<trunk> when it resolves, else the trunk) isn't in the tip, on
 * the tip's merge with REF against REF (RISA-3212). The hook's lines, then a warning on a
 * breach (exit 1) or a hook that didn't run. Nothing within budget or with no hook (RISA-2720).
 */
function budgetNote(
  repo: string,
  { trunk, ref }: { trunk: string; ref: string },
  env: NodeJS.ProcessEnv,
  out: (line: string) => void,
) {
  let head;
  try {
    head = git(repo, "rev-parse", "--verify", "HEAD");
  } catch {
    out(`warning: the doc budget wasn't read: ${repo} has no commit at HEAD`);
    return;
  }
  const merge = budgetMerge(repo, ref);
  let r;
  try {
    r = merge ? docBudgetHook(merge, { trunk: ref, repo, env }) : docBudgetHook(head, { trunk, repo, env });
  } catch (e) {
    // A config that won't load warns; the trim has written and keeps its exit code (RISA-2764).
    out(`warning: the doc budget wasn't read: ${(e as Error)?.message ?? e}`);
    return;
  }
  if (!r) return;
  if (merge)
    out(
      `the doc budget reads the tip's merge with ${ref} (${merge.slice(0, 8)}, built only to measure), as land does`,
    );
  for (const text of [r.out, r.err]) if (text.trim()) out(text.trimEnd());
  if (r.status === 1 && merge)
    out(`warning: the merge with ${ref} grows a doc past its budget: sync and trim it before land`);
  else if (r.status === 1)
    out("warning: the tip grows a doc past its budget (the config's docBudget hook): trim it before land");
  else if (r.status)
    out(
      `warning: the doc budget (the config's docBudget hook) failed to run (exit ${r.status}): fix it before land`,
    );
}

/** The ref the doc budget merges with: origin/<trunk> when it resolves, else the trunk. */
function budgetRef(repo: string, trunk: string) {
  try {
    git(repo, "rev-parse", "--verify", "-q", `origin/${trunk}^{commit}`);
    return `origin/${trunk}`;
  } catch {
    return trunk;
  }
}

/** Runs the CLI; resolves to the exit code. */
export async function main(
  argv: string[],
  {
    out = console.log,
    err = console.error,
    prettier: findPrettier = loadPrettier,
    /** The project's config (default: this repo's), for its trunk. */
    config = undefined,
    /** The environment the docBudget hook's config is read from (RISA_CONFIG). */
    env = process.env,
  }: {
    out?: (line: string) => void;
    err?: (line: string) => void;
    prettier?: (repo: string) => Promise<any>;
    config?: Record<string, any> | undefined;
    env?: NodeJS.ProcessEnv;
  } = {},
) {
  const args = [...argv];
  const opt = (name: string) => {
    const i = args.indexOf(name);
    return i < 0 ? null : (args.splice(i, 2)[1] ?? "");
  };
  const flag = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 && args.splice(i, 1).length > 0;
  };
  let repo = opt("--repo");
  const base = opt("--base");
  const date = opt("--date") ?? new Date().toISOString().slice(0, 10);
  const dry = flag("--dry-run");
  const next = flag("--next");
  const [topic, ...rest] = args;
  if (!topic || rest.length || !/^[a-z0-9][a-z0-9-]*$/.test(topic)) {
    err(`usage: ${toolCmd.prd} status-trim <topic> [--dry-run] [--base <ref>] [--next]`);
    return 2;
  }
  if (!repo) {
    try {
      repo = git(process.cwd(), "rev-parse", "--show-toplevel") as string;
    } catch {
      repo = process.cwd() as string;
    }
  }
  let project = config;
  try {
    project ??= loadConfig({ path: configPath(env, repo), env }).config;
  } catch (e) {
    err(`status-trim: nothing trimmed, as ${repo}'s config doesn't load: ${(e as Error).message}`);
    return 1;
  }
  const [planShown, historyShown] = [planFile(project, topic, "plan"), planFile(project, topic, "history")];
  const planPath = join(repo, planShown);
  const historyPath = join(repo, historyShown);
  if (!existsSync(planPath)) {
    err(`status-trim: no ${planShown} in ${repo}`);
    return 1;
  }
  const planText = readFileSync(planPath, "utf8");
  const historyText = existsSync(historyPath) ? readFileSync(historyPath, "utf8") : "";
  if (next) {
    out(String(nextSlice(planText, historyText, topic.startsWith("fixes-"))));
    return 0;
  }
  if (!statusAt(planText)) {
    err(`status-trim: ${planShown} has no ## Status section`);
    return 1;
  }
  const trunk = base ? "" : branchKinds(project).trunk;
  const refs = base ? [base] : [trunk, `origin/${trunk}`];
  const code = await trim(topic, {
    repo,
    planPath,
    historyPath,
    historyShown,
    planText,
    historyText,
    refs,
    date,
    dry,
    out,
    findPrettier,
    columns: () => fixesColumns(project, topic),
  });
  budgetNote(repo, { trunk: base ?? trunk, ref: base ?? budgetRef(repo, trunk) }, env, out);
  return code;
}

/** The trim itself, with the plan read: writes (unless DRY) and reports; resolves to the exit code. */
async function trim(
  topic: string,
  {
    repo,
    planPath,
    historyPath,
    historyShown,
    planText,
    historyText,
    refs,
    date,
    dry,
    out,
    findPrettier,
    columns,
  }: {
    repo: string;
    planPath: string;
    historyPath: string;
    /** The history's path in the repo, as messages and the plan name it. */
    historyShown: string;
    planText: string;
    historyText: string;
    refs: string[];
    date: string;
    dry: boolean;
    out: (line: string) => void;
    findPrettier: (repo: string) => Promise<any>;
    columns: () => string[];
  },
) {
  const inTrunk = topic.startsWith("fixes-") ? slicesIn(repo, refs, topic, planText) : undefined;
  const r = trimStatus(planText, {
    topic,
    historyText,
    isLanded: landedIn(repo, refs),
    date,
    columns,
    inTrunk,
    historyPath: historyShown,
  });
  const before = statusBytes(planText);
  if (!r.paragraphs && !r.rows && !r.slices && !r.waves && !r.restored) {
    out(`status-trim: nothing to move; _Status_ is ${kb(before)}`);
    if (before > STATUS_WARN_BYTES) out(`  still over ${kb(STATUS_WARN_BYTES)}: shorten what stays by hand`);
    return 0;
  }
  /** Each file's new text; throws, none written, where one is no longer the text that was trimmed (a pull's meanwhile). */
  const write = (files: [path: string, was: string, text: string][]) =>
    withCopies(repo, topic, () => {
      for (const [path, was] of files)
        if ((existsSync(path) ? readFileSync(path, "utf8") : "") !== was)
          throw new Error(`status-trim: ${path} changed as it was trimmed: nothing written, run it again`);
      for (const [path, , text] of files) writeFileSync(path, text);
    });
  const prettier = await findPrettier(repo);
  if (!prettier) out("status-trim: no Prettier in the project or Risa's install: formatting skipped");
  const plan = await format(prettier, r.plan, planPath);
  const history = await format(prettier, r.history, historyPath);
  const after = statusBytes(plan);
  const sections = [
    ...(r.slices ? [`${r.slices} slice section(s)`] : []),
    ...(r.waves ? [`${r.waves} wave section(s)`] : []),
  ];
  const what = [`${r.paragraphs} paragraph(s)`, `${r.rows} row(s)`, ...sections]
    .join(", ")
    .replace(/, ([^,]*)$/, " and $1");
  const waves = r.landedWaves.length ? `; landed waves ${r.landedWaves.join(", ")}` : "";
  const table = `_Status_ has no slice table: ${dry ? "would put" : "put"} back an empty one`;
  if (!r.paragraphs && !r.rows && !r.slices && !r.waves) {
    if (dry) out(`status-trim (dry run): ${table}`);
    else {
      write([[planPath, planText, plan]]);
      out(`status-trim: ${table}; commit the plan`);
    }
    return 0;
  }
  if (r.restored) out(`status-trim${dry ? " (dry run)" : ""}: ${table}`);
  if (dry) {
    out(`status-trim (dry run): would move ${what} to ${historyShown}${waves}`);
    out(`  _Status_ ${kb(before)} → ${kb(after)}`);
    return 0;
  }
  write([
    [planPath, planText, plan],
    [historyPath, historyText, history],
  ]);
  out(`status-trim: moved ${what} to ${historyShown}${waves}`);
  out(`  _Status_ ${kb(before)} → ${kb(after)}; commit both files`);
  if (after > STATUS_WARN_BYTES) out(`  still over ${kb(STATUS_WARN_BYTES)}: shorten what stays by hand`);
  return 0;
}

if (isMain(import.meta.url)) process.exit(await main(process.argv.slice(2)));
