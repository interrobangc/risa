#!/usr/bin/env node
// The cost record (RISA-560): tokens by model for each PRD's planning, its
// orchestration and each slice, from Claude Code's transcripts and the ledger.
//
//   node loops/cost/cost.ts report [<topic>] [--json]   the table (no topic: one total line per topic)
//   node loops/cost/cost.ts report [<topic>] --ci       the CI turns' price, a line per topic
//     --since <date> --until <date> (UTC days, inclusive) or --day <date> keep the rows dated
//     in them (an undated row only counts with no range); --by-day prints a line per day
//     (the topic's, else every topic's), the undated last. The report reads the hub's cost
//     rows merged with the live transcripts (projectRows); no hub configured or a down hub is
//     an error, never a partial report. Its last line names each ledger file whose topic
//     has no hub rows yet (notImported).
//     --ceilings ends the report (not --items, nor another project's) with this checkout's
//     size and speed numbers (cost/ceilings.ts, RISA-2923): doc bytes, CI tier seconds and
//     prompt lengths against their ceilings, over or under, unknown with a reason (--json's
//     ceilings). Imported only then: it reads ci/, which a copy of loops/ lacks.
//   node loops/cost/cost.ts report ... --project <name> | --all   another project's rows, or each
//     project's with rows (costProjects) under a `== <project> ==` line (RISA-1895): hub rows
//     only for any project but this checkout's (`cost: <project>: hub rows only`), since the
//     live read maps folders by this checkout's config; --items refuses either but this
//     project's (its ids, registry and trunk are this checkout's), naming the checkout to run it in
//   node loops/cost/cost.ts report --items [--since <date>] [--until <date>] [--json]
//     weighted tokens per landed item, a line per day and kind (fix, design, feature,
//     hotfix, side, standing-session), the velocity review (items per working lane-hour,
//     usage/lane-hours.ts) and a total (cost/cost-items.ts): the same rows, the trunk's landings
//     and the registry's kinds; then a line per topic, its weighted spend beside its test
//     churn (cost/cost-churn.ts, from this machine's run log and check log: RISA_RUN_LOG,
//     RISA_CHECK_LOG, else <main>/.loops/), and --json's byTopic, keyed by topic
//     Every report form, after printing, writes `cost: unpriced model ids: …` to stderr and
//     exits 1 when its rows have a model id loops/usage/token-price.ts doesn't price (RISA-1899)
//   node loops/cost/cost.ts ledger <topic>              put the topic's transcript rows on the hub
//   node loops/cost/cost.ts ledger --standing           the standing sweep (usage/cost-standing.ts): the
//                                                   tagged backlog, inbox, coordinator, tender,
//                                                   hotfix, side and recovery transcripts changed
//                                                   since its last run; quiet
//                                                   with nothing to put or no hub configured;
//                                                   --backfill first tags the named backlog
//                                                   sessions' older transcripts (backfillNamed)
//   node loops/cost/cost.ts report import               put every ledger file's rows on the hub
//                                                   (importLedgers), the files left as they are
//
// The rows come from usage (loops/usage/collect.ts reads the logs, ledger.ts keeps them on the hub);
// this command hands in what no log says (loops/commands/cost-facts.ts), the backlog's items, the churn
// and the run log.
// The main checkout is RISA_MAIN, else the first worktree of this repo.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import "../config/config-or-exit.ts";
import { readBacklog } from "../../backlog/door.ts";
import { costFacts } from "../commands/cost-facts.ts";
import { backlogIds, branchKinds, configIn, loadConfig, loadConfigOrExit } from "../config/config.ts";
import {
  costPerItem,
  formatItems,
  formatTopicChurn,
  itemTopics,
  landedByDay,
  topicChurn,
  topicKinds,
} from "./cost-items.ts";
import { churnByTopic } from "./cost-churn.ts";
import { appendEvent, runLogPath } from "../landing/run-log.ts";
import { hubEnv } from "../store/live-backend.ts";
import { MachineConfigError, loadMachineConfig } from "../config/machine.ts";
import { kindOfName } from "../roles/door.ts";
import {
  COUNTS,
  backfillNamed,
  costProjects,
  dayOf,
  hubConfigured,
  hubDownLine,
  hubFault,
  importLedgers,
  isDay,
  laneHours,
  ledgerDir,
  logRoots,
  notImported,
  projectRows,
  sweepStanding,
  unpricedModels,
  writeLedger,
} from "../usage/door.ts";
import type { Counts, HubFn, Row } from "../usage/door.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

