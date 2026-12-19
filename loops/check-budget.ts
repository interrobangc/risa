// The check budget: how long a `check` may run, and how long it may go
// without printing, before check-run.sh stops it. Pure functions over the
// check log's runs (check-times.ts parses them), plus a small CLI that
// check-run.sh calls.
//
// The budget: over the last 20 passing runs of the same mode (slice, quick,
// full) and branch kind (slice, prd, plan, hotfix, other) that ran the same
// steps as this check will (check-hook.sh's: `check`, the project's check hook;
// `static` and `unit`, a slice's own check; `tooling`; from the log's step
// times, a project hook's own step names left out), the larger of twice
// the median and the slowest plus 20%, scaled up for load, then held between
// the floor (10 minutes) and the hard limit (test-gates': RISA_CHECK_LIMIT,
// else 20 minutes for a slice or quick check and 40 for a full one). With under
// five samples it is the hard limit. A floor above the hard limit gives way to it.
// Why the same steps (RISA-1073): the tooling step adds minutes, so a slice
// touching the tooling learnt from slice runs without it (a 15 s median) and
// was stopped in it. A run logged before check-hook.sh timed its own steps
// matches no check's steps, so each set of steps starts again at the hard
// limit. No steps given (the CLI without --steps): every step set counts.
//
// The files to run (RISA-1462): given the count of test files this check will
// run (`files`, the CLI's --files), the usual budget is also at least twice
// that count at the samples' median seconds per test file (of those that logged
// how many they ran, `filesRun`), so a slice whose change reaches every test
// file isn't held to the budget of slices that ran ten. Still within the hard
// limit. No count, or no sample that logged one: as above.
// A sample whose step times have the unit step is rated by its tests' seconds alone (testPart),
// the rest of it, static step and unlogged seconds, a fixed part counted once (RISA-4568: the whole check over its one or two
// files gave 486 s a test file, so 7 of 8 picked tests went to CI and the check took 131 s).
//
// The files that fit (RISA-3535): the scale and the rate above also say how many
// test files a check can run within the hard limit at this load (filesThatFit, the
// CLI's --fit), which no budget can stretch; check-hook.sh leaves the rest to CI.
// A slice or quick check fits the time gate's cutoff for its mode as well (RISA-3835,
// time-gate.ts: the local measure's, 360 s by default), whichever is lower: a one-line
// change to a shared test-support module ran 40 tests, 6m46s, past it on a quiet machine
// where the hard limit let all of them through.
// Given the picked files (RISA-3839), the fit reads their own seconds in ci/test-times.json,
// scaled from CI to a local check by one ratio, the samples' seconds a test file over the
// table's median, and the load scale once; a file the table lacks (or times at 0) costs the
// samples' rate. The files a check must run (the Check files and the changed tests, RISA-3932)
// always count, then the rest in the order given while the sum fits: 37 files at
// 11 s a file against a 7.3 s median were fitted 44-49 by the count alone and overran the 360 s cutoff.
// `over` says the files it must run alone pass the limit. Past the cutoff they all run; past the
// hard limit, which stops the check with no record (RISA-4640: 35 one-line changed tests, 27 done
// at 1200 s, run again whole), the Check files run and `left` names the changed tests that don't fit.
//
// Load scaling: the 5-minute load now against the median load the samples
// started at (15 when none recorded one), never below 1 and at most 3 times.
// The silence limit is RISA_CHECK_SILENCE (480 s) scaled the same way.
// 480 s: the longest silent stretch measured in a check was its static step
// (tsc, ESLint and Prettier print only once all three finish), 67 to 133 s, at
// worst 261 s, so about twice that.
import { existsSync, readFileSync } from "node:fs";

import { parseLog, prdOf, type Run } from "./check-times.ts";
import { branchKind } from "./cost/metrics.ts";
import { testSeconds } from "./importer-tests.ts";
import { isMain } from "./shared/is-main.mjs";
import { gatesFrom, measureForMode, type Gates } from "./time-gate.ts";

export const DEFAULTS = Object.freeze({
  last: 20,
  minSamples: 5,
  floor: 600,
  silence: 480,
  refLoad: 15,
  maxScale: 3,
});

/** The steps check-hook.sh names and times; the budget matches runs on these alone. */
export const STEPS = Object.freeze(["check", "static", "unit", "tooling"]);

