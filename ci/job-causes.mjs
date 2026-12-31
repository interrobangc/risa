// job-causes.mjs: part of `ci` (ci.mjs has the map). Why a verdict's unnamed jobs
// failed (RISA-1624): a job that failed with no named test is read from GitHub, once
// per run. Its first failed step a setup step (`Set up job`, `Initialize containers`, or
// an action, which gh names `Run <owner>/<repo>@<ref>`) is a setup cause, the run's infra
// (readInfra: the wait and the gate read such a verdict as infra); otherwise the
// unhandled errors vitest printed after its tests, each with the test file it came
// from. A failed gh call, or a log with nothing parsed, gives no cause: the job stays
// unexplained, and blame calls the verdict partial as before. JavaScript, not
// TypeScript: ci/ runs from a project's node_modules, where Node strips no types.
import { MAX_MESSAGE, failsUnnamed } from "./verdict-shape.mjs";

/**
 * @typedef {import("./ci-io.mjs").Io} Io
 * @typedef {{ file: string, message: string }} Unhandled
 * @typedef {{ job: string, setup: string } | { job: string, unhandled: Unhandled[] }} JobCause
 * @typedef {{ name?: string, conclusion?: string | null, number?: number }} GhStep
 * @typedef {{ databaseId?: number, name?: string, conclusion?: string | null, steps?: GhStep[] }} GhJob
 */

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, "g");
/** gh's `--log-failed` prefix (`<job>\t<step>\t`) and the runner's timestamp. */
const PREFIX = /^(?:[^\t\n]*\t[^\t\n]*\t)?\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z ?/;
const BLOCK = /\bUnhandled (?:Rejection|Error)\b/;
const SECTION = /\bUnhandled Errors\b/;
const ORIGIN = /This error originated in "([^"]+)" test file/;
const RULE = /^[\s⎯]+$/;