const COUNT_NAMES = { input: "input", output: "output", cacheRead: "cache read", cacheWrite: "cache write" };

export type Sizes = typeof import("./ceilings.ts");
export type Flags = ReturnType<typeof parseArgs>["flags"];
export type Summary = ReturnType<typeof summarise>;

const num = (v: unknown) => (typeof v === "number" && v > 0 ? v : 0);

const zero = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
const FIRST_LINES = ["planning", "orchestration", "builder"];
const lineOrder = (line: string) =>
  FIRST_LINES.includes(line)
    ? FIRST_LINES.indexOf(line) - FIRST_LINES.length
    : Number(/\d+/.exec(line)?.[0] ?? 1e9);

/**
 * ROWS (attributed) summed: each line (planning, orchestration, the builder, the slices in
 * order) and the total, as tokens by model and the number of messages; and the
 * CI turns: `ci` (the four counts over rows marked ci), `ciShare` (their share
 * of all tokens, 0 to 1) and `ciRuns` (the runs requested). A row without `ci`
 * isn't a CI turn.
 */
export function summarise(rows: Row[]) {
  const lines = new Map<string, { line: string; messages: number; models: Record<string, Counts> }>();
  const total = { messages: 0, models: {} as Record<string, Counts> };
  const ci = zero();
  let ciRuns = 0;
  let all = 0;
  for (const r of rows) {
    for (const k of COUNTS) all += num(r[k]);
    if (r.ci) for (const k of COUNTS) ci[k] += num(r[k]);
    ciRuns += num(r.runs);
    const name = r.line ?? "orchestration";
    let l = lines.get(name);
    if (!l) lines.set(name, (l = { line: name, messages: 0, models: {} }));
    for (const into of [l, total]) {
      into.messages++;
      const m = (into.models[r.model] ??= zero());
      for (const k of COUNTS) m[k] += num(r[k]);
    }
  }
  return {
    lines: [...lines.values()].sort((a, b) => lineOrder(a.line) - lineOrder(b.line)),
    total,
    ci,
    ciShare: all ? sum(ci) / all : 0,
    ciRuns,
  };
}

const sum = (c: Counts) => COUNTS.reduce((n, k) => n + c[k], 0);

/** SUMMARY's CI turns as one line: their tokens, share, runs and tokens per run. */
export function formatCi(topic: string, s: Summary) {
  const tokens = sum(s.ci);
  const share = Math.round(s.ciShare * 1000) / 10;
  const perRun = s.ciRuns ? Math.round(tokens / s.ciRuns).toLocaleString("en-US") : "-";
  return `${topic}: CI turns ${tokens.toLocaleString("en-US")} (${share}%), ${s.ciRuns} run${s.ciRuns === 1 ? "" : "s"}, ${perRun} per run`;
}

/** SUMMARY as a table: a row per line and model, then the total's. */
export function formatSummary(topic: string, s: Summary) {
  const rows = [["", "model", ...COUNTS.map((k) => COUNT_NAMES[k])]];
  for (const l of [...s.lines, { line: "total", ...s.total }])
    for (const [model, c] of Object.entries(l.models).sort())
      rows.push([l.line, model, ...COUNTS.map((k) => c[k].toLocaleString("en-US"))]);
  if (rows.length === 1) return `${topic}: no transcripts or ledger rows`;
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  const body = rows.map((r) =>
    r.map((cell, i) => (i < 2 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]))).join("  "),
  );
  return [`${topic} (${s.total.messages} messages)`, ...body.map((l) => `  ${l.trimEnd()}`)].join("\n");
}