/** A set of step names as one key: those of STEPS, sorted, comma-joined; "" for none. */
const stepKey = (names: string[]) => [...new Set(names.filter((s) => STEPS.includes(s)))].sort().join(",");

const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/**
 * How much a limit grows for the load: the load against a reference one, never below 1
 * and at most maxScale times; 1 for a load that is missing or not a positive number.
 * vitest.config.mjs scales its test and hook limits by it too (test-limits.mjs).
 */
export function loadScale(
  load: number | string | null | undefined,
  ref: number = DEFAULTS.refLoad,
  maxScale: number = DEFAULTS.maxScale,
): number {
  const l = Number(load);
  if (load === null || load === undefined || load === "" || !Number.isFinite(l) || l <= 0) return 1;
  return Math.min(maxScale, Math.max(1, l / ref));
}

/** test-gates' hard limit for a mode: RISA_CHECK_LIMIT when it's a number, else 1200 (2400 for full). */
export function hardLimit(mode: string, env: Record<string, string | undefined> = process.env): number {
  const set = Number(env.RISA_CHECK_LIMIT);
  if (env.RISA_CHECK_LIMIT && Number.isFinite(set) && set > 0) return set;
  return mode === "full" ? 2400 : 1200;
}

type Settings = {
  last: number;
  minSamples: number;
  floor: number;
  silence: number;
  refLoad: number;
  maxScale: number;
};

/** `steps`: the steps the check will run (none: any steps count); `files`: the test files it will run (none: unknown). */
export type BudgetQuery = Partial<Settings> & {
  mode: string;
  branch: string;
  steps?: string[] | null;
  load?: number | null;
  ceiling: number;
  files?: number | null;
};

/** `rate`: the samples' median seconds a test file; `fixed`: their median seconds outside the tests, not in `rate`; `rated`: how many samples logged their files. */
export type Budget = {
  budget: number;
  silence: number;
  samples: number;
  medianSeconds: number | null;
  slowestSeconds: number | null;
  scale: number;
  steps: string[] | null;
  files: number | null;
  rate: number | null;
  fixed: number;
  rated: number;
  from: "history" | "hard limit";
};

/** The budget and the silence limit for a check about to run; `runs`: the check log's, in any order. */
export function checkBudget(runs: Run[], query: BudgetQuery): Budget {
  const o = { ...DEFAULTS, ...query };
  const kind = branchKind(o.branch);
  const want = stepKey(o.steps ?? []) || null;
  const sameSteps = (r: Run) => want === null || stepKey((r.stepTimes ?? []).map((t) => t.step)) === want;
  const samples = runs
    .filter((r) => r.exit === 0 && r.mode === o.mode && branchKind(r.branch) === kind && sameSteps(r))
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
    .slice(-o.last);
  const secs = samples.map((r) => r.seconds);
  const loads = samples.flatMap((r) => (r.loadStart !== null && r.loadStart > 0 ? [r.loadStart] : []));
  const ref = median(loads) ?? o.refLoad;
  const scale = loadScale(o.load, ref, o.maxScale);
  const silence = Math.round(o.silence * scale);
  const medianSeconds = median(secs);
  const slowestSeconds = secs.length ? Math.max(...secs) : null;
  const steps = want ? want.split(",") : null;
  const files = typeof o.files === "number" && Number.isFinite(o.files) && o.files >= 0 ? o.files : null;
  const parts = samples.filter(ranFiles).map((r) => ({ files: r.filesRun, ...testPart(r) }));
  const rate = median(parts.map((p) => p.tests / p.files));
  const fixed = median(parts.map((p) => p.fixed)) ?? 0;
  const rated = parts.length;
  const base = {
    samples: secs.length,
    medianSeconds,
    slowestSeconds,
    scale,
    silence,
    steps,
    files,
    rate,
    fixed,
    rated,
  };
  if (medianSeconds === null || slowestSeconds === null || secs.length < o.minSamples)
    return { ...base, budget: o.ceiling, from: "hard limit" };
  const forFiles = files !== null && rate !== null ? 2 * (fixed + rate * files) : 0;
  const usual = Math.max(2 * medianSeconds, 1.2 * slowestSeconds, forFiles) * scale;
  const budget = Math.round(Math.min(o.ceiling, Math.max(Math.min(o.floor, o.ceiling), usual)));
  return { ...base, budget, from: "history" };
}