const cap = (/** @type {string} */ text) =>
  text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE - 1)}…` : text;

/**
 * The unhandled errors in vitest's "Unhandled Errors" section of a job's log: each
 * block's first error line and the test file it originated in, ANSI codes and the
 * log's prefixes stripped. A block naming no test file is left out; no section, [].
 * @param {string} text
 * @returns {Unhandled[]}
 */
export function parseUnhandled(text) {
  const lines = text.split(/\r?\n/).map((l) => l.replace(ANSI, "").replace(PREFIX, "").trimEnd());
  const start = lines.findIndex((l) => SECTION.test(l));
  if (start < 0) return [];
  /** @type {Unhandled[]} */ const found = [];
  /** @type {string | null} */ let message = null;
  let inBlock = false;
  for (const line of lines.slice(start + 1)) {
    if (BLOCK.test(line) && !SECTION.test(line)) {
      inBlock = true;
      message = null;
      continue;
    }
    if (!inBlock) continue;
    if (message === null) {
      if (line.trim() && !RULE.test(line)) message = cap(line.trim());
      continue;
    }
    const origin = ORIGIN.exec(line);
    if (origin?.[1]) {
      found.push({ file: origin[1], message });
      inBlock = false;
    }
  }
  return found;
}

/** A setup step: the runner's own (`Initialize containers` pulls the services' images), or an action (gh names it `Run <owner>/<repo>@<ref>`). */
const isSetupStep = (/** @type {string} */ name) =>
  name === "Set up job" || name === "Initialize containers" || /^Run [\w.-]+\/[\w./-]+@\S+$/.test(name);

/** Whether a GitHub job is one of a verdict job's: its name, or a matrix's `<job> (…)`. */
const matches = (/** @type {string} */ job, /** @type {string} */ name) =>
  name === job || name.startsWith(`${job} (`);

const failed = (/** @type {{ conclusion?: string | null }} */ j) => j.conclusion === "failure";

/** The setup step (ISSETUP) a GitHub job died in: its first step that DIED (failed), or null. */
function setupStepOf(
  /** @type {GhJob} */ gh,
  /** @type {(s: GhStep) => boolean} */ died = failed,
  /** @type {(name: string) => boolean} */ isSetup = isSetupStep,
) {
  const steps = [...(gh.steps ?? [])].sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
  const step = steps.find(died)?.name;
  return step && isSetup(step) ? step : null;
}

/** A run's jobs (`gh run view <run> --json jobs`); [] when they can't be read. @returns {GhJob[]} */
function jobsOfRun(/** @type {Io} */ io, /** @type {number | string} */ runId) {
  const view = io.gh(["run", "view", String(runId), "--json", "jobs"]);
  if (!view.ok) return [];
  try {
    const parsed = JSON.parse(view.out);
    return Array.isArray(parsed?.jobs) ? parsed.jobs : [];
  } catch {
    // fallback: an unreadable jobs list gives no cause; the verdict stays as it was.
    return [];
  }
}

/** Conclusions of a job that failed nothing. */
const PASSED = ["success", "skipped", "neutral"];

/**
 * A finished run's verdict as the wait and the gate read it (RISA-4199): a failed one that
 * names no test or file, every job of its run that didn't pass having failed in a setup
 * step, is infra, those jobs named. Every job of the run is asked, not the verdict's own,
 * which names `static` alone when a shard failed beside it. One cut short or failed
 * anywhere else, or a failed gh call, leaves the verdict as it is. Only an unnamed
 * failure calls GitHub.
 * @param {Io} io
 * @param {any} v
 * @param {number | string} runId
 */
export function readInfra(io, v, runId) {
  if (!failsUnnamed(v)) return v;
  const down = jobsOfRun(io, runId).filter((j) => !PASSED.includes(j.conclusion ?? ""));
  if (!down.length || !down.every((j) => failed(j) && setupStepOf(j))) return v;
  return {
    ...v,
    kind: "infra",
    failed: { ...v.failed, jobs: [], unnamedJobs: [] },
    infra: { ...v.infra, jobs: down.map((j) => `${j.name ?? "a job"} (in ${setupStepOf(j)})`) },
  };
}

/** A project's own setup action (`Run ./.github/actions/setup`): a hang there is no test's. Its failure
 * may be the branch's doing, so only a job cut at its limit reads it as setup. */
const LOCAL_SETUP = /^Run \.\/(?:[\w.-]+\/)*[\w-]*setup[\w-]*$/i;

const TIME_LIMIT = /exceeded the maximum execution time/i;

/** GitHub's own notes on a job (its annotations); "" when they can't be read. */
function notesOn(/** @type {Io} */ io, /** @type {GhJob} */ gh) {
  if (gh.databaseId === undefined) return "";
  const said = io.gh(["api", `repos/{owner}/{repo}/check-runs/${gh.databaseId}/annotations`]);
  return said.ok ? said.out : "";
}

/** Whether GitHub says it cut this job at its time limit, not a person or a newer run. */
const hitTimeLimit = (/** @type {Io} */ io, /** @type {GhJob} */ gh) => TIME_LIMIT.test(notesOn(io, gh));

const BILLING = /\bjob was not started because\b.*\b(?:payments?\b.*\bfailed|spending limit)\b/i;

/**
 * Whether GitHub started none of a finished run's jobs that didn't pass because the account can't pay for them
 * (a private project's free minutes are used up; RISA-6077): each failed without a step, and GitHub's note on it
 * says so. False when it can't say.
 * @param {Io} io
 * @param {number | string} runId
 */
export function refusedForBilling(io, runId) {
  const down = jobsOfRun(io, runId).filter((j) => !PASSED.includes(j.conclusion ?? ""));
  if (!down.length || !down.every((j) => failed(j) && !j.steps?.length && j.databaseId !== undefined))
    return false;
  return down.every((j) => BILLING.test(notesOn(io, j)));
}

/**
 * A cancelled run's jobs that hung in a setup step up to their time limit (RISA-4589), each as
 * `<job> (in <step>)`: that run is infra. Null when any job that didn't pass was cut or failed anywhere
 * else, when none hit its limit (a person's cancel, a newer run's), or when GitHub can't say.
 * @param {Io} io
 * @param {number | string} runId
 * @returns {string[] | null}
 */
export function hungInSetup(io, runId) {
  const down = jobsOfRun(io, runId).filter((j) => !PASSED.includes(j.conclusion ?? ""));
  const at = down.map((j) =>
    failed(j)
      ? setupStepOf(j)
      : setupStepOf(
          j,
          (s) => failed(s) || s.conclusion === "cancelled",
          (name) => isSetupStep(name) || LOCAL_SETUP.test(name),
        ),
  );
  if (!down.length || at.some((step) => step === null)) return null;
  if (!down.some((j) => j.conclusion === "cancelled" && hitTimeLimit(io, j))) return null;
  return down.map((j, i) => `${j.name ?? "a job"} (in ${at[i]})`);
}

/**
 * One failed GitHub job's cause, or null when GitHub can't say.
 * @param {Io} io
 * @param {number | string} runId
 * @param {string} job
 * @param {GhJob} gh
 * @returns {JobCause | null}
 */
function causeOf(io, runId, job, gh) {
  const step = setupStepOf(gh);
  if (step) return { job, setup: step };
  if (gh.databaseId === undefined) return null;
  const log = io.gh(["run", "view", String(runId), "--job", String(gh.databaseId), "--log-failed"]);
  if (!log.ok) return null;
  const unhandled = parseUnhandled(log.out);
  return unhandled.length ? { job, unhandled } : null;
}

/**
 * Why each of a verdict's unnamed jobs failed, read from the run's jobs once
 * (`gh run view <run> --json jobs`): one cause per failed GitHub job it matches. A
 * verdict job is given causes only when every failed job it matches has one, so a
 * shard with no reason keeps it unexplained. A failed gh call gives none.
 * @param {Io} io
 * @param {number | string} runId
 * @param {string[]} jobs
 * @returns {JobCause[]}
 */
export function jobCauses(io, runId, jobs) {
  if (!jobs.length || runId === undefined || runId === null || runId === "") return [];
  const ghJobs = jobsOfRun(io, runId);
  /** @type {JobCause[]} */ const causes = [];
  for (const job of jobs) {
    const matched = ghJobs.filter((j) => failed(j) && matches(job, j.name ?? ""));
    if (!matched.length) continue;
    const found = matched.map((j) => causeOf(io, runId, job, j));
    if (found.every((c) => c !== null)) causes.push(.../** @type {JobCause[]} */ (found));
  }
  return causes;
}
