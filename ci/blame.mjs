// Whose failure it is: pure, so `ci blame` and `ci file` (ci.mjs) and the
// tests share it.
//
// A branch's failures are compared with a run on the trunk's tip (the config's
// branches.trunk; "dev" in names and fields). Failing there too is the trunk's;
// passing there is the branch's; a test file the trunk doesn't have is the
// branch's. A trunk result that can't prove either (infra, cut short, a flake on
// the trunk, a quarantined test that didn't pass there, a named test in a file the
// trunk couldn't load) leaves the failure unknown: it is never assigned, and never
// green. The words a user reads name the trunk, passed in by the command (or read
// from the config when a caller passes none), never read at import.
import { dirname } from "node:path";

import { backlogIds, branchKinds } from "../loops/config/config.ts";
import { kindOf } from "./ci-io.mjs";
import { findingKey, keyMark } from "./filing.mjs";
import { isQuarantined } from "./ci-lists.mjs";
import { ciFailureTopic } from "./release.mjs";
import { ciTiers } from "./tier-data.mjs";

/** The config's trunk, read when called. */
const configTrunk = () => branchKinds().trunk;

/**
 * A trunk-brake notice: its item and key. It reads the trunk's name or dev: notices
 * posted before the wording named the trunk say dev.
 * @param {string} trunk
 */