/** A topic's total as one line. */
export function formatTotal(topic: string, s: Summary) {
  const models = Object.entries(s.total.models)
    .sort()
    .map(([m, c]) => `${m} ${COUNTS.map((k) => `${COUNT_NAMES[k]} ${c[k]}`).join(", ")}`);
  return `${topic}: ${s.total.messages} messages${models.length ? `; ${models.join("; ")}` : ""}`;
}

/**
 * ROWS summed per UTC day, the days in order and the undated last (day null).
 */
export function byDay(rows: Row[]) {
  const days = new Map<string | null, Row[]>();
  for (const r of rows) {
    const d = dayOf(r);
    if (!days.has(d)) days.set(d, []);
    days.get(d)?.push(r);
  }
  return [...days.keys()]
    .sort((a, b) => (a === null ? 1 : b === null ? -1 : a < b ? -1 : a > b ? 1 : 0))
    .map((day) => ({ day, ...summarise(days.get(day) ?? []) }));
}

/**
 * Exits 1 naming the problem when the machine config doesn't load: the report and the
 * ledger read every account's folders from it (logRoots), never a part of them.
 */
function projectDirsOrExit(env = process.env) {
  try {
    logRoots(env);
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    console.error(
      `cost: the machine config doesn't load, so not every account's transcripts can be read:\n${e.message}`,
    );
    process.exit(1);
  }
}

const mainCheckout = (env = process.env) =>
  env.RISA_MAIN ||
  execFileSync("git", ["-C", HERE, "worktree", "list", "--porcelain"], { encoding: "utf8" })
    .split("\n")[0]
    .replace(/^worktree /, "");

const USAGE =
  "usage: cost.mjs report [<topic>] [--since <date>] [--until <date>] | [--day <date>] [--by-day] [--json] [--ci] [--ceilings] | cost.mjs report [...] --project <name> | --all | cost.mjs report --items [--since <date>] [--until <date>] [--json] | cost.mjs report import | cost.mjs ledger <topic> | cost.mjs ledger --standing [--backfill]";

const NO_HUB = "risa cost needs a hub (hub.url)";

const usage = (why: string = "") => {
  if (why) console.error(`cost: ${why}`);
  console.error(USAGE);
  process.exit(2);
};

/** ARGV after the command: its flags and the words left. */
function parseArgs(argv: string[]) {
  const flags = {
    json: false,
    ci: false,
    byDay: false,
    items: false,
    ceilings: false,
    since: undefined as string | undefined,
    until: undefined as string | undefined,
    day: undefined as string | undefined,
    project: undefined as string | undefined,
    all: false,
  };
  const words: string[] = [];
  let report = false; // a flag only the report takes
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") flags.json = true;
    else if (a === "--ci") flags.ci = true;
    else if (a === "--by-day") flags.byDay = report = true;
    else if (a === "--items") flags.items = report = true;
    else if (a === "--ceilings") flags.ceilings = report = true;
    else if (a === "--all") flags.all = report = true;
    else if (a === "--project") {
      const v = argv[++i];
      if (!v || v.startsWith("-")) usage("--project needs a project name");
      flags.project = v;
      report = true;
    } else if (a === "--since" || a === "--until" || a === "--day") {
      const v = argv[++i];
      if (!isDay(v)) usage(`${a} needs a date (YYYY-MM-DD)${v === undefined ? "" : `: ${v}`}`);
      flags[a.slice(2) as "since" | "until" | "day"] = v;
      report = true;
    } else if (a.startsWith("-")) usage(`unknown flag ${a}`);
    else words.push(a);
  }
  if (flags.day && (flags.since || flags.until))
    usage("--day is --since and --until in one: give one or the others");
  if (flags.day) flags.since = flags.until = flags.day;
  if (flags.project && flags.all) usage("--project names one project and --all every one: give one");
  if (flags.items && (flags.day || flags.byDay || flags.ci || flags.ceilings || words.length))
    usage("--items takes only --since, --until and --json");
  return { flags, words, report };
}

/**
 * The line `risa cost` writes to stderr (then exits 1) after a report over rows with a
 * model id loops/usage/token-price.ts doesn't price (unpricedModels), else "": weighted spend
 * is never silently wrong (RISA-1899). Nothing is looked up at run time.
 */
