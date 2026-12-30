// The time gate: did a measured run of the tests take too long? Pure functions
// over one measure's seconds and limits, plus a small CLI that the check runner
// (check-run.sh, for a finished quick or slice check) and CI's test-job wrapper
// call. It imports only Node's built-ins, so a project whose CI has no Risa install
// can vendor this one file and arm its per-job gate (RISA-1915).
//
// The measures, each with an aim, a cutoff and an armed switch (the gates' data,
// `gates` in the tier data, checked here and read by tier-data.mjs):
//   unit        each unit shard's test step, on its own
//   components  each component shard's test step, on its own
//   quick       a local quick or slice check, its tooling step included (the
//               local measure by default: its `modes` are the check modes it covers)
// and any the project names (`gates.local` may name one of them the local measure).
// The verdict: `ok` at or under the aim, `warn` past it or past the cutoff: a
// breach warns and never fails (RISA-2910, as CI's tier ceilings do). The local
// measure is judged only on a quiet machine: a 5-minute load at the start at most
// quietLoadPerCore × the core count; any other run (a busy or unread start load) is
// `unjudged`. The end load counts the check's own work, so it decides nothing; both
// loads are named in the first line, judged or not. A breach's lines name the measure, its seconds
// against the aim and the cutoff, the steps it was given and its slowest files
// (ten at most).
//
// The gates' data (the tier data's `gates`, optional; tierData() gives it as GATES
// with every default filled in; every field optional):
//   quietLoadPerCore           a quiet machine's 5-minute load per core (1)
//   measures.<measure>.aim     seconds (gates.defaults, else 300); the built-in
//                              measures (unit, components, quick) are always there,
//                              and any other name (letters, digits, `-`, `_`) is a
//                              measure of the project's
//   measures.<measure>.cutoff  seconds, at least the aim (gates.defaults, else 360)
//   measures.<measure>.armed   read and checked, but a breach only warns either
//                              way (RISA-2910; gates.defaults, else false)
//   measures.<local>.modes     the check modes the local measure covers (quick, slice);
//                              only the local measure has them
//   defaults                   { aim, cutoff, armed }, each optional: what a measure
//                              leaves out, before the core's own (aim at most cutoff)
//   local                      the local measure's name (quick): a measure the data
//                              knows, built-in or named; judged on load, with modes
//
//   node time-gate.ts (--measure M | --mode CHECK_MODE) --seconds S [--tiers FILE]
//     [--load-start L --load-end L] [--cores N] [--slowest FILE] [--steps FILE] [--json]
//   FILE: one `<seconds> <name>` per line (a file, or a step). --tiers: the tier data
//   file (JSON), its `gates` read directly with no project config; without it, the
//   project's tier data (tier-data.mjs, beside this file in Risa). A project's CI
//   without Risa copies this file and runs `node time-gate.ts --tiers <its tier
//   data> --measure unit --seconds <the step's seconds>`. --mode: the measure that
//   check mode counts toward (the local one for its modes); a mode none covers
//   (full) prints nothing. Out: the verdict on the first line, then the lines to
//   print (or one JSON object with --json); exit 0 for every verdict, 2 for a bad
//   call or broken gates' data.
import { readFileSync, realpathSync } from "node:fs";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";

/** A measure's limits. */
export type Limits = { aim: number; cutoff: number; armed: boolean };
/** The gates, every default filled in. */
export type Gates = {
  quietLoadPerCore: number;
  /** Every built-in and named measure. */
  measures: Readonly<Record<string, Readonly<Limits>>>;
  /** The local measure's name. */
  local: string;
  localModes: readonly string[];
};
/** The tier data's `gates`, once gatesProblems finds nothing wrong. */
type GatesData = {
  quietLoadPerCore?: number;
  measures?: Record<string, Partial<Limits> & { modes?: string[] }>;
  defaults?: Partial<Limits>;
  local?: string;
};
type Group = Record<string, unknown>;