const brakeNoticePattern = (trunk) => {
  const names = [...new Set([trunk, "dev"])].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^(?:${names.join("|")}) brake (${backlogIds().lookupPattern}) \\[ci-key ([^\\]]+)\\]`);
};

const MAX_TITLE = 120;
const MAX_NOTICE = 200;
/** A flake note's cap, as a whole: its test, then its message, then its diff (RISA-1843). */
export const MAX_NOTE = 1500;

/**
 * @typedef {{ job?: string, file?: string, name?: string | null, message?: string, diff?: string, unhandled?: boolean }} Failure
 * @typedef {Failure & { key: string, brake: boolean, absent?: boolean, passedOnTrunk?: boolean }} Placed
 *   `passedOnTrunk`: a named test that passed on the trunk's run in a file the branch didn't touch, left unknown
 * @typedef {{ dev: Placed[], branch: Placed[], unknown: Placed[] }} Split
 */

/** A hung file's message: the verdict has no test message for it. */
export const HUNG_MESSAGE = "hung: still running when its test step's watchdog stopped the run";

/**
 * What a verdict says still fails: named tests, files with no named test, and
 * failed check jobs. `partial` means the list can't be the whole story. `hung`:
 * the files a stopped test step was stuck on (a verdict before them has none).
 * `causes` (job-causes.mjs's jobCauses) explain unnamed jobs (RISA-1624): an
 * unhandled error adds its test file to `files` and its message to `unhandled`
 * (only for a file nothing else names); a setup step's failure goes to `setup`.
 * @param {any} v
 * @param {import("./job-causes.mjs").JobCause[]} [causes]
 */
export function verdictFailures(v, causes = []) {
  const after = v.afterRerun ?? v.failed ?? {};
  /** @type {{ job?: string, file: string, name: string, message?: string }[]} */ const tests =
    after.tests ?? [];
  const named = new Set(tests.map((t) => t.file));
  /** @type {string[]} */ const files = (after.files ?? []).filter(
    (/** @type {string} */ f) => !named.has(f),
  );
  /** @type {Map<string, string>} */ const unhandled = new Map();
  /** @type {{ job: string, step: string }[]} */ const setup = [];
  for (const c of causes) {
    if ("setup" in c) setup.push({ job: c.job, step: c.setup });
    else
      for (const u of c.unhandled) {
        if (named.has(u.file) || (files.includes(u.file) && !unhandled.has(u.file))) continue;
        if (!files.includes(u.file)) files.push(u.file);
        if (!unhandled.has(u.file)) unhandled.set(u.file, u.message);
      }
  }
  const caused = new Set(causes.map((c) => c.job));
  /** @type {string[]} */ const jobs = v.brake?.jobs ?? [];
  // A flake explains a job only when the verdict says the job has no unnamed
  // failure: a job can fail for something else after its flake passed the rerun.
  /** @type {string[] | undefined} */ const unnamedJobs = v.failed?.unnamedJobs;
  const flakeExplains = (/** @type {string} */ job) =>
    !!unnamedJobs &&
    !unnamedJobs.includes(job) &&
    (v.flaky ?? []).some((/** @type {{ job?: string }} */ t) => t.job === job);
  const explained = (/** @type {string} */ job) =>
    jobs.includes(job) ||
    tests.some((t) => t.job === job) ||
    caused.has(job) ||
    files.some(
      (f) =>
        !unhandled.has(f) &&
        job.startsWith(ciTiers().isBrowserCheckFile(f) ? "browser" : ciTiers().fileTier(f)),
    ) ||
    flakeExplains(job);
  const unnamed = (v.failed?.jobs ?? []).some((/** @type {string} */ job) => !explained(job));
  /** @type {string[]} */ const hung = Array.isArray(v.failed?.hung) ? v.failed.hung : [];
  return {
    tests,
    files,
    jobs,
    hung: files.filter((f) => hung.includes(f)),
    unhandled,
    setup,
    partial: !!v.failed?.truncated || !!v.infra?.jobs?.length || unnamed,
  };
}

const higher = (/** @type {string} */ a, /** @type {string} */ b, tiers = ciTiers()) =>
  tiers.TIERS.indexOf(a) >= tiers.TIERS.indexOf(b) ? a : b;

/**
 * The run dev needs: the failed files at their highest tier, or the whole tier
 * when a check job or a browser check failed (a narrowed run has no browser job).
 * A failed check job needs the lowest tier whose jobs list it (the tier data's
 * jobs), the highest tier when none does. Null when dev has nothing to run.
 * @param {ReturnType<typeof verdictFailures>} failures
 * @param {(file: string) => boolean} onDev
 * @param {import("./tier-data.mjs").Tiers} [tiers] the tier data (default: the project's)
 */
export function devRunPlan(failures, onDev, tiers = ciTiers()) {
  const all = [...new Set([...failures.tests.map((t) => t.file), ...failures.files])];
  const files = all.filter(onDev);
  const absent = all.filter((f) => !onDev(f));
  if (!files.length && !failures.jobs.length) return { run: null, absent };
  let tier = /** @type {string} */ (tiers.TIERS[0]);
  for (const f of files) tier = higher(tier, tiers.fileTier(f), tiers);
  for (const job of failures.jobs)
    tier = higher(tier, tiers.jobTier(job) ?? /** @type {string} */ (tiers.TIERS.at(-1)), tiers);
  return {
    run: { tier, files, whole: failures.jobs.length > 0 || files.some(tiers.isBrowserCheckFile) },
    absent,
  };
}

/**
 * Whether a trunk verdict's list can be compared with: not partial, and no job of it
 * failed in its setup step, which ran none of that job's tests (RISA-1624).
 * @param {ReturnType<typeof verdictFailures>} fails
 */
const comparable = (fails) => !fails.partial && !fails.setup.length;

/**
 * Whether a dev verdict can say anything about the planned run.
 * @param {any} dev
 * @param {string} devSha
 * @param {{ tier?: string, files: string[], whole: boolean }} run
 * @param {import("./job-causes.mjs").JobCause[]} [causes] the dev verdict's unnamed jobs' causes
 */
export function devResultUsable(dev, devSha, run, causes = []) {
  if (!dev || !["green", "flake", "file", "brake"].includes(kindOf(dev))) return false;
  if ((dev.target ?? dev.commit) !== devSha || !comparable(verdictFailures(dev, causes))) return false;
  if (run.whole) return !dev.narrowed;
  if (!dev.narrowed) return !!run.tier && devVerdictCovers(dev, devSha, run, causes);
  return run.files.every((f) => (dev.narrowedFiles ?? []).includes(f));
}

/**
 * Whether a whole-tier verdict the trunk already has for its tip covers the planned
 * run, so blame needs no run of its own (RISA-1365): usable as devResultUsable says,
 * not a proof run's, and it ran the plan's tier or higher (`ranTier`, as the gate
 * reads it), so it ran every planned file.
 * @param {any} dev
 * @param {string} devSha
 * @param {{ tier?: string, files: string[], whole: boolean }} run
 * @param {import("./job-causes.mjs").JobCause[]} [causes] the dev verdict's unnamed jobs' causes
 */
export function devVerdictCovers(dev, devSha, run, causes = []) {
  if (!dev || dev.narrowed || dev.forcedFlake || !run.tier) return false;
  if (!["green", "flake", "file", "brake"].includes(kindOf(dev))) return false;
  if ((dev.target ?? dev.commit) !== devSha || !comparable(verdictFailures(dev, causes))) return false;
  const ran = ciTiers().TIERS.indexOf(dev.ranTier ?? dev.tier);
  const needed = ciTiers().TIERS.indexOf(/** @type {any} */ (run.tier));
  return ran >= 0 && needed >= 0 && ran >= needed;
}

/**
 * Split a branch's failures against dev's result.
 * @param {ReturnType<typeof verdictFailures>} failures
 * @param {any} dev null when dev didn't run or can't be read
 * @param {string[]} absent test files dev doesn't have
 * @param {import("./job-causes.mjs").JobCause[]} [devCauses] the dev verdict's unnamed jobs' causes
 * @param {Set<string>} [touched] the files the branch changed against the trunk: a named test
 *   that passes on the trunk's one run, in a file outside them, is unknown, not the branch's
 *   (one clean run can't clear a flake, RISA-1851). Absent, every such test is the branch's.
 * @returns {Split}
 */
export function splitFailures(failures, dev, absent, devCauses = [], touched) {
  /** @type {Split} */ const split = { dev: [], branch: [], unknown: [] };
  const devFails = dev ? verdictFailures(dev, devCauses) : null;
  const braked = (/** @type {Failure} */ f) =>
    !!dev &&
    (f.file
      ? (dev.brake?.files ?? []).includes(f.file) ||
        (dev.brake?.tests ?? []).some(
          (/** @type {Failure} */ t) => t.file === f.file && (!f.name || t.name === f.name),
        )
      : (dev.brake?.jobs ?? []).includes(f.job));
  const flakyOnDev = (/** @type {Failure} */ f) =>
    (dev?.flaky ?? []).some(
      (/** @type {Failure} */ t) => t.file === f.file && (!t.name || !f.name || t.name === f.name),
    );
  const failsOnDev = (/** @type {Failure} */ f) => {
    if (!devFails || !f.file) return false;
    if (!f.name) return devFails.files.includes(f.file);
    return devFails.tests.some((t) => t.file === f.file && t.name === f.name);
  };
  // A skipped quarantined test hasn't passed; a verdict with no list can't say.
  const quarantineUnproven = (/** @type {Failure} */ f) => {
    if (!f.file || !f.name) return false;
    const { file, name } = f;
    if (!Array.isArray(dev?.quarantineList)) return true;
    if (!isQuarantined(dev.quarantineList, file, name)) return false;
    const results = (dev.quarantined ?? []).filter(
      (/** @type {Failure & { status: string }} */ t) => t.file === file && t.name === name,
    );
    return !results.length || results.some((/** @type {{ status: string }} */ t) => t.status !== "passed");
  };
  // Dev failed this file at the other level: a load failure says nothing about an
  // assertion, and a failed assertion says nothing about a branch's load failure.
  const otherLevelOnDev = (/** @type {Failure} */ f) =>
    !!f.file &&
    (f.name ? !!devFails?.files.includes(f.file) : !!devFails?.tests.some((t) => t.file === f.file));
  const notCompared = (/** @type {Failure} */ f) => otherLevelOnDev(f) || quarantineUnproven(f);
  const place = (/** @type {Failure} */ f) => {
    const key = findingKey(f);
    if (f.file && absent.includes(f.file)) split.branch.push({ ...f, key, brake: false, absent: true });
    else if (!dev) split.unknown.push({ ...f, key, brake: false });
    else if (f.unhandled) {
      // An unhandled error is dev's only when dev fails the file too: one clean trunk
      // run can't clear a teardown race, so a pass there leaves it unknown (RISA-1624).
      const onDev =
        !!f.file && (devFails?.files.includes(f.file) || devFails?.tests.some((t) => t.file === f.file));
      (onDev ? split.dev : split.unknown).push({ ...f, key, brake: onDev ? braked(f) : false });
    } else if (f.job && !f.file)
      (devFails?.jobs.includes(f.job) ? split.dev : split.branch).push({ ...f, key, brake: braked(f) });
    else if (failsOnDev(f)) split.dev.push({ ...f, key, brake: braked(f) });
    else if (flakyOnDev(f) || notCompared(f)) split.unknown.push({ ...f, key, brake: false });
    else if (touched && f.file && f.name && !touched.has(f.file))
      split.unknown.push({ ...f, key, brake: false, passedOnTrunk: true });
    else split.branch.push({ ...f, key, brake: false });
  };
  for (const t of failures.tests)
    place({ job: t.job, file: t.file, name: t.name, ...(t.message ? { message: t.message } : {}) });
  for (const file of failures.files) {
    const unhandled = failures.unhandled?.get(file);
    place({
      file,
      name: null,
      ...(unhandled !== undefined
        ? { message: `unhandled: ${unhandled}`, unhandled: true }
        : failures.hung?.includes(file)
          ? { message: HUNG_MESSAGE }
          : {}),
    });
  }
  for (const job of failures.jobs) place({ job });
  return split;
}

/**
 * 0 all dev's, 2 some the branch's, 5 unknown: a definite branch failure outranks the
 * unknown rest. 4 (infra: rerun the failed jobs) when any job failed in its setup step
 * (`setup`: verdictFailures's, RISA-1624), even with every placed failure dev's: that
 * job ran no tests, so the list can't be all of them.
 */
export const blameExit = (
  /** @type {Split} */ s,
  partial = false,
  /** @type {{ job: string, step: string }[]} */ setup = [],
) => (s.branch.length ? 2 : s.unknown.length || partial ? 5 : setup.length ? 4 : 0);

/**
 * The line for a job that failed in its setup step: rerun its failed jobs (RISA-3685).
 * @param {string} job
 * @param {string} step
 * @param {number | string | undefined} runId
 */
export const setupLine = (job, step, runId) =>
  `infra: the ${job} job failed in its setup step (${step}), before any test; rerun its failed jobs: gh run rerun ${runId ?? "<run id>"} --failed`;

/** Vitest's message for a test or a hook past its limit. */
const TIMEOUT = /\b(?:Test|Hook) timed out in \d+ms/;

/**
 * The unknown failures a starved runner explains (RISA-4240): a test or hook timeout in a
 * shard the verdict lists in `starved` (write-verdict.mjs's starvedShards), and an
 * unhandled error in a file that timed out there (a timed-out test's child outliving
 * its temp folder). Each keeps its shard's speed; the rest stay unknown.
 * @param {any} v the branch's verdict
 * @param {Placed[]} unknown
 */
export function starvedFailures(v, unknown) {
  /** @type {{ speed: number, files: string[] }[]} */ const shards = Array.isArray(v?.starved)
    ? v.starved
    : [];
  const speedOf = (/** @type {string | undefined} */ file) =>
    file ? shards.find((s) => s.files?.includes(file))?.speed : undefined;
  const timedOut = (/** @type {Failure} */ f) => TIMEOUT.test(typeof f.message === "string" ? f.message : "");
  const files = new Set(
    unknown.filter((f) => timedOut(f) && speedOf(f.file) !== undefined).map((f) => f.file),
  );
  /** @type {(Placed & { speed: number })[]} */ const starved = [];
  /** @type {Placed[]} */ const rest = [];
  for (const f of unknown) {
    const speed = speedOf(f.file);
    if (speed !== undefined && (timedOut(f) || (f.unhandled && files.has(f.file))))
      starved.push({ ...f, speed });
    else rest.push(f);
  }
  return { starved, rest };
}

/**
 * A starved failure's line: the runner's, with the shard's speed.
 * @param {string} what the failure's label
 * @param {number} speed
 */
export const starvedLine = (what, speed) =>
  `runner: ${what}: timed out in a shard that ran ${speed}x slower than the durations table, every file alike: a starved runner, not the branch's`;