export function unpricedLine(rows: { model: string }[]) {
  const ids = unpricedModels(rows as any);
  return ids.length
    ? `cost: unpriced model ids: ${ids.join(", ")} (add them to loops/usage/token-price.ts)`
    : "";
}

/**
 * The checkout of the project named PROJECT on this machine: the machine config's repo
 * whose project config names it, else null (none does, or no machine config loads).
 */
export function checkoutOf(project: string, env: NodeJS.ProcessEnv = process.env): string | null {
  let machine;
  try {
    machine = loadMachineConfig({ env });
  } catch {
    return null;
  }
  for (const r of machine?.repos ?? []) {
    try {
      const path = configIn(r.path);
      if (path && loadConfig({ path, env }).config.name === project) return r.path;
    } catch {
      /* not this one */
    }
  }
  return null;
}

/**
 * The line `--items` exits 1 with when F names a project other than CURRENT, or --all:
 * its ids, registry and trunk come from this checkout's config. Else "".
 */
function itemsElsewhere(f: Flags, current: string, env: NodeJS.ProcessEnv) {
  if (!f.items || !(f.all || (f.project && f.project !== current))) return "";
  const where = f.project ? (checkoutOf(f.project, env) ?? "its checkout") : "each project's checkout";
  return `cost: --items reads this checkout's project only; run it in ${where}`;
}

/**
 * The report (printReport), then the unpriced line on stderr and exit 1 when its rows
 * have a model id the price table lacks. OPTS inject the env and the hub call (tests).
 */
export function report(
  mainDir: string,
  topic: string | undefined,
  f: Flags,
  opts: { env?: NodeJS.ProcessEnv; hub?: HubFn; sizes?: Sizes } = {},
) {
  const env = opts.env ?? process.env;
  const current = loadConfigOrExit("cost", { env })!.config.name;
  const elsewhere = itemsElsewhere(f, current, env);
  if (elsewhere) {
    console.error(elsewhere);
    process.exit(1);
  }
  projectDirsOrExit(env);
  const rows = printReport(mainDir, topic, f, current, { env, hub: opts.hub, sizes: opts.sizes });
  const line = unpricedLine(rows);
  if (line) {
    console.error(line);
    process.exitCode = 1;
  }
}

/** FILE's text; "" when it is missing or unreadable. */
const readOrEmpty = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

/** DAY (YYYY-MM-DD) moved by N UTC days; undefined stays undefined. */
const shiftDay = (day: string | undefined, n: number) =>
  day ? new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10) : undefined;

/**
 * One project's report body: by topic or by day (or --items, this project's only), as
 * printed lines and the JSON body. WIDE: --items' rows for the lane-hours with a range,
 * collected a day wider each side, so a run crossing the range's edge is joined whole
 * before laneHours clips it (RISA-2248); without, ROWS.
 */
