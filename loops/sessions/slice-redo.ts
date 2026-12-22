// A topic's rerun log (RISA-2117): a Sonnet slice that failed its check twice, got a
// code-review blocker or stepped up itself (slice-step-up.ts) reruns once on Opus, and each rerun is one JSON
// line of <main>/.loops/.watch/<topic>/redo.jsonl (RISA_WATCH_DIR for the folder), so the
// redo rate can be counted. A line:
//   { slice, from: "sonnet", to: "opus", why, tokens, at }
// `why` is check-failed-twice, code-blocker or stepped-up; `tokens` the Sonnet attempt's weighted
// tokens: weightedTokens (cost/token-price.ts) summed over the topic's transcript rows the
// cost reader assigns to `slice <n>` (cost/cost.ts transcriptRows, subagent transcripts
// included), Sonnet-model rows only.
//
// Exports:
//   redoPath(main, topic, env)          the log's file
//   readRedos(main, topic, env)         its lines, parsed; a torn line is skipped with a
//       stderr line naming it
//   sonnetTokens(rows, n)               the Sonnet rows' weighted tokens for slice N. Pure.
//   recordRedo(main, topic, n, why, { env, rows })  appends the line (async: cost/cost.ts, for
//       transcriptRows, is imported only here, so the `model` CLI loads no cost graph); a second rerun of
//       the slice, or a reason not in REDO_WHYS, throws RedoRefusal. ROWS (attributed
//       rows) stand in for transcriptRows (tests).
//   redoModel(main, topic, n, env)      "opus" once recorded, else null
//   redoCount(main, topic, env)         the number of reruns
//   redoBriefPath(main, topic, n, env)  a rerun's brief, beside the log (brief-<n>.md):
//       written by slice-session.ts redo (a code blocker) or slice-step-up.ts, read by
//       the rerun's start
//   rerunDuePath(main, topic, n, env)   rerun-due-<n> beside the log: slice-failures.ts writes it at a
//       Sonnet slice's second real check failure (the two failures' start times, one a line),
//       read by its before-check and by watch.ts --handoff (RISA-3285)
//   codeBlockerBrief(main, topic, n, env)  that brief (async: skeptics.ts, loaded only
//       here): the topic's latest code review with blockers since its last landing
//       (skeptics.ts codeRecordsSince, in its skepticDir), its
//       findings naming slice N (all of them when none names a slice), as the thing to fix,
//       with the review id (RISA-3092). None recorded, or none naming slice N: RedoRefusal.
//
// CLI: node slice-redo.ts model <main> <topic> <n>   prints slice N's rerun model
//     (redoModel), or nothing (commands/new.sh's model line takes it first).
//   node slice-redo.ts brief <main> <topic> <n>   prints slice N's code-blocker rerun
//     brief file (redoBriefPath) when one is recorded, or nothing (prompts/slice.md
//     names it as the first read, RISA-3100).
//   node slice-redo.ts state <main> <topic> <n>   both in one start (prompts/slice.sh,
//     RISA-3619): a `brief=<file or nothing>` line, then `model=<model or nothing>`; the
//     brief line comes first, so an unreadable log still names the brief.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isMain } from "../shared/is-main.mjs";
import { weightedTokens } from "../cost/token-price.ts";
import { describe } from "../roles/door.ts";
import { fragmentText, wordsAt } from "../shared/prompt-text.ts";

/** The reasons a rerun is recorded for. */
export const REDO_WHYS = ["check-failed-twice", "code-blocker", "stepped-up"] as const;
export type RedoWhy = (typeof REDO_WHYS)[number];

export type Redo = { slice: number; from: string; to: string; why: string; tokens: number; at: string };

type Env = Record<string, string | undefined>;

/** A refused rerun: a second one for the slice, or an unknown reason. */
export class RedoRefusal extends Error {}

