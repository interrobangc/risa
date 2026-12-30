// The card's text: a PRD's `## Card` section rendered, found, read back and replaced, and the marks
// its fields go by. Who asks the card, and whether its answer lets a plan go on, is not known here.
import { fenceReader } from "../shared/headings.ts";
/**
 * A `## Card` section as read back: the ask's id, its state, the answer the state line
 * names (null for "not waited"), the session that accepted it in the user's place while
 * they were away (null: the user answered) and the quoted text.
 */
export interface Card {
  id: string;
  state: "answered" | "not waited";
  answer: string | null;
  acceptedBy: Acceptor | null;
  /** The user's own words, where the planner read them as a go (RISA-6111). */
  read: string | null;
  text: string;
}

/** The session that accepted a card while away mode was on (RISA-5788). */
export type Acceptor = { project: string; session: string };

/** An acceptor as the state line and the prompts name it. */
export const acceptorText = ({ project, session }: Acceptor) => `${project}/${session}`;

/** The section's heading. */
const HEADING = "## Card";

/** The row flag that lets a topic's card be asked without the plan waiting on it. */
export const NO_CARD_WAIT = "no-card-wait";

/** One line: the answer with its white space collapsed, as the state line carries it. */
export const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** What the state line puts before and after the user's own words, where the planner read them as a go. */
const READ = [' · own words, "', '", read as a go'] as const;
const ANSWERED = new RegExp(
  `^Ask (a\\d+) · answered: "(.*)"(?:${READ[0]}(.*)${READ[1]})?(?: · accepted by ([^\\s/]+)\\/(\\S+) \\(away mode\\))?$`,
);

/** The `## Card` section for ASK, ending in a newline. READ: the user's own words, which the planner reads as a go. */
export function cardSection(
  ask: { id: string; text: string; answer?: string | null; acceptedBy?: Acceptor | null },
  { unwaited = false, read = null }: { unwaited?: boolean; read?: string | null } = {},
): string {
  const state = unwaited
    ? `Ask ${ask.id} · not waited (${NO_CARD_WAIT})`
    : `Ask ${ask.id} · answered: "${oneLine(ask.answer ?? "")}"${read === null ? "" : READ.join(oneLine(read))}${ask.acceptedBy ? ` · accepted by ${acceptorText(ask.acceptedBy)} (away mode)` : ""}`;
  const quote = ask.text
    .replace(/\s+$/, "")
    .split("\n")
    .map((l: string) => (l.trim() ? `> ${l}` : ">"))
    .join("\n");
  return `${HEADING}\n\n${state}\n\n${quote}\n`;
}

const FIELDS =
  "(?:Won['’]t do|Risky part|Problem|How we['’]ll know|Smallest thing|Parts added|Later, if you want it|Who can use it)";
/** A field's label and its colon, or, in bold, its full stop ("**Risky part.** The lamp", RISA-5179). */
const NEXT = new RegExp(
  `^\\s*(?:[-*]\\s+)?(?:(?:\\*\\*|_)?${FIELDS}[^:(]{0,40}(?:\\([^)]*\\)[\\s*_]*)?:|\\*\\*${FIELDS}[^:.*]{0,40}\\.\\*\\*)`,
  "i",
);

/** Whether LINE opens a card's field, so ends the one before it. */
export const opensField = (line: string): boolean => NEXT.test(line);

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

/** The lines the `## Card` section takes in PRD, counted from 0: from its heading up to END; null with none. */
export function cardAt(prd: string): { start: number; end: number } | null {
  const lines = prd.split("\n");
  const fenced = fenceReader();
  let start = -1;
  for (const [i, line] of lines.entries()) {
    if (fenced(line)) continue;
    if (start < 0 && line.trimEnd() === HEADING) start = i;
    else if (start >= 0 && isH2(line)) return { start, end: i };
  }
  return start < 0 ? null : { start, end: lines.length };
}

/** The raw `## Card` section of PRD, without its trailing blank lines; null with none. */
export function cardIn(prd: string): string | null {
  const at = cardAt(prd);
  return at ? prd.split("\n").slice(at.start, at.end).join("\n").replace(/\s+$/, "") + "\n" : null;
}

/** The `## Card` section of PRD, read back; null with none or one not in the shape cardSection writes. */
export function readCard(prd: string): Card | null {
  const raw = cardIn(prd);
  if (!raw) return null;
  const body = raw.split("\n").slice(1);
  const stateAt = body.findIndex((l) => l.trim() !== "");
  if (stateAt < 0) return null;
  const line = body[stateAt].trim();
  const answered = ANSWERED.exec(line);
  const waitless = /^Ask (a\d+) · not waited \(no-card-wait\)$/.exec(line);
  if (!answered && !waitless) return null;
  const text = body
    .slice(stateAt + 1)
    .map((l) => l.replace(/^> ?/, ""))
    .join("\n")
    .replace(/^\s*\n/, "")
    .replace(/\s+$/, "");
  return answered
    ? {
        id: answered[1],
        state: "answered",
        answer: answered[2],
        read: answered[3] ?? null,
        acceptedBy: answered[4] ? { project: answered[4], session: answered[5] } : null,
        text,
      }
    : { id: waitless![1], state: "not waited", answer: null, read: null, acceptedBy: null, text };
}

/** PRD with its `## Card` section replaced by SECTION, or SECTION appended; the rest byte for byte. */
export function withCard(prd: string, section: string): string {
  const lines = prd.split("\n");
  const at = cardAt(prd);
  if (!at) return `${prd.replace(/\n*$/, "")}${prd.trim() ? "\n\n" : ""}${section}`;
  const { start, end } = at;
  const before = lines.slice(0, start).join("\n");
  const after = lines.slice(end).join("\n");
  const head = start > 0 ? `${before}\n` : "";
  return end < lines.length ? `${head}${section}\n${after}` : `${head}${section}`;
}