/**
 * The line after a run's starved failures: rerun its failed jobs.
 * @param {number | string | undefined} runId
 */
export const starvedRerunLine = (runId) =>
  `infra: a starved runner; rerun its failed jobs: gh run rerun ${runId ?? "<run id>"} --failed`;

export const label = (/** @type {Failure} */ f) =>
  f.file ? `${f.file}${f.name ? `: ${f.name}` : ""}` : `the ${f.job} job`;

/** A failure's message on one line (the verdict already capped it), or "" with none. */
export const messageLine = (/** @type {Failure} */ f) =>
  typeof f.message === "string" ? f.message.replace(/\s+/g, " ").trim() : "";

/** A note's ending that quotes the failure's message, or "" with none. */
const messageNote = (/** @type {Failure} */ f) => {
  const line = messageLine(f);
  return line ? ` First failure: ${line}` : "";
};

/**
 * A flake's note: its test's file and full name first, then what it says, its message
 * and its assertion diff, capped as a whole. Over the cap the diff's tail goes first,
 * then the message's, never the test's name, and a cut line says how much and where the
 * whole failure is (RISA-1843).
 * @param {Failure} f
 * @param {string} says the note's words after the name, through "found by …."
 * @param {string} [url] the run
 */
export function flakeNote(f, says, url) {
  const head = `${label(f)}: ${says}`;
  const message = messageLine(f);
  const diff = typeof f.diff === "string" ? f.diff.replace(/\s+/g, " ").trim() : "";
  const parts = [message ? ` First failure: ${message}` : "", diff ? ` Diff: ${diff}` : ""];
  const whole = head + parts.join("");
  if (whole.length <= MAX_NOTE) return whole;
  const cutLine = (/** @type {number} */ n) =>
    ` … (cut ${n} characters; the whole failure is in ${url ?? "the run's log"})`;
  // The cut line's length depends on the count it names: reserve for the longest count.
  let room = MAX_NOTE - head.length - cutLine(whole.length).length;
  const kept = parts.map((part) => {
    const take = Math.max(0, Math.min(part.length, room));
    room -= take;
    return part.slice(0, take);
  });
  const cut = whole.length - head.length - kept.join("").length;
  return `${head}${kept.join("").trimEnd()}${cutLine(cut)}`;
}