/**
 * The test files a check picked, for filesThatFit (RISA-3839): `must`, run whatever the
 * load; `rest`, those nearest the change first; `seconds`, ci/test-times.json's files table.
 * `checks`: how many of `must`, its first, are the slice's Check files, which run past the hard
 * limit too; the others, its changed tests, only as far as they fit it (RISA-4640). None given: all of `must` runs.
 */
export type Picks = { must: string[]; rest: string[]; seconds: Record<string, number>; checks?: number };

/**
 * A test file's local seconds from CI's: its table seconds times RATE (the samples' local
 * seconds a test file) over the table's median, one ratio; RATE for a file the table lacks or
 * times at 0 or less (a file whose tests CI skips may run here), and for every file of a table
 * with no positive time.
 */
export function localSeconds(seconds: Record<string, number>, rate: number): (file: string) => number {
  const ok = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
  const ci = median(Object.values(seconds).filter(ok));
  return (file) => {
    const s = Object.hasOwn(seconds, file) ? seconds[file] : undefined;
    return ci !== null && ok(s) ? (s * rate) / ci : rate;
  };
}

/**
 * How many test files a check can run within the hard limit (the query's ceiling), or the
 * time gate's cutoff when given and lower (RISA-3835), at the samples' seconds a test file
 * times the load scale, after the fixed seconds (testPart's) at that scale (RISA-4568;
 * RISA-3535: 78 files at a load of 64 were stopped at the limit, and passed in 9 minutes
 * at 29); at least one. Given the picked files (RISA-3839), each costs
 * its own seconds (localSeconds) times the load scale: `must` all count, then `rest` in order
 * while the sum fits. `by` names the limit it fits; `over`, that `must` alone passes it. With
 * `checks`, a `must` passing the hard limit keeps the Check files, then the changed tests that
 * fit it, the cheapest first (so the most of them), and `left` names the others; `limit` is then the hard one. Null, so nothing shrinks, with too few
 * samples that logged their files or a load that couldn't be read.
 */
export function filesThatFit(
  runs: Run[],
  query: BudgetQuery,
  cutoff: number | null = null,
  picks: Picks | null = null,
): {
  files: number;
  rate: number;
  scale: number;
  limit: number;
  by: "hard" | "cutoff";
  over: boolean;
  left: string[];
} | null {
  if (!query.load || query.load <= 0) return null;
  const { rate, fixed, rated, scale } = checkBudget(runs, query);
  if (!rate || rated < (query.minSamples ?? DEFAULTS.minSamples)) return null;
  const by = cutoff !== null && cutoff > 0 && cutoff < query.ceiling ? "cutoff" : "hard";
  const limit = by === "cutoff" ? (cutoff as number) : query.ceiling;
  const fit = { rate, scale, limit, by } as const;
  const start = fixed * scale;
  if (!picks)
    return {
      files: Math.max(1, Math.floor((limit - start) / (rate * scale))),
      ...fit,
      over: false,
      left: [],
    };
  const each = localSeconds(picks.seconds, rate);
  let spent = picks.must.reduce((sum, f) => sum + each(f) * scale, start);
  let files = picks.must.length;
  const over = spent > limit;
  if (spent > query.ceiling && picks.checks !== undefined) {
    const cost = (f: string) => each(f) * scale;
    const own = picks.must.slice(picks.checks).sort((a, b) => cost(a) - cost(b));
    let sum = picks.must.slice(0, picks.checks).reduce((t, f) => t + cost(f), start);
    // With no Check file, one changed test runs whatever it costs: a check runs at least one.
    const left = new Set(own.filter((f, i) => (sum += cost(f)) > query.ceiling && (i > 0 || picks.checks)));
    if (left.size)
      return {
        files: files - left.size,
        ...fit,
        limit: query.ceiling,
        by: "hard",
        over,
        left: picks.must.filter((f, i) => i >= picks.checks! && left.has(f)),
      };
  }
  for (const f of picks.rest) {
    const s = each(f) * scale;
    if (spent + s > limit) break;
    spent += s;
    files++;
  }
  return { files: Math.max(1, files), ...fit, over, left: [] };
}

/**
 * The time gate's cutoff for a check mode (the local measure's, for its modes), or null for a
 * mode no measure covers (full). Gates that don't load give the time gate's defaults, said.
 */
export async function gateCutoff(mode: string): Promise<number | null> {
  let g: Readonly<Gates>;
  try {
    g = (await import("../ci/tier-data.mjs")).tierData().GATES;
  } catch (e) {
    console.error(
      `check-budget: the time gate's data didn't load (${e instanceof Error ? e.message : e}), so the check fits its default cutoff.`,
    );
    g = gatesFrom(undefined);
  }
  const measure = measureForMode(g, mode);
  return measure ? (g.measures[measure]?.cutoff ?? null) : null;
}

