// write-verdict.mjs: the verdict file of one run of Risa's own CI
// (.github/workflows/ci.yml), the file `risa ci run --wait` reads from the run's
// VERDICT_ARTIFACT (ci-runs.mjs's readVerdict). The workflow's verdict job runs it
// after the static job and the test shards, pass or fail, and uploads what it writes.
// Its inputs, from the workflow's env:
//   VERDICT_OUT      the file to write
//   VERDICT_COMMIT   the commit the run tested
//   VERDICT_RUN_ID   the run's id
//   VERDICT_REF      the ref's short name (`ci/<tier>/<name>` names the tier; any
//                    other ref, a push to the trunk, ran the tier data's trunkTier)
//   CHECK_OUTCOME    the check's outcome (success, failure, skipped, cancelled):
//                    failure when the static job or any shard failed
//   STATIC_OUTCOME   the static job's outcome (format, lint, docs): its failure names
//                    no test, so the run is never a flake
//   STATIC_LOG       the static job's log (its checks' output and exit code, which the
//                    job uploads): a failure there that is the runner's crash (staticCrash:
//                    heap out of memory, exit 134 or 137, a fatal signal) is infra, not
//                    the branch's (RISA-1541)
//   TEST_OUTCOME     the test shards' outcome: beside a crashed static job, whether the
//                    run failed for its tests too
//   VERDICT_SHARDS   the number of test shards: fewer reports than that on a failed
//                    run (a shard that died before its report) is never a flake
//   VERDICT_REPORT   vitest's JSON reports (vitest.config.mjs writes each under
//                    RISA_CI_REPORT), one per shard: a file, a folder of them, or a
//                    list of either (comma- or newline-separated); they are joined
//   VERDICT_RERUN    the reports of each shard's one rerun of its failed test files,
//                    read the same way (none when the check passed or named no failed
//                    test): every failed test passing there makes the run a flake
//   VERDICT_PROJECTS the file-to-tier map (`vitest list --filesOnly --json`'s output,
//                    shard 1's tier-map artifact): with the checkout's durations table
//                    (ci/test-times.json) setting tiers, a passing run whose tier total
//                    (the reports' per-file seconds, at the table's speed when slower) is over its
//                    ceiling stays green,
//                    each such tier a warning in time.breaches (test-times.mjs's
//                    tierBreaches; RISA-2888); no map or no table: the check doesn't
//                    run, and the writer says so. On a failed run, each shard the table
//                    reads as starved (starvedShards) is in `starved` (RISA-4240)
//   VERDICT_QUARANTINE the reports of shard 1's runs of the quarantined files (up to
//                    three, each its own file; RISA-3608): each listed test's outcome
//                    there (broken when it failed every run), reported, never failing
// Each failed test keeps its first failure message (failureMessage: the error's message,
// then its stack, capped at MAX_MESSAGE), which blame and filing quote in its note.
// And from the checkout (the run's cwd): the quarantine, the file risa.json's
// paths.quarantine names (loops/test-support/test-quarantine.mjs skips its tests). Its parse is the
// verdict's quarantineList, each listed test's status in the report its quarantined
// (`skipped` for one the setup skipped); no key or no file leaves both empty.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { backlogIds, loadConfig } from "../loops/config/config.ts";
import { isMain } from "../loops/shared/is-main.mjs";

import { parseQuarantine, quarantineOutcome } from "./ci-lists.mjs";
import { STARVED_SPEED, TABLE_FILE, shardSpeed, speedText, tierBreaches, tierMap } from "./test-times.mjs";
import { MAX_MESSAGE, VERDICT_VERSION } from "./verdict-shape.mjs";

/** Failed tests named before the rest are left to the run's log. */
export const MAX_TESTS = 50;
/** An assertion diff's cap: a flake's note quotes it after the message (RISA-1843). */
export const MAX_DIFF = 2000;

const plain = (/** @type {unknown} */ text) =>
  // eslint-disable-next-line no-control-regex -- the colour codes themselves
  typeof text === "string" ? text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").trim() : "";

/**
 * One error's text: its message first, then its stack, unless the stack already
 * opens with the message (Node's `Error: message` line). A browser locator's stack
 * is a bare `Error: STACK_TRACE_ERROR` with no message in it, so the message goes
 * first; an error with only a stack keeps the stack (RISA-1410).
 * @param {unknown} error a string (vitest's failureMessages entry) or { message, stack }
 */
