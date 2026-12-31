// ci-file.mjs: part of `ci` (ci.mjs has the map). Filing in the
// backlog: `ci file` (a verdict's flakes) and `ci zone-file` (a release verdict's
// second-zone failures; the release gate files through fileZoneVerdict), and the trunk's failures
// blame found (fileTrunkFailures).
import { failureLabel, logFailure, trunkBranch } from "./ci-blame.mjs";
import { EXIT } from "./ci-io.mjs";
import { findVerdict, readVerdict, unknown } from "./ci-runs.mjs";
import { checkLines } from "./filing.mjs";
import { devFindings, reachedNote, sortFlakes } from "./findings.mjs";
import { zoneFindings } from "./release.mjs";
import { testReach } from "./test-reach.mjs";

/**
 * @typedef {import("./backlog-calls.mjs").FilingIo} FilingIo
 * @typedef {import("./ci-io.mjs").Run} Run
 */

/**
 * Blame's `file` (ci-blame.mjs): file the trunk's failures of a split. What can't be filed is a
 * warning; the filed ids come back by the failure's key.
 */
export function fileTrunkFailures(
  /** @type {FilingIo} */ io,
  /** @type {import("./blame.mjs").Split} */ split,
  /** @type {{ branch: string, trunk: string, url?: string }} */ from,
) {
  /** @type {Map<string, string>} */ const ids = new Map();
  if (split.dev.length) {
    let findings = null;
    try {
      findings = devFindings(split.dev, from);
    } catch (e) {
      io.log(`warning: ${from.trunk}'s failures are not filed: ${e instanceof Error ? e.message : e}`);
    }
    const out = findings && (io.fileFindings?.(findings, false) ?? null);
    if (findings && !out) io.log(`warning: could not file ${from.trunk}'s failures in the backlog`);
    for (const f of out?.filed ?? []) ids.set(f.key, f.id);
    for (const line of checkLines(out)) io.log(line);
  }
  return ids;
}

/**
 * `ci file`: file a verdict's flakes: the given run's, else the commit's latest. The
 * landing passes --run and --base (the trunk before its merge), since after the merge the
 * branch's diff is empty, and --no-push on a local landing. A list of runs (1,2: a
 * recheck and the verdict it carried) files each one's; the worst exit wins. The
 * branch's diff is against the config's trunk (branches.trunk), read once here.
 * @param {{ branch: string, sha: string, base?: string | null, runId?: string | null, noPush?: boolean }} request
 * @param {FilingIo} io
 */
export function fileFlakes({ runId = null, ...given }, io) {
  const request = { ...given, trunk: trunkBranch() };
  if (!runId?.includes(",")) return fileRunFlakes({ ...request, runId }, io);
  let code = EXIT.green;
  for (const id of runId.split(",")) code = Math.max(code, fileRunFlakes({ ...request, runId: id }, io));
  return code;
}

/**
 * One run's flakes (fileFlakes).
 * @param {{ branch: string, sha: string, trunk: string, base?: string | null, runId?: string | null, noPush?: boolean }} request
 * @param {FilingIo} io
 */
function fileRunFlakes({ branch, sha, trunk, base = null, runId = null, noPush = false }, io) {
  const given = runId ? readVerdict(io, Number(runId)) : null;
  if (runId && (!given || given.narrowed)) return unknown(io, `no whole-tier verdict in run ${runId}`);
  const found = given ? { verdict: given, run: null } : findVerdict({ sha }, io);
  if (found === null) return unknown(io, "GitHub can't be reached");
  if (!found.verdict) return unknown(io, `no verdict for ${sha.slice(0, 8)}`);
  const flaky = found.verdict.flaky ?? [];
  if (!flaky.length) {
    io.log("no flakes to file");
    return EXIT.green;
  }
  if (!base && !io.git(["fetch", "--quiet", "origin", trunk]).ok)
    return unknown(io, `could not fetch ${trunk}`);
  const diff = io.git(["diff", "--name-only", `${base ?? `refs/remotes/origin/${trunk}`}...${sha}`]);
  // Without the diff, nothing says whose the flake is: nothing is written.
  if (!diff.ok) return unknown(io, "could not read what the branch changed");
  const touched = diff.out ? diff.out.split("\n") : [];
  const url =
    found.run?.url ?? (runId && flaky.some((t) => !touched.includes(t.file)) ? runUrl(io, runId) : null);
  const topic = io.flakeTopic?.();
  const reached = reachedBy(io, sha, touched);
  const from = { branch, ...(url ? { url } : {}), ...(topic ? { topic } : {}), reached };
  const sorted = sortFlakes(flaky, touched, from);
  for (const t of sorted.branch) logFailure(io, `  the branch's flake: ${failureLabel(t)}`, t);
  if (sorted.findings.length) {
    const push = !noPush && sorted.findings.some((f) => f.quarantine);
    const out = io.fileFindings?.(sorted.findings, push) ?? null;
    if (!out) return unknown(io, "could not file the flakes");
    for (const t of flaky) {
      const note = touched.includes(t.file) ? "" : reachedNote(reached(t.file));
      if (note) io.log(`${MAYBE_OWN}${failureLabel(t)}:${note}`);
    }
    for (const f of out.filed) io.log(`  ${f.created ? "filed" : "noted on"} ${f.id}`);
    for (const line of out.removed) io.log(`  left the quarantine: ${line.replaceAll("\t", " ")}`);
    for (const line of checkLines(out)) io.log(line);
    if (push && out.pushed === false)
      return unknown(io, `the quarantine commit is on ${trunk} but wasn't pushed`);
  }
  return sorted.branch.length ? EXIT.file : EXIT.green;
}

