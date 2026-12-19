// metrics [--since <date>] [--json]: how runs are going, from three logs
// in the main checkout's .loops/:
//   the run log      .run-log.jsonl (landing/run-log.ts): slices, landings, browser
//                    results, Codex verdicts
//   the check log    .check-times.log (check-times.ts): every check
//   the flake log    .browser-flakes.log (commands/browser.sh): each browser check that
//                    passed only on its retry, "<time>\t<worktree>\t<check>\t<why>\t<log>";
//                    older lines name a check <name>.mjs, newer <name>.spec.mjs
//
// The summary: slice and landing durations (count, median, slowest), check
// times by mode (and their failures by kind, overall, by mode and by PRD: test
// failures, budget stops, silence stops, time breaches), the flake rate by check and overall, and how many reviewed
// heads Codex had findings on (out-of-credits answers apart), and the landings
// refused: the rate and a count per cause (land-end's cause; one logged other with a
// why is read again from it by landing/refusal-cause.ts; an older event with no cause counts
// as before causes; a landing call Claude Code's permission layer denied, read from the
// project's transcripts by landing/land-denials.ts, counts as an attempt refused for
// permission). Malformed lines
// are counted and skipped. usualTime answers "how long does this kind of work
// usually take", for the check budget and the watch.
//
// With --skeptic-dir <dir> (the skeptic record folder), a Reviews block follows
// (skeptic-rates.ts): the plan second-pass rate with its alarm and the code-review
// overrides per week (--json: reviews, null with no folder).
//
// metrics escapes [--since <date>] [--json]: the bugs filed within seven days of each
// of the trunk's landings, by item and by file overlap (escapes.ts), a line per
// landing with escapes, then landings, escapes and the rate, and the common files the
// files rule set aside (--json: common).
//
// Pure functions over the logs' text; readData and the CLI at the bottom read files.
import { existsSync, readFileSync } from "node:fs";

import { FAILURE_COLUMNS, failureCounts, parseLog as parseCheckLine, prdOf } from "../check-times.ts";
import type { Run } from "../check-times.ts";
import { branchKinds } from "../config/config.ts";
import { escapeTotals, escapes, filesIn, formatEscapes, readBugs, readLandings } from "./escapes.ts";
import { claudeProjects, projectFolder } from "../config/host.ts";
import { isMain } from "../shared/is-main.mjs";
import { projectFolders, readDenials } from "../landing/land-denials.ts";
import { causeOfWhy } from "../landing/refusal-cause.ts";
import { formatRates, readSkepticRates } from "./skeptic-rates.ts";

/** A run log event: the fields this module reads, besides its time and kind. */
type RunEvent = {
  time: string;
  kind: string;
  name?: string;
  topic?: string;
  branch?: string;
  merged?: boolean;
  seconds?: number | string;
  path?: string;
  landed?: boolean;
  exit?: number | string;
  cause?: string;
  why?: string;
  head?: string;
  answer?: string;
  state?: string;
  pr?: number | string;
  carried?: boolean;
  findings?: number | string;
  check?: string;
  result?: string;
};
type Flake = { time: string; worktree: string; check: string; why: string };
type CheckRun = Run & { recordsFlakes: boolean };
type Denial = { time: string; branch: string };
type Data = {
  events: RunEvent[];
  checks: CheckRun[];
  flakes: Flake[];
  denials: Denial[];
  skipped: { runLog: number; checkLog: number; flakeLog: number };
};
type FlakeRow = { runs: number; flaky: number; rate: number | null; recorded?: number };
type RefusalRow = { attempts: number; refused: number; rate: number | null; byCause: Record<string, number> };

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};
const ms = (t: string) => Date.parse(t);

/** A branch's kind: slice, prd, plan, hotfix, or other (dev, main, a bare name). */
export function branchKind(branch: string) {
  return branchKinds().kindOf(branch) ?? "other";
}

