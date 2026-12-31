#!/usr/bin/env node
// `risa cost`: the front of usage's ledger and reports. The cost record (RISA-560): tokens by model for each PRD's planning, its
// orchestration and each slice, from Claude Code's transcripts and the ledger.
//
//   node loops/commands/cost-front.ts report [<topic>] [--json]   the table (no topic: one total line per topic)
//   node loops/commands/cost-front.ts report [<topic>] --ci       the CI turns' price, a line per topic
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
//   node loops/commands/cost-front.ts report ... --project <name> | --all   another project's rows, or each
//     project's with rows (costProjects) under a `== <project> ==` line (RISA-1895): hub rows
//     only for any project but this checkout's (`cost: <project>: hub rows only`), since the
//     live read maps folders by this checkout's config; --items refuses either but this
//     project's (its ids, registry and trunk are this checkout's), naming the checkout to run it in
//   node loops/commands/cost-front.ts report --items [--since <date>] [--until <date>] [--json]
//     weighted tokens per landed item, a line per day and kind (fix, design, feature,
//     hotfix, side, standing-session), the velocity review (items per working lane-hour,
//     usage/lane-hours.ts) and a total (usage/cost-items.ts): the same rows, the trunk's landings
//     and the registry's kinds; then a line per topic, its weighted spend beside its test
//     churn (cost/cost-churn.ts, from this machine's run log and check log: RISA_RUN_LOG,
//     RISA_CHECK_LOG, else <main>/.loops/), and --json's byTopic, keyed by topic
//   node loops/commands/cost-front.ts report --lanes [--hours <n>] [--json]
//     what each lane built and its idle time over the last N hours (12 without --hours), the
//     opening of a night or morning report (RISA-5241, usage/lane-report.ts): per lane the items
//     landed on the trunk (by the item's topic), its branch's commits not landed yet, its
//     working time and its idle time, the longest idle first. A lane is a topic or a hotfix; one
//     with a worktree here is open and idle to now. This checkout's project only.
//     Every report form, after printing, writes `cost: unpriced model ids: …` to stderr and
//     exits 1 when its rows have a model id loops/usage/token-price.ts doesn't price (RISA-1899)
//   node loops/commands/cost-front.ts ledger <topic>              put the topic's transcript rows on the hub
//   node loops/commands/cost-front.ts ledger --standing           the standing sweep (usage/cost-standing.ts): the
//                                                   tagged backlog, inbox, coordinator, tender,
//                                                   hotfix, side and recovery transcripts changed
//                                                   since its last run; quiet
//                                                   with nothing to put or no hub configured;
//                                                   --backfill first tags the named backlog
//                                                   sessions' older transcripts (backfillNamed)
//   node loops/commands/cost-front.ts report import               put every ledger file's rows on the hub
//                                                   (importLedgers), the files left as they are
//
// The rows, the figures and the lines are usage's; this front reads the words, prints, exits, and hands
// in what usage doesn't know: whether a name is a topic and the role a prompt opens with (cost-facts.ts),
// the backlog's items and kinds, the churn (cost/cost-churn.ts) and the run log.
//
// A broken project config stops it with one `cost: …` line (exit 2) before anything that reads the
// config as it loads: so the backlog, the churn and the run log are imported on a call, after that check.
// The main checkout is RISA_MAIN, else the first worktree of this repo.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { backlogIds, branchKinds, configIn, loadConfig, loadConfigOrExit } from "../config/config.ts";
import { MachineConfigError, loadMachineConfig, machineConfigPath } from "../config/machine.ts";
import { isMain } from "../shared/is-main.mjs";
import { hubEnv } from "../store/live-backend.ts";
import {
  backfillNamed,
  costProjects,
  hubConfigured,
  hubDownLine,
  hubFault,
  importLedgers,
  isDay,
  itemTopics,
  itemsBody,
  landedBetween,
  landedByDay,
  lanesBody,
  ledgerDir,
  logRoots,
  notImported,
  projectRows,
  reportBody,
  sweepStanding,
  topicKinds,
  unpricedLine,
  unsweptHotfixRows,
  writeLedger,
} from "../usage/door.ts";
import type { HubFn, ItemsFacts, LanesFacts, Row } from "../usage/door.ts";

