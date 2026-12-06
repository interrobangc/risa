#!/usr/bin/env node
// test-times.mjs: Risa's own per-file test durations table (ci/test-times.json, written
// only here; the shard sequencer reads it), from the Vitest JSON reports CI uploads
// (`reports-<n>` artifacts, one report per shard; a `reruns/` report is skipped).
//
//   node ci/test-times.mjs refresh (--run <id> | --latest [--since <sha>] | --from <dir>) [--check]
//       merges the run's per-file seconds into the table (the newest wins per file; a file
//       no longer in the repo is dropped), writes it (not with --check), and prints the
//       total file-seconds, the ten slowest files and those over the ceiling. Exit 0, or
//       3 when any file is over the ceiling, or 1 when the run can't be read (its test
//       job skipped or cancelled, no test reports, a failed download, an unreadable
//       report): then the table is left as it was.
//   node ci/test-times.mjs walls --runs <n> [--since <sha>]
//       the `test` job's wall seconds (the earliest shard start to the latest shard end)
//       of the last n completed CI runs, any ref, whose test jobs all ran to success or
//       failure; exit 1 when fewer than n are found.
//
// --latest and walls read only runs whose test jobs all ran; with --since, only those
// whose head commit contains that SHA (fetched when missing; a head still missing, such
// as another machine's deleted ci/ ref, is not counted).
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { isMain } from "../loops/is-main.mjs";
import { RUN_FIELDS, WORKFLOW_NAME, realIo } from "./ci-io.mjs";

/**
 * @typedef {{ ceiling: number, files: Record<string, number> }} Table
 * @typedef {{ ok: boolean, out: string }} Result
 * @typedef {{ git: (args: string[]) => Result, gh: (args: string[], timeoutMs?: number) => Result, log: (line: string) => void, root: string, table?: string }} Deps
 * @typedef {{ name: string, status: string, conclusion?: string | null, startedAt?: string, completedAt?: string }} Job
 */

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const TABLE_FILE = "ci/test-times.json";
export const DEFAULT_CEILING = 120;
/** The runs a listing reads: enough to find a few with their tests run among PR and main runs. */
const LIST_LIMIT = 100;
const SLOWEST = 10;
const DOWNLOAD_MS = 300_000;

const round = (/** @type {number} */ s) => Math.round(s * 10) / 10;

/** A report's file path, repo-relative: under ROOT, or under a GitHub runner's checkout. */
function repoPath(/** @type {string} */ name, /** @type {string} */ root) {
  const rel = relative(root, name);
  if (!rel.startsWith("..") && !rel.startsWith(sep)) return rel.split(sep).join("/");
  const m = /\/work\/[^/]+\/[^/]+\/(.+)$/.exec(name);
  return m ? m[1] : name;
}

/** The .json files under DIR, any depth, but those under a `reruns/` folder. */
function reportFiles(/** @type {string} */ dir) {
  /** @type {string[]} */
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "reruns") out.push(...reportFiles(path));
    } else if (e.name.endsWith(".json")) out.push(path);
  }
  return out.sort();
}

/**
 * The per-file seconds in the Vitest JSON reports under DIR (`testResults[].name`,
 * `startTime`, `endTime`), paths repo-relative to ROOT. Throws on an unreadable report.
 * @returns {{ times: Record<string, number>, reports: number }}
 */
export function readReports(/** @type {string} */ dir, root = ROOT) {
  /** @type {Record<string, number>} */
  const times = {};
  const files = reportFiles(dir);
  for (const file of files) {
    let report;
    try {
      report = JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      throw new Error(`unreadable report ${file}: ${e instanceof Error ? e.message : e}`, { cause: e });
    }
    if (!Array.isArray(report?.testResults)) throw new Error(`unreadable report ${file}: no testResults`);
    for (const t of report.testResults) {
      if (typeof t?.name !== "string" || !Number.isFinite(t.startTime) || !Number.isFinite(t.endTime)) {
        throw new Error(`unreadable report ${file}: a test file without name, startTime or endTime`);
      }
      times[repoPath(t.name, root)] = round((t.endTime - t.startTime) / 1000);
    }
  }
  return { times, reports: files.length };
}

