#!/usr/bin/env node
// test-times.mjs: Risa's own per-file test durations table (ci/test-times.json, written
// only here; the shard sequencer reads it), from the Vitest JSON reports CI uploads
// (`reports-<n>` artifacts, one report per shard; a `reruns/` or `quarantine/` report is skipped).
//
//   node ci/test-times.mjs refresh (--run <id> | --latest [--since <sha>] | --from <dir>) [--check]
//       merges the run's per-file seconds into the table (the newest wins per file; a file
//       no longer in the repo is dropped), writes it (not with --check), and prints the
//       total file-seconds, the ten slowest files and those over the ceiling, each with a
//       warning (RISA-2888: over reports, never fails). Exit 0, or 1 when the run can't be read (its test
//       job skipped or cancelled, no test reports, a failed download, an unreadable
//       report): then the table is left as it was. A table with `tiers` (Risa's vitest
//       projects, each { ceiling }) also reads the file-to-tier map (`vitest list
//       --filesOnly --json`), lowers each tier's ceiling to its total plus TIER_MARGIN
//       (never raises it; a tier with none starts there), prints each tier's total and
//       ceiling, and warns on a tier over its ceiling as on a file over the ceiling.
//       Either way the per-file ceiling is lowered to the slowest file's seconds plus
//       TIER_MARGIN (never raised) and written with the table; with --check nothing is
//       written and `per-file ceiling: <old> → <new> s` says what would be set.
//       A table with tiers holds every file's seconds at one speed, the table's: a slower
//       run's seconds are divided by its speed (runSpeeds) before they are merged, so a slow
//       runner moves no row, total or ceiling (RISA-3897); a faster run's are merged as run,
//       since its speed can't tell a fast runner from tests that got faster, so a real
//       speedup lowers the rows and the ceilings (RISA-4004). Each tier's line prints the
//       speed. A tier with too few files for a speed keeps a file's row until the file
//       leaves its noise (settle), and a total over its ceiling on that noise alone is no
//       breach: its line says so (RISA-3899).
//       A run whose head commit holds the narrowed-run list (tier data's narrowedFile)
//       refreshes only the listed files and files the table lacks (RISA-3042).
//   node ci/test-times.mjs missing
//       warns on the test files (the file-to-tier map's) without a row in the table, naming
//       the refresh that adds them; exit 0 (a warning), or 1 when the map can't be read.
//   node ci/test-times.mjs walls --runs <n> [--since <sha>]
//       the `test` job's wall seconds (the earliest shard start to the latest shard end)
//       of the last n completed CI runs, any ref, whose test jobs all ran to success or
//       failure; exit 1 when fewer than n are found, naming the command that makes one.
//
// --latest and walls read only runs whose test jobs all ran; with --since, only those
// whose head commit contains that SHA (fetched when missing; a head still missing, such
// as another machine's deleted ci/ ref, is not counted). A run created before that
// commit's committer date can't contain it and is skipped without a call.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { TABLE_FILE } from "../loops/testing/door.ts";
import { isMain } from "../loops/shared/is-main.mjs";
import { RUN_FIELDS, WORKFLOW_NAME, realIo } from "./ci-io.mjs";

/**
 * @typedef {{ ceiling: number, files: Record<string, number>, tiers?: Record<string, { ceiling?: number }> }} Table
 * @typedef {{ ok: boolean, out: string, why?: string }} Result
 *   why: a failed vitest run's cause (spawn error, signal, or exit status and stderr's tail); git and gh leave it unset
 * @typedef {{ git: (args: string[]) => Result, gh: (args: string[], timeoutMs?: number) => Result, vitest?: (args: string[]) => Result, log: (line: string) => void, root: string, table?: string, narrowedFile?: string }} Deps
 *   vitest: runs `vitest` in the checkout (the file-to-tier map); needed only by a table with tiers
 *   narrowedFile: the narrowed-run list's path (the tier data's narrowedFile); unset reads every run as whole
 * @typedef {{ tier: string, total: number, ceiling: number, speed?: number, grew: { file: string, seconds: number, by: number }[] }} Breach
 *   total, seconds and by are at the table's speed; speed is the run's ratio to it, unset when it can't be read (runSpeeds)
 *   or the run was faster (its seconds as run, RISA-3999)
 * @typedef {{ name: string, status: string, conclusion?: string | null, startedAt?: string, completedAt?: string }} Job
 */