// The time gates' data.
/** The built-in measures, and which is local (judged on load) when gates.local names none. */
export const MEASURES = Object.freeze(["unit", "components", "quick"]);
export const LOCAL_MEASURE = "quick";

export const DEFAULT_LIMITS: Readonly<Limits> = Object.freeze({ aim: 300, cutoff: 360, armed: false });
export const DEFAULT_QUIET_LOAD_PER_CORE = 1;
export const DEFAULT_LOCAL_MODES = Object.freeze(["quick", "slice"]);
const MEASURE_KEYS = ["aim", "cutoff", "armed", "modes"];
const LIMIT_KEYS = ["aim", "cutoff", "armed"];
const GATES_KEYS = ["quietLoadPerCore", "measures", "defaults", "local"];
const isMeasureName = (v: string) => /^[\w-]+$/.test(v);

const isGroup = (v: unknown): v is Group => !!v && typeof v === "object" && !Array.isArray(v);
const isSeconds = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/**
 * What is wrong with the gates' data (the tier data's `gates`): one line per
 * problem, each naming its field; none when it loads. Undefined is the defaults.
 */
export function gatesProblems(gates: unknown): string[] {
  if (gates === undefined) return [];
  if (!isGroup(gates)) return ["gates: must be a group of keys (quietLoadPerCore, measures)"];
  const g = gates;
  const problems = Object.keys(g)
    .filter((k) => !GATES_KEYS.includes(k))
    .map((k) => `gates.${k}: unknown key`);
  if ("quietLoadPerCore" in g && !isSeconds(g.quietLoadPerCore))
    problems.push("gates.quietLoadPerCore: must be a number above 0");
  /** The limits a measure leaves out: gates.defaults' (when they read), else the core's. */
  const fallback = { aim: DEFAULT_LIMITS.aim, cutoff: DEFAULT_LIMITS.cutoff };
  if ("defaults" in g) {
    const d = g.defaults;
    if (!isGroup(d)) problems.push("gates.defaults: must be { aim, cutoff, armed }");
    else {
      problems.push(...limitsProblems("gates.defaults", d, LIMIT_KEYS, DEFAULT_LIMITS));
      if (isSeconds(d.aim)) fallback.aim = d.aim;
      if (isSeconds(d.cutoff)) fallback.cutoff = d.cutoff;
    }
  }
  const measures: Group = isGroup(g.measures) ? g.measures : {};
  if ("measures" in g && !isGroup(g.measures))
    problems.push("gates.measures: must be a group of keys, one per measure");
  const known = [
    ...MEASURES,
    ...Object.keys(measures).filter((n) => !MEASURES.includes(n) && isMeasureName(n)),
  ];
  let local = LOCAL_MEASURE;
  if ("local" in g) {
    if (typeof g.local === "string" && known.includes(g.local)) local = g.local;
    else problems.push(`gates.local: must name a measure (${known.join(", ")})`);
  }
  for (const [name, m] of Object.entries(measures)) {
    const at = `gates.measures.${name}`;
    if (!isMeasureName(name)) {
      problems.push(`${at}: not a measure name (letters, digits, - and _)`);
      continue;
    }
    if (!isGroup(m)) {
      problems.push(`${at}: must be { aim, cutoff, armed }`);
      continue;
    }
    problems.push(...limitsProblems(at, m, MEASURE_KEYS, fallback));
    if ("modes" in m) {
      if (name !== local) problems.push(`${at}.modes: only the local measure (${local}) has modes`);
      else if (
        !Array.isArray(m.modes) ||
        m.modes.length === 0 ||
        !m.modes.every((x: unknown) => typeof x === "string" && /^[\w-]+$/.test(x)) ||
        new Set(m.modes).size !== m.modes.length
      )
        problems.push(`${at}.modes: must be a list of check modes, not empty, no repeats`);
    }
  }
  return problems;
}