/**
 * How long a check about to run is expected to take, for the check lease's
 * queue and its short checks' slot (lease.sh, RISA_LEASE_EXPECT; RISA-1516,
 * RISA-1561). The samples are the budget's: the last 20 passing runs of the same
 * mode, branch kind and steps, each's seconds the time it ran under the lease
 * (check-run.sh runs inside it, its load wait left out).
 * Given the test files it will run and three samples that logged theirs: the
 * median of the five samples nearest it in test files (by ratio; the newer of
 * two as near), scaled up by
 * the files past the largest of them (RISA-1614: a slice check running 6 test
 * files was expected at all slice checks' median, 126 s, and of the short ones
 * in the log since 2026-11-30, 32 of 106 were expected over the 180 s cutoff;
 * the nearest five's median misses 14, calls 13 of 34 long ones short against
 * 4, and errs by a median 35% against 67%).
 * Else the median of those of the same topic (prdOf) when it has two, else the
 * median of all when there are three, at least the samples' median seconds a
 * test file times the files it will run. With too few samples, the median of the
 * last 20 passing runs of its mode and branch kind whatever their steps, else of its
 * mode (RISA-4218: one check with no usual time made the queue's whole wait unknown).
 * Null when no run of its mode has passed.
 * Whole seconds.
 */
export function expectedSeconds(
  runs: Run[],
  query: {
    mode: string;
    branch: string;
    worktree?: string;
    steps?: string[] | null;
    files?: number | null;
    last?: number;
  },
): number | null {
  const o = { ...DEFAULTS, ...query };
  const kind = branchKind(o.branch);
  const want = stepKey(o.steps ?? []) || null;
  const sameSteps = (r: Run) => want === null || stepKey((r.stepTimes ?? []).map((t) => t.step)) === want;
  const samples = runs
    .filter((r) => r.exit === 0 && r.mode === o.mode && branchKind(r.branch) === kind && sameSteps(r))
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
    .slice(-o.last);
  const files = typeof o.files === "number" && Number.isFinite(o.files) && o.files >= 0 ? o.files : null;
  const counted = samples.filter(ranFiles);
  if (files !== null && counted.length >= 3) {
    const want = Math.max(1, files);
    const far = (r: Run & { filesRun: number }) => Math.abs(Math.log(r.filesRun / want));
    const near = [...counted]
      .reverse()
      .sort((a, b) => far(a) - far(b))
      .slice(0, NEAREST);
    const most = Math.max(...near.map((r) => r.filesRun));
    // `near` is never empty: `counted` has three or more.
    return Math.max(1, Math.round(median(near.map((r) => r.seconds))! * Math.max(1, want / most)));
  }
  const topic = prdOf({ branch: o.branch, worktree: o.worktree ?? "" });
  const own = samples.filter((r) => prdOf(r) === topic);
  const base =
    own.length >= 2
      ? median(own.map((r) => r.seconds))
      : samples.length >= 3
        ? median(samples.map((r) => r.seconds))
        : null;
  if (base === null) {
    // No time of its own yet: the recorded checks of its kind (RISA-4218).
    const passed = runs.filter((r) => r.exit === 0 && r.mode === o.mode);
    const like = passed.filter((r) => branchKind(r.branch) === kind);
    const usual = median(
      (like.length ? like : passed)
        .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
        .slice(-o.last)
        .map((r) => r.seconds),
    );
    return usual === null ? null : Math.max(1, Math.round(usual));
  }
  const rate = median(counted.map((r) => r.seconds / r.filesRun));
  return Math.max(1, Math.round(Math.max(base, rate !== null && files !== null ? rate * files : 0)));
}

/** How many samples nearest in test files expectedSeconds takes the median of. */
const NEAREST = 5;

/** A run that logged how many test files it ran, one or more. */
const ranFiles = (r: Run): r is Run & { filesRun: number } => r.filesRun !== null && r.filesRun > 0;

/**
 * A run's seconds in two: its tests' (the unit step's, and the tooling step's, whose files
 * filesRun counts too), which grow with its files, and the rest, which don't: the static step's and those no step
 * logs (picking the tests, the plan's format; 20-170 s of a slice check, 92 of one 268:
 * RISA-4471). With no unit step timed (a project's check hook), the whole run counts as tests.
 */