function reportBody(
  mainDir: string,
  topic: string | undefined,
  f: Flags,
  { rows, malformed, files }: ReturnType<typeof projectRows>,
  wide: Row[] = rows,
): { lines: string[]; json: object } {
  const range = { since: f.since, until: f.until };
  if (f.items) {
    const { config } = loadConfig();
    const read = readBacklog(config, mainDir, { fetch: false, archived: true });
    const ids = backlogIds(config);
    const items = [...read.items(), ...read.archivedItems()];
    const kinds = topicKinds([...read.topics(), ...read.archivedTopics()]);
    const result = costPerItem({
      rows,
      landed: landedByDay(mainDir, branchKinds().trunk, { ...range, ids }),
      itemTopic: itemTopics(items, ids),
      kinds,
      hours: laneHours(wide, { isHotfix: (line) => kindOfName(line) === "hotfix", kinds, ...range }),
    });
    const churn = churnByTopic({
      runLog: readOrEmpty(runLogPath(process.env, mainDir)),
      checkLog: readOrEmpty(process.env.RISA_CHECK_LOG || join(mainDir, ".loops", ".check-times.log")),
      ...range,
    });
    const list = topicChurn({ rows, churn });
    const byTopic = Object.fromEntries(list.map(({ topic, ...t }) => [topic, t]));
    return {
      lines: [formatItems(result), ...formatTopicChurn(list)],
      json: { ...result, byTopic },
    };
  }
  const one = f.ci ? formatCi : formatTotal;
  if (f.byDay) {
    const days = byDay(rows);
    const label = (d: string | null) => `${topic ? `${topic} ` : ""}${d ?? "undated"}`;
    return {
      lines: days.length ? days.map((d) => one(label(d.day), d)) : ["cost: no rows in that range"],
      json: { ...(topic ? { topic } : {}), days },
    };
  }
  if (topic) {
    const s = summarise(rows);
    const lines = [f.ci ? formatCi(topic, s) : formatSummary(topic, s)];
    if (malformed && !f.ci) lines.push(`  ${malformed} malformed line${malformed === 1 ? "" : "s"} skipped`);
    return { lines, json: { topic, ...s, malformed, files } };
  }
  const byTopic = new Map<string, Row[]>();
  for (const r of rows) {
    if (!byTopic.has(r.topic)) byTopic.set(r.topic, []);
    byTopic.get(r.topic)?.push(r);
  }
  const all = [...byTopic.keys()].sort().map((t) => ({ topic: t, ...summarise(byTopic.get(t) ?? []) }));
  return {
    lines: all.length ? all.map((t) => one(t.topic, t)) : ["cost: no topics with cost rows or transcripts"],
    json: { topics: all, malformed },
  };
}

/**
 * The report: the hub's rows and the live transcripts, by topic or by day, then the
 * not-imported line (CURRENT's, this checkout's project); returns its rows. --project
 * reads that project's rows, --all each project's on the hub under a `== <project> ==`
 * line; a project not CURRENT's is the hub's rows alone (projectRows' LIVE false), said by a
 * `cost: <project>: hub rows only` line.
 */
function printReport(
  mainDir: string,
  topic: string | undefined,
  f: Flags,
  current: string,
  { env, hub, sizes: measures }: { env: NodeJS.ProcessEnv; hub?: HubFn; sizes?: Sizes },
) {
  if (!hubConfigured(env)) {
    console.error(NO_HUB);
    process.exit(1);
  }
  const range = { since: f.since, until: f.until };
  let reports!: { project: string; live: boolean; got: ReturnType<typeof projectRows>; wide?: Row[] }[];
  let missing!: string[];
  try {
    const facts = costFacts(mainDir);
    const projects = f.all ? costProjects({ env: hubEnv(env), hub }) : [f.project ?? current];
    reports = projects.map((project) => {
      const live = project === current;
      const got = projectRows(mainDir, project, { ...facts, topic, ...range, env, hub, live });
      // --items with a range: the lane-hours' rows, a day wider each side (RISA-2248).
      const wideRange = { since: shiftDay(f.since, -1), until: shiftDay(f.until, 1) };
      const wide =
        f.items && (f.since || f.until)
          ? projectRows(mainDir, project, { ...facts, topic, ...wideRange, env, hub, live }).rows
          : undefined;
      return { project, live, got, wide };
    });
    missing = notImported(mainDir, current, { env, hub });
  } catch (e) {
    if (!hubFault(e)) throw e;
    console.error(hubDownLine(e, "nothing was reported"));
    process.exit(1);
  }
  const rows = reports.flatMap((r) => r.got.rows);
  // This checkout's size and speed numbers (RISA-2923), never another project's.
  const sizes = !measures || (f.project && f.project !== current) ? null : measures.ceilings(mainDir);
  const hubOnly = (project: string) => `cost: ${project}: hub rows only`;
  if (f.json) {
    const bodies = reports.map((r) => ({
      ...(f.project || f.all ? { project: r.project, hubOnly: !r.live } : {}),
      ...reportBody(mainDir, topic, f, r.got, r.wide).json,
    }));
    const body = f.all ? { projects: bodies } : bodies[0];
    const extra = sizes ? { ceilings: sizes } : {};
    console.log(JSON.stringify({ ...range, ...body, notImported: missing, ...extra }, null, 2));
    return rows;
  }
  const lines = reports.flatMap((r) => [
    ...(f.all ? [`== ${r.project} ==`] : []),
    ...(r.live ? [] : [hubOnly(r.project)]),
    ...reportBody(mainDir, topic, f, r.got, r.wide).lines,
  ]);
  if (f.all && !reports.length) lines.push("cost: no projects with cost rows on the hub");
  if (missing.length) lines.push(`not in the hub yet: ${missing.join(", ")} (risa cost import)`);
  if (sizes && measures) lines.push(...measures.formatCeilings(sizes));
  console.log(lines.join("\n"));
  return rows;
}