/**
 * What is wrong with one group of limits (a measure, or gates.defaults): its keys,
 * their types, and its aim against its cutoff, each it leaves out taken from fallback.
 */
function limitsProblems(
  at: string,
  m: Group,
  keys: string[],
  fallback: { aim: number; cutoff: number },
): string[] {
  const problems = Object.keys(m)
    .filter((k) => !keys.includes(k))
    .map((k) => `${at}.${k}: unknown key`);
  if ("aim" in m && !isSeconds(m.aim)) problems.push(`${at}.aim: must be seconds above 0`);
  if ("cutoff" in m && !isSeconds(m.cutoff)) problems.push(`${at}.cutoff: must be seconds above 0`);
  if ("armed" in m && typeof m.armed !== "boolean") problems.push(`${at}.armed: must be true or false`);
  const aim = "aim" in m ? m.aim : fallback.aim;
  const cutoff = "cutoff" in m ? m.cutoff : fallback.cutoff;
  if (isSeconds(aim) && isSeconds(cutoff) && aim > cutoff)
    problems.push(`${at}.aim: ${aim} s is above its cutoff (${cutoff} s)`);
  return problems;
}

/**
 * The gates from their data, every default filled in. Throws naming every problem.
 * GATES is the tier data's `gates` (undefined: all defaults).
 */
export function gatesFrom(gates: unknown): Readonly<Gates> {
  const problems = gatesProblems(gates);
  if (problems.length) throw new Error(problems.join("\n"));
  const g = (gates ?? {}) as GatesData;
  const given: NonNullable<GatesData["measures"]> = g.measures ?? {};
  const defaults: Partial<Limits> = g.defaults ?? {};
  const names = [...MEASURES, ...Object.keys(given).filter((n) => !MEASURES.includes(n))];
  const measures = Object.fromEntries(
    names.map((name) => {
      const m = given[name] ?? {};
      return [
        name,
        Object.freeze({
          aim: m.aim ?? defaults.aim ?? DEFAULT_LIMITS.aim,
          cutoff: m.cutoff ?? defaults.cutoff ?? DEFAULT_LIMITS.cutoff,
          armed: m.armed ?? defaults.armed ?? DEFAULT_LIMITS.armed,
        }),
      ];
    }),
  );
  const local = g.local ?? LOCAL_MEASURE;
  return Object.freeze({
    quietLoadPerCore: g.quietLoadPerCore ?? DEFAULT_QUIET_LOAD_PER_CORE,
    measures: Object.freeze(measures),
    local,
    localModes: Object.freeze([...(given[local]?.modes ?? DEFAULT_LOCAL_MODES)]),
  });
}

/**
 * The measure a local check mode counts toward, or null (a full check: none).
 */
export const measureForMode = (gates: Readonly<Gates>, mode: string): string | null =>
  gates.localModes.includes(mode) ? gates.local : null;

/** How many slowest files a breach names. */
export const SLOWEST = 10;

type Timed = { name: string; seconds: number };
type Verdict = "ok" | "warn" | "unjudged";

/** 6m05s. */
export const clock = (s: number) => {
  const r = Math.round(s);
  return `${Math.floor(r / 60)}m${String(r % 60).padStart(2, "0")}s`;
};
const secs = (s: number) => `${Math.round(s)} s`;
const load = (l: number | null | undefined) =>
  typeof l === "number" && Number.isFinite(l) ? String(Math.round(l * 10) / 10) : "unread";

/** One measured run to judge. */
export type Run = {
  measure: string;
  seconds: number;
  limits: Limits;
  /** The local measure's name (the gates' local). */
  local?: string;
  /**
   * The 5-minute load at the start and the end, and the core count (the local measure only; the
   * start load decides quiet, both are named; perCore is the gates' quietLoadPerCore).
   */
  loads?: {
    start: number | null | undefined;
    end: number | null | undefined;
    cores: number;
    perCore?: number;
  };
  slowest?: Timed[];
  steps?: Timed[];
};

