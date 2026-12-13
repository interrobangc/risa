// The check log (.loops/.check-times.log, written by check-run.sh) and its
// summary: `check --times [--since <date>]`, and the check's signals
// (checkSignals and signalRun; `node check-times.ts signals --log <file>
// --start <start> --checkout <name>`, run by check-run.sh after it writes its
// line, judging that line even when another check's follows it). Pure
// functions, plus a small CLI at the bottom.
//
// A line has twenty tab-separated fields: start, worktree, branch, mode,
// reason, seconds, load at start, load at end, exit code, test files run, test
// files in all, the seconds the check waited for the load (the load gate), the
// step that failed, the failed test files and the flaky ones (comma-separated),
// the limit that stopped it (`budget` or `silence`; empty when none did), the
// time gate's verdict (`ok`, `warn`, `fail` or `unjudged`; empty when it judged
// nothing), the step times (`<step>:<seconds>`, comma-separated, in order), the
// failed test files that only timed out (comma-separated, RISA-3217) and `trend`
// when the load gate started the check on its trend rule (else empty, RISA-3676).
// Older lines have nine to nineteen, and none of what they lack.
import { existsSync, readFileSync } from "node:fs";
import { branchKinds } from "./config/config.mjs";
import { isMain } from "./shared/is-main.mjs";

export type Run = {
  start: string;
  worktree: string;
  branch: string;
  mode: string;
  reason: string;
  seconds: number;
  loadStart: number | null;
  loadEnd: number | null;
  exit: number;
  filesRun: number | null;
  filesAll: number | null;
  loadWaited: number | null;
  failedStep: string;
  failedFiles: string[];
  flakyFiles: string[];
  breach: string;
  verdict: string;
  stepTimes: { step: string; seconds: number }[];
  timedOutFiles: string[];
  loadGate: string;
};

export type FailureKind = "test" | "budget" | "silence" | "time";
export type FailureCounts = {
  testFailures: number;
  budgetStops: number;
  silenceStops: number;
  timeBreaches: number;
};
export type Group = FailureCounts & { runs: number; medianMinutes: number; totalMinutes: number };
export type Summary = Group & {
  skipped: number;
  byMode: Record<string, Group>;
  byPrd: Record<string, Group>;
  failuresByStep: { step: string; failures: number }[];
  topFailedFiles: { file: string; failures: number }[];
};
export type Signal = { key: string; kind: "fault" | "inefficiency"; what: string; evidence: string };

const names = (s: string | undefined): string[] => (s ? s.split(",").filter(Boolean) : []);
const num = (s: string | undefined): number | null =>
  s !== undefined && s !== "" && Number.isFinite(Number(s)) ? Number(s) : null;
/** `unit:120,tooling:90` into steps and seconds; a malformed entry is left out. */
const stepTimes = (s: string | undefined) =>
  names(s).flatMap((x) => {
    const m = /^([^:]+):(\d+(?:\.\d+)?)$/.exec(x);
    return m ? [{ step: m[1], seconds: Number(m[2]) }] : [];
  });

export function parseLog(text: string): { runs: Run[]; skipped: number } {
  const runs: Run[] = [];
  let skipped = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const f = line.split("\t");
    const seconds = num(f[5]);
    const exit = num(f[8]);
    if (
      f.length < 9 ||
      Number.isNaN(Date.parse(f[0])) ||
      !f[3] ||
      seconds === null ||
      seconds < 0 ||
      exit === null
    ) {
      skipped++;
      continue;
    }
    runs.push({
      start: f[0],
      worktree: f[1],
      branch: f[2],
      mode: f[3],
      reason: f[4],
      seconds,
      loadStart: num(f[6]),
      loadEnd: num(f[7]),
      exit,
      filesRun: num(f[9]),
      filesAll: num(f[10]),
      loadWaited: num(f[11]),
      failedStep: f[12] ?? "",
      failedFiles: names(f[13]),
      flakyFiles: names(f[14]),
      breach: f[15] ?? "",
      verdict: f[16] ?? "",
      stepTimes: stepTimes(f[17]),
      timedOutFiles: names(f[18]),
      loadGate: f[19] ?? "",
    });
  }
  return { runs, skipped };
}

/** The PRD a run belongs to: slice/<topic>/<n> and prd/<topic> give the topic, else the worktree name. */
export function prdOf(run: Pick<Run, "branch" | "worktree">): string {
  return branchKinds().topicOf(run.branch) || run.worktree || "(unknown)";
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/**
 * Why a run didn't pass, one kind each: `budget` or `silence` (a limit stopped
 * it), `time` (it passed its tests but its armed time gate failed), `test` (any
 * other failure: a test, lint, a type error); null for a pass.
 */
export function failureKind(run: Run): FailureKind | null {
  if (run.exit === 0) return null;
  if (run.breach === "budget" || run.breach === "silence") return run.breach;
  if (run.verdict === "fail") return "time";
  return "test";
}

/** The runs that didn't pass, counted by kind. */
export function failureCounts(runs: Run[]): FailureCounts {
  const c = { testFailures: 0, budgetStops: 0, silenceStops: 0, timeBreaches: 0 };
  const key = {
    test: "testFailures",
    budget: "budgetStops",
    silence: "silenceStops",
    time: "timeBreaches",
  } as const;
  for (const r of runs) {
    const k = failureKind(r);
    if (k) c[key[k]]++;
  }
  return c;
}

const group = (runs: Run[]): Group => ({
  runs: runs.length,
  medianMinutes: runs.length ? median(runs.map((r) => r.seconds)) / 60 : 0,
  totalMinutes: runs.reduce((a, r) => a + r.seconds, 0) / 60,
  ...failureCounts(runs),
});
const by = (runs: Run[], key: (r: Run) => string): Record<string, Group> => {
  const m = new Map<string, Run[]>();
  for (const r of runs) m.set(key(r), [...(m.get(key(r)) ?? []), r]);
  return Object.fromEntries([...m].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, group(v)]));
};