const ROOT = fileURLToPath(new URL("..", import.meta.url));
/** The table, named once in test-table.ts (RISA-2781). */
export { TABLE_FILE };
export const DEFAULT_CEILING = 120;
/** The runs a listing reads: enough to find a few with their tests run among PR and main runs. */
const LIST_LIMIT = 100;
const SLOWEST = 10;
const DOWNLOAD_MS = 300_000;
/**
 * A tier ceiling's room over its measured total. The spread of the last five completed
 * runs' tier totals (2026-12-06, runs 47696100077 to 47698481524): tooling:unit 4999 to
 * 6034.9 s (+20.7% over the lowest), core:unit 25.7 to 30.9 s (+20.2%); never under 0.2.
 */
export const TIER_MARGIN = 0.21;
/**
 * A run's speed is read from the files of at least SPEED_FLOOR s both in the run and in
 * the table (under it the reports' tenths and a file's start-up drown the ratio), and
 * only from SPEED_FILES of them: in seven runs of 2026-12-14 (49230232828 to
 * 49286942699, 231 to 242 such files) the median of 30 drawn files was within 17% of
 * the run's own 95 times in 100, inside TIER_MARGIN; of 15, only within 22%.
 */
export const SPEED_FLOOR = 5;
export const SPEED_FILES = 30;
/**
 * In a tier with no speed, a file this near its row is runner noise: within NOISE_SECONDS,
 * or NOISE_SHARE of the row when that is more. In 18 runs of 2026-12-14 (49227562820 to
 * 49322619002) no core:unit file was over 0.8 s from its row, while the tier's total went
 * from 9.6 to 11.8 s; and files of every size from 2 to 200 s were within 32 to 36% over
 * their own median 95 times in 100. The other tier's speed doesn't tell it: the totals
 * over it spread 25%, against 23% as run (RISA-3899).
 */
export const NOISE_SECONDS = 1;
export const NOISE_SHARE = 0.35;
/** The files a breach names: those that grew most against the table. */
const GREW = 5;
const LIST_ARGS = ["list", "--filesOnly", "--json"];

const round = (/** @type {number} */ s) => Math.round(s * 10) / 10;

/** A report's file path, repo-relative: under ROOT, or under a GitHub runner's checkout. */
function repoPath(/** @type {string} */ name, /** @type {string} */ root) {
  const rel = relative(root, name);
  if (!rel.startsWith("..") && !rel.startsWith(sep)) return rel.split(sep).join("/");
  const m = /\/work\/[^/]+\/[^/]+\/(.+)$/.exec(name);
  return m ? m[1] : name;
}

/** The .json files under DIR, any depth, but those under a `reruns/` or `quarantine/` folder (the reruns, RISA-3608). */
function reportFiles(/** @type {string} */ dir) {
  /** @type {string[]} */
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "reruns" && e.name !== "quarantine") out.push(...reportFiles(path));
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
  return { ...table, files };
}

/**
 * The file-to-tier map from `vitest list --filesOnly --json`'s output
 * (`[{ file, projectName }]`): repo-relative path to tier. Throws on any other shape.
 * @returns {Record<string, string>}
 */
export function tierMap(/** @type {string} */ listJson, root = ROOT) {
  let list;
  try {
    list = JSON.parse(listJson);
  } catch (e) {
    throw new Error(`unreadable vitest list: ${e instanceof Error ? e.message : e}`, { cause: e });
  }
  if (!Array.isArray(list)) throw new Error("unreadable vitest list: not a list");
  /** @type {Record<string, string>} */
  const map = {};
  for (const x of list) {
    if (typeof x?.file !== "string" || typeof x?.projectName !== "string") {
      throw new Error("unreadable vitest list: an entry without file or projectName");
    }
    map[repoPath(x.file, root)] = x.projectName;
  }
  return map;
}

/** Each tier's seconds: FILES' (path: seconds) summed by MAP's tier; a file not in MAP counts nowhere. */
export function tierTotals(
  /** @type {Record<string, number>} */ files,
  /** @type {Record<string, string>} */ map,
) {
  /** @type {Record<string, number>} */
  const totals = {};
  for (const [path, s] of Object.entries(files)) {
    const tier = map[path];
    if (tier !== undefined) totals[tier] = round((totals[tier] ?? 0) + s);
  }
  return totals;
}

