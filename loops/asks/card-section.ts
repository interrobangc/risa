// The `## Card` section's text (card-gate): rendered, found, read back and replaced (the
// skeptic's brief reads it); asks/card.ts, which owns the card, re-exports it. It is also the
// one source of the skeptic records' folder rule (skepticDir, RISA-3128): no heavy imports, so
// the route lookup, the arms, skeptics.ts and landing/land.sh (a one-line node call) all read it.
import { join } from "node:path";

/** The variable that names the skeptic records' folder, and its folder under `.loops` when unset. */
export const SKEPTIC_DIR_VAR = "RISA_SKEPTIC_DIR";
export const SKEPTIC_FOLDER = ".skeptic";

/**
 * The skeptic records' folder: RISA_SKEPTIC_DIR when set, else `<main>/.loops/.skeptic`. MAIN is
 * the main checkout, or a function giving it, called only with no override (RISA-3101).
 */
export const skepticDir = (
  main: string | (() => string),
  env: Record<string, string | undefined> = process.env,
): string =>
  env[SKEPTIC_DIR_VAR] || join(typeof main === "function" ? main() : main, ".loops", SKEPTIC_FOLDER);

/**
 * A `## Card` section as read back: the ask's id, its state, the answer the state line
 * names (null for "not waited") and the quoted text.
 */
export interface Card {
  id: string;
  state: "answered" | "not waited";
  answer: string | null;
  text: string;
}

/** The section's heading. */
export const HEADING = "## Card";

/** The row flag that lets a topic's card be asked without the plan waiting on it. */
export const NO_CARD_WAIT = "no-card-wait";

/** One line: the answer with its white space collapsed, as the state line carries it. */
export const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** The `## Card` section for ASK, ending in a newline. */
export function cardSection(
  ask: { id: string; text: string; answer?: string | null },
  { unwaited = false }: { unwaited?: boolean } = {},
): string {
  const state = unwaited
    ? `Ask ${ask.id} · not waited (${NO_CARD_WAIT})`
    : `Ask ${ask.id} · answered: "${oneLine(ask.answer ?? "")}"`;
  const quote = ask.text
    .replace(/\s+$/, "")
    .split("\n")
    .map((l: string) => (l.trim() ? `> ${l}` : ">"))
    .join("\n");
  return `${HEADING}\n\n${state}\n\n${quote}\n`;
}

/** The next field's label and its colon: a line opening with one ends the field (card-later.ts, card-goals.ts). */
export const NEXT =
  /^\s*(?:[-*]\s+)?(?:\*\*|_)?(Won['’]t do|Risky part|Problem|How we['’]ll know|Smallest thing|Parts added|Later, if you want it)[^:(]{0,40}(?:\([^)]*\)[\s*_]*)?:/i;

/** TEXT split at each ";" outside parentheses (RISA-2692). */
export function splitOutside(text: string) {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (c === ";" && !depth) {
      out.push(text.slice(from, i));
      from = i + 1;
    }
  }
  out.push(text.slice(from));
  return out;
}

/** Whether LINE is a level-2 heading (the end of a section). */
const isH2 = (line: string) => /^## /.test(line);

/**
 * A fence line's run (its character repeated, three or more) and what follows it, or null
 * (CommonMark: up to three spaces of indent).
 */
function fenceOf(line: string): { run: string; rest: string } | null {
  const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  return m ? { run: m[1], rest: m[2] } : null;
}

/** Where the `## Card` section is in LINES: [start, end) (end at the next `## ` or the end), or null. */
function sectionAt(lines: string[]): [number, number] | null {
  // The open fence's run; closed only by a line of the same character at least as long, with only white space after it.
  let fence: string | null = null;
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    const f = fenceOf(lines[i]);
    if (fence) {
      if (f && f.run[0] === fence[0] && f.run.length >= fence.length && !f.rest.trim()) fence = null;
      continue;
    }
    if (f && !(f.run[0] === "`" && f.rest.includes("`"))) {
      fence = f.run;
      continue;
    }
    if (start < 0 && lines[i].trimEnd() === HEADING) start = i;
    else if (start >= 0 && isH2(lines[i])) return [start, i];
  }
  return start < 0 ? null : [start, lines.length];
}

/** The raw `## Card` section of PRD, without its trailing blank lines; null with none. */
export function sectionOf(prd: string): string | null {
  const lines = prd.split("\n");
  const at = sectionAt(lines);
  return at ? lines.slice(at[0], at[1]).join("\n").replace(/\s+$/, "") + "\n" : null;
}

/** The `## Card` section of PRD, read back; null with none or one not in the shape cardSection writes. */
export function readCard(prd: string): Card | null {
  const raw = sectionOf(prd);
  if (!raw) return null;
  const body = raw.split("\n").slice(1);
  const stateAt = body.findIndex((l) => l.trim() !== "");
  if (stateAt < 0) return null;
  const line = body[stateAt].trim();
  const answered = /^Ask (a\d+) · answered: "(.*)"$/.exec(line);
  const waitless = /^Ask (a\d+) · not waited \(no-card-wait\)$/.exec(line);
  if (!answered && !waitless) return null;
  const text = body
    .slice(stateAt + 1)
    .map((l) => l.replace(/^> ?/, ""))
    .join("\n")
    .replace(/^\s*\n/, "")
    .replace(/\s+$/, "");
  return answered
    ? { id: answered[1], state: "answered", answer: answered[2], text }
    : { id: waitless![1], state: "not waited", answer: null, text };
}

/** PRD with its `## Card` section replaced by SECTION, or SECTION appended; the rest byte for byte. */
export function withCard(prd: string, section: string): string {
  const lines = prd.split("\n");
  const at = sectionAt(lines);
  if (!at) return `${prd.replace(/\n*$/, "")}${prd.trim() ? "\n\n" : ""}${section}`;
  const [start, end] = at;
  const before = lines.slice(0, start).join("\n");
  const after = lines.slice(end).join("\n");
  const head = start > 0 ? `${before}\n` : "";
  return end < lines.length ? `${head}${section}\n${after}` : `${head}${section}`;
}
