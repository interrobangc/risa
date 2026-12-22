// A Sonnet slice's real hand-off check failures (RISA-2117): at its second, the check
// runner's last line tells the slice to hand off with `rerun on opus`, and the
// orchestrator runs `prd slice <topic> <n> --redo check-failed-twice`.
//
// A failure is real when it is a `slice hand-off` check of that worktree that failed, and
// not: every failed test file flaky; stopped by a limit (`breach`: budget or silence) or
// refused because its tree moved while it ran (`breach` moved, RISA-4490); or
// run under load: the load gate gave up (`loadWaited` at RISA_LOAD_WAIT, 600 s) or started
// it because the load wasn't falling (`loadGate` "trend", RISA-3676); or a time-gate
// failure (verdict `fail`: its tests passed but it took too long); or Prettier's alone
// (step `format`: check-run.sh logs a static failure whose only section is format so,
// RISA-3204); or the doc budget's refusal (step `budget`: the hook's cheap first step,
// a doc a few bytes over; RISA-3668), which after-check names instead (BUDGET_LINE).
//
// A failure whose every failed file only timed out (the log's last field) is judged by a
// run alone (RISA-3217), since the load at a check's start doesn't tell a slow test from a
// hang: when the rerun line would print, those files run once each, one at a time, under
// the longest limits the tests take. All passing, that failure doesn't count; one that
// times out again, fails any other way or can't be judged (ALONE_LIMIT_MS spent, no
// report) does. The check's exit stays a failure.
//
// A failure whose every failed file also fails at the slice's base (RISA-3566) isn't the
// slice's: when the rerun line would print, those files run once each in a detached temp
// worktree at `git merge-base HEAD <prd branch>`, the slice's node_modules linked in, within
// the same ALONE_LIMIT_MS as the runs alone; one that passes there, or can't be judged, counts.
// A failure with no failed files (a static one) isn't judged: it counts.
//
// At the second real failure the CLI also writes rerun-due-<n> (slice-redo.ts rerunDuePath,
// the two failures' start times) so the line is more than advice (RISA-3285): before-check
// refuses a third hand-off check, and watch.ts --handoff names the redo.
//
// Exports:
//   realFailures(runs, worktree, env)  the check log's runs (check-times.ts parseLog) that
//       are WORKTREE's real hand-off failures (WORKTREE: its path or its name, the log's
//       second field), those that only timed out among them. Pure.
//   aloneRunner(worktree, opts)        a function: whether a test file passes alone, each
//       run once, all of them within the limit
//   baseRunner(worktree, opts)         a function: whether a test file fails at the slice's base
//       too (false when unsure), each run once within the limit; its close() removes the temp
//       worktree
//   rerunHandoff(n)                     the hand-off's first two lines for the rerun
//   stepUpHandoff(n)                    the same for a step-up (slice-step-up.ts)
//   mainCheckout(worktree, env)         the main checkout: RISA_MAIN, else the first worktree
//   RERUN_LINE                          the line the check runner prints at the second
//   TIMED_OUT_LINE(files)               the line in its place: they pass alone, hand off as usual
//   judgeCheck({ worktree, branch, main, log, env, model, alone, atBase })  { line, starts }: line
//       RERUN_LINE when the branch is a slice branch whose model (MODEL, default
//       slice-session.ts modelOf) is sonnet, no rerun is recorded (slice-redo.ts redoModel)
//       and the log has two or more real failures for the worktree not excused by a run
//       alone or at the base (STARTS: those two's start times); TIMED_OUT_LINE when there
//       would be two but for failures that only timed out and pass alone, this check's among
//       them; else null.
//       BUDGET_LINE, before all that, when this check's own run failed at step `budget`.
//   BUDGET_LINE                         the doc budget refused the check: trim the doc
//   afterCheck(same)                    judgeCheck's line
//   beforeCheck(worktree, env)          RERUN_LINE when the worktree's slice has a rerun-due
//       file and no rerun recorded, else null
//
// CLI: node slice-failures.ts after-check <worktree> [--log <file>]   check-run.sh runs it
//     after a failed `slice hand-off` check; prints afterCheck's line, or nothing, and with
//     the rerun line writes the rerun-due file. The log: --log, else RISA_CHECK_LOG, else
//     <main>/.loops/.check-times.log (the main checkout: RISA_MAIN, else the worktree's
//     repo's first worktree). Never fails: an error it can't judge past is one stderr line,
//     `slice-failures: couldn't judge the rerun: <error>`.
//   node slice-failures.ts before-check <worktree>   commands/arms-checkout.ts runs it before a
//     `slice hand-off` check's lease (RISA-3718): exits 3 printing RERUN_LINE when beforeCheck gives it, else 0 (an
//     error is one stderr line and 0).
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { branchKinds } from "../config/config.ts";
import { parseLog } from "../check-times.ts";
import { redoModel, rerunDuePath } from "./slice-redo.ts";

