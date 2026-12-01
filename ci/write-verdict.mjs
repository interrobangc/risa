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
//   VERDICT_SHARDS   the number of test shards: fewer reports than that on a failed
//                    run (a shard that died before its report) is never a flake
//   VERDICT_REPORT   vitest's JSON reports (vitest.config.mjs writes each under
//                    RISA_CI_REPORT), one per shard: a file, a folder of them, or a
//                    list of either (comma- or newline-separated); they are joined
//   VERDICT_RERUN    the reports of each shard's one rerun of its failed test files,
//                    read the same way (none when the check passed or named no failed
//                    test): every failed test passing there makes the run a flake
// And from the checkout (the run's cwd): the quarantine, the file risa.json's
// paths.quarantine names (loops/test-quarantine.mjs skips its tests). Its parse is the
// verdict's quarantineList, each listed test's status in the report its quarantined
// (`skipped` for one the setup skipped); no key or no file leaves both empty.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { backlogIds, loadConfig } from "../loops/config.mjs";
import { isMain } from "../loops/is-main.mjs";

import { parseQuarantine } from "./ci-lists.mjs";
import { VERDICT_VERSION } from "./ci-runs.mjs";

/** Failed tests named before the rest are left to the run's log. */
export const MAX_TESTS = 50;

/**
 * The failed files and tests in vitest's JSON report, paths relative to `root`.
 * @param {any} report
 * @param {string} job
 * @param {string} root
 */
export function failuresOf(report, job, root) {
  /** @type {string[]} */ const files = [];
  /** @type {{ job: string, file: string, name: string }[]} */ const tests = [];
  for (const result of report?.testResults ?? []) {
    const name = String(result.name ?? "");
    const file = isAbsolute(name) ? relative(root, name) : name;
    const failed = (result.assertionResults ?? []).filter((/** @type {any} */ a) => a.status === "failed");
    if (result.status !== "failed" && !failed.length) continue;
    files.push(file);
    for (const a of failed) tests.push({ job, file, name: String(a.fullName ?? a.title ?? "") });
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
 * blame reads them; a listed test the report doesn't name has none.
 * @param {any} report
 * @param {{ file: string, name: string }[]} list
 * @param {string} root
 */
function quarantinedOf(report, list, root) {
  /** @type {{ file: string, name: string, status: string }[]} */ const out = [];
  if (!list.length) return out;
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
 * A run's verdict: green when the check passed, `file` when it failed (with the
 * failing tests the report names), infra when it never ran. Given the rerun's
 * report, a failure whose every failed test passed there is a `flake`, those
 * tests in `flaky`; `afterRerun` names what still failed (null with no rerun).
 * Given the quarantine's text, `quarantineList` is its parse and `quarantined` each
 * listed test's status in the report; with none, both are empty.
 * `report` and `rerun` may each be a list (one per shard), joined first. A failed
 * static job (`staticOutcome`) or fewer reports than `shards` on a failed run leaves
 * a failure the tests don't name: never a flake, the job in unnamedJobs.
 * Given `staticOutcome` (the sharded workflow), the failed job is `static` when that
 * job failed, else `test`; without it, the tier's first job (`check` with none).
 * @param {{ commit: string, runId: string, tier: string, jobs: string[], outcome: string, staticOutcome?: string, shards?: number, report?: any, rerun?: any, root?: string, narrowed?: { target: string, files: string[] } | null, forcedFlake?: string | null, quarantine?: string | null, ids?: Parameters<typeof parseQuarantine>[1] }} run
 */
export function buildVerdict({
  commit,
  runId,
  tier,
  jobs,
  outcome,
  staticOutcome,
  shards = 0,
  report: reports,
  rerun: reruns,
  root = "",
  narrowed,
  forcedFlake,
  quarantine,
  ids,
}) {
  const job = staticOutcome ? (staticOutcome === "failure" ? "static" : "test") : (jobs[0] ?? "check");
  const report = joinReports(reports);
  const rerun = joinReports(reruns);
  const count = Array.isArray(reports) ? reports.filter(Boolean).length : report ? 1 : 0;
  const base = outcome === "success" ? "green" : outcome === "failure" ? "file" : "infra";
  const found = base === "file" ? failuresOf(report, job, root) : { files: [], tests: [] };
  const unnamed = base === "file" && (!found.tests.length || staticOutcome === "failure" || count < shards);
  const after = base === "file" && rerun ? failuresOf(rerun, job, root) : null;
  const flake = !unnamed && !!after && !after.files.length && isFlake(found, passedOf(rerun, root));
  const kind = flake ? "flake" : base;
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
    infra: { jobs: kind === "infra" ? [job] : [], notRun: [] },
    time: { jobs: [], breaches: [] },
    browser: null,
    secondZone: null,
    quarantined: quarantinedOf(report, quarantineList, root),
    quarantineList,
  };
}

const readJson = (/** @type {string | undefined} */ file) => {
  if (!file || !existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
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

async function main() {
  const { ciTiers } = await import("./tier-data.mjs");
  const tiers = ciTiers();
  const env = process.env;
  const tier = tiers.parseCiRef(env.VERDICT_REF ?? "")?.tier ?? tiers.TRUNK_TIER;
  const narrowed = readJson(tiers.NARROWED_FILE);
  const quarantine = checkoutQuarantine(process.cwd());
  const verdict = buildVerdict({
    commit: env.VERDICT_COMMIT ?? "",
    runId: env.VERDICT_RUN_ID ?? "",
    tier,
    jobs: tiers.jobsFor(tier).jobs,
    outcome: env.CHECK_OUTCOME ?? "",
    staticOutcome: env.STATIC_OUTCOME,
    shards: Number(env.VERDICT_SHARDS) || 0,
    report: readReports(env.VERDICT_REPORT),
    rerun: readReports(env.VERDICT_RERUN),
    root: process.cwd(),
    narrowed: narrowed ? { target: narrowed.target, files: narrowed.files ?? [] } : null,
    forcedFlake: readJson(tiers.FORCED_FLAKE_FILE)?.check ?? null,
    quarantine: quarantine.text,
    ids: quarantine.ids,
  });
  const out = env.VERDICT_OUT || "verdict.json";
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(verdict, null, 2)}\n`);
  console.log(`verdict: ${verdict.kind} · ${verdict.tier} · ${verdict.commit.slice(0, 8)} -> ${out}`);
}

if (isMain(import.meta.url)) await main();