function errorText(error) {
  if (typeof error === "string") return plain(error);
  const e = /** @type {{ message?: unknown, stack?: unknown }} */ (error ?? {});
  const message = plain(e.message);
  const stack = plain(e.stack);
  if (!message) return stack;
  if (!stack) return message;
  const first = message.split("\n")[0];
  return stack.includes(first) ? stack : `${message}\n${stack}`;
}

/**
 * A failed test's first failure message, ANSI codes stripped, capped at MAX_MESSAGE,
 * or "" with none. Read from the assertion's `failureDetails` ({ message, stack }
 * each, as a reporter keeping the error's message writes them) when it has any, else
 * vitest's `failureMessages`, which carry each error's stack alone.
 * @param {{ failureDetails?: unknown, failureMessages?: unknown }} a
 */
export function failureMessage(a) {
  const details = Array.isArray(a?.failureDetails) ? a.failureDetails : [];
  const messages = Array.isArray(a?.failureMessages) ? a.failureMessages : [];
  const text = [...details, ...messages].map(errorText).find(Boolean) ?? "";
  return text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE - 1)}…` : text;
}

/**
 * A failed test's first assertion diff (a `failureDetails` entry's `diff`), ANSI codes
 * stripped, capped at MAX_DIFF, or "" with none: vitest's own `failureMessages` carry none.
 * @param {{ failureDetails?: unknown }} a
 */
export function failureDiff(a) {
  const details = Array.isArray(a?.failureDetails) ? a.failureDetails : [];
  const text = details.map((/** @type {any} */ d) => plain(d?.diff)).find(Boolean) ?? "";
  return text.length > MAX_DIFF ? `${text.slice(0, MAX_DIFF - 1)}…` : text;
}

/**
 * The failed files and tests in vitest's JSON report, paths relative to `root`, each
 * test with its first failure message (failureMessage) when it has one.
 * @param {any} report
 * @param {string} job
 * @param {string} root
 */
export function failuresOf(report, job, root) {
  /** @type {string[]} */ const files = [];
  /** @type {{ job: string, file: string, name: string, message?: string, diff?: string }[]} */ const tests =
    [];
  for (const result of report?.testResults ?? []) {
    const name = String(result.name ?? "");
    const file = isAbsolute(name) ? relative(root, name) : name;
    const failed = (result.assertionResults ?? []).filter((/** @type {any} */ a) => a.status === "failed");
    if (result.status !== "failed" && !failed.length) continue;
    files.push(file);
    for (const a of failed) {
      const message = failureMessage(a);
      const diff = failureDiff(a);
      tests.push({
        job,
        file,
        name: String(a.fullName ?? a.title ?? ""),
        ...(message ? { message } : {}),
        ...(diff ? { diff } : {}),
      });
    }
  }
  return { files, tests };
}

/**
 * The tests vitest's JSON report names as passed, as `file\0name` keys (paths relative to `root`).
 * @param {any} report
 * @param {string} root
 */
function passedOf(report, root) {
  /** @type {Set<string>} */ const passed = new Set();
  for (const result of report?.testResults ?? []) {
    const name = String(result.name ?? "");
    const file = isAbsolute(name) ? relative(root, name) : name;
    for (const a of result.assertionResults ?? [])
      if (a.status === "passed") passed.add(`${file}\0${String(a.fullName ?? a.title ?? "")}`);
  }
  return passed;
}

/**
 * Each listed test's status in vitest's JSON report (paths relative to `root`), as
 * blame reads them; a listed test the report doesn't name has none. Given the quarantine
 * step's reports (RUNS, one per run of the quarantined files, RISA-3608), a test one of
 * them ran takes its outcome there (quarantineOutcome: broken, flaky or passed) with its
 * runs and failures counted; blame reads anything but passed as no pass.
 * @param {any} report
 * @param {{ file: string, name: string }[]} list
 * @param {string} root
 */
function quarantinedOf(report, list, root, runs = []) {
  /** @type {{ file: string, name: string, status: string, runs?: number, failures?: number }[]} */ const out =
    [];
  if (!list.length) return out;
  /** @type {Map<string, string[]>} each listed test's statuses across the quarantine's runs */
  const ran = new Map();
  for (const run of runs)
    for (const t of listedResults(run, list, root)) {
      const key = `${t.file}\0${t.name}`;
      ran.set(key, [...(ran.get(key) ?? []), t.status]);
    }
  const main = listedResults(report, list, root);
  const named = new Set(main.map((t) => `${t.file}\0${t.name}`));
  // A test only the quarantine's runs name (its file didn't load in the shards) counts too.
  for (const key of ran.keys())
    if (!named.has(key)) {
      const [file = "", name = ""] = key.split("\0");
      main.push({ file, name, status: "skipped" });
    }
  for (const t of main) {
    const statuses = ran.get(`${t.file}\0${t.name}`);
    const outcome = statuses ? quarantineOutcome(statuses) : "skipped";
    if (!statuses || outcome === "skipped") out.push(t);
    else
      out.push({
        ...t,
        status: outcome,
        runs: statuses.filter((s) => s === "passed" || s === "failed").length,
        failures: statuses.filter((s) => s === "failed").length,
      });
  }
  return out;
}

/**
 * Each listed test's result in one vitest JSON report, paths relative to `root`.
 * @param {any} report
 * @param {{ file: string, name: string }[]} list
 * @param {string} root
 */
function listedResults(report, list, root) {
  /** @type {{ file: string, name: string, status: string }[]} */ const out = [];
  for (const result of report?.testResults ?? []) {
    const name = String(result.name ?? "");
    const file = isAbsolute(name) ? relative(root, name) : name;
    for (const a of result.assertionResults ?? []) {
      const test = String(a.fullName ?? a.title ?? "");
      if (list.some((e) => e.file === file && e.name === test))
        out.push({ file, name: test, status: String(a.status ?? "") });
    }
  }
  return out;
}

/**
 * Whether a failed run is a flake: it names a failed test in every failed file (a
 * file failing outside its tests, or a run failing outside the tests, names none),
 * and each of them passed on the rerun (the caller checks the rerun failed nothing).
 * @param {{ files: string[], tests: { file: string, name: string }[] }} found
 * @param {Set<string>} passed
 */
const isFlake = (found, passed) =>
  found.tests.length > 0 &&
  found.files.every((f) => found.tests.some((t) => t.file === f)) &&
  found.tests.every((t) => passed.has(`${t.file}\0${t.name}`));

/**
 * Each test file's seconds in vitest's JSON report (its startTime to endTime, to a
 * tenth), paths relative to `root`; a file without both times is left out.
 * @param {any} report
 * @param {string} root
 */
export function fileSeconds(report, root) {
  /** @type {Record<string, number>} */ const out = {};
  for (const result of report?.testResults ?? []) {
    if (!Number.isFinite(result.startTime) || !Number.isFinite(result.endTime)) continue;
    const name = String(result.name ?? "");
    out[isAbsolute(name) ? relative(root, name) : name] =
      Math.round((result.endTime - result.startTime) / 100) / 10;
  }
  return out;
}

/**
 * The verdict's time breaches: one per tier of the durations table whose total in
 * REPORT is over its ceiling (tierBreaches), each a warning, never armed (it reports,
 * never refuses: RISA-2888), its seconds at the table's speed and its detail the run's
 * speed, when it can be read, and the files that grew most against the table.
 * @param {any} report
 * @param {{ table: import("./test-times.mjs").Table, map: Record<string, string> }} check
 * @param {string} root
 */
function timeBreaches(report, check, root) {
  return tierBreaches(check.table, check.map, fileSeconds(report, root)).map((b) => ({
    job: "test",
    measure: b.tier,
    seconds: b.total,
    verdict: "warn",
    armed: false,
    detail: [
      `over the tier's ${b.ceiling} s ceiling${b.speed === undefined ? "" : ` ${speedText(b.speed)}`}; ${b.grew.length ? "grew most against the table:" : "no file grew against the table"}`,
      ...b.grew.map((g) => `+${g.by} s  ${g.seconds} s  ${g.file}`),
    ],
  }));
}