type Env = Record<string, string | undefined>;
type Run = {
  start: string;
  failedStep: string;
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

/** The load gate's limit, in seconds (queueing/load-gate.sh load_gate_wait). */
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
      r.failedStep !== "format" &&
      r.failedStep !== "budget" &&
      !(r.loadWaited !== null && r.loadWaited >= limit) &&
      r.loadGate !== "trend" &&
      !(r.failedFiles.length > 0 && r.failedFiles.every((f) => r.flakyFiles.includes(f))),
  );
}

/** The hand-off's first two lines for the rerun: the marker alone (slice-handoff.ts isFinal), then `rerun on opus`. */
export const rerunHandoff = (n: string | number) => `Hand-off: slice ${n}\nrerun on opus`;

/** A step-up's two lines (slice-step-up.ts): the second names it, so it isn't the two failures'. */
export const stepUpHandoff = (n: string | number) => `${rerunHandoff(n)} (stepped-up)`;

export const BUDGET_LINE =
  "The doc budget refused this check (the lines above name the doc and its bytes): trim the doc and check again; a budget refusal doesn't count toward the Opus rerun";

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
const RUN_GROUP = fileURLToPath(new URL("../shared/run-group.ts", import.meta.url));

type FileResult = { name: string; status: string; assertionResults?: { status: string }[] };

/**
 * FILE's result in a Vitest run of it alone in DIR (DIR's node_modules), under the longest
 * limits, given LEFT ms, with the run's exit status: null when the run gave no report for it.
 */