const testPart = (r: Run): { tests: number; fixed: number } => {
  const times = r.stepTimes ?? [];
  if (!times.some((t) => t.step === "unit")) return { tests: r.seconds, fixed: 0 };
  const of = (...steps: string[]) =>
    times.reduce((sum, t) => (steps.includes(t.step) ? sum + t.seconds : sum), 0);
  const tests = of("unit", "tooling");
  return { tests, fixed: Math.max(of("static"), r.seconds - tests) };
};

const m = (s: number) => `${Math.floor(s / 60)}m${String(Math.round(s % 60)).padStart(2, "0")}s`;

/** One line for the check's start: the two limits and where they came from. */
export function describeBudget(b: Budget, { mode, branch }: { mode: string; branch: string }): string {
  const kind = branchKind(branch);
  const load = b.scale > 1 ? `, ×${b.scale.toFixed(2)} for the load` : "";
  const ran = b.steps ? ` that ran ${b.steps.join(", ")}` : "";
  const why =
    b.from === "hard limit"
      ? `the hard limit: ${b.samples} passing ${mode} run(s) on ${kind} branches${ran}, under the 5 it needs`
      : // From history: both are set.
        `from ${b.samples} passing ${mode} runs on ${kind} branches${ran}, median ${m(b.medianSeconds!)}, slowest ${m(b.slowestSeconds!)}${perFile(b)}${load}`;
  return `Check budget ${m(b.budget)} (${why}); silence limit ${m(b.silence)}${toRun(b)}.`;
}

/** ", <s> s a test file", after the static step's seconds if any, when the samples logged their files and the count is known. */
const perFile = (b: Budget) =>
  b.files !== null && b.rate !== null
    ? `${b.fixed ? `, ${Math.round(b.fixed)} s besides the tests and` : ","} ${b.rate.toFixed(1)} s a test file`
    : "";
/** "; <n> test files to run" when the count is known. */
const toRun = (b: Budget) => (b.files !== null ? `; ${b.files} test files to run` : "");

/** The budget's basis in a few words, for the hang message: "budget 600 s from history; 310 files to run". */
export function budgetBasis(b: Budget): string {
  return `budget ${b.budget} s from ${b.from}${b.files !== null ? `; ${b.files} files to run` : ""}`;
}

/** `<seconds> <name>` lines summed by name, in the order the names first come; bad lines skipped. */
const summed = (text: string): [string, number][] => {
  const by = new Map<string, number>();
  for (const line of text.split("\n")) {
    const m = /^\s*(\d+(?:\.\d+)?)\s+(\S+)\s*$/.exec(line);
    if (m) by.set(m[2], (by.get(m[2]) ?? 0) + Number(m[1]));
  }
  return [...by];
};

/** The slowest three of SCRIPTS' `<seconds> <script>` lines, as `<script> <n> s`; none under a second. */
const slowestScripts = (scripts: string): string[] =>
  summed(scripts)
    .filter(([, s]) => s >= 1)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([n, s]) => `${n} ${Math.round(s)} s`);

/**
 * For a check stopped at a limit (RISA-4217): where its TOTAL seconds went, by step. TIMES:
 * check-hook.sh's `<seconds> <step>` lines for the steps that ended; SCRIPTS: static-all.ts's
 * `<seconds> <script>` lines, the static step's scripts, the slowest three named; STEP: the step
 * running at the stop, which takes the seconds the ended steps leave. A stop "in the unit step"
 * whose static step took 516 of its 600 s now says so, and which script took them. Pure.
 */
export function timeBySteps({
  times,
  scripts,
  step,
  total,
}: {
  times: string;
  scripts: string;
  step: string;
  total: number;
}): string {
  const steps = summed(times);
  const ended = steps.reduce((sum, [, s]) => sum + s, 0);
  if (step && !steps.some(([n]) => n === step)) steps.push([step, Math.max(0, total - ended)]);
  const slow = slowestScripts(scripts);
  const parts = steps.map(([n, s]) => {
    const of = n === "static" && slow.length ? ` (${slow.join(", ")})` : "";
    return `${n} ${Math.round(s)} s${of}${n === step ? ", stopped in it" : ""}`;
  });
  return parts.length ? `Its ${Math.round(total)} s by step: ${parts.join("; ")}.` : "";
}