/** The standing sweep: quiet unless it put rows, a fresh run held the lock, or the hub failed it. */
function standing(mainDir: string, backfill = false) {
  const log = runLogPath(process.env, mainDir);
  if (backfill) {
    const got = backfillNamed(mainDir, {
      log,
      tag: (fields) => appendEvent(log, "session-claude", fields, { once: ["id"] }),
    });
    if (got.status === "running") {
      console.error("cost: a standing sweep is running and held its lock; rerun the backfill once it ends");
      process.exit(1);
    }
    console.log(
      `cost: tagged ${(got as { tagged: number }).tagged} of ${(got as { found: number }).found} named backlog transcripts`,
    );
  }
  if (!hubConfigured()) return;
  const project = loadConfigOrExit("cost")!.config.name;
  let got!: ReturnType<typeof sweepStanding>;
  try {
    got = sweepStanding({ main: mainDir, project, log });
  } catch (e) {
    if (!hubFault(e)) throw e;
    console.error(hubDownLine(e, "the standing rows weren't put (the next sweep retries)"));
    process.exit(1);
  }
  if (got.status === "running") console.log("cost: sweep running");
  else if (got.status === "put")
    console.log(
      `cost: ${got.rows} standing messages from ${got.files} transcripts on the hub for ${project}`,
    );
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "-h" || cmd === "--help") return console.log(USAGE);
  if (cmd === "ledger" && rest.includes("--standing")) {
    const backfill = rest.includes("--backfill");
    if (rest.length > (backfill ? 2 : 1)) usage("ledger --standing takes only --backfill");
    return standing(mainCheckout(), backfill);
  }
  if (!["report", "ledger"].includes(cmd)) usage();
  const { flags, words, report: reportOnly } = parseArgs(rest);
  if (words.length > 1 || (cmd !== "report" && (reportOnly || flags.json || flags.ci))) usage();
  const mainDir = mainCheckout();
  const [topic] = words;
  if (cmd === "report" && topic === "import") {
    if (rest.length > 1) usage();
    if (!hubConfigured()) {
      console.error(NO_HUB);
      process.exit(1);
    }
    projectDirsOrExit();
    const project = loadConfigOrExit("cost")!.config.name;
    let counts!: ReturnType<typeof importLedgers>;
    try {
      counts = importLedgers(mainDir, project, costFacts(mainDir));
    } catch (e) {
      if (!hubFault(e)) throw e;
      console.error(hubDownLine(e, "nothing was imported"));
      process.exit(1);
    }
    if (!counts.length) return console.log(`cost: no ledger files in ${ledgerDir(mainDir)}`);
    for (const c of counts) console.log(`${c.topic}: ${c.rows} rows, ${c.dated} dated`);
    return;
  }
  if (cmd === "ledger") {
    if (!topic) usage();
    projectDirsOrExit();
    const project = loadConfigOrExit("cost")!.config.name;
    let n;
    try {
      n = writeLedger(mainDir, project, topic, costFacts(mainDir));
    } catch (e) {
      if (!hubFault(e)) throw e;
      console.error(hubDownLine(e, `${topic}'s cost rows weren't put`));
      process.exit(1);
    }
    return console.log(`cost: ${n} messages of ${topic} on the hub for ${project}`);
  }
  if (!flags.ceilings) return report(mainDir, topic, flags);
  return import("./ceilings.ts").then((sizes) => report(mainDir, topic, flags, { sizes }));
}

if (isMain(import.meta.url)) main();