/**
 * The shards of a failed run that ran on a starved runner: each report (one per shard)
 * whose speed against TABLE (shardSpeed) is STARVED_SPEED or more, with its speed to a
 * tenth and its files, so blame names their timeouts as the runner's (RISA-4240).
 * @param {any[]} reports
 * @param {import("./test-times.mjs").Table} table
 * @param {string} root
 * @returns {{ speed: number, files: string[] }[]}
 */
export function starvedShards(reports, table, root) {
  /** @type {{ speed: number, files: string[] }[]} */ const out = [];
  for (const report of reports.filter(Boolean)) {
    const times = fileSeconds(report, root);
    const speed = shardSpeed(table, times);
    if (speed !== null && speed >= STARVED_SPEED)
      out.push({ speed: Math.round(speed * 10) / 10, files: Object.keys(times) });
  }
  return out;
}

/**
 * Several vitest JSON reports (one per shard) as one: their test files in turn.
 * One report is itself; none is null.
 * @param {any} reports a report, or a list of them
 */
export function joinReports(reports) {
  if (!Array.isArray(reports)) return reports ?? null;
  const list = reports.filter(Boolean);
  if (!list.length) return null;
  return { testResults: list.flatMap((r) => r.testResults ?? []) };
}

/**
 * Why a failed static job's checks died of their environment, not of the branch: the
 * signal its log shows, or "" for an ordinary failure (a lint or format error). Node's
 * "FATAL ERROR: … heap limit" or "JavaScript heap out of memory", an exit code of 134
 * (SIGABRT, Node's abort on a heap out of memory) or 137 (SIGKILL, the runner's OOM
 * killer), or pnpm's "failed with signal" for either (RISA-1541).
 * @param {string | null | undefined} log
 */