/** `text`: the log; `since`: a date (anything Date parses), earlier runs are left out. */
export function summarize(text: string, { since }: { since?: string } = {}): Summary {
  const { runs: all, skipped } = parseLog(text);
  let cutoff: number | null = null;
  if (since) {
    cutoff = Date.parse(since);
    if (Number.isNaN(cutoff)) throw new Error(`--since: can't read the date "${since}"`);
  }
  const runs = cutoff === null ? all : all.filter((r) => Date.parse(r.start) >= cutoff);
  return {
    ...group(runs),
    skipped,
    byMode: by(runs, (r) => r.mode),
    byPrd: by(runs, prdOf),
    failuresByStep: failuresByStep(runs),
    topFailedFiles: topFailedFiles(runs),
  };
}

/** Test-failed runs per step, most first (stops and time breaches apart); a line from before the field counts as "(not recorded)". */
function failuresByStep(runs: Run[]) {
  const counts = new Map<string, number>();
  for (const r of runs) {
    if (failureKind(r) !== "test") continue;
    const step = r.failedStep || "(not recorded)";
    counts.set(step, (counts.get(step) ?? 0) + 1);
  }
  return [...counts]
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .map(([step, failures]) => ({ step, failures }));
}

/** The ten test files in the most test-failed runs. */
function topFailedFiles(runs: Run[]) {
  const counts = new Map<string, number>();
  for (const r of runs) {
    if (failureKind(r) !== "test") continue;
    for (const f of new Set(r.failedFiles)) counts.set(f, (counts.get(f) ?? 0) + 1);
  }
  return [...counts]
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .slice(0, 10)
    .map(([file, failures]) => ({ file, failures }));
}

/** The like runs a slow signal needs, at least, and the most it reads (the latest). */
export const SLOW_MIN_RUNS = 5;
export const SLOW_LAST_RUNS = 20;
/** How far past the like runs' median a run is slow. */
export const SLOW_FACTOR = 2;

/** Whether a run ran every test file: a full set logs no counts. */
const everyFile = (r: Run) => r.filesRun === null || (r.filesAll !== null && r.filesRun >= r.filesAll);
/** A passing run the time gate didn't call loaded. */
const quietPass = (r: Run) => r.exit === 0 && !r.breach && r.verdict !== "unjudged" && r.verdict !== "fail";
/** The run's steps as one set. */
const stepSet = (r: Run) => [...new Set(r.stepTimes.map((s) => s.step))].sort().join(",");

/**
 * The signals one check run gives (signal.mjs keys, stable text): `check-limit:<mode>`
 * when a limit (budget or silence) stopped it; `check-slow:<mode>` (an inefficiency)
 * when it passed quietly with every file run and took over twice the median of the
 * latest 20 like runs in HISTORY (same mode, branch kind and step set, quiet passes
 * with every file run), with at least 5; `flake:<file>` for each flaky test file.
 * `history`: earlier runs, oldest first; `kindOf`: the branch kinds (default: the config's).
 */
export function checkSignals(
  run: Run,
  history: Run[],
  { kindOf }: { kindOf?: (branch: string) => string | null } = {},
): Signal[] {
  const out: Signal[] = [];
  if (run.breach === "budget" || run.breach === "silence")
    out.push({
      key: `check-limit:${run.mode}`,
      kind: "fault",
      what: `A ${run.mode} check was stopped by its ${run.breach} limit`,
      evidence: `stopped after ${run.seconds} s${run.failedStep ? ` in step ${run.failedStep}` : ""}, exit ${run.exit}`,
    });
  if (quietPass(run) && everyFile(run)) {
    const kind = kindOf ?? branchKinds().kindOf;
    const like = (r: Run) =>
      r.mode === run.mode &&
      kind(r.branch) === kind(run.branch) &&
      stepSet(r) === stepSet(run) &&
      quietPass(r) &&
      everyFile(r);
    const base = history.filter(like).slice(-SLOW_LAST_RUNS);
    if (base.length >= SLOW_MIN_RUNS) {
      const m = median(base.map((r) => r.seconds));
      if (run.seconds > SLOW_FACTOR * m)
        out.push({
          key: `check-slow:${run.mode}`,
          kind: "inefficiency",
          what: `A ${run.mode} check took over twice its usual time`,
          evidence: `${run.seconds} s against a median of ${m} s over the last ${base.length} like runs (${kind(run.branch) ?? "other"} branch, steps ${stepSet(run) || "none"})`,
        });
    }
  }
  for (const file of new Set(run.flakyFiles))
    out.push({
      key: `flake:${file}`,
      kind: "fault",
      what: `The test file ${file} flaked in a local ${run.mode} check`,
      evidence: `it failed and then passed on a retry; the check exited ${run.exit}`,
    });
  return out;
}