/** Judge one measured run. */
export function timeGate({
  measure,
  seconds,
  limits,
  local = LOCAL_MEASURE,
  loads,
  slowest = [],
  steps = [],
}: Run): { verdict: Verdict; armed: boolean; quiet: boolean | null; lines: string[] } {
  const { aim, cutoff, armed } = limits;
  const top = `Time gate ${measure}: ${clock(seconds)} (${secs(seconds)}); aim ${clock(aim)}, cutoff ${clock(cutoff)}`;
  let quiet: boolean | null = null;
  let head = top;
  if (measure === local) {
    const cores = loads?.cores ?? 0;
    const threshold = (loads?.perCore ?? DEFAULT_QUIET_LOAD_PER_CORE) * cores;
    const start = loads?.start;
    quiet = typeof start === "number" && Number.isFinite(start) && start <= threshold;
    const both = `load ${load(start)} at the start, ${load(loads?.end)} at the end`;
    if (!quiet) {
      const why = `${both}; quiet is a start load of at most ${load(threshold)} on ${cores} cores`;
      return { verdict: "unjudged", armed, quiet, lines: [`${top}: not judged (${why}).`] };
    }
    head = `${top} (${both})`;
  }
  if (seconds <= aim) return { verdict: "ok", armed, quiet, lines: [`${head}: ok.`] };
  // A breach warns, armed or not: the check's exit comes from its steps alone (RISA-2910).
  const verdict: Verdict = "warn";
  const what =
    seconds > cutoff
      ? `WARN, ${secs(seconds - cutoff)} past the cutoff`
      : `WARN, ${secs(seconds - aim)} past the aim`;
  const lines = [`${head}: ${what}.`];
  const byTime = (xs: Timed[]) =>
    [...xs].filter((x) => x && Number.isFinite(x.seconds)).sort((a, b) => b.seconds - a.seconds);
  const sortedSteps = byTime(steps);
  if (sortedSteps.length)
    lines.push(`  steps: ${sortedSteps.map((s) => `${s.name} ${secs(s.seconds)}`).join(", ")}`);
  const files = byTime(slowest).slice(0, SLOWEST);
  if (files.length) {
    lines.push(`  slowest files:`);
    for (const f of files) lines.push(`    ${secs(f.seconds).padStart(6)}  ${f.name}`);
  }
  return { verdict, armed, quiet, lines };
}

/** `<seconds> <name>` lines into timed entries; blank lines and `#` comments skipped. */
export function parseTimed(text: string): Timed[] {
  const out: Timed[] = [];
  for (const raw of String(text).split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(\S+)\s+(.+)$/.exec(line);
    const n = m ? Number(m[1]) : NaN;
    if (!m || !Number.isFinite(n) || n < 0) throw new Error(`not "<seconds> <name>": ${line}`);
    out.push({ seconds: n, name: m[2] as string });
  }
  return out;
}

/**
 * The gates from a tier data file's text (--tiers): its `gates`, checked and filled
 * in. Throws naming every problem.
 */
function gatesFromTiers(text: string, file: string): Readonly<Gates> {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`--tiers ${file}: not JSON (${e instanceof Error ? e.message : e})`, { cause: e });
  }
  if (!isGroup(data)) throw new Error(`--tiers ${file}: must hold one JSON object`);
  return gatesFrom(data.gates);
}

/**
 * The CLI's work, its reads given: the exit code and what it prints.
 * IO.gates gives the project's gates, asked only without --tiers.
 */
