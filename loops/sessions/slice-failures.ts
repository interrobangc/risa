// A Sonnet slice's real hand-off check failures (RISA-2117): at its second, the check
// runner's last line tells the slice to hand off with `rerun on opus`, and the
// orchestrator runs `prd slice <topic> <n> --redo check-failed-twice`.
//
// A failure is real when it is a `slice hand-off` check of that worktree that failed, and
// not: every failed test file flaky; stopped by a limit (`breach`: budget or silence); or
// run under load: the load gate gave up (`loadWaited` at RISA_LOAD_WAIT, 600 s) or started
// it because the load wasn't falling (`loadGate` "trend", RISA-3676); or a time-gate
// failure (verdict `fail`: its tests passed but it took too long).
//
// A failure whose every failed file only timed out (the log's last field) is judged by a
// run alone (RISA-3217), since the load at a check's start doesn't tell a slow test from a
// hang: when the rerun line would print, those files run once each, one at a time, under
// the longest limits the tests take. All passing, that failure doesn't count; one that
// times out again, fails any other way or can't be judged (ALONE_LIMIT_MS spent, no
// report) does. The check's exit stays a failure.
//
// Exports:
//   realFailures(runs, worktree, env)  the check log's runs (check-times.mjs parseLog) that
//       are WORKTREE's real hand-off failures (WORKTREE: its path or its name, the log's
//       second field), those that only timed out among them. Pure.
//   aloneRunner(worktree, opts)        a function: whether a test file passes alone, each
//       run once, all of them within the limit
//   rerunHandoff(n)                     the hand-off's first two lines for the rerun
//   stepUpHandoff(n)                    the same for a step-up (slice-step-up.ts)
//   mainCheckout(worktree, env)         the main checkout: RISA_MAIN, else the first worktree
//   RERUN_LINE                          the line the check runner prints at the second
//   TIMED_OUT_LINE(files)               the line in its place: they pass alone, hand off as usual
//   afterCheck({ worktree, branch, main, log, env, model, alone })  RERUN_LINE when the branch is
//       a slice branch whose model (MODEL, default slice-session.ts modelOf) is sonnet, no
//       rerun is recorded (slice-redo.ts redoModel) and the log has two or more real
//       failures for the worktree; TIMED_OUT_LINE when there would be two but for failures
//       that only timed out and pass alone, this check's among them; else null.
//
// CLI: node slice-failures.ts after-check <worktree> [--log <file>]   check-run.sh runs it
//     after a failed `slice hand-off` check; prints afterCheck's line, or nothing. The log:
//     --log, else RISA_CHECK_LOG, else <main>/.loops/.check-times.log (the main checkout:
//     RISA_MAIN, else the worktree's repo's first worktree). Never fails: an error it can't
//     judge past is one stderr line, `slice-failures: couldn't judge the rerun: <error>`.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { branchKinds } from "../config/config.mjs";
import { parseLog } from "../check-times.mjs";
import { redoModel } from "./slice-redo.ts";

type Env = Record<string, string | undefined>;
type Run = {
  worktree: string;
  reason: string;
  exit: number;
  failedFiles: string[];
  flakyFiles: string[];
  timedOutFiles: string[];
  breach: string;
  verdict: string;
  loadWaited: number | null;
  loadGate: string;
};

/** The load gate's limit, in seconds (lib.sh load_gate_wait). */
const loadLimit = (env: Env) => {
  const v = Number(env.RISA_LOAD_WAIT);
  return env.RISA_LOAD_WAIT && Number.isFinite(v) && v >= 0 ? v : 600;
};

/** WORKTREE's real `slice hand-off` check failures among RUNS. Pure. */
export function realFailures<R extends Run>(runs: R[], worktree: string, env: Env = process.env): R[] {
  const name = basename(worktree);
  const limit = loadLimit(env);
  return runs.filter(
    (r) =>
      r.worktree === name &&
      r.reason === "slice hand-off" &&
      r.exit !== 0 &&
      !r.breach &&
      r.verdict !== "fail" &&
      !(r.loadWaited !== null && r.loadWaited >= limit) &&
      r.loadGate !== "trend" &&
      !(r.failedFiles.length > 0 && r.failedFiles.every((f) => r.flakyFiles.includes(f))),
  );
}

/** The hand-off's first two lines for the rerun: the marker alone (slice-handoff.mjs isFinal), then `rerun on opus`. */
export const rerunHandoff = (n: string | number) => `Hand-off: slice ${n}\nrerun on opus`;

/** A step-up's two lines (slice-step-up.ts): the second names it, so it isn't the two failures'. */
export const stepUpHandoff = (n: string | number) => `${rerunHandoff(n)} (stepped-up)`;

export const RERUN_LINE = (n: string | number) =>
  `This Sonnet slice failed its check twice: hand off now with "Hand-off: slice ${n}" alone on the first line and "rerun on opus" on the next`;

export const TIMED_OUT_LINE = (files: string[]) =>
  `The only failed test files passed Vitest's time limit under load, and they pass alone: ${files.join(" ")}. Hand off as usual, naming them (CI judges them)`;

/** Whether RUN's every failed file only timed out. */
const onlyTimedOut = (r: Run) =>
  r.failedFiles.length > 0 && r.failedFiles.every((f) => r.timedOutFiles.includes(f));

/** The ceiling on all of one check's runs alone: they hold its lease. */
export const ALONE_LIMIT_MS = 480_000;
/** The load at which the tests' limits reach their cap, five times (test-limits.mjs). */
const LONGEST_LIMITS_LOAD = "45";
const RUN_GROUP = fileURLToPath(new URL("../shared/run-group.mjs", import.meta.url));