/**
 * TABLE with each listed tier's ceiling lowered to its TOTALS entry plus TIER_MARGIN,
 * rounded up, never raised; a tier with no ceiling takes that. A tier TOTALS lacks, or a
 * table without tiers, is left as it was.
 * @returns {Table}
 */
export function ratchet(/** @type {Table} */ table, /** @type {Record<string, number>} */ totals) {
  if (!table.tiers) return table;
  /** @type {Record<string, { ceiling?: number }>} */
  const tiers = {};
  for (const [tier, t] of Object.entries(table.tiers)) {
    const total = totals[tier];
    if (total === undefined) tiers[tier] = t;
    else {
      const room = Math.ceil(total * (1 + TIER_MARGIN));
      tiers[tier] = { ...t, ceiling: t.ceiling === undefined ? room : Math.min(t.ceiling, room) };
    }
  }
  return { ...table, tiers };
}

/**
 * TABLE with its per-file ceiling lowered to the slowest file's seconds plus TIER_MARGIN,
 * rounded up, never raised; a table without files is left as it was.
 * @returns {Table}
 */
export function ratchetCeiling(/** @type {Table} */ table) {
  const seconds = Object.values(table.files);
  if (seconds.length === 0) return table;
  return { ...table, ceiling: Math.min(table.ceiling, Math.ceil(Math.max(...seconds) * (1 + TIER_MARGIN))) };
}

/**
 * How slow a run was against TABLE, per tier of MAP: the median ratio of TIMES' seconds
 * to the table's (1.2: every file about 1.2x slower). A median, so files that really grew
 * or shrank don't move it. A tier with under SPEED_FILES files of SPEED_FLOOR s in both
 * has none; so has a table without tiers.
 * @returns {Record<string, number>}
 */
export function runSpeeds(
  /** @type {Table} */ table,
  /** @type {Record<string, string>} */ map,
  /** @type {Record<string, number>} */ times,
) {
  /** @type {Record<string, number>} */
  const speeds = {};
  for (const tier of Object.keys(table.tiers ?? {})) {
    const ratios = Object.entries(times)
      .filter(([path, s]) => map[path] === tier && s >= SPEED_FLOOR && table.files[path] >= SPEED_FLOOR)
      .map(([path, s]) => s / table.files[path])
      .sort((a, b) => a - b);
    if (ratios.length < SPEED_FILES) continue;
    const mid = ratios.length >> 1;
    speeds[tier] = ratios.length % 2 ? ratios[mid] : (ratios[mid - 1] + ratios[mid]) / 2;
  }
  return speeds;
}

/**
 * A shard this many times slower than the table ran on a starved runner: run 49947695388's
 * shard 9 ran about 7 times slower in every file, its setup steps too (setup-node 21 s against
 * another shard's 2 s), and timed out 47 tests in files its branch never touched, while the
 * run's other shards ran at the table's speed (RISA-4240). A shard beside busier ones ran up
 * to 1.6 times slower with nothing wrong (RISA-2463): 3 is well clear of that.
 */
export const STARVED_SPEED = 3;
/** A shard's speed needs this many files of SPEED_FLOOR s in both: a shard holds a few dozen files. */
export const SHARD_SPEED_FILES = 5;

/**
 * How slow one shard ran against TABLE: the median ratio of TIMES' seconds to the table's,
 * over its files of SPEED_FLOOR s in both, whatever their tier; null under SHARD_SPEED_FILES.
 * @param {Table} table
 * @param {Record<string, number>} times
 * @returns {number | null}
 */
export function shardSpeed(table, times) {
  const ratios = Object.entries(times)
    .filter(([path, s]) => s >= SPEED_FLOOR && table.files?.[path] >= SPEED_FLOOR)
    .map(([path, s]) => s / table.files[path])
    .sort((a, b) => a - b);
  if (ratios.length < SHARD_SPEED_FILES) return null;
  const mid = ratios.length >> 1;
  return ratios.length % 2 ? ratios[mid] : (ratios[mid - 1] + ratios[mid]) / 2;
}

/** The speeds of SPEEDS a run's seconds are divided by: a slower run's (1 or more); a faster one is read as run (RISA-3999, RISA-4004). */
export const slowerSpeeds = (/** @type {Record<string, number>} */ speeds) =>
  Object.fromEntries(Object.entries(speeds).filter(([, s]) => s >= 1));