export type Sizes = typeof import("../cost/ceilings.ts");
export type Flags = ReturnType<typeof parseArgs>["flags"];

/** MAINDIR's facts for the rows; imported on a call, as they read the backlog. */
const factsOf = async (mainDir: string) => (await import("./cost-facts.ts")).costFacts(mainDir);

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
  execFileSync("git", ["-C", import.meta.dirname, "worktree", "list", "--porcelain"], { encoding: "utf8" })
    .split("\n")[0]
    .replace(/^worktree /, "");

const USAGE =
  "usage: cost.mjs report --lanes [--hours <n>] [--json] | cost.mjs report [<topic>] [--since <date>] [--until <date>] | [--day <date>] [--by-day] [--json] [--ci] [--ceilings] | cost.mjs report [...] --project <name> | --all | cost.mjs report --items [--since <date>] [--until <date>] [--json] | cost.mjs report import | cost.mjs ledger <topic> | cost.mjs ledger --standing [--backfill]";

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
    lanes: false,
    hours: undefined as number | undefined,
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
    else if (a === "--lanes") flags.lanes = report = true;
    else if (a === "--hours") {
      const v = Number(argv[++i]);
      if (!(v > 0 && v <= 24 * 14)) usage("--hours needs a number of hours, up to 336");
      flags.hours = v;
      report = true;
    } else if (a === "--all") flags.all = report = true;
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
  const withLanes =
    flags.since || flags.until || flags.byDay || flags.ci || flags.ceilings || flags.items || flags.all;
  if (flags.lanes && (withLanes || words.length)) usage("--lanes takes only --hours and --json");
  if (flags.hours !== undefined && !flags.lanes) usage("--hours goes with --lanes");
  return { flags, words, report };
}

/**
 * The checkout of the project named PROJECT on this machine: the machine config's repo
 * whose project config names it, else null (none does, or no machine config loads).
 */
export function checkoutOf(project: string, env: NodeJS.ProcessEnv = process.env): string | null {
  let machine;
  try {
    machine = loadMachineConfig({ env });
  } catch (e) {
    // Never the error's text: it can quote the hub's password.
    console.error(`cost-front: ${machineConfigPath(env)} doesn't load (${(e as Error).name})`);
    return null;
  }
  for (const r of machine?.repos ?? []) {
    try {
      const path = configIn(r.path);
      if (path && loadConfig({ path, env, peer: true }).config.name === project) return r.path;
    } catch {
      // fallback: a repo whose config won't load is not this one
    }
  }
  return null;
}

/**
 * The line `--items` exits 1 with when F names a project other than CURRENT, or --all:
 * its ids, registry and trunk come from this checkout's config. Else "".
 */
function itemsElsewhere(f: Flags, current: string, env: NodeJS.ProcessEnv) {
  const flag = f.items ? "--items" : f.lanes ? "--lanes" : "";
  if (!flag || !(f.all || (f.project && f.project !== current))) return "";
  const where = f.project ? (checkoutOf(f.project, env) ?? "its checkout") : "each project's checkout";
  return `cost: ${flag} reads this checkout's project only; run it in ${where}`;
}

/**
 * The report (printReport), then the unpriced line on stderr and exit 1 when its rows
 * have a model id the price table lacks. OPTS inject the env and the hub call (tests).
 */
export async function report(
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
  const rows = await printReport(mainDir, topic, f, current, { env, hub: opts.hub, sizes: opts.sizes });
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
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTDIR")
      console.error(`cost-front: reading ${file} failed: ${message}`);
    return "";
  }
};

/** DAY (YYYY-MM-DD) moved by N UTC days; undefined stays undefined. */
const shiftDay = (day: string | undefined, n: number) =>
  day ? new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10) : undefined;

