// A topic's rerun log (RISA-2117): a slice that failed its check twice, got a code-review blocker or stepped
// up itself reruns once on the model agent roles names (stepsUpTo), and each rerun is one JSON line of
// <main>/.loops/.watch/<topic>/redo.jsonl (RISA_WATCH_DIR for the folder), so the redo rate can be counted:
//   { slice, from: "sonnet", to: "opus", why, tokens, at }
// `why` is one of REDO_WHYS; `tokens` the first attempt's weighted tokens, summed over the topic's
// transcript rows the cost reader assigns to `slice <n>`, those of the model in `from` only.
//
//   node redo-log.ts model <main> <topic> <n>   prints slice N's rerun model, or nothing (commands/new.sh and
//                                              commands/review-facts.ts run it)
//
// Beside the log: a rerun's brief (brief-<n>.md) and that a rerun is due (rerun-due-<n>).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { roleOfPrompt, stepsUpTo } from "../roles/door.ts";
import { transcriptRows, weightedTokens } from "../usage/door.ts";
import { isMain } from "../shared/is-main.mjs";
import { watchDirOf } from "./watch-state.ts";

/** What a slice's first attempt is stored as: in the log's `from`, and in its tag. */
const ATTEMPT = "sonnet";

/** The tag slice N's attempt is kept under when it reruns. Pure. */
export const attemptTag = (topic: string, n: number | string) => `${ATTEMPT}-attempt/${topic}/${n}`;

/** The reasons a rerun is recorded for. */
export const REDO_WHYS = ["check-failed-twice", "code-blocker", "stepped-up"] as const;
export type RedoWhy = (typeof REDO_WHYS)[number];

export type Redo = { slice: number; from: string; to: string; why: string; tokens: number; at: string };

type Env = Record<string, string | undefined>;

/** A refused rerun: a second one for the slice, or an unknown reason. */
export class RedoRefusal extends Error {}

/** The topic's rerun log. */
export const redoPath = (main: string, topic: string, env: Env = process.env) =>
  join(watchDirOf(join(main, ".loops"), env), topic, "redo.jsonl");

/** The log's lines, parsed; none when there is no log. */
export function readRedos(main: string, topic: string, env: Env = process.env): Redo[] {
  const file = redoPath(main, topic, env);
  if (!existsSync(file)) return [];
  const out: Redo[] = [];
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((line: string, i: number) => {
      if (!line.trim()) return;
      let r;
      try {
        r = JSON.parse(line);
      } catch {
        // fallback: a torn line is skipped, said on stderr below
        r = null;
      }
      if (r && Number.isInteger(r.slice)) out.push(r);
      else process.stderr.write(`slice-redo: ${file}:${i + 1}: not a rerun line, skipped\n`);
    });
  return out;
}

/** The Sonnet rows' weighted tokens among ROWS assigned to slice N, rounded. Pure. */
export function sonnetTokens(rows: { line?: string; model: string }[], n: number | string) {
  const line = `slice ${Number(n)}`;
  const sum = rows
    .filter((r) => r.line === line && (r.model ?? "").toLowerCase().includes(ATTEMPT))
    .reduce((t, r) => t + weightedTokens(r), 0);
  return Math.round(sum);
}

/** Records slice N's rerun on Opus for WHY; refuses a second one for the slice. */
export async function recordRedo(
  main: string,
  topic: string,
  n: number | string,
  why: string,
  { env = process.env, rows }: { env?: Env; rows?: { line?: string; model: string }[] } = {},
): Promise<Redo> {
  if (!(REDO_WHYS as readonly string[]).includes(why))
    throw new RedoRefusal(`rerun reason "${why}": one of ${REDO_WHYS.join(", ")}`);
  const slice = Number(n);
  if (readRedos(main, topic, env).some((r) => r.slice === slice))
    throw new RedoRefusal(`slice ${slice} of ${topic} has already rerun on opus: no second rerun`);
  // No plan topic is asked for: that only decides whether planning's rows are kept, never a slice's.
  const facts = { isTopic: () => false, roleOf: roleOfPrompt };
  const attributed = rows ?? transcriptRows(main, topic, { env, ...facts }).rows;
  const tokens = sonnetTokens(attributed, slice);
  const redo: Redo = { slice, from: ATTEMPT, to: rerunModel(), why, tokens, at: new Date().toISOString() };
  const file = redoPath(main, topic, env);
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(redo)}\n`);
  return redo;
}

/** The model a slice reruns on. */
const rerunModel = () => stepsUpTo("slice", ATTEMPT) ?? "";

/** Slice N's rerun model: that, once its rerun is recorded, else null. */
export const redoModel = (main: string, topic: string, n: number | string, env: Env = process.env) =>
  readRedos(main, topic, env).some((r) => r.slice === Number(n)) ? rerunModel() : null;

/** How many of the topic's slices have rerun. */
export const redoCount = (main: string, topic: string, env: Env = process.env) =>
  readRedos(main, topic, env).length;

/** A rerun's brief file, a code blocker's or a step-up's, which the rerun's start leads with. */
export const redoBriefPath = (main: string, topic: string, n: number | string, env: Env = process.env) =>
  join(dirname(redoPath(main, topic, env)), `brief-${Number(n)}.md`);

/**
 * That slice N's rerun is due: its two real check failures' start times, one a line (check-failures.ts), read
 * before its next check and as its hand-off is read out (RISA-3285).
 */
export const rerunDuePath = (main: string, topic: string, n: number | string, env: Env = process.env) =>
  join(dirname(redoPath(main, topic, env)), `rerun-due-${Number(n)}`);

if (isMain(import.meta.url)) {
  const [cmd, main, topic, n] = process.argv.slice(2);
  if (cmd !== "model" || !main || !topic || !n) {
    console.error("usage: redo-log.ts model <main> <topic> <n>");
    process.exitCode = 1;
  } else {
    const model = redoModel(main, topic, n);
    if (model) console.log(model);
  }
}