/** TIMES at the table's speed: each file's seconds over its tier's entry in SPEEDS; with none, as run. */
export function atTableSpeed(
  /** @type {Record<string, number>} */ times,
  /** @type {Record<string, string>} */ map,
  /** @type {Record<string, number>} */ speeds,
) {
  return Object.fromEntries(
    Object.entries(times).map(([path, s]) => [path, round(s / (speeds[map[path]] ?? 1))]),
  );
}

/**
 * TIMES (at the table's speed) with the noise out of each tier of TABLE that has no entry
 * in SPEEDS: a file within its noise of its row (NOISE_SECONDS, NOISE_SHARE) is at its row;
 * one past it, or with no row, is as run. A row so kept lets slow growth add up against it
 * over refreshes until it shows.
 */
export function settle(
  /** @type {Table} */ table,
  /** @type {Record<string, string>} */ map,
  /** @type {Record<string, number>} */ times,
  /** @type {Record<string, number>} */ speeds,
) {
  return Object.fromEntries(
    Object.entries(times).map(([path, s]) => {
      const row = table.files[path];
      const tier = map[path];
      if (row === undefined || !table.tiers?.[tier] || speeds[tier] !== undefined) return [path, s];
      return [path, round(Math.abs(s - row)) <= Math.max(NOISE_SECONDS, row * NOISE_SHARE) ? row : s];
    }),
  );
}

/**
 * The tier totals a breach is judged on: TIMES with the noise out (settle), but a file under
 * its row as run. Rows here are often one slow run's seconds, which no run within the noise
 * lowers: core:unit's summed to 11.3 s, over its 10 s ceiling, while 17 runs of 2027-01-01
 * and 02 took a median 9.9 s, so raising each file to its row cleared no run (RISA-6351).
 */
function judgedTotals(
  /** @type {Table} */ table,
  /** @type {Record<string, string>} */ map,
  /** @type {Record<string, number>} */ times,
  /** @type {Record<string, number>} */ speeds,
) {
  const settled = settle(table, map, times, speeds);
  return tierTotals(
    Object.fromEntries(Object.entries(times).map(([path, s]) => [path, Math.min(s, settled[path])])),
    map,
  );
}

/**
 * Each tier of TABLE whose total in TIMES (a run's per-file seconds, tiers from MAP) is
 * over its ceiling, with the total and the files that grew most against the table's
 * seconds (a file the table lacks grew by all of it), all at the table's speed, so a slow
 * run isn't read as grown tests (RISA-3897). A run faster than the table is compared as
 * run: its speed can't tell a fast runner from tests that got faster, and dividing an
 * uneven speedup by its median read every file that sped up less as grown (RISA-3999). A
 * tier with no speed is one only when its total with the noise out (judgedTotals) is over too
 * (RISA-3899). SCALEDBY: the run's speeds (runSpeeds), given when TIMES is already divided
 * by the slower ones (slowerSpeeds), as the refresh divides it. A table without tiers: none.
 * @returns {Breach[]}
 */
export function tierBreaches(
  /** @type {Table} */ table,
  /** @type {Record<string, string>} */ map,
  /** @type {Record<string, number>} */ times,
  /** @type {Record<string, number> | undefined} */ scaledBy = undefined,
) {
  if (!table.tiers) return [];
  const speeds = scaledBy ?? runSpeeds(table, map, times);
  /** The speeds TIMES is divided by: those of a slower run (already, with SCALEDBY). */
  const divisors = slowerSpeeds(speeds);
  const scaled = scaledBy ? times : atTableSpeed(times, map, divisors);
  const totals = tierTotals(scaled, map);
  const judged = judgedTotals(table, map, scaled, speeds);
  /** @type {Breach[]} */
  const out = [];
  for (const [tier, { ceiling }] of Object.entries(table.tiers)) {
    const total = totals[tier] ?? 0;
    if (ceiling === undefined || total <= ceiling || judged[tier] <= ceiling) continue;
    const speed = divisors[tier];
    const grew = Object.entries(scaled)
      .filter(([path]) => map[path] === tier)
      .map(([file, seconds]) => ({ file, seconds, by: round(seconds - (table.files[file] ?? 0)) }))
      .filter((g) => g.by > 0)
      .sort((a, b) => b.by - a.by || a.file.localeCompare(b.file))
      .slice(0, GREW);
    out.push({ tier, total, ceiling, ...(speed === undefined ? {} : { speed }), grew });
  }
  return out;
}