export function staticCrash(log) {
  const text = plain(log);
  if (/heap limit|heap out of memory/i.test(text)) return "heap out of memory";
  const code = /exit code:? (134|137)\b/.exec(text)?.[1];
  if (code) return `exit ${code}`;
  const signal = /signal:? "?(SIGABRT|SIGKILL|SIGSEGV|SIGBUS)\b/.exec(text)?.[1];
  return signal ? `signal ${signal}` : "";
}

/**
 * A run's verdict: green when the check passed, `file` when it failed (with the
 * failing tests the report names), infra when it never ran. Given the rerun's
 * report, a failure whose every failed test passed there is a `flake`, those
 * tests in `flaky`; `afterRerun` names what still failed (null with no rerun).
 * Given the quarantine's text, `quarantineList` is its parse and `quarantined` each
 * listed test's status in the report, or its outcome over `quarantineRuns` (the
 * quarantine step's reports) when they ran it; with none, both are empty.
 * `report` and `rerun` may each be a list (one per shard), joined first. A failed
 * static job (`staticOutcome`) or fewer reports than `shards` on a failed run leaves
 * a failure the tests don't name: never a flake, the job in unnamedJobs.
 * Given `staticOutcome` (the sharded workflow), the failed job is `static` when that
 * job failed, else `test`; without it, the tier's first job (`check` with none).
 * A failed static job whose `staticLog` shows a crash (staticCrash) failed nothing of
 * the branch's: `static` goes in infra.jobs, and the run is `infra` unless its tests
 * failed too (`testOutcome`; without it, a failed test or a missing report), when it
 * is the tests' failure alone (RISA-1541). A static job that was cancelled or skipped finished
 * nothing: `static` goes in infra.jobs, whatever the tests did (RISA-5811).
 * Given `tierCheck` (the durations table with tiers and the file-to-tier map), a green
 * run with a tier over its ceiling stays green, each such tier in time.breaches.
 * `tierCheckOff`, why the tier check didn't run, is time.off ("" when it ran; RISA-2412).
 * @param {{ commit: string, runId: string, tier: string, jobs: string[], outcome: string, staticOutcome?: string, staticLog?: string | null, testOutcome?: string, shards?: number, report?: any, rerun?: any, root?: string, narrowed?: { target: string, files: string[] } | null, forcedFlake?: string | null, quarantine?: string | null, quarantineRuns?: any[], ids?: Parameters<typeof parseQuarantine>[1], tierCheck?: { table: import("./test-times.mjs").Table, map: Record<string, string> } | null, tierCheckOff?: string }} run
 */