/** A browser check's name, whatever the log called it: roundtrip, roundtrip.mjs, roundtrip.spec.mjs. */
export function checkName(name: unknown) {
  return String(name ?? "")
    .replace(/^.*\//, "")
    .replace(/\.mjs$/, "")
    .replace(/\.spec$/, "");
}

export function parseRunLog(text: string): { events: RunEvent[]; skipped: number } {
  const events: RunEvent[] = [];
  let skipped = 0;
  for (const line of (text ?? "").split("\n")) {
    if (!line.trim()) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      skipped++;
      continue;
    }
    if (!e || typeof e !== "object" || typeof e.kind !== "string" || Number.isNaN(ms(e.time))) {
      skipped++;
      continue;
    }
    events.push(e);
  }
  events.sort((a, b) => ms(a.time) - ms(b.time));
  return { events, skipped };
}

export function parseFlakeLog(text: string): { flakes: Flake[]; skipped: number } {
  const flakes: Flake[] = [];
  let skipped = 0;
  for (const line of (text ?? "").split("\n")) {
    if (!line.trim()) continue;
    const f = line.split("\t");
    if (f.length < 3 || Number.isNaN(ms(f[0]!)) || !checkName(f[2])) {
      skipped++;
      continue;
    }
    flakes.push({ time: f[0]!, worktree: f[1]!, check: checkName(f[2]), why: f[3] ?? "" });
  }
  return { flakes, skipped };
}

/** The check log, each run marked with whether its line has the flaky-files field (fifteen fields). */
function parseChecks(text: string) {
  const runs: CheckRun[] = [];
  let skipped = 0;
  for (const line of (text ?? "").split("\n")) {
    if (!line.trim()) continue;
    const { runs: [run] = [], skipped: bad } = parseCheckLine(line);
    if (bad || !run) {
      skipped++;
      continue;
    }
    runs.push({ ...run, recordsFlakes: line.split("\t").length >= 15 });
  }
  return { runs, skipped };
}

/** The three logs, parsed, and the denied landing calls (landing/land-denials.ts), as given. */
export function loadData({
  runLog = "",
  checkLog = "",
  flakeLog = "",
  denials = [],
}: { runLog?: string; checkLog?: string; flakeLog?: string; denials?: Denial[] } = {}): Data {
  const run = parseRunLog(runLog);
  const checks = parseChecks(checkLog);
  const flakes = parseFlakeLog(flakeLog);
  return {
    events: run.events,
    checks: checks.runs,
    flakes: flakes.flakes,
    denials,
    skipped: { runLog: run.skipped, checkLog: checks.skipped, flakeLog: flakes.skipped },
  };
}

/**
 * Slices from their start and end events, by worktree name: an end closes the
 * earliest start since the name's last end (a resumed slice's worktree counts
 * from its first start). Starts left open are running.
 */
export function slices(events: RunEvent[]) {
  const open = new Map<string, RunEvent>();
  const done: {
    name: string;
    topic: string;
    branch: string;
    start: string;
    end: string;
    seconds: number;
    merged: boolean;
  }[] = [];
  for (const e of events) {
    if (e.kind === "slice-start" && e.name) {
      if (!open.has(e.name)) open.set(e.name, e);
    } else if (e.kind === "slice-end" && e.name && open.has(e.name)) {
      const s = open.get(e.name)!;
      open.delete(e.name);
      done.push({
        name: e.name,
        topic: e.topic || s.topic || "",
        branch: e.branch || s.branch || "",
        start: s.time,
        end: e.time,
        seconds: Math.max(0, (ms(e.time) - ms(s.time)) / 1000),
        merged: e.merged === true,
      });
    }
  }
  return { done, running: [...open.values()].map((s) => ({ name: s.name, topic: s.topic, start: s.time })) };
}

/** Landings from their end events: landed or not, with their seconds, and a refusal's cause and why. */
export function landings(events: RunEvent[]) {
  return events
    .filter((e) => e.kind === "land-end" && Number.isFinite(Number(e.seconds)))
    .map((e) => ({
      branch: e.branch ?? "",
      topic: e.topic ?? "",
      path: e.path ?? "",
      end: e.time,
      seconds: Number(e.seconds),
      landed: e.landed === true,
      exit: Number.isFinite(Number(e.exit)) ? Number(e.exit) : null,
      cause: typeof e.cause === "string" && e.cause ? e.cause : null,
      why: typeof e.why === "string" ? e.why : null,
    }));
}