/** A function telling whether a test file of WORKTREE passes a Vitest run alone; false when unsure. */
export function aloneRunner(
  worktree: string,
  { env = process.env, limit = ALONE_LIMIT_MS }: { env?: Env; limit?: number } = {},
) {
  const until = Date.now() + limit;
  const judged = new Map<string, boolean>();
  const run = (file: string) => {
    const left = until - Date.now();
    if (left <= 0 || !existsSync(join(worktree, file))) return false;
    const work = mkdtempSync(join(tmpdir(), `slice-alone-rt${process.pid}-`));
    const report = join(work, "report.json");
    // The check's state folder is gone, and a quarantined test that timed out must run, not skip.
    const { RISA_CHECK_STATE: _state, RISA_CHECK_COUNTS: _counts, ...rest } = env;
    try {
      const r = spawnSync(
        process.execPath,
        [
          ...[RUN_GROUP, String(left), String(Number.MAX_SAFE_INTEGER)],
          ...[join(worktree, "node_modules/.bin/vitest"), "run", "--no-file-parallelism", file],
          ...["--reporter=json", `--outputFile.json=${report}`],
        ],
        {
          cwd: worktree,
          env: { ...rest, RISA_TEST_LOAD: LONGEST_LIMITS_LOAD, RISA_QUARANTINE_RUN: file },
          stdio: "ignore",
        },
      );
      if (r.status !== 0 || !existsSync(report)) return false;
      // A run that passed with none of the file's tests run proves nothing.
      const results: { name: string; status: string; assertionResults?: { status: string }[] }[] = JSON.parse(
        readFileSync(report, "utf8"),
      ).testResults;
      const path = realpathSync(join(worktree, file));
      return results.some(
        (t) =>
          t.name === path && t.status === "passed" && t.assertionResults?.some((a) => a.status === "passed"),
      );
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  };
  return (file: string) => {
    const known = judged.get(file);
    if (known !== undefined) return known;
    const passed = run(file);
    judged.set(file, passed);
    return passed;
  };
}

/** The rerun line when this check was a Sonnet slice's second real failure, the timed-out line when only a run alone excused it, else null. */
export async function afterCheck({
  worktree,
  branch,
  main,
  log,
  env = process.env,
  model,
  alone = aloneRunner(worktree, { env }),
}: {
  worktree: string;
  branch: string;
  main: string;
  log: string;
  env?: Env;
  model?: (main: string, worktree: string, topic: string, n: string) => string;
  alone?: (file: string) => boolean;
}): Promise<string | null> {
  const slice = branchKinds().sliceOf(branch);
  if (!slice) return null;
  const { topic, n } = slice;
  if (redoModel(main, topic, n, env)) return null;
  const modelFn = model ?? (await import("./slice-session.ts")).modelOf;
  if (modelFn(main, worktree, topic, n) !== "sonnet") return null;
  const text = existsSync(log) ? readFileSync(log, "utf8") : "";
  const { runs } = parseLog(text);
  const failures = realFailures(runs, worktree, env);
  if (failures.length < 2) return null;
  // Only what a run alone could change is run: none once two others count.
  let real = failures.filter((r) => !onlyTimedOut(r)).length;
  const excused: Run[] = [];
  for (const r of failures.filter(onlyTimedOut)) {
    if (real >= 2) break;
    if (r.failedFiles.every(alone)) excused.push(r);
    else real++;
  }
  if (real >= 2) return RERUN_LINE(n);
  // This check's own run: one that failed otherwise is the slice's to fix.
  const last = runs.findLast((r) => r.worktree === basename(worktree));
  return last && excused.includes(last) ? TIMED_OUT_LINE(last.failedFiles) : null;
}

/** The main checkout: RISA_MAIN, else WORKTREE's repo's first worktree. */
export function mainCheckout(worktree: string, env: Env = process.env) {
  if (env.RISA_MAIN) return env.RISA_MAIN;
  const r = spawnSync("git", ["-C", worktree, "worktree", "list", "--porcelain"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const first = r.status === 0 ? (r.stdout.split("\n")[0] ?? "").replace(/^worktree /, "") : "";
  if (!first) throw new Error(`no main checkout from ${worktree} (git worktree list exited ${r.status})`);
  return first;
}

if (isMain(import.meta.url)) {
  const [cmd, worktree, ...rest] = process.argv.slice(2);
  if (cmd !== "after-check" || !worktree) {
    console.error("usage: slice-failures.ts after-check <worktree> [--log <file>]");
    process.exitCode = 1;
  } else {
    try {
      const i = rest.indexOf("--log");
      const main = mainCheckout(worktree);
      const log =
        (i >= 0 ? rest[i + 1] : undefined) ||
        process.env.RISA_CHECK_LOG ||
        join(main, ".loops", ".check-times.log");
      const b = spawnSync("git", ["-C", worktree, "branch", "--show-current"], { encoding: "utf8" });
      if (b.status !== 0) throw new Error(`the branch of ${worktree}: git exited ${b.status}`);
      const branch = b.stdout.trim();
      const line = branch ? await afterCheck({ worktree, branch, main, log }) : null;
      if (line) console.log(line);
    } catch (e) {
      // the check's exit stands; the rerun it couldn't judge says so
      console.error(`slice-failures: couldn't judge the rerun: ${e instanceof Error ? e.message : e}`);
    }
  }
}
