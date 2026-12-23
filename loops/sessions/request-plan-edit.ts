// The plan edit a task's brief names (RISA-3098), and the filing that asks first whether the plan
// already holds it: then nothing is filed. The plan is read by whoever is handed in.
import { readFileSync } from "node:fs";
import { oneLine } from "../attention/door.ts";
import { clip } from "./request-text.ts";
import { createRequest } from "./request-store.ts";
import type { SessionRequest } from "./request-store.ts";

/**
 * A plan edit a task's brief names (RISA-3098), on its own line:
 * `Plan edit: <topic> slice <n>, <Field>: <value>` (a field on the slice's fields line)
 * or `Plan edit: <topic> slice <n> adds: <text>` (text in the slice's section).
 */
export type PlanEdit = { topic: string; slice: number; field?: string; value?: string; adds?: string };

/** The topic's plan text (the store's current copy for a store topic), or null. */
export type PlanReader = (topic: string) => string | null;

const PLAN_EDIT =
  /^[\s>*-]*Plan edit:\s*`?([a-z0-9]+(?:-[a-z0-9]+)*)`?\s+slice\s+(\d+)\s*[,:·]?\s*(.+?)\s*$/im;

const unquote = (s: string) =>
  s
    .trim()
    .replace(/^`(.*)`$/, "$1")
    .replace(/^"(.*)"$/, "$1")
    .trim();

/** The plan edit BRIEF names, or null when it names none that reads as a field and value or added text. */
export function planEditOf(brief: string): PlanEdit | null {
  const m = PLAN_EDIT.exec(brief);
  if (!m) return null;
  const [, topic, n, rest] = m;
  const slice = Number(n);
  const adds = /^adds:\s*(.*)$/i.exec(rest);
  if (adds) {
    const text = unquote(adds[1]);
    return text ? { topic, slice, adds: text } : null;
  }
  const fv = /^([A-Z][A-Za-z]*(?: [A-Za-z]+)*):\s*(\S.*)$/.exec(unquote(rest));
  return fv ? { topic, slice, field: fv[1], value: unquote(fv[2]) } : null;
}

/**
 * Whether PLAN already holds EDIT: the slice's first non-blank line under its heading
 * (its fields line) has `<Field>: <value>` among its `·` parts, or the slice's section
 * (to the next heading at its level or above) contains the added text.
 */
export function planHolds(plan: string, edit: PlanEdit) {
  const lines = plan.split("\n");
  const head = new RegExp(`^(#{2,6})\\s+Slice\\s+${edit.slice}\\b`);
  const start = lines.findIndex((l) => head.test(l));
  if (start < 0) return false;
  const level = (head.exec(lines[start]) as RegExpExecArray)[1].length;
  let end = start + 1;
  for (; end < lines.length; end++) {
    const h = /^(#{1,6})\s/.exec(lines[end]);
    if (h && h[1].length <= level) break;
  }
  const section = lines.slice(start + 1, end);
  if (edit.adds !== undefined) return section.join("\n").includes(edit.adds);
  const fields = section.find((l) => l.trim());
  return Boolean(fields?.split("·").some((p) => p.trim() === `${edit.field}: ${edit.value}`));
}

/** Where a skipped plan-edit check says so. */
type Warn = (line: string) => void;

const stderrLine: Warn = (line) => void process.stderr.write(`${line}\n`);

/**
 * The one line saying a task's plan edit is already in its plan, or null: BRIEF names
 * no edit that reads, the plan can't be read (WARN gets one line naming why), or it lacks the edit.
 */
export function heldEditLine(brief: string, readPlan: PlanReader, warn: Warn = stderrLine) {
  const edit = planEditOf(brief);
  if (!edit) return null;
  let plan: string | null;
  try {
    plan = readPlan(edit.topic);
  } catch (e) {
    // fallback: an unreadable plan files the task as before, saying the check never ran
    warn(
      `Plan-edit check skipped: ${edit.topic}'s plan could not be read (${oneLine(e instanceof Error ? e.message : String(e))}); the task is filed as before.`,
    );
    return null;
  }
  if (plan === null || !planHolds(plan, edit)) return null;
  const what =
    edit.adds !== undefined ? `adds "${clip(oneLine(edit.adds), 60)}"` : `${edit.field}: ${edit.value}`;
  return `Not requested: ${edit.topic}'s plan already holds the edit (slice ${edit.slice}, ${what}); no task opened.`;
}

/**
 * Files a request as createRequest does, except a task whose brief names a plan edit
 * READPLAN's plan already holds: nothing is filed, and `held` is the line saying so.
 */
export function fileRequest(
  dir: string,
  opts: Parameters<typeof createRequest>[1],
  readPlan?: PlanReader,
  warn: Warn = stderrLine,
): { request: SessionRequest } | { held: string } {
  if (opts.role === "task" && opts.brief && readPlan) {
    const held = heldEditLine(readFileSync(opts.brief, "utf8"), readPlan, warn);
    if (held) return { held };
  }
  return { request: createRequest(dir, opts) };
}