/** A run's SPEED in words, for a warning or a tier's line. */
export const speedText = (/** @type {number} */ speed) =>
  speed >= 1
    ? `at the table's speed; the run took ${speed.toFixed(2)}x its seconds`
    : `as run; the run took ${speed.toFixed(2)}x the table's seconds`;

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

/** A run's test jobs and head commit; throws when GitHub can't be read. */
function viewRun(/** @type {Deps} */ deps, /** @type {number | string} */ id) {
  const r = deps.gh(["run", "view", String(id), "--json", "jobs,headSha"]);
  if (!r.ok) throw new Error(`gh run view ${id} failed`);
  const view = JSON.parse(r.out || "{}");
  /** @type {Job[]} */
  const jobs = view.jobs ?? [];
  return {
    jobs: jobs.filter((j) => j.name === "test" || j.name.startsWith("test (")),
    head: typeof view.headSha === "string" ? view.headSha : "",
  };
}

/** A run's test jobs; throws when GitHub can't be read. */
const testJobs = (/** @type {Deps} */ deps, /** @type {number | string} */ id) => viewRun(deps, id).jobs;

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
 * contains it), up to N, each with its test jobs. A run created before SINCE's committer
 * date is skipped outright; an unreadable date skips none. The head is tested before the
 * jobs are read.
 */
function ranRuns(/** @type {Deps} */ deps, /** @type {number} */ n, /** @type {string=} */ since) {
  const contains = since ? containsTest(deps, since) : () => true;
  const committed = since ? deps.git(["log", "-1", "--format=%ct", since]) : null;
  const notBefore = committed?.ok ? Number(committed.out) * 1000 : 0;
  /** @type {{ run: import("./ci-io.mjs").Run, jobs: Job[] }[]} */
  const found = [];
  for (const run of completedRuns(deps)) {
    if (found.length >= n) break;
    if (Date.parse(run.createdAt) < notBefore || !contains(run.headSha)) continue;
    const jobs = testJobs(deps, run.databaseId);
    if (testsRan(jobs)) found.push({ run, jobs });
  }
  return found;
}