/** What --items needs of MAINDIR: its landings in the range, the backlog's topics and kinds, this machine's churn. */
async function itemsFacts(mainDir: string, range: { since?: string; until?: string }): Promise<ItemsFacts> {
  const [{ readBacklog }, { churnByTopic }, { runLogPath }, { flagsChangeModel, kindOfName }] =
    await Promise.all([
      import("../../backlog/door.ts"),
      import("../cost/cost-churn.ts"),
      import("../landing/door.ts"),
      import("../roles/door.ts"),
    ]);
  const { config } = loadConfig();
  const read = readBacklog(config, mainDir, { fetch: false, archived: true });
  const ids = backlogIds(config);
  return {
    landed: landedByDay(mainDir, branchKinds().trunk, { ...range, ids }),
    itemTopic: itemTopics([...read.items(), ...read.archivedItems()], ids),
    kinds: topicKinds([...read.topics(), ...read.archivedTopics()], flagsChangeModel),
    churn: churnByTopic({
      runLog: readOrEmpty(runLogPath(process.env, mainDir)),
      checkLog: readOrEmpty(process.env.RISA_CHECK_LOG || join(mainDir, ".loops", ".check-times.log")),
      ...range,
    }),
    isHotfix: (line) => kindOfName(line) === "hotfix",
  };
}