export function buildVerdict({
  commit,
  runId,
  tier,
  jobs,
  outcome,
  staticOutcome: statOutcome,
  staticLog,
  testOutcome,
  shards = 0,
  report: reports,
  rerun: reruns,
  root = "",
  narrowed,
  forcedFlake,
  quarantine,
  quarantineRuns = [],
  ids,
  tierCheck,
  tierCheckOff = "",
}) {
  const report = joinReports(reports);
  const rerun = joinReports(reruns);
  const count = Array.isArray(reports) ? reports.filter(Boolean).length : report ? 1 : 0;
  const crash = statOutcome === "failure" ? staticCrash(staticLog) : "";
  const staticUndone = !!crash || statOutcome === "cancelled" || statOutcome === "skipped";
  const testsFailed = testOutcome
    ? testOutcome === "failure"
    : count < shards || failuresOf(report, "test", root).files.length > 0;
  // A crashed static job is read as one that didn't fail: the tests decide the run.
  const staticOutcome = crash ? "success" : statOutcome;
  const job = staticOutcome ? (staticOutcome === "failure" ? "static" : "test") : (jobs[0] ?? "check");
  const base =
    outcome === "success" ? "green" : outcome === "failure" && !(crash && !testsFailed) ? "file" : "infra";
  const found = base === "file" ? failuresOf(report, job, root) : { files: [], tests: [] };
  const unnamed = base === "file" && (!found.tests.length || staticOutcome === "failure" || count < shards);
  const after = base === "file" && rerun ? failuresOf(rerun, job, root) : null;
  const flake = !unnamed && !!after && !after.files.length && isFlake(found, passedOf(rerun, root));
  const breaches = base === "green" && tierCheck ? timeBreaches(report, tierCheck, root) : [];
  const starved =
    base === "file" && tierCheck && Array.isArray(reports)
      ? starvedShards(reports, tierCheck.table, root)
      : [];
  const kind = flake ? "flake" : base;
  // The static job's own fault says why an infra run gave no answer, unless the tests didn't finish either.
  const testsToo = kind === "infra" && !crash && testOutcome !== "success";
  const infraJobs = staticUndone ? ["static", ...(testsToo ? ["test"] : [])] : kind === "infra" ? [job] : [];
  const quarantineList = quarantine == null ? [] : parseQuarantine(quarantine, ids);
  return {
    version: VERDICT_VERSION,
    commit,
    target: narrowed?.target ?? commit,
    runId: String(runId),
    tier,
    ranTier: tier,
    narrowed: !!narrowed,
    narrowedFiles: narrowed?.files ?? [],
    forcedFlake: forcedFlake ?? null,
    kind,
    failed: {
      jobs: base === "file" ? [job] : [],
      files: found.files,
      tests: found.tests.slice(0, MAX_TESTS),
      truncated: found.tests.length > MAX_TESTS,
      unnamedJobs: unnamed ? [job] : [],
    },
    afterRerun: after,
    flaky: flake ? found.tests.map((t) => ({ ...t, brake: false })) : [],
    brake: { jobs: [], tests: [], files: [] },
    infra: {
      jobs: infraJobs,
      notRun: [],
      ...(crash ? { crash } : {}),
    },
    time: { jobs: breaches.length ? ["test"] : [], breaches, off: tierCheckOff },
    starved,
    browser: null,
    secondZone: null,
    quarantined: quarantinedOf(report, quarantineList, root, quarantineRuns),
    quarantineList,
  };
}

const readJson = (/** @type {string | undefined} */ file) => {
  if (!file || !existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    console.error(`write-verdict: ${file} can't be read: ${/** @type {Error} */ (e).message}`);
    return null;
  }
};

/**
 * The reports an input names: a file, a folder (its .json files, by name), or a
 * comma- or newline-separated list of either; a missing or unreadable one is skipped.
 * @param {string | undefined} spec
 */
export function readReports(spec) {
  /** @type {any[]} */ const out = [];
  for (const entry of (spec ?? "").split(/[,\n]/).map((e) => e.trim())) {
    if (!entry || !existsSync(entry)) continue;
    const files = statSync(entry).isDirectory()
      ? readdirSync(entry)
          .filter((f) => f.endsWith(".json"))
          .sort()
          .map((f) => join(entry, f))
      : [entry];
    for (const f of files) {
      const r = readJson(f);
      if (r) out.push(r);
    }
  }
  return out;
}

/**
 * The checkout's quarantine (risa.json's paths.quarantine) and its backlog ids; no
 * config, key or file: no text.
 * @param {string} root
 */