/** Codex's answers, one per PR, head and kind of answer (the first recorded). */
export function codexAnswers(events: RunEvent[]) {
  const seen = new Set<string>();
  const out: (RunEvent & { answer: string; carried: boolean })[] = [];
  for (const e of events) {
    if (e.kind !== "codex" || !e.head) continue;
    const answer =
      e.answer === "out-of-credits" || e.state === "out-of-credits" ? "out-of-credits" : "review";
    const key = `${e.pr}\t${e.head}\t${answer}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...e, answer, carried: Boolean(e.carried) });
  }
  return out;
}

const durations = <T extends { seconds: number }>(items: T[], label: (item: T) => string) => {
  const secs = items.map((i) => i.seconds);
  const slowest = items.reduce<T | null>((a, i) => (!a || i.seconds > a.seconds ? i : a), null);
  return {
    count: items.length,
    medianMinutes: secs.length ? median(secs)! / 60 : null,
    slowestMinutes: slowest ? slowest.seconds / 60 : null,
    slowest: slowest ? label(slowest) : null,
  };
};

const rate = (flaky: number, runs: number) => (runs ? flaky / runs : null);

/** The summary; items before `since` (a date, anything Date parses) are left out. */
export function summarize(data: Data, { since }: { since?: string } = {}) {
  let cutoff = -Infinity;
  if (since) {
    cutoff = ms(since);
    if (Number.isNaN(cutoff)) throw new Error(`--since: can't read the date "${since}"`);
  }
  const after = (t: string) => ms(t) >= cutoff;
  const events = data.events;

  const sl = slices(events);
  const doneSlices = sl.done.filter((s) => after(s.end));
  const lands = landings(events).filter((l) => after(l.end));
  const landed = lands.filter((l) => l.landed);

  const checks = data.checks.filter((r) => after(r.start));
  const checkRow = (runs: CheckRun[]) => {
    const passed = runs.filter((r) => r.exit === 0);
    return {
      runs: runs.length,
      passed: passed.length,
      ...failureCounts(runs),
      medianMinutes: passed.length ? median(passed.map((r) => r.seconds))! / 60 : null,
      slowestMinutes: passed.length ? Math.max(...passed.map((r) => r.seconds)) / 60 : null,
    };
  };
  const checksBy = (key: (r: CheckRun) => string) =>
    Object.fromEntries(
      [...new Set(checks.map(key))].sort().map((k) => [k, checkRow(checks.filter((r) => key(r) === k))]),
    );
  const byMode = checksBy((r) => r.mode);
  const byPrd = checksBy(prdOf);

  // Flakes: a check run is flaky when it passed only by rerunning failed files
  // (its line's flaky field); lines from before that field can't say, so they
  // count for neither. A browser run is flaky when it passed on its retry.
  const flakes: Record<string, FlakeRow> = {};
  const flakeRow = (key: string): FlakeRow =>
    (flakes[key] ??= key.startsWith("browser ")
      ? { runs: 0, flaky: 0, rate: null, recorded: 0 }
      : { runs: 0, flaky: 0, rate: null });
  for (const r of checks) {
    if (!r.recordsFlakes) continue;
    const row = flakeRow(`check ${r.mode}`);
    row.runs++;
    if (r.exit === 0 && r.flakyFiles.length) row.flaky++;
  }
  for (const e of events) {
    if (e.kind !== "browser" || !after(e.time) || !e.check) continue;
    if (["not-run", "missing", "none"].includes(String(e.result).toLowerCase())) continue;
    const row = flakeRow(`browser ${checkName(e.check)}`);
    row.runs++;
    if (String(e.result).toLowerCase() === "flaky") row.flaky++;
  }
  // The flake log's lines (old ones too) are the browser flakes' history: shown
  // as recorded, not in the rate, whose runs start with the run log.
  for (const f of data.flakes) if (after(f.time)) flakeRow(`browser ${f.check}`).recorded!++;
  let allRuns = 0;
  let allFlaky = 0;
  for (const row of Object.values(flakes)) {
    row.rate = rate(row.flaky, row.runs);
    allRuns += row.runs;
    allFlaky += row.flaky;
  }
  const sortedFlakes = Object.fromEntries(Object.entries(flakes).sort(([a], [b]) => a.localeCompare(b)));

  // Refusals: a landing that didn't land and exited non-zero (an older event with
  // no exit counts too), by its cause (an other with a why read from the why, none
  // before causes); each denied call is an attempt refused for
  // permission. Counted overall and by UTC day.
  const day = (t: string) => new Date(ms(t)).toISOString().slice(0, 10);
  const refusalRow = (): RefusalRow => ({ attempts: 0, refused: 0, rate: null, byCause: {} });
  const refusals = refusalRow();
  const refusalDays: Record<string, RefusalRow> = {};
  const attempt = (time: string, cause: string | null) => {
    for (const row of [refusals, (refusalDays[day(time)] ??= refusalRow())]) {
      row.attempts++;
      if (!cause) continue;
      row.refused++;
      row.byCause[cause] = (row.byCause[cause] ?? 0) + 1;
    }
  };
  const causeOf = (l: ReturnType<typeof landings>[number]) =>
    l.cause === "other" && l.why ? causeOfWhy(l.why) : (l.cause ?? "before causes");
  for (const l of lands) attempt(l.end, l.landed || l.exit === 0 ? null : causeOf(l));
  for (const d of data.denials ?? [])
    if (!Number.isNaN(ms(d.time)) && after(d.time)) attempt(d.time, "permission");
  const sortCauses = (row: RefusalRow) => {
    row.rate = rate(row.refused, row.attempts);
    row.byCause = Object.fromEntries(Object.entries(row.byCause).sort(([a], [b]) => a.localeCompare(b)));
    return row;
  };
  sortCauses(refusals);
  const byDay = Object.fromEntries(
    Object.keys(refusalDays)
      .sort()
      .map((d) => [d, sortCauses(refusalDays[d]!)]),
  );

  const answers = codexAnswers(events).filter((a) => after(a.time));
  const reviews = answers.filter((a) => a.answer === "review");
  const reviewed = reviews.filter((a) => !a.carried);
  const withFindings = reviewed.filter((a) => a.state === "findings" || Number(a.findings) > 0);

  return {
    since: since ?? null,
    slices: {
      ...durations(doneSlices, (s) => s.name),
      merged: doneSlices.filter((s) => s.merged).length,
      running: sl.running.length,
    },
    landings: {
      ...durations(landed, (l) => l.branch),
      notLanded: lands.length - landed.length,
    },
    refusals: { ...refusals, byDay },
    checks: { runs: checks.length, overall: checkRow(checks), byMode, byPrd },
    flakes: {
      byCheck: sortedFlakes,
      overall: { runs: allRuns, flaky: allFlaky, rate: rate(allFlaky, allRuns) },
    },
    codex: {
      reviewedHeads: reviewed.length,
      withFindings: withFindings.length,
      findRate: rate(withFindings.length, reviewed.length),
      carried: reviews.length - reviewed.length,
      outOfCredits: answers.filter((a) => a.answer === "out-of-credits").length,
    },
    skipped: data.skipped,
  };
}

