// A card's goals (landing-call-1): the points of its "How we'll know it's solved" field, and the
// reviewer's answer to each. The code review's brief lists them numbered (skeptic-briefs.ts), its
// answer gives one line for each (GOAL_LINE), and the record keeps them (records.ts).
import { opensField, splitOutside } from "../planning/door.ts";
import { ANSWER_REFUSED, SkepticError } from "./verdict-values.ts";

/** The field's label: its colon, or, in bold, its full stop ("**How we'll know it's solved.** It glows", RISA-5179). */
const FIELD =
  /^\s*(?:[-*]\s+)?(?:(?:\*\*|_)?How we['’]ll know(?: it['’]s solved)?(?:\*\*|_)?\s*:\s*(?:\*\*|_)?|\*\*How we['’]ll know(?: it['’]s solved)?\.\*\*)\s*(.*)$/i;
const BULLET = /^\s*(?:[-*]|\d+\.)\s+/;

/** What a reviewer says of a goal: `after` is one only use after the landing, or a later part, can show. */
export const GOAL_STATES = ["met", "not-met", "after"] as const;

/** A goal answered: its number in the brief, its words on the card, and the reviewer's. */
export type Goal = { n: number; goal: string; state: (typeof GOAL_STATES)[number]; evidence: string };

/** A goal line's shape, as the brief asks for it. */
export const GOAL_LINE = `goal <n> ${GOAL_STATES.join("|")}: <evidence>`;

const clean = (raw: string): string =>
  raw
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^and\s+/i, "")
    .replace(/[.;]$/, "")
    .trim();

/**
 * The goals in a card's TEXT: the field's bullets (a line wrapped under one is its own), else its text
 * split at each ";" outside parentheses, so a sentence is one goal. The field ends at the next one, or
 * at a blank line no bullet follows. None with no field.
 */
export function cardGoals(text: string): string[] {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => FIELD.test(l));
  if (at < 0) return [];
  const head = [FIELD.exec(lines[at]!)![1]!];
  const bullets: string[] = [];
  let blank = false;
  for (const l of lines.slice(at + 1)) {
    if (opensField(l)) break;
    if (!l.trim()) blank = true;
    else if (BULLET.test(l)) {
      bullets.push(l.replace(BULLET, ""));
      blank = false;
    } else if (blank) break;
    else if (bullets.length) bullets.push(`${bullets.pop()} ${l}`);
    else head.push(l);
  }
  const lead = head.join(" ").trim();
  // Words before the bullets are a goal too, unless they only introduce them.
  const raws = !bullets.length
    ? splitOutside(lead)
    : /[^:]$/.test(lead.replace(/[*_]+$/, ""))
      ? [...splitOutside(lead), ...bullets]
      : bullets;
  return raws.map(clean).filter(Boolean);
}

const OPENS = /^\W*(?:\d+[.)]\s*)?\W*goal\W+\d/i;
const LINE =
  /^\s*(?:(?:[-*]|\d+[.)])\s+)?[*`]*goal\s+(\d+)[*`:]*\s+[*`]*(met|not[- ]met|after)[*`]*\s*:[*`]*\s*(.*?)\s*$/i;

/** Whether LINE opens as a goal line does. */
export const isGoalLine = (line: string): boolean => OPENS.test(line);

/** A goal LINE read, or null: it doesn't read as one. */
function readGoal(line: string): Omit<Goal, "goal"> | null {
  const m = LINE.exec(line);
  if (!m) return null;
  return {
    n: Number(m[1]),
    state: m[2]!.toLowerCase().replace(" ", "-") as Goal["state"],
    evidence: m[3]!,
  };
}

/** The goals LINES call not met, a key each; a goal line that doesn't read is one, as it may say so. */
export const unmetGoals = (lines: string[]): string[] =>
  lines.filter(isGoalLine).flatMap((line) => {
    const said = readGoal(line);
    if (!said) return [line.trim()];
    return said.state === "not-met" ? [`goal ${said.n} not-met`] : [];
  });

/** The reviewer's own fault, not the record's: its next review is told of it (RISA-5566). */
const refused = (why: string) => new SkepticError(why, ANSWER_REFUSED);

/**
 * The goal lines of a reviewer's ANSWER, one for each of GOALS in their order. Throws a SkepticError, naming what
 * is wrong, on a line that doesn't read, a goal not listed, answered twice, left out or given no
 * evidence, and on a `not-met` beside VERDICT go.
 */
export function parseGoals(answer: string, goals: string[], verdict: string): Goal[] {
  const found = new Map<number, Goal>();
  for (const l of answer.split("\n").filter(isGoalLine)) {
    const said = readGoal(l);
    if (!said) throw refused(`a goal line doesn't read as \`${GOAL_LINE}\`: ${l.trim()}`);
    const { n, state, evidence } = said;
    const goal = goals[n - 1];
    if (goal === undefined)
      throw refused(`goal ${n} isn't one of the card's ${goals.length} goals the brief listed`);
    if (found.has(n)) throw refused(`goal ${n} is answered twice`);
    if (!evidence) throw refused(`goal ${n} has no evidence: \`${GOAL_LINE}\``);
    if (state === "not-met" && verdict === "go")
      throw refused(`goal ${n} is not met, and the verdict is go: a goal not met is a blocker`);
    found.set(n, { n, goal, state, evidence });
  }
  const missing = goals.flatMap((_, i) => (found.has(i + 1) ? [] : [i + 1]));
  if (missing.length)
    throw refused(
      `no answer for goal ${missing.join(", ")} of the card: one \`${GOAL_LINE}\` line for each of its ${goals.length}`,
    );
  return [...found.values()].toSorted((a, b) => a.n - b.n);
}