const fmtMin = (m: number) => `${m.toFixed(1)}`;
/** The failure columns: test failures, budget stops, silence stops, time breaches. */
export const FAILURE_COLUMNS: readonly (readonly [keyof FailureCounts, string])[] = [
  ["testFailures", "tests"],
  ["budgetStops", "budget"],
  ["silenceStops", "silence"],
  ["timeBreaches", "time"],
];
const failureCells = (g: Group) =>
  FAILURE_COLUMNS.map(([k, h]) => String(g[k]).padStart(h.length + 1)).join("");
const failureHead = FAILURE_COLUMNS.map(([, h]) => h.padStart(h.length + 1)).join("");
const row = (name: string, g: Group) =>
  `  ${name.padEnd(24)} ${String(g.runs).padStart(4)} ${fmtMin(g.medianMinutes).padStart(8)} ${fmtMin(g.totalMinutes).padStart(8)}${failureCells(g)}`;

export function formatSummary(s: Summary, { since }: { since?: string } = {}): string {
  const head = `  ${"".padEnd(24)} ${"runs".padStart(4)} ${"median m".padStart(8)} ${"total m".padStart(8)}${failureHead}`;
  const lines = [`Checks${since ? ` since ${since}` : ""}: none recorded`];
  if (s.runs) {
    lines.length = 0;
    lines.push(
      `Checks${since ? ` since ${since}` : ""}:`,
      head,
      row("all", s),
      "By mode:",
      ...Object.entries(s.byMode).map(([k, g]) => row(k, g)),
      "By PRD:",
      ...Object.entries(s.byPrd).map(([k, g]) => row(k, g)),
    );
    if (s.failuresByStep.length)
      lines.push(
        "Test failures by step:",
        ...s.failuresByStep.map((x) => `  ${x.step.padEnd(24)} ${x.failures}`),
      );
    if (s.topFailedFiles.length)
      lines.push(
        "Most-failed test files:",
        ...s.topFailedFiles.map((x) => `  ${String(x.failures).padStart(4)}  ${x.file}`),
      );
  }
  if (s.skipped) lines.push(`${s.skipped} malformed line${s.skipped === 1 ? "" : "s"} skipped`);
  return lines.join("\n");
}

/**
 * The run a check's signals judge and the history before it: with an identity
 * (its start and checkout, the line's first two fields), the last run matching
 * it and the runs before that one; with none, the log's last run. Another
 * check's line written after this one's is never judged. No match: null.
 * `runs`: the log's runs, oldest first.
 */
export function signalRun(
  runs: Run[],
  { start, checkout }: { start?: string; checkout?: string } = {},
): { run: Run; history: Run[] } | null {
  let i = runs.length - 1;
  if (start || checkout)
    i = runs.findLastIndex((r) => (!start || r.start === start) && (!checkout || r.worktree === checkout));
  return i >= 0 ? { run: runs[i], history: runs.slice(0, i) } : null;
}

/**
 * `signals --log <file> [--start <start> --checkout <name>]`: the signals of the
 * run with that identity (else the log's last), each reported (source `check`); never fails.
 */
async function signalsCommand(args: string[]) {
  try {
    const opt = (name: string) => {
      const i = args.indexOf(name);
      return i >= 0 ? args[i + 1] : undefined;
    };
    const file = opt("--log") ?? process.env.RISA_CHECK_LOG;
    if (!file || !existsSync(file)) return;
    const found = signalRun(parseLog(readFileSync(file, "utf8")).runs, {
      start: opt("--start"),
      checkout: opt("--checkout"),
    });
    if (!found) return;
    // Loaded only here: the summary's readers (check-budget.ts, metrics.mjs) need none of the report's modules.
    const { signalReport } = await import("./asks/signal.mjs");
    for (const s of checkSignals(found.run, found.history)) signalReport({ source: "check", ...s });
  } catch {
    // a signal never fails the check
  }
}

if (isMain(import.meta.url) && process.argv[2] === "signals") {
  await signalsCommand(process.argv.slice(3));
  process.exit(0);
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  let since;
  let file = process.env.RISA_CHECK_LOG;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--since" && args[i + 1]) since = args[++i];
    else if (args[i] === "--log" && args[i + 1]) file = args[++i];
    else {
      console.error(`check --times: unknown argument ${args[i]} (--since <date>)`);
      process.exit(1);
    }
  }
  if (!file) {
    console.error("check-times.ts needs --log <file> (or RISA_CHECK_LOG)");
    process.exit(1);
  }
  try {
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    console.log(formatSummary(summarize(text, { since }), { since }));
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