/** A backlog title is one line and can't hold the heading's separator. */
const title = (/** @type {string} */ text) => {
  const line = text.replace(/\s+/g, " ").replaceAll("·", "-").trim();
  return line.length > MAX_TITLE ? `${line.slice(0, MAX_TITLE - 1)}…` : line;
};

/**
 * One finding per trunk failure, in the config's CI failure topic (release.mjs's ciFailureTopic).
 * @param {Placed[]} failures
 * @param {{ branch: string, url?: string, topic?: string, trunk?: string }} from
 */
export const devFindings = (failures, { branch, url, topic, trunk }) => {
  if (!failures.length) return [];
  const prd = topic ?? ciFailureTopic();
  const on = trunk ?? configTrunk();
  return failures.map((f) => ({
    key: f.key,
    title: title(`CI: ${label(f)} fails on ${on}`),
    prd,
    note: `Fails on ${on} too${f.brake ? " (a brake)" : ""}; found by ${branch}${url ? ` in ${url}` : ""}.${messageNote(f)}`,
    quarantine: null,
  }));
};

/**
 * The board's line for a trunk brake.
 * @param {string} id
 * @param {Placed} f
 * @param {string} [trunk] the config's when not given
 */
export function brakeNotice(id, f, trunk = configTrunk()) {
  const text = `${trunk} brake ${id} ${keyMark(f.key)}: ${label(f)}`.replace(/\s+/g, " ");
  return text.length > MAX_NOTICE ? `${text.slice(0, MAX_NOTICE - 1)}…` : text;
}

