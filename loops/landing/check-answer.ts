// What one of `risa check-and-land`'s side-by-side checks answers (landing-call-0): the one
// shape its child processes write as JSON to the file the command names, whatever the check.
import { readFileSync, renameSync, writeFileSync } from "node:fs";

import type { Goal } from "../review/door.ts";

/** A finding: its place (`file:line`, or the job or suite it is in), what is wrong, and what its check adds. */
export type CheckFinding = {
  where: string;
  what: string;
  /** a code review's level: a follow-up or a test-pruning finding never blocks */
  level?: string;
  /** Codex's thread id, which the builder answers */
  thread?: string;
  /** Codex's priority (`P0` to `P3`), null where its finding has no badge */
  priority?: string | null;
  /** the backlog item a Codex finding below P1 was filed as (codex-late.ts) */
  item?: string;
};

/**
 * A check's answer. `passed` alone lets the landing go on: `not-run` is a check that gave no
 * answer (a runner fault, a verdict that can't be read), never a pass.
 */
export type CheckAnswer = {
  result: "passed" | "failed" | "not-run";
  /** what the report says in place of "passed" for a check that let the landing go on and reviewed nothing */
  unreviewed?: "not asked" | "no review";
  /** one line: what it passed on, or why it has no answer */
  note: string;
  /** what blocks */
  findings: CheckFinding[];
  /** what doesn't block and the builder should see (follow-ups, the trunk's own failures) */
  others: CheckFinding[];
  /** the code review's round */
  round?: number;
  /** the code review's answer to each of the card's goals; `unanswered` where its record has none */
  goals?: (Goal | { n: number; goal: string; state: "unanswered" })[];
  /** Codex's state where it gave no review (`out-of-credits`, `no-environment`, `off`) */
  codexState?: string;
  /** how many passes Codex has answered on the PR, this one counted */
  codexPasses?: number;
  /** files with the whole text, beside the check's own log */
  files?: string[];
};

/** An answer of each result, with NOTE; MORE sets the rest. */
const answerOf =
  (result: CheckAnswer["result"]) =>
  (note: string, more: Partial<CheckAnswer> = {}): CheckAnswer => ({
    result,
    note,
    findings: [],
    others: [],
    ...more,
  });
export const passed = answerOf("passed");
export const failed = answerOf("failed");
export const notRun = answerOf("not-run");

/** Write ANSWER to FILE, whole or not at all: the command may read it as this process is ended. */
export function writeAnswer(file: string, answer: CheckAnswer): void {
  writeFileSync(`${file}.part`, `${JSON.stringify(answer, null, 2)}\n`);
  renameSync(`${file}.part`, file);
}

/** The answer in FILE, or null when the check wrote none. A file that isn't one throws. */
export function readAnswer(file: string): CheckAnswer | null {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  return JSON.parse(text) as CheckAnswer;
}