function checkoutQuarantine(root) {
  const file = join(root, "risa.json");
  if (!existsSync(file)) return { text: null };
  const { root: base, config } = loadConfig({ path: file });
  const path = config.paths?.quarantine;
  if (!path || !existsSync(join(base, path))) return { text: null };
  return { text: readFileSync(join(base, path), "utf8"), ids: backlogIds(config) };
}

/**
 * The tier check's input: the checkout's durations table, when it sets tiers, and the
 * file-to-tier map at MAPFILE; else null and why the check doesn't run.
 * @param {string} root
 * @param {string | undefined} mapFile
 */
function tierCheckInput(root, mapFile) {
  const tableFile = join(root, TABLE_FILE);
  const table = readJson(tableFile);
  if (!table?.tiers || !table.files) return { check: null, why: `${TABLE_FILE} sets no tiers` };
  if (!mapFile || !existsSync(mapFile)) return { check: null, why: "no file-to-tier map" };
  try {
    return { check: { table, map: tierMap(readFileSync(mapFile, "utf8"), root) }, why: "" };
  } catch (e) {
    return { check: null, why: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * The writer's run: ENV's inputs (the workflow's, above), a relative path read from CWD
 * (the checkout); writes the verdict file and gives its path and the lines it prints.
 * Tests call it in-process; main runs it as the workflow does.
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [cwd]
 */
export async function writeVerdict(env = process.env, cwd = process.cwd()) {
  const { ciTiers } = await import("./tier-data.mjs");
  const tiers = ciTiers();
  const at = (/** @type {string | undefined} */ p) => (p ? resolve(cwd, p) : p);
  const reports = (/** @type {string | undefined} */ spec) =>
    readReports(
      spec
        ?.split(/[,\n]/)
        .map((e) => e.trim() && at(e.trim()))
        .join(","),
    );
  const tier = tiers.parseCiRef(env.VERDICT_REF ?? "")?.tier ?? tiers.TRUNK_TIER;
  const narrowed = readJson(at(tiers.NARROWED_FILE));
  const quarantine = checkoutQuarantine(cwd);
  const tierInput = tierCheckInput(cwd, at(env.VERDICT_PROJECTS));
  const staticLog = at(env.STATIC_LOG);
  const verdict = buildVerdict({
    commit: env.VERDICT_COMMIT ?? "",
    runId: env.VERDICT_RUN_ID ?? "",
    tier,
    jobs: tiers.jobsFor(tier).jobs,
    outcome: env.CHECK_OUTCOME ?? "",
    staticOutcome: env.STATIC_OUTCOME,
    staticLog: staticLog && existsSync(staticLog) ? readFileSync(staticLog, "utf8") : null,
    testOutcome: env.TEST_OUTCOME,
    shards: Number(env.VERDICT_SHARDS) || 0,
    report: reports(env.VERDICT_REPORT),
    rerun: reports(env.VERDICT_RERUN),
    root: cwd,
    narrowed: narrowed ? { target: narrowed.target, files: narrowed.files ?? [] } : null,
    forcedFlake: readJson(at(tiers.FORCED_FLAKE_FILE))?.check ?? null,
    quarantine: quarantine.text,
    quarantineRuns: reports(env.VERDICT_QUARANTINE),
    ids: quarantine.ids,
    tierCheck: tierInput.check,
    tierCheckOff: tierInput.why,
  });
  const out = resolve(cwd, env.VERDICT_OUT || "verdict.json");
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(verdict, null, 2)}\n`);
  /** @type {string[]} */ const lines = [];
  if (tierInput.why) lines.push(`tier check not run: ${tierInput.why}`);
  for (const b of verdict.time.breaches)
    lines.push(`warning: tier ${b.measure} over its ceiling at ${b.seconds} s`);
  if (verdict.infra.crash) lines.push(`static job crashed (${verdict.infra.crash}): infra, not the branch's`);
  lines.push(
    `verdict: ${verdict.kind} · ${verdict.tier} · ${verdict.commit.slice(0, 8)} -> ${env.VERDICT_OUT || "verdict.json"}`,
  );
  return { out, lines };
}

async function main() {
  for (const line of (await writeVerdict()).lines) console.log(line);
}

if (isMain(import.meta.url)) await main();
