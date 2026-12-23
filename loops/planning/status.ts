// A plan's _Status_, read and written here alone (RISA-4925): its section (outside fences, with
// either line ending), the tables of the plan's own kind in it (a Slice or a Part table, planKind),
// each with its own columns found by name, the landing mode and the user's lines.
import { headingsOf } from "../shared/headings.ts";
import { STATUS_HEADING, planKind, sliceSections } from "./slice-fields.ts";

/** A row of a slice (or part) table: its leading number, its State without Markdown's marks, its wave's leading number. */
export type StatusRow = { n: number; state: string; wave: number | null };

/** The section's lines are HEADING + 1 up to END, in LINES, the whole text's. */
type Section = { lines: string[]; heading: number; end: number };

/**
 * A fence reader as headingsOf has it (RISA-2945): each call takes the next line and says
 * whether it's fenced (an opener, inside, or the closer). A fence opens on 3+ backticks or
 * tildes and closes only on the same character, at least as long, with nothing after.
 */
export function fenceReader() {
  let fence: string | undefined;
  return (l: string) => {
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(l);
      if (close && close[1]![0] === fence[0] && close[1]!.length >= fence.length) fence = undefined;
      return true;
    }
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(l);
    if (open) fence = open[1];
    return Boolean(open);
  };
}

function sectionIn(text: string): Section | null {
  const lines = text.split("\n");
  const heads = headingsOf(lines);
  const heading = lines.findIndex((l, i) => heads[i] && STATUS_HEADING.test(l));
  if (heading < 0) return null;
  const end = lines.findIndex((l, i) => i > heading && heads[i] && /^##\s/.test(l));
  return { lines, heading, end: end < 0 ? lines.length : end };
}

/** Where the _Status_ body sits in the text, or null with none (a heading that ends the text has none). */
export function statusAt(text: string): { start: number; end: number; body: string } | null {
  const at = sectionIn(text);
  if (!at || at.heading + 1 === at.lines.length) return null;
  const offset = (line: number) => at.lines.slice(0, line).reduce((sum, l) => sum + l.length + 1, 0);
  const start = offset(at.heading + 1);
  const end = Math.min(offset(at.end), text.length);
  return { start, end, body: text.slice(start, end) };
}

/** A row's text between its outer bars, cut at the others. */
const rawCells = (line: string) =>
  line
    .replace(/^\s*\|/, "")
    .replace(/\|\s*$/, "")
    .split("|");
const cellsOf = (line: string) => rawCells(line).map((c) => c.trim());
const isTableLine = (line: string | undefined) => /^\s*\|/.test(line ?? "");
const isRule = (line: string | undefined) =>
  isTableLine(line) && cellsOf(line!).every((c) => /^:?-+:?$/.test(c));
const plain = (cell: string) => cell.replace(/[*_`✅]/g, "").trim();

/** The number a row opens with: `3`, `3 Name`, `3: Name` (RISA-1764), `3. Name` (RISA-4041); null with none. */
const leadingNumber = (cell: string | undefined) => {
  const m = /^(\d+)(?=[\s:]|\.(?:\s|$)|$)/.exec(plain(cell ?? ""));
  return m ? Number(m[1]) : null;
};

/** A table row of the section: its line, cells and columns; OWN: of a table headed by the plan's kind. */
type TableRow = { line: number; cells: string[]; cols: string[]; own: boolean };

/**
 * The section's table rows, headers and rules aside. Lines cut from their table by a blank line
 * or a paragraph, with no header of their own, stay that table's.
 */
function tableRows({ lines, heading, end }: Section, kind: string): { rows: TableRow[]; tables: string[][] } {
  const rows: TableRow[] = [];
  const tables: string[][] = [];
  const fenced = fenceReader();
  let cols: string[] | null = null;
  let inTable = false;
  for (let line = heading + 1; line < end; line++) {
    const text = lines[line]!;
    if (fenced(text) || !isTableLine(text)) {
      inTable = false;
      continue;
    }
    const cells = cellsOf(text);
    if (cells[0]?.toLowerCase() === kind || (!inTable && (!cols || isRule(lines[line + 1])))) {
      cols = cells.map((c) => c.toLowerCase());
      if (cols[0] === kind) tables.push(cols);
    } else if (!isRule(text)) rows.push({ line, cells, cols: cols!, own: cols![0] === kind });
    inTable = true;
  }
  return { rows, tables };
}

const cellOf = (row: TableRow, name: string) => row.cells[row.cols.indexOf(name)] ?? "";
const waveOf = (row: TableRow) => {
  const m = /^\d+/.exec(plain(cellOf(row, "wave")));
  return m ? Number(m[0]) : null;
};

/** The rows of _Status_'s slice tables (a plan of parts' part tables) with a State column; null with no such table. */
export function statusRows(planText: string | null | undefined): StatusRow[] | null {
  const section = sectionIn(planText ?? "");
  if (!section) return null;
  const { rows, tables } = tableRows(section, planKind(planText ?? ""));
  if (!tables.some((cols) => cols.includes("state"))) return null;
  return rows.flatMap((row) => {
    const n = leadingNumber(row.cells[0]);
    if (!row.own || n === null || !row.cols.includes("state")) return [];
    return [{ n, state: plain(cellOf(row, "state")), wave: waveOf(row) }];
  });
}

/** A State that means the slice has nothing left to run. */
const FINISHED = /^(merged|landed|done|dropped|moved|split out|cut|skipped|stopped|no-op|no op|noop)\b/i;

/**
 * The slices still to run, or null when the plan's _Status_ has no slice table: the rows
 * not finished, then the headings above the table's highest row (never listed in it).
 */
export function slicesLeft(planText: string | null | undefined): string[] | null {
  const rows = statusRows(planText);
  if (!rows) return null;
  const left = rows.filter((r) => !FINISHED.test(r.state)).map((r) => r.n);
  if (!rows.length) return left.map(String);
  const top = Math.max(...rows.map((r) => r.n));
  const headings = sliceSections(planText ?? "").map((s) => s.n);
  const unlisted = [...new Set(headings.filter((n) => n > top))].sort((a, b) => a - b);
  return [...left, ...unlisted].map(String);
}

/** Whether _Status_ records the run-through landing mode. */
export function runsThrough(planText: string): boolean {
  const body = statusAt(planText)?.body ?? "";
  return /landing mode:?\s*run (everything|it|all) through/i.test(body.replace(/[*_`]/g, ""));
}