if (isMain(import.meta.url)) {
  // node check-budget.ts --mode M --branch B [--log F] [--load L] [--steps S1,S2…] [--files N]
  //   [--expect 1 --worktree W] [--fit 1]
  //   [--repo DIR --must "TESTS" --rest "TESTS" [--checks N]]
  //   --expect: print only the expected seconds (expectedSeconds), or an empty line.
  //   --fit: print only "<files> <seconds a file> <load scale> <limit> <hard|cutoff> <over>", the
  //   test files that fit the hard limit or the time gate's cutoff for the mode, the lower
  //   (filesThatFit), or an empty line. With --repo, --must and --rest: of those files, each at
  //   its own seconds in DIR's ci/test-times.json, the --must files first, then the --rest in order;
  //   <over> 1 when the --must files alone pass the limit, else 0. With --checks, the first N of
  //   --must being the Check files: then the changed tests past the hard limit, left to CI, if any.
  //   → "<budget> <silence>" on the first line, the description on the second, the
  //   basis for the hang message (budgetBasis) on the third.
  //   --steps: the steps the check will run (check-hook.sh --steps); empty or none: any.
  // node check-budget.ts --spent TIMES --scripts SCRIPTS --step S --total N
  //   → timeBySteps's line from those files (a missing one reads as empty), or nothing.
  // node check-budget.ts --slowest SCRIPTS
  //   → a passing check's line naming the static step's slowest scripts (RISA-4504), or nothing.
  //   --files: the test files it will run (check-hook.sh --files); empty or none: unknown.
  const args = process.argv.slice(2);
  const opt: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 2) opt[args[i].replace(/^--/, "")] = args[i + 1] ?? "";
  const read = (f: string | undefined) => (f && existsSync(f) ? readFileSync(f, "utf8") : "");
  if (opt.slowest !== undefined) {
    const slow = slowestScripts(read(opt.slowest));
    if (slow.length) console.log(`The static step's slowest scripts: ${slow.join(", ")}.`);
    process.exit(0);
  }
  if (opt.spent !== undefined) {
    const line = timeBySteps({
      times: read(opt.spent),
      scripts: read(opt.scripts),
      step: opt.step ?? "",
      total: Number(opt.total) || 0,
    });
    if (line) console.log(line);
    process.exit(0);
  }
  const mode = opt.mode || "slice";
  const ceiling = hardLimit(mode);
  const num = <D extends number | null>(v: string | undefined, d: D): number | D =>
    v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : d;
  const env = process.env;
  let runs: Run[] = [];
  try {
    if (opt.log && existsSync(opt.log)) runs = parseLog(readFileSync(opt.log, "utf8")).runs;
  } catch {
    runs = [];
  }
  if (opt.expect) {
    const steps = (opt.steps ?? "").split(",").filter(Boolean);
    const e = expectedSeconds(runs, {
      mode,
      branch: opt.branch ?? "",
      worktree: opt.worktree,
      steps,
      files: num(opt.files, null),
    });
    console.log(e ?? "");
    process.exit(0);
  }
  const query: BudgetQuery = {
    mode,
    branch: opt.branch ?? "",
    steps: (opt.steps ?? "").split(",").filter(Boolean),
    load: num(opt.load, null),
    files: num(opt.files, null),
    ceiling,
    floor: num(env.RISA_CHECK_BUDGET_FLOOR, DEFAULTS.floor),
    silence: num(env.RISA_CHECK_SILENCE, DEFAULTS.silence),
  };
  if (opt.fit)
    void gateCutoff(mode).then((cutoff) => {
      const words = (v: string | undefined) => (v ?? "").split(/\s+/).filter(Boolean);
      const picks =
        opt.repo !== undefined
          ? {
              must: words(opt.must),
              rest: words(opt.rest),
              seconds: testSeconds(opt.repo, () => {}),
              checks: num(opt.checks, null) ?? undefined,
            }
          : null;
      const f = filesThatFit(runs, query, cutoff, picks);
      console.log(
        f
          ? [f.files, f.rate.toFixed(1), f.scale.toFixed(2), f.limit, f.by, f.over ? 1 : 0, ...f.left].join(
              " ",
            )
          : "",
      );
      process.exit(0);
    });
  else {
    const b = checkBudget(runs, query);
    console.log(`${b.budget} ${b.silence}`);
    console.log(describeBudget(b, { mode, branch: opt.branch ?? "" }));
    console.log(budgetBasis(b));
  }
}