/**
 * The key a trunk-brake notice carries (worded with the trunk's name or dev), or
 * null for any other notice.
 * @param {string} text
 * @param {string} [trunk] the config's when not given
 */
export const noticeKey = (text, trunk = configTrunk()) => parseBrakeNotice(text, trunk)?.key ?? null;

/**
 * A trunk-brake notice's item (normalized), key and label (worded with the trunk's
 * name or dev), or null for any other notice.
 * @param {string} text
 * @param {string} [trunk] the config's when not given
 */
export function parseBrakeNotice(text, trunk = configTrunk()) {
  const m = brakeNoticePattern(trunk).exec(text);
  if (!m) return null;
  const label = text.slice(m[0].length).replace(/^: /, "");
  return {
    id: backlogIds().normalize(/** @type {string} */ (m[1])),
    key: /** @type {string} */ (m[2]),
    label,
  };
}

/**
 * The job or test file a notice names: a job from its key, a file from its label
 * (the text before a test's name). Null when the label can't name it: cut short,
 * or a whole file whose key isn't the label's.
 * @param {{ key: string, label: string }} notice
 * @returns {{ job: string } | { file: string } | null}
 */
function noticeTarget({ key, label }) {
  if (key.startsWith("job-")) return { job: key.slice("job-".length) };
  const at = label.indexOf(": ");
  if (at > 0) return { file: label.slice(0, at) };
  return label && findingKey({ file: label, name: null }) === key ? { file: label } : null;
}