/**
 * The usual time for a kind of work, over its last `last` passing samples:
 *   check    check runs that passed, by mode (quick, slice, full) and
 *            branch kind (slice, prd, plan, hotfix, other)
 *   slice    finished slices (worktree created to removed)
 *   landing  landings that merged, by mode (pr, local) and branch kind
 * Unset filters match anything. medianSeconds and slowestSeconds are null with no samples.
 */
export function usualTime(
  data: Data,
  {
    kind,
    mode,
    branchKind: bk,
    last = 20,
  }: { kind: "check" | "slice" | "landing"; mode?: string; branchKind?: string; last?: number },
) {
  // The config's kinds once, not found again for each of thousands of samples (RISA-4558).
  const kinds = bk ? branchKinds() : null;
  const kindOf = (branch: string) => kinds?.kindOf(branch) ?? "other";
  let samples: number[];
  if (kind === "check")
    samples = data.checks
      .filter((r) => r.exit === 0 && (!mode || r.mode === mode) && (!bk || kindOf(r.branch) === bk))
      .sort((a, b) => ms(a.start) - ms(b.start))
      .map((r) => r.seconds);
  else if (kind === "slice")
    samples = slices(data.events)
      .done.filter((s) => !bk || (s.branch ? kindOf(s.branch) : "slice") === bk)
      .map((s) => s.seconds);
  else if (kind === "landing")
    samples = landings(data.events)
      .filter((l) => l.landed && (!mode || l.path === mode) && (!bk || kindOf(l.branch) === bk))
      .map((l) => l.seconds);
  else throw new Error(`usualTime: unknown kind ${kind} (check, slice, landing)`);
  samples = samples.slice(-last);
  return {
    samples: samples.length,
    medianSeconds: median(samples),
    slowestSeconds: samples.length ? Math.max(...samples) : null,
  };
}