/** What begins a line on a flake that may be the branch's: a landing's report takes these (land-after-acts.ts). */
export const MAYBE_OWN = "  flaky, filed: ";

/**
 * The files of TOUCHED a test reaches by import at SHA, each test read once. A read that fails is a
 * warning, and the flakes are filed without it.
 * @param {FilingIo} io
 * @param {string} sha
 * @param {string[]} touched
 */
function reachedBy(io, sha, touched) {
  const reach = testReach(io, sha, touched);
  /** @type {Map<string, string[]>} */ const read = new Map();
  let warned = false;
  return (/** @type {string} */ file) => {
    let files = read.get(file);
    if (files) return files;
    const found = touched.length ? reach.reached(file) : [];
    if (!found && !warned) {
      warned = true;
      io.log(`warning: can't tell whether the flaky tests import what the branch changed: ${reach.err()}`);
    }
    files = found ?? [];
    read.set(file, files);
    return files;
  };
}

/**
 * A run's link, for a note filed from --run (the landing's), which has no run read:
 * a flake note's cut line points there (RISA-1843). Null when gh can't say.
 * @param {FilingIo} io
 * @param {string} runId
 */
function runUrl(io, runId) {
  const r = io.gh(["run", "view", runId, "--json", "url"]);
  if (!r.ok) return null;
  try {
    const url = JSON.parse(r.out)?.url;
    return typeof url === "string" && url ? url : null;
  } catch {
    // fallback: the link is optional: null when gh can't say
    return null;
  }
}

/**
 * `ci zone-file`: file a release verdict's second-zone failures. Safe to rerun: a
 * file's key is stable and each item takes one note per commit.
 * @param {{ sha: string, runId?: string | null }} request
 * @param {FilingIo} io
 */
export function fileSecondZone({ sha, runId = null }, io) {
  const isRelease = (/** @type {any} */ v) => v?.ranTier === "release" && !v.narrowed && !v.forcedFlake;
  const given = runId ? readVerdict(io, Number(runId)) : null;
  if (runId && !isRelease(given)) return unknown(io, `no whole release verdict in run ${runId}`);
  const found = given ? { verdict: given, run: null } : findVerdict({ sha, accept: isRelease }, io);
  if (found === null) return unknown(io, "GitHub can't be reached");
  if (!found.verdict) return unknown(io, `no release verdict for ${sha.slice(0, 8)}`);
  return fileZoneVerdict(found.verdict, found.run, io);
}

/**
 * File one release verdict's second-zone failures.
 * @param {any} verdict
 * @param {Run | null} run
 * @param {FilingIo} io
 */
export function fileZoneVerdict(verdict, run, io) {
  const findings = zoneFindings(verdict, run?.url ? { url: run.url } : {});
  if (!findings.length) {
    io.log("no second-zone failures to file");
    return EXIT.green;
  }
  const out = io.fileFindings?.(findings, false) ?? null;
  if (!out) return unknown(io, "could not file the second-zone failures");
  for (const f of out.filed) io.log(`  ${f.created ? "filed" : "on"} ${f.id}`);
  if (out.missed?.length) return unknown(io, `no such item for the overflow: ${out.missed.join(", ")}`);
  return EXIT.green;
}