/**
 * Whether a notice's test is on the verdict's quarantine list and has no passing
 * result there: skipped, or failed in the quarantine step (RISA-1156). The name
 * comes from the list, matched by the notice's key, so a label cut short can't
 * hide it.
 * @param {any} v
 * @param {string} file
 * @param {string} key
 */
function quarantinedUnpassed(v, file, key) {
  /** @type {{ file: string, name: string }[]} */ const list = Array.isArray(v.quarantineList)
    ? v.quarantineList
    : [];
  return list.some((e) => {
    if (findingKey({ file, name: e.name }) !== key || !isQuarantined([e], file, e.name)) return false;
    const results = (v.quarantined ?? []).filter(
      (/** @type {{ file?: string, name?: string }} */ t) => t.file === file && t.name === e.name,
    );
    return !results.length || results.some((/** @type {{ status?: string }} */ t) => t.status !== "passed");
  });
}

/**
 * Whether a verdict ran a job or test file and passed it: a narrowed run only its
 * files, a whole run every job and file up to the tier it reached. A flake, a
 * quarantined test that didn't pass (a listed test needs its own passing result),
 * or a brake on it isn't a pass.
 * @param {any} v
 * @param {ReturnType<typeof verdictFailures>} fails
 * @param {{ job: string } | { file: string }} target
 * @param {string} key the notice's key
 */
function ranAndPassed(v, fails, target, key) {
  const tiers = ciTiers();
  const reached = v.ranTier ?? v.tier;
  if (!tiers.isTier(reached) || v.notBuilt?.length) return false;
  if ("job" in target) {
    const { job } = target;
    return (
      !v.narrowed &&
      tiers.jobsFor(reached).jobs.includes(job) &&
      !fails.jobs.includes(job) &&
      !(v.failed?.jobs ?? []).includes(job)
    );
  }
  const { file } = target;
  /** @type {string} */ let tier;
  try {
    tier = tiers.fileTier(file);
  } catch {
    return false;
  }
  const ran = v.narrowed
    ? (v.narrowedFiles ?? []).includes(file)
    : tiers.TIERS.indexOf(reached) >= tiers.TIERS.indexOf(tier);
  const on = (/** @type {{ file?: string }} */ t) => t.file === file;
  return (
    ran &&
    !fails.files.includes(file) &&
    !fails.tests.some(on) &&
    !(v.flaky ?? []).some(on) &&
    !(v.quarantined ?? []).some(
      (/** @type {{ file?: string, status?: string }} */ t) => on(t) && t.status !== "passed",
    ) &&
    !quarantinedUnpassed(v, file, key) &&
    !(v.brake?.files ?? []).includes(file) &&
    !(v.brake?.tests ?? []).some(on)
  );
}

/**
 * Whether a trunk verdict clears a live brake notice (RISA-1113): the notice's
 * item has a commit, the verdict ran the notice's job or file and passed it, and
 * the commit is on the tip the verdict ran (its target: a narrowed run's is the
 * trunk's tip). A verdict that can't prove a pass (infra, partial, a proof run)
 * clears nothing. `onTip` is asked last, and only then.
 * @param {{ text: string }} notice
 * @param {{ commit?: string | null, verdict: any, onTip: (commit: string, tip: string) => boolean, trunk?: string }} at
 */