const min = (m: number | null) => (m === null ? "-" : m.toFixed(1));
const pct = (r: number | null) => (r === null ? "-" : `${(r * 100).toFixed(1)}%`);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function formatSummary(s: ReturnType<typeof summarize>) {
  const lines = [`Run metrics${s.since ? ` since ${s.since}` : ""}`];
  const sl = s.slices;
  lines.push(
    sl.count
      ? `Slices: ${sl.count} done (${sl.merged} merged), median ${min(sl.medianMinutes)} m, slowest ${min(sl.slowestMinutes)} m (${sl.slowest}); ${sl.running} running`
      : `Slices: none finished yet; ${sl.running} running`,
  );
  const ld = s.landings;
  lines.push(
    ld.count
      ? `Landings: ${ld.count} landed, median ${min(ld.medianMinutes)} m, slowest ${min(ld.slowestMinutes)} m (${ld.slowest}); ${ld.notLanded} refused or failed`
      : `Landings: none landed yet; ${ld.notLanded} refused or failed`,
  );
  const rf = s.refusals;
  const causes = Object.entries(rf.byCause).map(([c, n]) => `${c} ${n}`);
  lines.push(
    rf.attempts
      ? `Refusals: ${rf.refused} of ${plural(rf.attempts, "attempt")} (${pct(rf.rate)})${causes.length ? `: ${causes.join(", ")}` : ""}`
      : "Refusals: no landing attempts yet",
  );
  lines.push("Checks:");
  if (!s.checks.runs) lines.push("  none recorded");
  else {
    type CheckRow = (typeof s.checks)["overall"];
    const cells = (g: CheckRow) =>
      FAILURE_COLUMNS.map(([k, h]) => String(g[k]).padStart(h.length + 1)).join("");
    const checkLine = (name: string, g: CheckRow) =>
      `  ${name.padEnd(24)} ${String(g.runs).padStart(5)}${cells(g)} ${min(g.medianMinutes).padStart(8)} ${min(g.slowestMinutes).padStart(9)}`;
    lines.push(
      `  ${"".padEnd(24)} ${"runs".padStart(5)}${FAILURE_COLUMNS.map(([, h]) => ` ${h}`).join("")} ${"median m".padStart(8)} ${"slowest m".padStart(9)}  (passing runs)`,
      checkLine("all", s.checks.overall),
      " by mode:",
      ...Object.entries(s.checks.byMode).map(([mode, g]) => checkLine(mode, g)),
      " by PRD:",
      ...Object.entries(s.checks.byPrd).map(([prd, g]) => checkLine(prd, g)),
    );
  }
  lines.push("Flakes:");
  const rows = Object.entries(s.flakes.byCheck);
  if (!rows.length) lines.push("  none recorded");
  else {
    lines.push(
      `  ${"".padEnd(26)} ${"runs".padStart(5)} ${"flaky".padStart(5)} ${"rate".padStart(7)} ${"in the flake log".padStart(16)}`,
    );
    const row = (name: string, g: FlakeRow) =>
      `  ${name.padEnd(26)} ${String(g.runs).padStart(5)} ${String(g.flaky).padStart(5)} ${pct(g.rate).padStart(7)} ${(g.recorded === undefined ? "" : String(g.recorded)).padStart(16)}`;
    for (const [name, g] of rows) lines.push(row(name, g));
    lines.push(row("overall", s.flakes.overall));
  }
  const c = s.codex;
  lines.push(
    `Codex: ${plural(c.reviewedHeads, "head")} reviewed, ${c.withFindings} with findings (${pct(c.findRate)})` +
      `${c.carried ? `; ${c.carried} clean carried over a dev merge` : ""}` +
      `; out of credits on ${plural(c.outOfCredits, "head")} (not counted)`,
  );
  const sk = s.skipped;
  if (sk.runLog + sk.checkLog + sk.flakeLog)
    lines.push(
      `Malformed lines skipped: run log ${sk.runLog}, check log ${sk.checkLog}, flake log ${sk.flakeLog}`,
    );
  return lines.join("\n");
}