/** TABLE with TIMES merged in (the newest wins per file), files EXISTS rejects dropped, sorted. */
export function mergeTimes(
  /** @type {Table} */ table,
  /** @type {Record<string, number>} */ times,
  exists = (/** @type {string} */ path) => existsSync(join(ROOT, path)),
) {
  const all = { ...table.files, ...times };
  /** @type {Record<string, number>} */
  const files = {};
  for (const path of Object.keys(all).sort()) if (exists(path)) files[path] = all[path];
  return { ceiling: table.ceiling, files };
}

/** The table's files over its ceiling, slowest first, as [path, seconds]. */
export function overCeiling(/** @type {Table} */ table) {
  return slowest(table).filter(([, s]) => s > table.ceiling);
}

const slowest = (/** @type {Table} */ table) =>
  Object.entries(table.files).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

/** The CI workflow's completed runs, newest first; throws when GitHub can't be read. */
function completedRuns(/** @type {Deps} */ deps) {
  const r = deps.gh(["run", "list", "--limit", String(LIST_LIMIT), "--json", RUN_FIELDS]);
  if (!r.ok) throw new Error("gh run list failed");
  /** @type {import("./ci-io.mjs").Run[]} */
  const runs = JSON.parse(r.out || "[]");
  return runs
    .filter((run) => run.workflowName === WORKFLOW_NAME && run.status === "completed")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** A run's test jobs; throws when GitHub can't be read. */
function testJobs(/** @type {Deps} */ deps, /** @type {number | string} */ id) {
  const r = deps.gh(["run", "view", String(id), "--json", "jobs"]);
  if (!r.ok) throw new Error(`gh run view ${id} failed`);
  /** @type {Job[]} */
  const jobs = JSON.parse(r.out || "{}").jobs ?? [];
  return jobs.filter((j) => j.name === "test" || j.name.startsWith("test ("));
}

/** Whether every test job ran to success or failure (and there is one). */
const testsRan = (/** @type {Job[]} */ jobs) =>
  jobs.length > 0 && jobs.every((j) => j.conclusion === "success" || j.conclusion === "failure");

/** The test jobs' wall seconds: the earliest start to the latest end. */
export function wallSeconds(/** @type {Job[]} */ jobs) {
  const starts = jobs.map((j) => Date.parse(j.startedAt ?? ""));
  const ends = jobs.map((j) => Date.parse(j.completedAt ?? ""));
  return Math.round((Math.max(...ends) - Math.min(...starts)) / 1000);
}

/** A test: does HEAD contain SINCE? HEAD is fetched when missing; still missing reads as no. */
function containsTest(/** @type {Deps} */ deps, /** @type {string} */ since) {
  /** @type {Map<string, boolean>} */
  const seen = new Map();
  return (/** @type {string} */ head) => {
    if (!seen.has(head)) {
      const have = () => deps.git(["cat-file", "-e", `${head}^{commit}`]).ok;
      if (!have()) deps.git(["fetch", "--quiet", "origin", head]);
      seen.set(head, have() && deps.git(["merge-base", "--is-ancestor", since, head]).ok);
    }
    return /** @type {boolean} */ (seen.get(head));
  };
}

/**
 * The newest completed runs whose test jobs all ran (and, with SINCE, whose head
 * contains it), up to N, each with its test jobs.
 */
function ranRuns(/** @type {Deps} */ deps, /** @type {number} */ n, /** @type {string=} */ since) {
  const contains = since ? containsTest(deps, since) : () => true;
  /** @type {{ run: import("./ci-io.mjs").Run, jobs: Job[] }[]} */
  const found = [];
  for (const run of completedRuns(deps)) {
    if (found.length >= n) break;
    const jobs = testJobs(deps, run.databaseId);
    if (testsRan(jobs) && contains(run.headSha)) found.push({ run, jobs });
  }
  return found;
}

/** The run's per-file seconds from its reports-* artifacts; throws when unreadable. */
function runTimes(/** @type {Deps} */ deps, /** @type {string} */ id) {
  const jobs = testJobs(deps, id);
  if (!testsRan(jobs)) throw new Error(`run ${id}: its test job did not run (skipped or cancelled)`);
  const dir = mkdtempSync(join(tmpdir(), "risa-test-times-"));
  try {
    const r = deps.gh(["run", "download", id, "--pattern", "reports-*", "--dir", dir], DOWNLOAD_MS);
    if (!r.ok) throw new Error(`run ${id}: gh run download failed`);
    const { times } = readReports(dir, deps.root);
    if (Object.keys(times).length === 0) throw new Error(`run ${id}: no test reports`);
    return times;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The table at PATH; a missing one is empty; throws on an unreadable one. */
function readTable(/** @type {string} */ path) {
  if (!existsSync(path)) return { ceiling: DEFAULT_CEILING, files: {} };
  const t = JSON.parse(readFileSync(path, "utf8"));
  if (!Number.isFinite(t?.ceiling) || typeof t?.files !== "object" || t.files === null) {
    throw new Error(`${path}: no ceiling or files`);
  }
  return /** @type {Table} */ (t);
}

/** Prints the table's total, slowest and over-ceiling files; 3 when any is over, else 0. */
function report(/** @type {Table} */ table, /** @type {(line: string) => void} */ log) {
  const all = slowest(table);
  const total = all.reduce((sum, [, s]) => sum + s, 0);
  log(`test files: ${all.length}, ${round(total)} file-seconds in all`);
  log(`slowest ${Math.min(SLOWEST, all.length)}:`);
  for (const [path, s] of all.slice(0, SLOWEST)) log(`  ${s}s  ${path}`);
  const over = overCeiling(table);
  if (over.length === 0) {
    log(`none over the ${table.ceiling}s ceiling`);
    return 0;
  }
  log(`over the ${table.ceiling}s ceiling:`);
  for (const [path, s] of over) log(`  ${s}s  ${path}`);
  return 3;
}

/** The value after FLAG in ARGV, or undefined. */
const flag = (/** @type {string[]} */ argv, /** @type {string} */ name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

function refresh(/** @type {string[]} */ argv, /** @type {Deps} */ deps) {
  const tablePath = deps.table ?? join(deps.root, TABLE_FILE);
  const table = readTable(tablePath);
  const from = flag(argv, "--from");
  let id = flag(argv, "--run");
  /** @type {Record<string, number>} */
  let times;
  if (from) {
    times = readReports(from, deps.root).times;
    if (Object.keys(times).length === 0) throw new Error(`${from}: no test reports`);
  } else {
    if (!id && argv.includes("--latest")) {
      const since = flag(argv, "--since");
      const [latest] = ranRuns(deps, 1, since);
      if (!latest)
        throw new Error(`no completed CI run whose test job ran${since ? ` on a tree with ${since}` : ""}`);
      id = String(latest.run.databaseId);
      deps.log(`run ${id} (${latest.run.headBranch ?? "?"} ${latest.run.headSha.slice(0, 8)})`);
    }
    if (!id) return usage(deps);
    times = runTimes(deps, id);
  }
  const merged = mergeTimes(table, times, (p) => existsSync(join(deps.root, p)));
  if (!argv.includes("--check")) writeFileSync(tablePath, `${JSON.stringify(merged, null, 2)}\n`);
  return report(merged, deps.log);
}

function walls(/** @type {string[]} */ argv, /** @type {Deps} */ deps) {
  const n = Number(flag(argv, "--runs"));
  if (!Number.isInteger(n) || n < 1) return usage(deps);
  const found = ranRuns(deps, n, flag(argv, "--since"));
  for (const { run, jobs } of found) {
    deps.log(
      `run ${run.databaseId}  ${run.headBranch ?? "?"}  ${run.headSha.slice(0, 8)}  ${wallSeconds(jobs)}s`,
    );
  }
  if (found.length < n) {
    deps.log(`only ${found.length} of ${n} runs found`);
    return 1;
  }
  return 0;
}

function usage(/** @type {Deps} */ deps) {
  deps.log(
    "usage: test-times.mjs refresh (--run <id> | --latest [--since <sha>] | --from <dir>) [--check]\n" +
      "       test-times.mjs walls --runs <n> [--since <sha>]",
  );
  return 64;
}

/** The command: its exit code. DEPS is the machine (a test passes its own). */
export function main(/** @type {string[]} */ argv, /** @type {Deps} */ deps) {
  try {
    if (argv[0] === "refresh") return refresh(argv.slice(1), deps);
    if (argv[0] === "walls") return walls(argv.slice(1), deps);
    return usage(deps);
  } catch (e) {
    deps.log(`test-times: ${e instanceof Error ? e.message : e}`);
    return 1;
  }
}

if (isMain(import.meta.url)) {
  const io = realIo();
  process.exitCode = main(process.argv.slice(2), {
    git: (args) => io.git(args),
    gh: (args, ms) => io.gh(args, ms),
    log: (line) => console.log(line),
    root: ROOT,
  });
}