/**
 * _Status_'s lines without the table rows whose State is `landed`, its heading and the blank lines
 * at its end, and the slices whose row stays, each with its wave (none without one); null with no section.
 */
export function openRows(planText: string): { lines: string[]; open: { n: number; wave: number }[] } | null {
  const section = sectionIn(planText);
  if (!section) return null;
  const { rows } = tableRows(section, planKind(planText));
  const landed = new Set<number>();
  const open: { n: number; wave: number }[] = [];
  for (const row of rows) {
    if (/^landed\b/i.test(plain(cellOf(row, "state")))) {
      landed.add(row.line);
      continue;
    }
    const n = leadingNumber(row.cells[0]);
    const wave = waveOf(row);
    if (row.own && n !== null && wave !== null) open.push({ n, wave });
  }
  const lines = section.lines
    .slice(section.heading + 1, section.end)
    .filter((_, i) => !landed.has(section.heading + 1 + i))
    .map((l) => l.replace(/\r$/, ""));
  while (lines.length && !lines.at(-1)!.trim()) lines.pop();
  return { lines, open };
}

/**
 * The _From the user_ lines of _Status_, word for word: the paragraph that opens
 * with `**From the user:**` (or the part under a `From the user` heading) and the list items
 * that follow it. [] when there are none.
 */
export function fromUserLines(planText: string): string[] {
  const section = sectionIn(String(planText ?? ""));
  if (!section) return [];
  const { heading: start, end } = section;
  const lines = section.lines.map((l) => l.replace(/\r$/, ""));
  const at = lines.findIndex(
    (l, i) =>
      i > start &&
      i < end &&
      (/^\s*(\*\*|_)From the user:?(\*\*|_)/i.test(l) || /^#{3,}\s+From the user/i.test(l)),
  );
  if (at < 0) return [];
  const heading = /^#{3,}/.test(lines[at]!);
  const out: string[] = [lines[at]!];
  let blank = false;
  for (let i = at + 1; i < end; i++) {
    const l = lines[i]!;
    if (!l.trim()) {
      blank = true;
      continue;
    }
    if (/^#{1,6}\s/.test(l)) break;
    const item = /^\s*([-*]|\d+\.)\s/.test(l);
    // After a blank line only a list item (or, under a heading, any paragraph but a bold lead) goes on.
    if (blank && !item && !(heading && !/^\s*\*\*[^*]+:\*\*/.test(l))) break;
    if (!blank && !item && !heading && /^\s*\*\*[^*]+:\*\*/.test(l)) break;
    if (blank) out.push("");
    out.push(l);
    blank = false;
  }
  return out;
}

/** The section's lines, the ones a fence holds left out, as (line, index): the first that TEST passes, or -1. */
function lineIn({ lines, heading, end }: Section, test: (line: string) => boolean): number {
  const fenced = fenceReader();
  for (let i = heading + 1; i < end; i++) if (!fenced(lines[i]!) && test(lines[i]!)) return i;
  return -1;
}

/**
 * PLANTEXT with LINE as the wave's "Wave n" paragraph of _Status_: replaced when one stands,
 * else put before the first table (or at the section's end).
 */
export function writeWaveLine(planText: string, n: number, line: string): string {
  const section = sectionIn(planText);
  if (!section) return planText;
  const { lines, heading, end } = section;
  const cr = lines[heading]!.endsWith("\r") ? "\r" : "";
  const at = lineIn(section, (l) => l.startsWith(`**Wave ${n}:**`));
  if (at >= 0) lines[at] = line + cr;
  else {
    let table = lineIn(section, isTableLine);
    if (table < 0) {
      table = end;
      while (table > heading + 1 && lines[table - 1]!.trim() === "") table--;
      lines.splice(table, 0, cr, line + cr);
    } else lines.splice(table, 0, line + cr, cr);
  }
  return lines.join("\n");
}

/**
 * PLANTEXT with ROWS' slices given their state and merge in _Status_'s slice tables, each column's
 * width kept; every other row and paragraph untouched.
 */
export function writeRows(planText: string, rows: { n: number; state: string; merge: string }[]): string {
  const section = sectionIn(planText);
  if (!section) return planText;
  const { lines } = section;
  for (const row of tableRows(section, planKind(planText)).rows) {
    const n = row.own ? leadingNumber(row.cells[0]) : null;
    const next = rows.find((r) => r.n === n);
    if (!next) continue;
    const cells = rawCells(lines[row.line]!);
    const put = (col: number, text: string) => {
      const old = cells[col];
      if (old !== undefined) cells[col] = ` ${text.padEnd(Math.max(old.length - 2, 0))} `;
    };
    put(row.cols.indexOf("state"), next.state);
    put(
      row.cols.findIndex((c) => c.startsWith("merge")),
      next.merge,
    );
    lines[row.line] = `|${cells.join("|")}|${lines[row.line]!.endsWith("\r") ? "\r" : ""}`;
  }
  return lines.join("\n");
}