/**
 * The logs' text from their files (a missing one is empty); with MAIN (the main
 * checkout), the denied landing calls in its transcript folders under PROJECTS.
 */
export function readData({
  runLog,
  checkLog,
  flakeLog,
  main,
  projects = claudeProjects(),
  since,
}: {
  runLog?: string;
  checkLog?: string;
  flakeLog?: string;
  main?: string;
  projects?: string;
  since?: string;
}) {
  const read = (f: string | undefined) => (f && existsSync(f) ? readFileSync(f, "utf8") : "");
  const denials = main ? readDenials(projects, projectFolders(projects, main, projectFolder), { since }) : [];
  return loadData({ runLog: read(runLog), checkLog: read(checkLog), flakeLog: read(flakeLog), denials });
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  let since: string | undefined;
  let json = false;
  let sub = "";
  let skepticDir = "";
  const files: { runLog?: string; checkLog?: string; flakeLog?: string; main?: string } = {
    runLog: process.env.RISA_RUN_LOG,
    checkLog: process.env.RISA_CHECK_LOG,
    flakeLog: process.env.RISA_BROWSER_FLAKES,
  };
  const flags: Record<string, "runLog" | "checkLog" | "flakeLog"> = {
    "--run-log": "runLog",
    "--check-log": "checkLog",
    "--flake-log": "flakeLog",
  };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--since" && args[i + 1]) since = args[++i];
    else if (args[i] === "--json") json = true;
    else if (args[i] === "escapes" && !sub) sub = args[i];
    else if (args[i] === "--main" && i + 1 < args.length)
      files.main = args[++i]; // empty: no main checkout
    else if (args[i] === "--skeptic-dir" && args[i + 1]) skepticDir = args[++i];
    else if (flags[args[i]] && args[i + 1]) files[flags[args[i]]] = args[++i];
    else {
      console.error(
        `metrics: unknown argument ${args[i]} (escapes, --since <date>, --json, --skeptic-dir <dir>)`,
      );
      process.exit(1);
    }
  }
  try {
    if (since && Number.isNaN(ms(since))) throw new Error(`--since: can't read the date "${since}"`);
    if (sub === "escapes") {
      if (!files.main) throw new Error("metrics escapes: needs the main checkout (--main)");
      const result = escapes({
        landings: readLandings(files.main, branchKinds().trunk, since),
        bugs: await readBugs(files.main),
        filesOf: filesIn(files.main),
      });
      console.log(
        json
          ? JSON.stringify(
              {
                since: since ?? null,
                days: 7,
                ...escapeTotals(result),
                byLanding: result.landings.filter((l) => l.escapes.length),
                common: result.common,
              },
              null,
              2,
            )
          : formatEscapes(result, since),
      );
    } else {
      const s = summarize(readData({ ...files, since }), { since });
      const reviews = skepticDir ? readSkepticRates(skepticDir, since ? { since } : {}) : null;
      console.log(
        json ? JSON.stringify({ ...s, reviews }, null, 2) : `${formatSummary(s)}\n${formatRates(reviews)}`,
      );
    }
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