/** The run's per-file seconds from its reports-* artifacts, and its head; throws when unreadable. */
function runTimes(/** @type {Deps} */ deps, /** @type {string} */ id) {
  const { jobs, head } = viewRun(deps, id);
  if (!testsRan(jobs)) throw new Error(`run ${id}: its test job did not run (skipped or cancelled)`);
  const dir = mkdtempSync(join(tmpdir(), "risa-test-times-"));
  try {
    const r = deps.gh(["run", "download", id, "--pattern", "reports-*", "--dir", dir], DOWNLOAD_MS);
    if (!r.ok) throw new Error(`run ${id}: gh run download failed`);
    const { times } = readReports(dir, deps.root);
    if (Object.keys(times).length === 0) throw new Error(`run ${id}: no test reports`);
    return { times, head };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The files the narrowed-run list at HEAD names (fetched when HEAD is missing), or null
 * when HEAD holds no list: a whole run.
 * @returns {string[] | null}
 */
function narrowedFiles(/** @type {Deps} */ deps, /** @type {string} */ head) {
  const file = deps.narrowedFile;
  if (!head || !file) return null;
  if (!deps.git(["cat-file", "-e", `${head}^{commit}`]).ok) deps.git(["fetch", "--quiet", "origin", head]);
  const r = deps.git(["show", `${head}:${file}`]);
  if (!r.ok || !r.out.trim()) return null;
  try {
    const files = JSON.parse(r.out)?.files;
    if (Array.isArray(files)) return files.filter((f) => typeof f === "string");
    deps.log(`warning: ${head.slice(0, 8)}:${file} lists no files; refreshing the whole run`);
  } catch (e) {
    deps.log(
      `warning: ${head.slice(0, 8)}:${file} unreadable (${e instanceof Error ? e.message : e}); refreshing the whole run`,
    );
  }
  return null;
}

/** The table at PATH; a missing one is empty; throws on an unreadable one. */
export function readTable(/** @type {string} */ path) {
  if (!existsSync(path)) return { ceiling: DEFAULT_CEILING, files: {} };
  const t = JSON.parse(readFileSync(path, "utf8"));
  if (!Number.isFinite(t?.ceiling) || typeof t?.files !== "object" || t.files === null) {
    throw new Error(`${path}: no ceiling or files`);
  }
  if (t.tiers !== undefined) {
    const ok =
      typeof t.tiers === "object" &&
      t.tiers !== null &&
      !Array.isArray(t.tiers) &&
      Object.values(t.tiers).every(
        (x) => typeof x === "object" && x !== null && (x.ceiling === undefined || Number.isFinite(x.ceiling)),
      );
    if (!ok) throw new Error(`${path}: tiers not each { ceiling }`);
  }
  return /** @type {Table} */ (t);
}

/**
 * Prints the table's total, slowest and over-ceiling files, and with TIERS each tier's
 * total and ceiling (and the run's speed, SPEEDS, or why a total over it is no breach, from
 * JUDGED, judgedTotals) and BREACHES' grown files, a warning for each
 * file over and each breach; 0.
 */
function report(
  /** @type {Table} */ table,
  /** @type {(line: string) => void} */ log,
  /** @type {Record<string, number>} */ totals = {},
  /** @type {Breach[]} */ breaches = [],
  /** @type {Record<string, number>} */ speeds = {},
  /** @type {Record<string, number>} */ judged = {},
) {
  const all = slowest(table);
  const total = all.reduce((sum, [, s]) => sum + s, 0);
  log(`test files: ${all.length}, ${round(total)} file-seconds in all`);
  log(`slowest ${Math.min(SLOWEST, all.length)}:`);
  for (const [path, s] of all.slice(0, SLOWEST)) log(`  ${s}s  ${path}`);
  const over = overCeiling(table);
  if (over.length === 0) log(`none over the ${table.ceiling}s ceiling`);
  else {
    log(`warning: over the ${table.ceiling}s ceiling:`);
    for (const [path, s] of over) log(`  ${s}s  ${path}`);
  }
  for (const [tier, { ceiling }] of Object.entries(table.tiers ?? {})) {
    const speed = speeds[tier];
    const total = totals[tier] ?? 0;
    const noise = ceiling !== undefined && total > ceiling && !breaches.some((b) => b.tier === tier);
    const why =
      speed !== undefined
        ? ` (${speedText(speed)})`
        : noise
          ? ` (over on runner noise, no breach: ${judged[tier]}s with each file over its row by at most ${NOISE_SECONDS}s or ${NOISE_SHARE * 100}% read at its row)`
          : "";
    log(`tier ${tier}: ${total}s of a ${ceiling ?? "unset"}s ceiling${why}`);
  }
  for (const b of breaches) {
    const speed = b.speed === undefined ? "" : ` (${speedText(b.speed)})`;
    log(`warning: tier ${b.tier} over its ${b.ceiling}s ceiling at ${b.total}s${speed}; grew most:`);
    for (const g of b.grew) log(`  +${g.by}s  ${g.seconds}s  ${g.file}`);
  }
  return 0;
}

/**
 * The checkout's file-to-tier map, through DEPS' vitest; throws when it can't be read.
 * @param {Pick<Deps, "vitest" | "root">} deps
 */
export function readTierMap(deps) {
  if (!deps.vitest) throw new Error("the table has tiers, but no vitest runner to read the file-to-tier map");
  const r = deps.vitest(LIST_ARGS);
  if (!r.ok) throw new Error(`vitest ${LIST_ARGS.join(" ")} failed${r.why ? `: ${r.why}` : ""}`);
  return tierMap(r.out, deps.root);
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
    const run = runTimes(deps, id);
    times = run.times;
    const listed = narrowedFiles(deps, run.head);
    if (listed) {
      const keep = new Set(listed);
      times = Object.fromEntries(
        Object.entries(times).filter(([path]) => keep.has(path) || !(path in table.files)),
      );
      deps.log(`narrowed run: ${Object.keys(times).length} file(s) refreshed`);
    }
  }
  const map = table.tiers ? readTierMap(deps) : {};
  const speeds = runSpeeds(table, map, times);
  const scaled = atTableSpeed(times, map, slowerSpeeds(speeds));
  const exists = (/** @type {string} */ p) => existsSync(join(deps.root, p));
  const merged = mergeTimes(table, settle(table, map, scaled, speeds), exists);
  const check = argv.includes("--check");
  /** Writes NEXT (not with --check) and reports it, naming a per-file ceiling that changes (or would). */
  const finish = (
    /** @type {Table} */ next,
    /** @type {Record<string, number>} */ totals = {},
    /** @type {Breach[]} */ breaches = [],
    /** @type {Record<string, number>} */ judged = {},
  ) => {
    if (!check) writeFileSync(tablePath, `${JSON.stringify(next, null, 2)}\n`);
    const code = report(next, deps.log, totals, breaches, speeds, judged);
    if (check || next.ceiling !== table.ceiling)
      deps.log(`per-file ceiling: ${table.ceiling} → ${next.ceiling} s`);
    return code;
  };
  if (!merged.tiers) return finish(ratchetCeiling(merged));
  // The breaches and the printed totals are the run's; the table and its ceilings take it with the noise out.
  const asRun = mergeTimes(table, scaled, exists).files;
  const settled = tierTotals(merged.files, map);
  const breaches = tierBreaches(table, map, asRun, speeds);
  const judged = judgedTotals(table, map, asRun, speeds);
  return finish(ratchetCeiling(ratchet(merged, settled)), tierTotals(asRun, map), breaches, judged);
}

/** Warns on the file-to-tier map's test files without a row in the table; 0. */
function missing(/** @type {Deps} */ deps) {
  const table = readTable(deps.table ?? join(deps.root, TABLE_FILE));
  const lacking = Object.keys(readTierMap(deps))
    .filter((path) => !(path in table.files))
    .sort();
  if (lacking.length === 0) {
    deps.log(`every test file has a row in ${TABLE_FILE}`);
    return 0;
  }
  deps.log(`warning: ${lacking.length} test file(s) without a row in ${TABLE_FILE}: ${lacking.join(", ")}`);
  deps.log(
    "  add them from a CI run of the commit that added them: node ci/test-times.mjs refresh --latest --since <sha>",
  );
  return 0;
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
    deps.log(`only ${found.length} of ${n} runs found; get one with: risa ci run unit --ref main --wait`);
    return 1;
  }
  return 0;
}