export function runCli(
  argv: string[],
  io: { gates: () => Readonly<Gates>; read: (file: string) => string; cores: () => number },
): { code: number; out: string; err: string } {
  const opt: Record<string, string> = {};
  let json = false;
  const fail = (why: string) => ({ code: 2, out: "", err: `time-gate: ${why}\n` });
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--json") json = true;
    else if (
      /^--(measure|mode|seconds|tiers|load-start|load-end|cores|slowest|steps)$/.test(a) &&
      i + 1 < argv.length
    )
      opt[a.slice(2)] = argv[++i] as string;
    else return fail(`unknown or incomplete argument ${a}`);
  }
  if (opt.mode !== undefined && opt.measure !== undefined) return fail("--measure or --mode, not both");
  let gates;
  try {
    gates = opt.tiers === undefined ? io.gates() : gatesFromTiers(io.read(opt.tiers), opt.tiers);
  } catch (e) {
    return fail(e instanceof Error ? e.message.replaceAll("\n", "; ") : String(e));
  }
  const names = Object.keys(gates.measures);
  if (opt.mode === undefined && !names.includes(opt.measure ?? ""))
    return fail(`--measure must be one of ${names.join(", ")}`);
  const seconds = Number(opt.seconds);
  if (opt.seconds === undefined || !Number.isFinite(seconds) || seconds < 0)
    return fail("--seconds must be a number of seconds");
  const num = (v: string | undefined) =>
    v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v);
  const measure = opt.mode === undefined ? (opt.measure ?? "") : measureForMode(gates, opt.mode);
  if (measure === null) return { code: 0, out: "", err: "" };
  const lists: { slowest: Timed[]; steps: Timed[] } = { slowest: [], steps: [] };
  for (const k of ["slowest", "steps"] as const) {
    const file = opt[k];
    if (file === undefined) continue;
    try {
      lists[k] = parseTimed(io.read(file));
    } catch (e) {
      return fail(`--${k} ${file}: ${e instanceof Error ? e.message : e}`);
    }
  }
  const cores = num(opt.cores) ?? io.cores();
  const r = timeGate({
    measure,
    seconds,
    limits: gates.measures[measure] as Limits,
    local: gates.local,
    loads: {
      start: num(opt["load-start"]),
      end: num(opt["load-end"]),
      cores,
      perCore: gates.quietLoadPerCore,
    },
    ...lists,
  });
  const out = json
    ? `${JSON.stringify({ measure, seconds, ...r })}\n`
    : `${[r.verdict, ...r.lines].join("\n")}\n`;
  return { code: 0, out, err: "" };
}

/** Whether node was started with this file, through any symlink (shared/is-main.mjs's test, inlined). */
const isMain = () => {
  const script = process.argv[1];
  if (!script) return false;
  try {
    return realpathSync(script) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    // fallback: no script path, or one that is gone: not run as the script
    return false;
  }
};

/**
 * The command's run. It returns before its project read ends: tier-data.mjs imports the door back,
 * so a door awaiting that read would never finish loading.
 */
export function main(argv: string[]): void {
  const run = (projectGates: (() => Readonly<Gates>) | undefined, why?: unknown) => {
    const r = runCli(argv, {
      gates: () => {
        if (projectGates) return projectGates();
        const because = why instanceof Error ? ` (${why.message})` : "";
        throw new Error(`can't load ../ci/tier-data.mjs beside this file${because}: pass --tiers <file>`);
      },
      read: (file) => readFileSync(file === "-" ? 0 : file, "utf8"),
      cores: () => availableParallelism(),
    });
    process.stdout.write(r.out);
    process.stderr.write(r.err);
    process.exit(r.code);
  };
  // Without --tiers, the project's tier data through Risa's reader, imported only
  // then (a vendored copy given --tiers imports nothing else), and not awaited at
  // the top: tier-data.mjs imports this module back.
  if (argv.includes("--tiers")) run(undefined);
  else
    import("../ci/tier-data.mjs").then(
      ({ tierData }) => run(() => tierData().GATES),
      (e: unknown) => run(undefined, e),
    );
}

if (isMain()) main(process.argv.slice(2));