export function clearsBrakeNotice(notice, { commit, verdict, onTip, trunk = configTrunk() }) {
  const parsed = parseBrakeNotice(notice.text, trunk);
  if (!parsed || !commit || !verdict || verdict.forcedFlake) return false;
  if (!["green", "flake", "file", "brake"].includes(kindOf(verdict))) return false;
  const fails = verdictFailures(verdict);
  if (fails.partial) return false;
  const target = noticeTarget(parsed);
  if (!target || !ranAndPassed(verdict, fails, target, parsed.key)) return false;
  const tip = verdict.target ?? verdict.commit;
  return typeof tip === "string" && !!tip && onTip(commit, tip);
}

/** The flake topic with no config key and neither fallback in the registry. */
export const DEFAULT_FLAKE_TOPIC = "fixes-tooling";

/**
 * The topic CI flakes are filed under: the config's backlog.flakeTopic, else the first
 * of fixes-test, fixes-tooling with a registry row, else fixes-tooling (RISA-1875).
 * @param {string | undefined | null} key the config's backlog.flakeTopic
 * @param {string[]} topics the registry's topics
 */
export const flakeTopicFor = (key, topics) =>
  key || ["fixes-test", DEFAULT_FLAKE_TOPIC].find((t) => topics.includes(t)) || DEFAULT_FLAKE_TOPIC;

/**
 * Sort a verdict's flakes: a file the branch touched is the branch's and nothing
 * is written; a brake-list flake or a whole-file flake is filed with no entry;
 * the rest are filed and quarantined, each finding in `topic` (flakeTopicFor's).
 * @param {{ job?: string, file: string, name: string | null, brake?: boolean, message?: string, diff?: string }[]} flaky
 * @param {string[]} touched
 * @param {{ branch: string, url?: string, topic?: string }} from
 */
export function sortFlakes(flaky, touched, { branch, url, topic = DEFAULT_FLAKE_TOPIC }) {
  /** @type {typeof flaky} */ const branchFlakes = [];
  const findings = new Map();
  for (const t of flaky) {
    if (touched.includes(t.file)) {
      branchFlakes.push(t);
      continue;
    }
    const key = findingKey(t);
    if (findings.has(key)) continue;
    const listed = !t.brake && !!t.name;
    findings.set(key, {
      key,
      title: title(`CI flake: ${label(t)}`),
      prd: topic,
      note: flakeNote(
        t,
        `flaked (passed on its rerun)${t.brake ? "; on the brake list, so not quarantined" : ""}${
          ciTiers().isBrowserCheckFile(t.file)
            ? "; a browser check is filed, never quarantined"
            : t.name
              ? ""
              : "; a whole-file flake can't be quarantined by name"
        }; found by ${branch}${url ? ` in ${url}` : ""}.`,
        url,
      ),
      quarantine: listed ? { file: t.file, name: /** @type {string} */ (t.name) } : null,
    });
  }
  return { branch: branchFlakes, findings: [...findings.values()] };
}

/**
 * The slices whose merges changed a test's directory.
 * @param {{ subject: string, files: string[] }[]} merges
 * @param {string} file
 */