/** Git's stdout in DIR, trimmed; a failure ends the report with git's line: a count is never guessed. */
const gitOut = (dir: string, ...args: string[]) => {
  try {
    return execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (e) {
    const { stderr, message } = e as Error & { stderr?: string };
    console.error(`cost: git ${args[0]} failed: ${stderr?.trim().split("\n").at(-1) || message}`);
    return process.exit(1);
  }
};

/** An item's status while work on it is left: a landing that names it finished none of it, or a part. */
const UNFINISHED = new Set(["inbox", "triaged", "in-progress", "blocked"]);

/** When WORKTREE was made (ms): git writes its .git file once, then; undefined when it is gone from disk. */
const madeAt = (worktree: string) => statSync(join(worktree, ".git"), { throwIfNoEntry: false })?.mtimeMs;

/**
 * What --lanes needs of MAINDIR between FROM and TO (ms): the items landed, the backlog's topics,
 * each lane's commits not on the trunk, and the lanes with a worktree. A lane is a prd branch's
 * topic, or a hotfix branch's name as its session is named (`hotfix-<name>`).
 */
async function lanesFacts(mainDir: string, from: number, to: number): Promise<LanesFacts> {
  const [{ readBacklog }, { kindOfName }] = await Promise.all([
    import("../../backlog/door.ts"),
    import("../roles/door.ts"),
  ]);
  const { config } = loadConfig();
  const read = readBacklog(config, mainDir, { fetch: false, archived: true });
  const ids = backlogIds(config);
  const all = [...read.items(), ...read.archivedItems()];
  const kinds = branchKinds();
  const laneOfBranch = (branch: string) => {
    const topic = kinds.nameOf(branch, "prd");
    if (topic) return topic;
    const hotfix = kinds.nameOf(branch, "hotfix");
    return hotfix ? `hotfix-${hotfix}` : null;
  };
  const open: Record<string, number> = {};
  let worktree = "";
  for (const line of gitOut(mainDir, "worktree", "list", "--porcelain").split("\n")) {
    if (line.startsWith("worktree ")) worktree = line.slice(9);
    const lane = line.startsWith("branch refs/heads/") ? laneOfBranch(line.slice(18)) : null;
    if (lane) open[lane] = madeAt(worktree) ?? from;
  }
  // A lane's branch here, else the remote's: its commits since FROM that the trunk lacks.
  const unlanded: Record<string, number> = {};
  const refs = gitOut(mainDir, "for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes/origin");
  for (const ref of refs.split("\n").sort()) {
    const lane = laneOfBranch(ref.replace(/^refs\/(heads|remotes\/origin)\//, ""));
    if (!lane || lane in unlanded) continue;
    const since = `--since=${new Date(from).toISOString()}`;
    const until = `--until=${new Date(to).toISOString()}`;
    const n = Number(
      gitOut(mainDir, "rev-list", "--count", "--no-merges", since, until, ref, `^${kinds.trunk}`),
    );
    unlanded[lane] = n || 0;
  }
  return {
    landed: landedBetween(mainDir, kinds.trunk, { from, to, ids }),
    itemTopic: itemTopics(all, ids),
    unfinished: new Set(all.filter((i) => UNFINISHED.has(i.status)).map((i) => ids.normalize(i.id))),
    unlanded,
    open,
    isHotfix: (line) => kindOfName(line) === "hotfix",
  };
}

/**
 * The report: the hub's rows and the live transcripts, by topic or by day, then the
 * not-imported line (CURRENT's, this checkout's project); returns its rows. --project
 * reads that project's rows, --all each project's on the hub under a `== <project> ==`
 * line; a project not CURRENT's is the hub's rows alone (projectRows' LIVE false), said by a
 * `cost: <project>: hub rows only` line.
 */
async function printReport(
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
  // --lanes: the last hours to now, its rows from the UTC day before the span's first.
  const now = Date.now();
  const from = now - (f.hours ?? 12) * 3600e3;
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const range = f.lanes ? { since: day(from - 864e5), until: day(now) } : { since: f.since, until: f.until };
  const facts = await factsOf(mainDir);
  let reports!: { project: string; live: boolean; got: ReturnType<typeof projectRows>; wide?: Row[] }[];
  let missing!: string[];
  // Before the hub is read, so a sweep meanwhile loses no row: one read twice counts once.
  const unswept = f.lanes
    ? unsweptHotfixRows(mainDir, (await import("../landing/door.ts")).runLogPath(env, mainDir), from)
    : [];
  try {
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
  const items = f.items ? await itemsFacts(mainDir, range) : null;
  const lanes = f.lanes ? await lanesFacts(mainDir, from, now) : null;
  const bodyOf = ({ got, wide }: (typeof reports)[number]) =>
    lanes
      ? lanesBody([...got.rows, ...unswept], lanes, { from, to: now })
      : items
        ? itemsBody(got.rows, items, { ...range, wide })
        : reportBody(got, { topic, byDay: f.byDay, ci: f.ci });
  // This checkout's size and speed numbers (RISA-2923), never another project's.
  const sizes = !measures || (f.project && f.project !== current) ? null : measures.ceilings(mainDir);
  const hubOnly = (project: string) => `cost: ${project}: hub rows only`;
  if (f.json) {
    const bodies = reports.map((r) => ({
      ...(f.project || f.all ? { project: r.project, hubOnly: !r.live } : {}),
      ...bodyOf(r).json,
    }));
    const body = f.all ? { projects: bodies } : bodies[0];
    const extra = sizes ? { ceilings: sizes } : {};
    console.log(
      JSON.stringify({ ...(f.lanes ? {} : range), ...body, notImported: missing, ...extra }, null, 2),
    );
    return rows;
  }
  const lines = reports.flatMap((r) => [
    ...(f.all ? [`== ${r.project} ==`] : []),
    ...(r.live ? [] : [hubOnly(r.project)]),
    ...bodyOf(r).lines,
  ]);
  if (f.all && !reports.length) lines.push("cost: no projects with cost rows on the hub");
  if (missing.length) lines.push(`not in the hub yet: ${missing.join(", ")} (risa cost import)`);
  if (sizes && measures) lines.push(...measures.formatCeilings(sizes));
  console.log(lines.join("\n"));
  return rows;
}

/** The standing sweep: quiet unless it put rows, a fresh run held the lock, or the hub failed it. */
async function standing(mainDir: string, backfill = false) {
  const { appendEvent, runLogPath } = await import("../landing/door.ts");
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

async function main() {
  loadConfigOrExit("cost");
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
    const facts = await factsOf(mainDir);
    let counts!: ReturnType<typeof importLedgers>;
    try {
      counts = importLedgers(mainDir, project, facts);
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
    const facts = await factsOf(mainDir);
    let n;
    try {
      n = writeLedger(mainDir, project, topic, facts);
    } catch (e) {
      if (!hubFault(e)) throw e;
      console.error(hubDownLine(e, `${topic}'s cost rows weren't put`));
      process.exit(1);
    }
    return console.log(`cost: ${n} messages of ${topic} on the hub for ${project}`);
  }
  const sizes = flags.ceilings ? await import("../cost/ceilings.ts") : undefined;
  return report(mainDir, topic, flags, { sizes });
}

if (isMain(import.meta.url)) await main();