function usage(/** @type {Deps} */ deps) {
  deps.log(
    "usage: test-times.mjs refresh (--run <id> | --latest [--since <sha>] | --from <dir>) [--check]\n" +
      "       test-times.mjs missing\n" +
      "       test-times.mjs walls --runs <n> [--since <sha>]",
  );
  return 64;
}

/** The command: its exit code. DEPS is the machine (a test passes its own). */
export function main(/** @type {string[]} */ argv, /** @type {Deps} */ deps) {
  try {
    if (argv[0] === "refresh") return refresh(argv.slice(1), deps);
    if (argv[0] === "walls") return walls(argv.slice(1), deps);
    if (argv[0] === "missing") return missing(deps);
    return usage(deps);
  } catch (e) {
    deps.log(`test-times: ${e instanceof Error ? e.message : e}`);
    return 1;
  }
}

/** A vitest runner in ROOT (`pnpm exec vitest <args>`), the file-to-tier map's. */
export const vitestIn =
  (root = ROOT) =>
  (/** @type {string[]} */ args) => {
    const r = spawnSync("pnpm", ["exec", "vitest", ...args], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
      timeout: VITEST_MS,
    });
    const out = r.stdout ?? "";
    if (r.status === 0) return { ok: true, out };
    return { ok: false, out, why: vitestWhy(r) };
  };

const VITEST_MS = 300_000;

/** Why a vitest run failed: its spawn error (a timeout named), its kill signal, or its exit status and stderr's tail (RISA-2399). */
function vitestWhy(
  /** @type {{ status: number | null, signal: string | null, stderr?: string, error?: Error & { code?: string } }} */ r,
) {
  if (r.error?.code === "ETIMEDOUT") return `timed out after ${VITEST_MS / 1000} s`;
  if (r.error) return r.error.message;
  if (r.signal) return `killed by ${r.signal}`;
  const tail = (r.stderr ?? "").trim().split("\n").slice(-10).join("\n").trim();
  return `exit ${r.status}${tail ? `: ${tail}` : ""}`;
}

if (isMain(import.meta.url)) {
  const io = realIo();
  const argv = process.argv.slice(2);
  // Only a refresh from a run reads the tier data (its project config), and only then.
  const narrowedFile =
    argv[0] === "refresh" && !argv.includes("--from")
      ? (await import("./tier-data.mjs")).ciTiers().NARROWED_FILE
      : undefined;
  process.exitCode = main(argv, {
    git: (args) => io.git(args),
    gh: (args, ms) => io.gh(args, ms),
    vitest: vitestIn(ROOT),
    log: (line) => console.log(line),
    root: ROOT,
    narrowedFile,
  });
}