export function slicesNear(merges, file) {
  const dir = `${dirname(file)}/`;
  const slices = new Set();
  for (const m of merges) {
    const n = /\(slice (\d+)/.exec(m.subject)?.[1];
    if (n && m.files.some((f) => f.startsWith(dir))) slices.add(Number(n));
  }
  return [...slices].sort((a, b) => a - b);
}

/**
 * The module a failure's message says can't be found ("Cannot find module",
 * Node's ERR_MODULE_NOT_FOUND, Vite's "Failed to load url"), as its last path
 * part, or null for any other failure.
 * @param {Failure} f
 */
export function missingModule(f) {
  const text = typeof f.message === "string" ? f.message : "";
  const m =
    /Cannot find (?:module|package) ['"`]([^'"`]+)['"`]/.exec(text) ??
    /ERR_MODULE_NOT_FOUND[^'"`]*['"`]([^'"`]+)['"`]/.exec(text) ??
    /Failed to load url (\S+)/.exec(text);
  if (!m) return null;
  const spec = (m[1] ?? "").replace(/[?#].*$/, "");
  const base = spec.startsWith("@") ? spec : (spec.split("/").filter(Boolean).at(-1) ?? "");
  return base || null;
}

/** A module path's last part, and without its extension (an import may leave it off). */
const moduleNames = (/** @type {string} */ path) => {
  const base = path.split("/").filter(Boolean).at(-1) ?? "";
  return new Set([base, base.replace(/\.[cm]?[jt]sx?$/, "")]);
};

/** The module specifiers an added line imports. */
const importsIn = (/** @type {string} */ line) =>
  [...line.matchAll(/(?:\bfrom|\bimport|\brequire)\s*\(?\s*["'`]([^"'`]+)["'`]/g)].map((m) => m[1] ?? "");

/**
 * The repo paths a failure's message and diff name (a repo-wide guard names its
 * culprits there, RISA-3728): tokens with a `/` and a file extension, a leading `./`
 * and a trailing `:line[:col]` dropped, never an absolute path, nor the failure's own file.
 * @param {Failure} f
 */
export function namedPaths(f) {
  const text = [f.message, f.diff].filter((t) => typeof t === "string").join("\n");
  const paths = new Set();
  for (const m of text.matchAll(/(?<![\w./@-])(?:\.\/)?((?:[\w@-][\w.@-]*\/)+[\w.@-]*\.[A-Za-z0-9]+)/g))
    if (m[1] && m[1] !== f.file) paths.add(m[1]);
  return [...paths];
}

/**
 * The slices a branch failure is blamed on, and why. A missing module goes to the
 * slices whose merges added it or an import of it (`added`: the files a merge
 * added; `lines`: the lines it added). Failing that, a failure whose message or diff
 * names repo paths (namedPaths) goes to the slices whose merges added one, else to
 * those that changed one (`files`). Only when none did, as for any other failure,
 * to the slices that changed the test's directory (slicesNear).
 * @param {{ subject: string, files: string[], added?: string[], lines?: string[] }[]} merges
 * @param {Failure} f
 * @returns {{ slices: number[], why: string | null }}
 */
export function blameSlices(merges, f) {
  const missing = missingModule(f);
  if (missing) {
    const names = moduleNames(missing);
    const named = (/** @type {string} */ p) => [...moduleNames(p)].some((n) => names.has(n));
    /** @type {Set<number>} */ const adders = new Set();
    let importOnly = true;
    for (const m of merges) {
      const n = /\(slice (\d+)/.exec(m.subject)?.[1];
      if (!n) continue;
      const addedFile = (m.added ?? []).some(named);
      const addedImport = (m.lines ?? []).some((l) => importsIn(l).some(named));
      if (addedFile || addedImport) adders.add(Number(n));
      if (addedFile) importOnly = false;
    }
    if (adders.size)
      return {
        slices: [...adders].sort((a, b) => a - b),
        why: `added ${importOnly ? "the import of " : ""}${missing}, which can't be found`,
      };
  }
  const paths = namedPaths(f);
  for (const [verb, of] of /** @type {const} */ ([
    ["added", (/** @type {{ files: string[], added?: string[] }} */ m) => m.added ?? []],
    ["changed", (/** @type {{ files: string[], added?: string[] }} */ m) => m.files],
  ])) {
    /** @type {Set<number>} */ const slices = new Set();
    /** @type {Set<string>} */ const hit = new Set();
    for (const m of merges) {
      const n = /\(slice (\d+)/.exec(m.subject)?.[1];
      if (!n) continue;
      const touched = paths.filter((p) => of(m).includes(p));
      if (!touched.length) continue;
      slices.add(Number(n));
      for (const p of touched) hit.add(p);
    }
    if (slices.size)
      return {
        slices: [...slices].sort((a, b) => a - b),
        why: `${verb} ${paths.filter((p) => hit.has(p)).join(", ")}, which the failure names`,
      };
  }
  return { slices: f.file ? slicesNear(merges, f.file) : [], why: null };
}