/** The topic's rerun log. */
export const redoPath = (main: string, topic: string, env: Env = process.env) =>
  join(env.RISA_WATCH_DIR || join(main, ".loops", ".watch"), topic, "redo.jsonl");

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
    .filter((r) => r.line === line && /sonnet/i.test(r.model ?? ""))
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
  const attributed = rows ?? (await import("../cost/cost.ts")).transcriptRows(main, topic, env).rows;
  const tokens = sonnetTokens(attributed, slice);
  const redo: Redo = { slice, from: "sonnet", to: rerunModel(), why, tokens, at: new Date().toISOString() };
  const file = redoPath(main, topic, env);
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(redo)}\n`);
  return redo;
}

/** The model a slice reruns on. */
const rerunModel = () => describe("slice", { when: "reopen" }).model.claude ?? "";

/** Slice N's rerun model: that, once its rerun is recorded, else null. */
export const redoModel = (main: string, topic: string, n: number | string, env: Env = process.env) =>
  readRedos(main, topic, env).some((r) => r.slice === Number(n)) ? rerunModel() : null;

/** How many of the topic's slices have rerun. */
export const redoCount = (main: string, topic: string, env: Env = process.env) =>
  readRedos(main, topic, env).length;

/** A rerun's brief file (a code blocker's or a step-up's): brief-<n>.md beside the topic's rerun log. */
export const redoBriefPath = (main: string, topic: string, n: number | string, env: Env = process.env) =>
  join(dirname(redoPath(main, topic, env)), `brief-${Number(n)}.md`);

/** The rerun-due file of slice N: rerun-due-<n> beside the topic's rerun log (slice-failures.ts). */
export const rerunDuePath = (main: string, topic: string, n: number | string, env: Env = process.env) =>
  join(dirname(redoPath(main, topic, env)), `rerun-due-${Number(n)}`);

type Finding = { level: string; where: string; what: string; slice?: number };

/** A part of the rerun brief (loops/sessions/words.md), read when called. */
const part = (name: string, values: Record<string, unknown>, on: string[] = []) =>
  fragmentText(name, wordsAt(new URL("./words.md", import.meta.url)), {
    values: new Map(Object.entries(values).map(([k, v]) => [k, String(v)])),
    on: new Set(on),
  });

/**
 * Slice N's code-blocker rerun brief: the latest blockers code review's findings for it, and
 * the review id; refuses (RedoRefusal) with no blockers recorded or none for slice N.
 */
export async function codeBlockerBrief(
  main: string,
  topic: string,
  n: number | string,
  env: Env = process.env,
): Promise<{ id: string; text: string }> {
  const { codeRecordsSince, skepticDir } = await import("../asks/skeptics.ts");
  const dir = skepticDir(main, env);
  const slice = Number(n);
  const review = codeRecordsSince(dir, topic).findLast((r: { verdict?: string }) => r.verdict === "blockers");
  if (!review)
    throw new RedoRefusal(
      `${topic} has no code review with blockers recorded since its last landing: no code-blocker rerun of slice ${slice}`,
    );
  const findings: Finding[] = review.findings ?? [];
  const named = findings.some((f) => f.slice != null);
  const mine = named ? findings.filter((f) => f.slice === slice) : findings;
  if (!mine.length)
    throw new RedoRefusal(
      `code review ${review.id} (${topic}'s latest with blockers) names no finding on slice ${slice}: no code-blocker rerun`,
    );
  const findingLines = mine.map((f) =>
    part("code-blocker-finding", { level: f.level, where: f.where, what: f.what }),
  );
  const text = part(
    "code-blocker",
    { id: review.id, why: review.why, findings: findingLines.join("\n") },
    review.why ? ["why"] : [],
  );
  return { id: review.id, text: `${text}\n` };
}

if (isMain(import.meta.url)) {
  const [cmd, main, topic, n] = process.argv.slice(2);
  if ((cmd !== "model" && cmd !== "brief" && cmd !== "state") || !main || !topic || !n) {
    console.error("usage: slice-redo.ts model|brief|state <main> <topic> <n>");
    process.exitCode = 1;
  } else if (cmd === "brief") {
    const file = redoBriefPath(main, topic, n);
    if (existsSync(file)) console.log(file);
  } else if (cmd === "state") {
    const file = redoBriefPath(main, topic, n);
    console.log(`brief=${existsSync(file) ? file : ""}`);
    console.log(`model=${redoModel(main, topic, n) ?? ""}`);
  } else {
    const model = redoModel(main, topic, n);
    if (model) console.log(model);
  }
}
