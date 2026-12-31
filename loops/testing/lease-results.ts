// What testing tells queueing of the kinds it owns (RISA-4798): the commands lease-kinds.json names,
// which queueing runs without knowing what they read. KIND: check, read from the check log, or
// browser, read from the run log.
//
//   node loops/testing/lease-results.ts mark <kind>
//     where the kind's log ends now: the point a hold's own results start from
//   node loops/testing/lease-results.ts results <kind> --worktree W (--since MARK | --last)
//     what WORKTREE's runs recorded since MARK, or the last one recorded at all. Exit 0: recorded;
//     1: recorded, and it failed (a browser run's alone: a failed check's words say so, and its wait
//     has always exited 0); 3: nothing recorded, and nothing printed
//   node loops/testing/lease-results.ts usual <kind> LABEL…
//     a line for each holder's LABEL: its usual seconds, empty with none recorded
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { checkLogPath, median, parseLog } from "./check-times.ts";
import { mainCheckout } from "../shared/checkout.ts";
import { isMain } from "../shared/is-main.mjs";
import { runLogIn } from "../shared/run-log-path.ts";

type Env = Record<string, string | undefined>;
type Kind = "check" | "browser";

/** The exits of `results`. */
export const RECORDED = 0;
export const FAILED = 1;
export const NONE = 3;

/** How far back `--last` and `usual` look, in log lines. */
const LAST_LINES = 2000;
const USUAL_LINES = 1000;
/** The usual seconds are the median of this many passing checks. */
const USUAL_RUNS = 20;

const mainOf = (env: Env): string => env.RISA_MAIN || mainCheckout(process.cwd()) || ".";
/** The file a finished run of KIND records its result in. */
const logOf = (kind: Kind, env: Env): string =>
  kind === "check" ? checkLogPath(mainOf(env), env) : runLogIn(env, join(mainOf(env), ".loops"));

/** LOG's size in bytes, 0 when there is none yet. */
export const markOf = (log: string): number => (existsSync(log) ? statSync(log).size : 0);

/** LOG's lines past byte SINCE (all of it if it's shorter now), or its last ones. */
function linesOf(log: string, since: number | "last"): string[] {
  if (!existsSync(log)) return [];
  const bytes = readFileSync(log);
  const from = since === "last" || bytes.length < since ? 0 : since;
  const lines = bytes.subarray(from).toString("utf8").split("\n").filter(Boolean);
  return since === "last" ? lines.slice(-LAST_LINES) : lines;
}

/**
 * A check log line in words: its outcome, then the line. Only a check that went quiet is called a hang: one
 * stopped at its budget may have been printing still (RISA-6307).
 */
function checkWords(line: string): string {
  const f = line.split("\t");
  const [start, , , mode, reason, secs, , , exit] = f;
  const [step, failed, flaky, breach] = f.slice(12, 16);
  const outcome =
    exit === "0"
      ? "passed"
      : exit === "124"
        ? `stopped at its ${breach || "limit"}${breach === "silence" ? " (a hang)" : ""}`
        : exit === "125"
          ? "a time breach (its tests passed)"
          : `failed (exit ${exit})`;
  const more = `${step ? `; step ${step}` : ""}${failed ? `; failed: ${failed}` : ""}${flaky ? `; flaky: ${flaky}` : ""}`;
  return `  ${outcome}: the ${mode} check "${reason}", ${secs} s, started ${start}${more}\n    ${f.join(" | ")}`;
}

type BrowserEvent = { kind?: string; worktree?: string; check?: string; result?: string };
/** A run log line as its event; null for one cut short by a killed writer. */
function eventOf(line: string): BrowserEvent | null {
  try {
    return JSON.parse(line) as BrowserEvent;
  } catch {
    return null; // fallback: a broken line is no run's result
  }
}

/** What WORKTREE's runs of KIND recorded in LOG since SINCE: the words, and the exit saying how it went. */
export function resultsOf(
  kind: Kind,
  { log, worktree, since, main }: { log: string; worktree: string; since: number | "last"; main: string },
): { words: string; exit: number } {
  const lines = linesOf(log, since);
  // The main checkout's checks are logged by its folder's name.
  const own = (name?: string) => name === worktree || (worktree === "main" && name === basename(main));
  const found =
    kind === "check"
      ? lines.filter((l) => own(l.split("\t")[1])).map((l) => ({ words: checkWords(l), failed: false }))
      : lines.flatMap((l) => {
          const e = eventOf(l);
          if (e?.kind !== "browser" || e.worktree !== worktree) return [];
          // not-run: a timing check the machine was too busy for (RISA-5521).
          const failed = ["fail", "timeout", "not-run"].includes(e.result ?? "");
          return [{ words: `  ${e.check}: ${e.result}\n    ${l}`, failed }];
        });
  const told = since === "last" ? found.slice(-1) : found;
  if (!told.length) return { words: "", exit: NONE };
  const heading = since === "last" ? `Its last ${kind} result, in ${log}:` : `Its result, in ${log}:`;
  return {
    words: [heading, ...told.map((t) => t.words)].join("\n"),
    exit: told.some((t) => t.failed) ? FAILED : RECORDED,
  };
}

/**
 * The usual seconds of a hold labelled LABEL, by the check log's TEXT: the median of the last 20
 * passing checks, or of their static steps for a typecheck (RISA-4218: a landing's typecheck, or a
 * load run, records no time of its own and made every wait behind it unknown). Null with none.
 */
export function usualOf(text: string, label: string): number | null {
  const passed = parseLog(text.split("\n").filter(Boolean).slice(-USUAL_LINES).join("\n")).runs.filter(
    (r) => r.exit === 0,
  );
  const secs = label.includes("typecheck")
    ? passed.flatMap((r) => r.stepTimes.find((s) => s.step === "static")?.seconds ?? [])
    : passed.map((r) => r.seconds);
  return secs.length ? Math.max(1, Math.round(median(secs.slice(-USUAL_RUNS)))) : null;
}

const USAGE =
  "usage: lease-results.ts mark <check|browser> | results <check|browser> --worktree W (--since MARK | --last) | usual <check|browser> LABEL…";

function main(args: string[], env: Env): number {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { worktree: { type: "string" }, since: { type: "string" }, last: { type: "boolean" } },
  });
  const [command, kind, ...labels] = positionals;
  if (kind !== "check" && kind !== "browser") throw new Error(USAGE);
  const log = logOf(kind, env);
  if (command === "mark") {
    console.log(markOf(log));
    return 0;
  }
  if (command === "usual") {
    const text = kind === "check" && existsSync(log) ? readFileSync(log, "utf8") : "";
    for (const label of labels) console.log(usualOf(text, label) ?? "");
    return 0;
  }
  const { worktree, since, last } = values;
  if (command !== "results" || !worktree || !(last || /^\d+$/.test(since ?? ""))) throw new Error(USAGE);
  const told = resultsOf(kind, { log, worktree, since: last ? "last" : Number(since), main: mainOf(env) });
  if (told.words) console.log(told.words);
  return told.exit;
}

if (isMain(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2), process.env);
  } catch (e) {
    console.error(`lease-results.ts: ${(e as Error).message}`);
    process.exitCode = 64;
  }
}