function runFile(
  dir: string,
  file: string,
  left: number,
  env: Env,
): (FileResult & { exit: number | null }) | null {
  const work = mkdtempSync(join(tmpdir(), `slice-alone-rt${process.pid}-`));
  const report = join(work, "report.json");
  // The check's state folder is gone, and a quarantined test that timed out must run, not skip.
  const { RISA_CHECK_STATE: _state, RISA_CHECK_COUNTS: _counts, ...rest } = env;
  try {
    const r = spawnSync(
      process.execPath,
      [
        ...[RUN_GROUP, String(left), String(Number.MAX_SAFE_INTEGER)],
        ...[join(dir, "node_modules/.bin/vitest"), "run", "--no-file-parallelism", file],
        ...["--reporter=json", `--outputFile.json=${report}`],
      ],
      {
        cwd: dir,
        env: { ...rest, RISA_TEST_LOAD: LONGEST_LIMITS_LOAD, RISA_QUARANTINE_RUN: file },
        stdio: "ignore",
      },
    );
    if (!existsSync(report)) return null;
    const results: FileResult[] = JSON.parse(readFileSync(report, "utf8")).testResults;
    const path = realpathSync(join(dir, file));
    const t = results.find((t) => t.name === path);
    return t ? { ...t, exit: r.status } : null;
  } catch {
    // fallback: a torn report or a file gone is no judgement; the failure counts
    return null;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** JUDGE, run at most once a file, as a function of the file. */
const once = (judge: (file: string) => boolean) => {
  const judged = new Map<string, boolean>();
  return (file: string) => {
    const known = judged.get(file);
    if (known !== undefined) return known;
    const v = judge(file);
    judged.set(file, v);
    return v;
  };
};

/** A function telling whether a test file of WORKTREE passes a Vitest run alone; false when unsure. */
export function aloneRunner(
  worktree: string,
  {
    env = process.env,
    limit = ALONE_LIMIT_MS,
    until = Date.now() + limit,
  }: { env?: Env; limit?: number; until?: number } = {},
) {
  return once((file) => {
    const left = until - Date.now();
    if (left <= 0 || !existsSync(join(worktree, file))) return false;
    const t = runFile(worktree, file, left, env);
    // A run that passed with none of the file's tests run, or exited non-zero (an unhandled
    // rejection), proves nothing.
    return (
      !!t && t.exit === 0 && t.status === "passed" && !!t.assertionResults?.some((a) => a.status === "passed")
    );
  });
}

const git = (dir: string, args: string[]) =>
  spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/**
 * A function telling whether a test file of WORKTREE fails at the slice's base too (the
 * merge base of HEAD and PRD, default the prd branch of the worktree's slice): run once in
 * a detached temp worktree there, made at the first call, the slice's node_modules linked
 * in; false when unsure (no base, the file absent there, the limit spent, no report). Its
 * close() removes the temp worktree.
 */
export function baseRunner(
  worktree: string,
  {
    env = process.env,
    limit = ALONE_LIMIT_MS,
    until = Date.now() + limit,
    prd,
  }: { env?: Env; limit?: number; until?: number; prd?: string } = {},
) {
  let tree: string | null | undefined;
  let holder = "";
  const make = () => {
    const branch = prd ?? prdOf(git(worktree, ["branch", "--show-current"]).stdout.trim());
    const base = branch ? git(worktree, ["merge-base", "HEAD", branch]) : null;
    if (!base || base.status !== 0) return null;
    holder = mkdtempSync(join(tmpdir(), `slice-base-rt${process.pid}-`));
    const dir = join(holder, "base");
    if (git(worktree, ["worktree", "add", "--detach", dir, base.stdout.trim()]).status !== 0) return null;
    if (existsSync(join(worktree, "node_modules")))
      symlinkSync(join(worktree, "node_modules"), join(dir, "node_modules"), "dir");
    return dir;
  };
  const judge = once((file) => {
    if (until - Date.now() <= 0) return false;
    if (tree === undefined) tree = make();
    const left = until - Date.now();
    if (!tree || left <= 0 || !existsSync(join(tree, file))) return false;
    return runFile(tree, file, left, env)?.status === "failed";
  });
  const close = () => {
    if (!holder) return;
    if (tree) git(worktree, ["worktree", "remove", "--force", tree]);
    rmSync(holder, { recursive: true, force: true });
    git(worktree, ["worktree", "prune"]);
    holder = "";
    tree = undefined;
  };
  return Object.assign(judge, { close });
}

/** The prd branch of BRANCH's slice, or null when it is no slice branch. */
const prdOf = (branch: string) => {
  const slice = branchKinds().sliceOf(branch);
  return slice ? branchKinds().branch("prd", slice.topic) : null;
};

type Judged = { line: string | null; starts: string[] };
type CheckArgs = {
  worktree: string;
  branch: string;
  main: string;
  log: string;
  env?: Env;
  model?: (main: string, worktree: string, topic: string, n: string) => string;
  alone?: (file: string) => boolean;
  atBase?: (file: string) => boolean;
};

/**
 * The rerun line when this check was a Sonnet slice's second real failure (with the two
 * failures' start times), the timed-out line when only a run alone excused it, else null.
 */
export async function judgeCheck({
  worktree,
  branch,
  main,
  log,
  env = process.env,
  model,
  alone,
  atBase,
}: CheckArgs): Promise<Judged> {
  const none = { line: null, starts: [] };
  const slice = branchKinds().sliceOf(branch);
  if (!slice) return none;
  const { topic, n } = slice;
  const text = existsSync(log) ? readFileSync(log, "utf8") : "";
  const { runs } = parseLog(text);
  // This check's own run: refused by the doc budget, which counts toward no rerun (RISA-3668).
  const last = runs.findLast((r) => r.worktree === basename(worktree));
  if (last && last.exit !== 0 && last.failedStep === "budget") return { line: BUDGET_LINE, starts: [] };
  if (redoModel(main, topic, n, env)) return none;
  const modelFn = model ?? (await import("./slice-session.ts")).modelOf;
  if (modelFn(main, worktree, topic, n) !== "sonnet") return none;
  const failures = realFailures(runs, worktree, env);
  if (failures.length < 2) return none;
  // The runs alone and at the base share one limit; the base's temp worktree goes at the end.
  const until = Date.now() + ALONE_LIMIT_MS;
  const aloneFn = alone ?? aloneRunner(worktree, { env, until });
  const base = atBase ?? baseRunner(worktree, { env, until, prd: branchKinds().branch("prd", topic) });
  try {
    // Only what a run could change is run: none once two others count. A static failure
    // (no files) isn't judged; one that only timed out is judged alone first.
    const counted = failures.filter((r) => !r.failedFiles.length);
    const excused: Run[] = [];
    for (const r of [
      ...failures.filter((r) => r.failedFiles.length && !onlyTimedOut(r)),
      ...failures.filter(onlyTimedOut),
    ]) {
      if (counted.length >= 2) break;
      if (onlyTimedOut(r) && r.failedFiles.every(aloneFn)) excused.push(r);
      else if (!r.failedFiles.every(base)) counted.push(r);
    }
    if (counted.length >= 2) {
      const starts = failures.filter((r) => counted.includes(r)).map((r) => r.start);
      return { line: RERUN_LINE(n), starts: starts.slice(-2) };
    }
    // This check's own run: one that failed otherwise is the slice's to fix.
    return { line: last && excused.includes(last) ? TIMED_OUT_LINE(last.failedFiles) : null, starts: [] };
  } finally {
    (base as { close?: () => void }).close?.();
  }
}

/** judgeCheck's line. */
export const afterCheck = async (args: CheckArgs) => (await judgeCheck(args)).line;

/** RERUN_LINE when WORKTREE's slice (on BRANCH) has a rerun-due file and no rerun recorded, else null. */
export function beforeCheck({
  main,
  branch,
  env = process.env,
}: {
  main: string;
  branch: string;
  env?: Env;
}) {
  const slice = branchKinds().sliceOf(branch);
  if (!slice) return null;
  const { topic, n } = slice;
  return existsSync(rerunDuePath(main, topic, n, env)) && !redoModel(main, topic, n, env)
    ? RERUN_LINE(n)
    : null;
}

/** Writes slice N's rerun-due file: the failures' STARTS, one a line. */
export function writeRerunDue(main: string, branch: string, starts: string[], env: Env = process.env) {
  const slice = branchKinds().sliceOf(branch);
  if (!slice) return;
  const file = rerunDuePath(main, slice.topic, slice.n, env);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${starts.join("\n")}\n`);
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

/** WORKTREE's current branch. */
function branchOf(worktree: string) {
  const b = git(worktree, ["branch", "--show-current"]);
  if (b.status !== 0) throw new Error(`the branch of ${worktree}: git exited ${b.status}`);
  return b.stdout.trim();
}

if (isMain(import.meta.url)) {
  const [cmd, worktree, ...rest] = process.argv.slice(2);
  if (!["after-check", "before-check"].includes(cmd ?? "") || !worktree) {
    console.error("usage: slice-failures.ts after-check|before-check <worktree> [--log <file>]");
    process.exitCode = 1;
  } else if (cmd === "before-check") {
    try {
      const line = beforeCheck({ main: mainCheckout(worktree), branch: branchOf(worktree) });
      if (line) {
        console.log(line);
        process.exitCode = 3;
      }
    } catch (e) {
      // the check goes ahead; the refusal it couldn't judge says so
      console.error(`slice-failures: couldn't judge a due rerun: ${e instanceof Error ? e.message : e}`);
    }
  } else {
    try {
      const i = rest.indexOf("--log");
      const main = mainCheckout(worktree);
      const log =
        (i >= 0 ? rest[i + 1] : undefined) ||
        process.env.RISA_CHECK_LOG ||
        join(main, ".loops", ".check-times.log");
      const branch = branchOf(worktree);
      const { line, starts } = branch
        ? await judgeCheck({ worktree, branch, main, log })
        : { line: null, starts: [] };
      if (line) console.log(line);
      if (starts.length) writeRerunDue(main, branch, starts);
    } catch (e) {
      // the check's exit stands; the rerun it couldn't judge says so
      console.error(`slice-failures: couldn't judge the rerun: ${e instanceof Error ? e.message : e}`);
    }
  }
}
