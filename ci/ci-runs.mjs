// ci-runs.mjs: part of `ci` (ci.mjs has the map). Runs on GitHub:
// requesting one (a push to its ci/ ref), waiting for it (an infra verdict, or a
// failed one whose jobs all died in setup, is rerun once; a verdict missing when the run completes is reread a few times, as
// the artifact can lag the run), reading its verdict artifact, writing the commit status, and
// finding a commit's verdict (findVerdict, latestVerdict, findTipVerdict,
// findTrunkVerdict, findLandedVerdict).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { VERDICT_VERSION, failsUnnamed, kindOf } from "./verdict-shape.mjs";

// A door (mjs-to-ts-folders-1): CT imports this path from node_modules, where Node strips no
// types; it loads Risa's ts hook there before its other imports, which load by import().
if (import.meta.url.includes("/node_modules/")) await import("../loops/commands/ts-hook.mjs");
const { EXIT, RUN_FIELDS, VERDICT_ARTIFACT, VERDICT_FILE, WORKFLOW_NAME, exitFor, forgetRuns } =
  await import("./ci-io.mjs");
const { hungInSetup, readInfra } = await import("./job-causes.mjs");
const { ciTiers } = await import("./tier-data.mjs");
const { branchKinds, sharedNames, toolCmd } = await import("../loops/config/config.ts");

/**
 * @typedef {import("./ci-io.mjs").Io} Io
 * @typedef {import("./ci-io.mjs").Run} Run
 */

// caretook's tests read the version from this path at the installed release.
export { VERDICT_VERSION, failsUnnamed };

/** How long a pushed ref gets to show a run before it reads as unknown. */
const START_WAIT_MS = 120_000;
/** Polls in a row GitHub may fail before the run reads as unknown. */
const MAX_POLL_FAILURES = 3;
/** Times a wait follows a newer run after its run is cancelled for the same commit (RISA-2017). */
const MAX_FOLLOWS = 3;
/** Reads of a completed run's verdict before it reads as missing, a poll apart. */
const VERDICT_TRIES = 4;
const COMMIT_STATE = /** @type {Record<string, string>} */ ({
  green: "success",
  flake: "success",
  file: "failure",
  brake: "failure",
});

/** The remote SHA of a ref: a string (empty when absent), or null when unreachable. */
export function remoteSha(/** @type {Io} */ io, /** @type {string} */ ref) {
  const r = io.git(["ls-remote", "origin", `refs/heads/${ref}`]);
  return r.ok ? (r.out.split(/\s+/)[0] ?? "") : null;
}

/** @returns {Run[] | null} null when GitHub can't be read */
export function listRuns(/** @type {Io} */ io, /** @type {string[]} */ filter) {
  const r = io.gh(["run", "list", ...filter, "--limit", "30", "--json", RUN_FIELDS]);
  if (!r.ok) return null;
  try {
    return JSON.parse(r.out || "[]").filter((/** @type {Run} */ run) => run.workflowName === WORKFLOW_NAME);
  } catch {
    // fallback: null is "GitHub can't be read", which the callers handle
    return null;
  }
}

/**
 * The runs on a branch. GitHub's filtered listing (`--branch`) lags: a run just
 * started can be missing from it for minutes while the unfiltered listing shows it
 * (RISA-1700). So both are read and merged: the filtered one for older runs, the
 * newest runs of the repo, kept to this branch, for fresh ones. Null when GitHub
 * can't be read.
 * @returns {Run[] | null}
 */
export function branchRuns(/** @type {Io} */ io, /** @type {string} */ branch) {
  const fresh = listRuns(io, []);
  if (fresh === null) return null;
  const runs = [
    ...fresh.filter((r) => r.headBranch === branch),
    ...(listRuns(io, ["--branch", branch]) ?? []),
  ];
  return runs.filter((r, i) => runs.findIndex((o) => o.databaseId === r.databaseId) === i);
}

/**
 * The runs on a commit. GitHub's `--commit` listing lags as `--branch` does: a run
 * finished minutes ago can be missing from it (RISA-1712). So both are read and merged,
 * as branchRuns does: the filtered one for older runs, the newest runs of the repo,
 * kept to this commit, for fresh ones. Null only when neither can be read. LIST is
 * listRuns (a test fakes it).
 * @returns {Run[] | null}
 */
export function commitRuns(
  /** @type {Io} */ io,
  /** @type {string} */ sha,
  list = /** @type {(io: Io, filter: string[]) => Run[] | null} */ (listRuns),
) {
  const fresh = list(io, []);
  const filtered = list(io, ["--commit", sha]);
  if (fresh === null && filtered === null) return null;
  const runs = [...(fresh ?? []).filter((r) => r.headSha === sha), ...(filtered ?? [])];
  return runs.filter((r, i) => runs.findIndex((o) => o.databaseId === r.databaseId) === i);
}

/**
 * Whether a parsed verdict file is one this reader knows: its version, and the
 * fields every reader of it needs.
 * @param {unknown} v
 */
export function isVerdict(v) {
  const o = /** @type {Record<string, unknown> | null} */ (v);
  return (
    !!o &&
    o.version === VERDICT_VERSION &&
    typeof o.commit === "string" &&
    typeof o.tier === "string" &&
    typeof o.kind === "string"
  );
}

/** The runs whose unreadable verdict was said: a followed run's is read again and again. */
const unread = new Set();

/** The verdict artifact of a run (its VERDICT_FILE), or null. */
export function readVerdict(
  /** @type {Io} */ io,
  /** @type {number} */ runId,
  /** @type {number=} */ timeoutMs,
) {
  const dir = mkdtempSync(join(tmpdir(), "risa-ci-"));
  try {
    const r = io.gh(["run", "download", String(runId), "--name", VERDICT_ARTIFACT, "--dir", dir], timeoutMs);
    if (!r.ok) return null;
    const verdict = JSON.parse(readFileSync(join(dir, VERDICT_FILE), "utf8"));
    return isVerdict(verdict) ? verdict : null;
  } catch (e) {
    if (!unread.has(runId))
      console.error(`ci-runs: run ${runId}'s verdict can't be read: ${/** @type {Error} */ (e).message}`);
    unread.add(runId);
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Whether a verdict is a whole one for SHA: its commit, never narrowed or a forced flake. */
const wholeFor = (/** @type {any} */ v, /** @type {string} */ sha) =>
  !!v && v.commit === sha && !v.narrowed && !v.forcedFlake;

/**
 * Whether a finished run's verdict counts. A cancelled run's counts only when it is
 * whole and its tests passed: the concurrency group can cancel a run whose verdict job already
 * finished (RISA-2025), while a run cancelled mid-way writes infra for the jobs it lost, or a red
 * where one job had failed by then, whose other jobs never answered (RISA-5770).
 * @param {Run | { conclusion?: string | null, attempt?: number }} run
 * @param {any} v
 * @param {string} sha
 */
const countsFor = (run, v, sha) =>
  wholeFor(v, sha) && (run.conclusion !== "cancelled" || v.kind === "green" || v.kind === "flake");

/** Delete a ref only while it's still at SHA: a newer request's push is left alone. */
export const deleteRef = (/** @type {Io} */ io, /** @type {string} */ ref, /** @type {string} */ sha) =>
  io.git(["push", `--force-with-lease=refs/heads/${ref}:${sha}`, "origin", `:refs/heads/${ref}`]).ok;

/**
 * `ci cancel <sha>`: cancel the commit's live runs on `ci/` refs and delete those refs, so a
 * landing that synced past the commit stops paying for its run. Exit 0 when nothing is left
 * running, 5 when GitHub can't be read or a run won't cancel. A `ci/` ref at the commit with no run
 * goes too. With REF, that ref's alone: the run a landing try asked for itself, left to run on where
 * another process of this machine waits for it (RISA-5770).
 * @param {{ sha: string, ref?: string }} request
 * @param {Io} io
 */
export function cancelRuns({ sha, ref: only }, io) {
  const all = commitRuns(io, sha);
  if (all === null) return unknown(io, "GitHub can't be reached");
  const runs = all.filter((r) => only === undefined || r.headBranch === only);
  const waited = only === undefined ? undefined : runs.find((r) => io.waits?.().others(r.databaseId, sha));
  if (waited) {
    io.log(`run ${waited.databaseId} goes on: another landing or command waits for it`);
    return EXIT.green;
  }
  const { refPrefix } = ciTiers();
  let failed = 0;
  for (const run of runs) {
    if (run.status === "completed" || !run.headBranch?.startsWith(refPrefix)) continue;
    if (io.gh(["run", "cancel", String(run.databaseId)]).ok)
      io.log(`cancelled run ${run.databaseId} on ${run.headBranch}`);
    else failed++;
    if (!deleteRef(io, run.headBranch, sha))
      io.log(`could not delete ${run.headBranch}; ${toolCmd.prd} tidy lists it`);
  }
  // A request no run ever started for holds its topic's rotation until its ref goes (RISA-3172).
  const listed = io.git(["ls-remote", "origin", `refs/heads/${only ?? `${refPrefix}*`}`]);
  if (!listed.ok) return unknown(io, "GitHub can't be reached");
  const ran = new Set(runs.map((r) => r.headBranch));
  for (const line of listed.out.split("\n").filter(Boolean)) {
    const [at, full = ""] = line.split(/\s+/);
    const ref = full.replace(/^refs\/heads\//, "");
    if (at !== sha || !ref.startsWith(refPrefix) || ran.has(ref) || (only !== undefined && ref !== only))
      continue;
    if (deleteRef(io, ref, sha)) io.log(`dropped ${ref}: no run had started for it`);
    else io.log(`could not delete ${ref}; ${toolCmd.prd} tidy lists it`);
  }
  return failed ? unknown(io, `${failed} run(s) of ${sha.slice(0, 8)} wouldn't cancel`) : EXIT.green;
}

export function verdictLines(/** @type {any} */ v) {
  const lines = [`verdict: ${v.kind} · ${v.tier} · ${String(v.commit).slice(0, 8)} · run ${v.runId}`];
  if (v.forcedFlake) lines.push(`  a proof run that forced ${v.forcedFlake} to fail once, never a gate`);
  if (v.narrowed)
    lines.push(
      `  narrowed run of ${String(v.target).slice(0, 8)}, never a gate: ${(v.narrowedFiles ?? []).join(", ")}`,
    );
  // A verdict from before the components and full jobs existed (artifacts last 7 days).
  if (v.notBuilt?.length)
    lines.push(`  ran up to ${v.ranTier}; not built yet, so not run: ${v.notBuilt.join(", ")}`);
  if (v.failed?.jobs?.length) lines.push(`  failed jobs: ${v.failed.jobs.join(", ")}`);
  for (const t of v.failed?.tests ?? []) lines.push(`  ${t.job}: ${t.file}: ${t.name}`);
  const named = new Set((v.failed?.tests ?? []).map((/** @type {{ file: string }} */ t) => t.file));
  for (const f of v.failed?.files ?? []) if (!named.has(f)) lines.push(`  failed file: ${f}`);
  if (v.failed?.truncated) lines.push("  (more failures: see the run)");
  for (const t of v.flaky ?? [])
    lines.push(`  flaky${t.brake ? " (brake list)" : ""}: ${t.file}${t.name ? `: ${t.name}` : ""}`);
  if (v.infra?.notRun?.length) lines.push(`  browser checks not run: ${v.infra.notRun.join(", ")}`);
  else if (v.infra?.crash) lines.push(`  crashed (${v.infra.crash}): ${v.infra.jobs.join(", ")}`);
  else if (v.infra?.jobs?.length) lines.push(`  died before any test: ${v.infra.jobs.join(", ")}`);
  if (v.time?.off) lines.push(`  time check off: ${v.time.off}`);
  for (const t of v.time?.breaches ?? []) {
    lines.push(
      `  time: ${t.job} (${t.measure}) ${t.seconds} s, ${t.verdict}${t.verdict === "warn" && !t.armed ? ", not armed" : ""}`,
    );
    // The project's CI may explain a breach (the files behind it); only strings print.
    if (Array.isArray(t.detail)) for (const d of t.detail) if (typeof d === "string") lines.push(`    ${d}`);
  }
  if (v.browser?.length) {
    const count = (/** @type {string} */ result) =>
      v.browser.filter((/** @type {{ result: string }} */ c) => c.result === result).length;
    lines.push(
      `  browser checks: ${count("pass")} passed, ${count("flake")} flaky, ${count("fail")} failed, ${count("not-run")} not run`,
    );
  }
  // A quarantined test's outcome over the quarantine's runs (RISA-3608): broken when it failed every one.
  for (const t of v.quarantined ?? [])
    lines.push(
      `  quarantined (${t.status}${t.runs ? `, failed ${t.failures} of ${t.runs} runs` : ""}${t.status === "broken" ? ": broken, not a flake; fix it" : ""}): ${t.file}: ${t.name}`,
    );
  return lines;
}

export const unknown = (/** @type {Io} */ io, /** @type {string} */ why) => {
  io.log(`verdict: unknown (${why})`);
  return EXIT.unknown;
};

/** The commit status of a whole-tier run; a failed write only warns. */
function writeCommitStatus(/** @type {Io} */ io, /** @type {any} */ v, /** @type {string=} */ url) {
  if (v.narrowed || v.forcedFlake) return;
  const r = io.gh([
    "api",
    "-X",
    "POST",
    `repos/{owner}/{repo}/statuses/${v.commit}`,
    "-f",
    `state=${COMMIT_STATE[kindOf(v)] ?? "error"}`,
    "-f",
    `context=${sharedNames().ciContext}/${v.tier}`,
    "-f",
    `description=${v.kind} (${v.tier})`,
    ...(url ? ["-f", `target_url=${url}`] : []),
  ]);
  if (!r.ok) io.log(`warning: could not write the commit status for ${String(v.commit).slice(0, 8)}`);
}

/**
 * The run that cancelled RUN for SHA on REF: another run of the commit on the ref, created
 * no earlier, still going or finished with a verdict that counts. The concurrency group
 * cancels one of two runs of a commit on a ref (a late push run and a dispatch or re-push,
 * RISA-2017). Undefined when there is none or GitHub can't be read.
 * @param {Io} io
 * @param {Run} run
 * @param {string} ref
 * @param {string} sha
 * @param {Set<number>} followed the runs already followed, never taken again
 */
function cancelledBy(io, run, ref, sha, followed) {
  return (branchRuns(io, ref) ?? [])
    .filter(
      (r) =>
        r.headSha === sha &&
        r.databaseId !== run.databaseId &&
        !followed.has(r.databaseId) &&
        (!run.createdAt || !r.createdAt || r.createdAt >= run.createdAt),
    )
    .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))
    .find((r) => r.status !== "completed" || countsFor(r, readVerdict(io, r.databaseId), sha));
}

/**
 * Record a verdict acted on in the run log (`ci-verdict`), through the Io's recorder
 * when it has one. A narrowed run counts under its source branch; a forced-flake proof
 * run is never a gate, so it records nothing.
 * @param {Io} io
 * @param {{ branch: string, tier: string, sha: string, verdict: any, reran: boolean }} at
 */
function recordVerdict(io, { branch, tier, sha, verdict, reran }) {
  if (!io.record || /-forced-[0-9a-f]{8}$/.test(branch)) return;
  const source = branch.replace(/-narrowed-[0-9a-f]{8}$/, "");
  io.record("ci-verdict", {
    branch: source,
    sha,
    tier,
    verdict: verdict.kind,
    reran,
  });
}

/** Rerun a run's failed jobs, the one rerun an infra verdict gets; false when it couldn't be started. */
function rerunFailed(/** @type {Io} */ io, /** @type {Run} */ run) {
  io.log(`infra: rerunning the failed jobs of run ${run.databaseId} once`);
  const { ok } = io.gh(["run", "rerun", String(run.databaseId), "--failed"]);
  if (ok) forgetRuns(io);
  return ok;
}

/** followRun, this process named as waiting for the run meanwhile: a landing that asked for it then leaves it going. */
async function awaitRun(/** @type {Io} */ io, /** @type {Parameters<typeof followRun>[1]} */ of) {
  const done = io.waits?.().hold(of.run.databaseId);
  try {
    return await followRun(io, of);
  } finally {
    done?.();
  }
}

/**
 * Wait for a run and read its result; an infra verdict (readInfra) is rerun once. RERAN: the
 * caller already reran it, so it gets no other, and its ref, gone or not, is left alone.
 */
async function followRun(
  /** @type {Io} */ io,
  /** @type {{ run: Run, ref: string, sha: string, tier: string, branch: string, deadline: number, onVerdict?: (v: any, run: Run) => void, reran?: boolean }} */ {
    run,
    ref,
    sha,
    tier,
    branch,
    deadline,
    onVerdict,
    reran: resumed = false,
  },
) {
  let failures = 0;
  let reran = resumed;
  // After a rerun, the old attempt's completed state and verdict don't count.
  let minAttempt = resumed ? (run.attempt ?? 1) + 1 : 0;
  const followed = new Set([run.databaseId]);
  for (;;) {
    const r = io.gh(["run", "view", String(run.databaseId), "--json", "status,conclusion,url,attempt"]);
    /** @type {{ status?: string, conclusion?: string, attempt?: number } | null} */ let state = null;
    if (r.ok) {
      try {
        state = JSON.parse(r.out);
      } catch {
        // fallback: counted as a failed poll, below
        state = null;
      }
    }
    if (!state) {
      if (++failures >= MAX_POLL_FAILURES) return unknown(io, "GitHub can't be reached; the ref is kept");
    } else {
      failures = 0;
      if (state.status === "completed" && (state.attempt ?? 1) >= minAttempt) {
        let verdict = readVerdict(io, run.databaseId);
        if (state.conclusion === "cancelled") {
          // Cancelled after its verdict job finished (RISA-2025): a whole verdict still counts.
          if (!countsFor(state, verdict, sha)) {
            const next = followed.size <= MAX_FOLLOWS ? cancelledBy(io, run, ref, sha, followed) : undefined;
            if (!next) {
              const hung = hungInSetup(io, run.databaseId);
              if (!hung) return unknown(io, "the run was cancelled");
              io.log(`infra: cut at the time limit in setup: ${hung.join(", ")}`);
              if (reran || !rerunFailed(io, run)) {
                io.log(reran ? "still infra after its one rerun" : "infra: the rerun could not be started");
                return EXIT.infra;
              }
              reran = true;
              minAttempt = (state.attempt ?? 1) + 1;
              await io.sleep(io.pollMs);
              continue;
            }
            io.log(
              `run ${run.databaseId} was cancelled by run ${next.databaseId} for the same commit; following it`,
            );
            followed.add(next.databaseId);
            run = next;
            minAttempt = 0;
            continue;
          }
          io.log(`run ${run.databaseId} was cancelled after writing its verdict; it counts`);
        }
        // The artifact can show up after the run completes (RISA-1434): reread it.
        for (let tries = 1; !verdict && tries < VERDICT_TRIES; tries++) {
          await io.sleep(io.pollMs);
          verdict = readVerdict(io, run.databaseId);
        }
        if (!verdict) return unknown(io, "the run left no verdict");
        if (verdict.commit !== sha) return unknown(io, "the verdict is for another commit");
        verdict = readInfra(io, verdict, run.databaseId);
        for (const line of verdictLines(verdict)) io.log(line);
        if (verdict.kind === "infra" && !reran && rerunFailed(io, run)) {
          reran = true;
          minAttempt = (state.attempt ?? 1) + 1;
        } else {
          if (verdict.kind === "infra")
            io.log(reran ? "still infra after its one rerun" : "infra: the rerun could not be started");
          writeCommitStatus(io, verdict, run.url);
          recordVerdict(io, { branch, tier, sha, verdict, reran });
          onVerdict?.(verdict, run);
          if (!resumed && !deleteRef(io, ref, sha))
            io.log(`could not delete ${ref}; ${toolCmd.prd} tidy lists it`);
          return exitFor(verdict.kind);
        }
      }
    }
    if (io.now() >= deadline) {
      io.log(`timed out waiting for run ${run.databaseId}; ${ref} is kept (${toolCmd.prd} tidy lists it)`);
      return EXIT.timeout;
    }
    await io.sleep(io.pollMs);
  }
}

/**
 * Rerun the failed jobs of a finished run whose verdict is infra, and wait for the result,
 * as requestRun does; still infra, it stays so. Null when the rerun couldn't be started.
 * @param {{ run: Run, tier: string, branch: string, waitMin: number, onVerdict?: (v: any, run: Run) => void }} request
 * @param {Io} io
 * @returns {Promise<number | null>}
 */
export async function rerunInfra({ run, tier, branch, waitMin, onVerdict }, io) {
  if (!rerunFailed(io, run)) return null;
  const deadline = io.now() + waitMin * 60_000;
  const ref = run.headBranch ?? ciTiers().ciRefName(tier, branch);
  return awaitRun(io, { run, ref, sha: run.headSha, tier, branch, deadline, onVerdict, reran: true });
}

/** A run on REF for SHA not in SEEN, polled for up to START_WAIT_MS; undefined when none starts. */
async function newRun(
  /** @type {Io} */ io,
  /** @type {string} */ ref,
  /** @type {string} */ sha,
  /** @type {Set<number>} */ seen,
) {
  const startBy = io.now() + START_WAIT_MS;
  for (;;) {
    const run = (branchRuns(io, ref) ?? []).find((r) => r.headSha === sha && !seen.has(r.databaseId));
    if (run || io.now() >= startBy) return run;
    await io.sleep(Math.min(io.pollMs, 5000));
  }
}

/** The waits between a push's tries (RISA-1681): three tries in all. */
const PUSH_BACKOFF_MS = [2000, 5000];
/** A push error worth trying again: the connection, never a rejection (pushes are never forced past a lease). */
const TRANSIENT_PUSH =
  /Could not read from remote repository|Connection .*(closed|reset|timed out)|Operation timed out|early EOF|ETIMEDOUT/i;

/**
 * A push refused by its lease: another call moved the ref since it was read (RISA-2251). Not
 * `[remote rejected]`, GitHub's own refusal, which reading the ref again can't change.
 */
const LEASE_REJECTED = /stale info|fetch first|\[rejected\]/;
/** Reads of the ref, each with its push, before a refused lease reads as "could not push". */
const LEASE_TRIES = 3;

/** git ARGS (a push), tried again after a transient failure, up to three times. */
async function pushRetrying(/** @type {Io} */ io, /** @type {string[]} */ args) {
  for (let i = 0; ; i++) {
    const r = io.git(args);
    if (r.ok || i >= PUSH_BACKOFF_MS.length || !TRANSIENT_PUSH.test(r.err ?? "")) return r;
    io.log(`push failed (${r.err}); trying again (${i + 2}/${PUSH_BACKOFF_MS.length + 1})`);
    await io.sleep(PUSH_BACKOFF_MS[i]);
  }
}

/**
 * ONPUSHED hears of the ref once this call has moved it: the run is then its own, never one it joined, nor
 * one whose push came between this call's read and its own, which git answers as up to date.
 * @param {{ tier: string, branch: string, sha: string, waitMin: number | null, onVerdict?: (v: any, run: Run) => void, onPushed?: (ref: string) => void }} request
 * @param {Io} io
 */
export async function requestRun({ tier, branch, sha, waitMin, onVerdict, onPushed }, io) {
  const ref = ciTiers().ciRefName(tier, branch);
  // Read the ref, then push under a lease on what was read. A lease another call's push made
  // stale (two `ci run`s at once, RISA-2251) reads the ref again and decides afresh: the
  // loser joins the winner's run of the commit, or moves the ref from where it now is.
  /** @type {Run | undefined} */ let run;
  /** @type {Run[]} */ let before;
  /** Another call pushed the commit as this one read the ref. */
  let met = false;
  for (let attempt = 1; ; attempt++) {
    const at = remoteSha(io, ref);
    if (at === null) return unknown(io, "GitHub can't be reached");
    const runs = branchRuns(io, ref);
    if (runs === null) return unknown(io, "GitHub can't be reached");
    before = runs;
    run = at === sha ? before.find((r) => r.headSha === sha && r.status !== "completed") : undefined;
    if (run) {
      io.log(`${ref} is already running this commit: run ${run.databaseId}`);
      break;
    }
    if (at === sha && !deleteRef(io, ref, sha))
      return unknown(io, `could not delete ${ref} to push it again`);
    const expected = at === sha ? "" : at;
    const pushed = await pushRetrying(io, [
      "push",
      `--force-with-lease=refs/heads/${ref}:${expected}`,
      "origin",
      `${sha}:refs/heads/${ref}`,
    ]);
    if (pushed.ok) {
      met = /Everything up-to-date/.test(pushed.err ?? "");
      if (!met) onPushed?.(ref);
      break;
    }
    if (attempt >= LEASE_TRIES || !LEASE_REJECTED.test(pushed.err ?? ""))
      return unknown(io, `could not push ${ref}: ${pushed.err || "git gave no reason"}`);
    io.log(`another call moved ${ref}; reading it again`);
  }

  if (!run) {
    io.log(`pushed ${sha.slice(0, 8)} to ${ref}`);
    // A run going for a commit another call just pushed is that call's, to join; else it is an earlier request's.
    const seen = new Set(
      before.filter((r) => !met || r.headSha !== sha || r.status === "completed").map((r) => r.databaseId),
    );
    run = await newRun(io, ref, sha, seen);
    if (!run) {
      // GitHub delivers a ci/ push event late at times (RISA-2013): dispatch one on the
      // same ref and take whichever run starts for the commit, push or dispatch.
      const dispatched = io.gh(["workflow", "run", WORKFLOW_NAME, "--ref", ref]);
      if (!dispatched.ok) {
        const why = dispatched.err || "it failed";
        return unknown(io, `no run started for ${ref}; a dispatch was tried: ${why}; the ref is kept`);
      }
      io.log(`no run started for ${ref} in ${START_WAIT_MS / 1000} s; dispatched ${WORKFLOW_NAME} on it`);
      run = await newRun(io, ref, sha, seen);
      if (!run) return unknown(io, `no run started for ${ref}; a dispatch was tried; the ref is kept`);
    }
  }
  forgetRuns(io); // now the list names the run: dropped at the push, it could be kept without it
  if (run.url) io.log(run.url);
  if (waitMin === null) return EXIT.green;
  return awaitRun(io, { run, ref, sha, tier, branch, deadline: io.now() + waitMin * 60_000, onVerdict });
}

/**
 * Waits for a run of the commit already going at TIER or higher, on any ci/ ref, in place of
 * a second one (RISA-4697): requestRun joins only one on its own tier's ref. Null when none is.
 * @param {{ tier: string, branch: string, sha: string, waitMin: number, onVerdict?: (v: any, run: Run) => void }} request
 * @param {Io} io
 * @returns {Promise<number | null>}
 */
export async function joinRun({ tier, branch, sha, waitMin, onVerdict }, io) {
  const rank = (/** @type {string} */ t) => ciTiers().TIERS.indexOf(/** @type {any} */ (t));
  for (const run of commitRuns(io, sha) ?? []) {
    const at = ciTiers().parseCiRef(run.headBranch ?? "");
    if (run.headSha !== sha || run.status === "completed" || !at || rank(at.tier) < rank(tier)) continue;
    io.log(`waiting for run ${run.databaseId}, already going at ${at.tier}: no second one`);
    const deadline = io.now() + waitMin * 60_000;
    return awaitRun(io, { run, ref: run.headBranch ?? "", sha, tier: at.tier, branch, deadline, onVerdict });
  }
  return null;
}

/**
 * The latest whole-tier verdict for a commit.
 * @param {{ sha: string }} request
 * @param {Io} io
 */
export function latestVerdict({ sha }, io) {
  const found = findVerdict({ sha }, io);
  if (found === null) return unknown(io, "GitHub can't be reached");
  if (!found.verdict) return unknown(io, `no verdict for ${sha.slice(0, 8)}`);
  for (const line of verdictLines(found.verdict)) io.log(line);
  return exitFor(found.verdict.kind);
}

/**
 * The newest whole-tier verdict of a commit that `accept` takes, and its run; null
 * when GitHub can't be read. A cancelled run counts only with a whole verdict (countsFor).
 * @param {{ sha: string, accept?: (v: any) => boolean }} request
 * @param {Io} io
 * @returns {{ verdict: any, run: Run | null } | null}
 */
export function findVerdict({ sha, accept = () => true }, io) {
  const runs = commitRuns(io, sha);
  if (runs === null) return null;
  const ours = runs
    .filter((r) => r.headSha === sha && ciTiers().parseCiRef(r.headBranch ?? ""))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const going = ours.find((r) => r.status !== "completed");
  if (going) io.log(`a run is going: ${going.url ?? going.databaseId} (${going.headBranch})`);
  for (const r of ours) {
    if (r.status !== "completed") continue;
    const verdict = readVerdict(io, r.databaseId);
    if (!countsFor(r, verdict, sha) || !accept(verdict)) continue;
    return { verdict, run: r };
  }
  return { verdict: null, run: null };
}

/**
 * The newest whole-tier verdict of a commit from the trunk's own push runs (the CI
 * workflow on the trunk branch itself, never a `ci/` ref) that `accept` takes, and
 * its run: as findVerdict, a run still going is no verdict, a cancelled one counts
 * only with a whole verdict. Null when GitHub can't be read.
 * @param {{ sha: string, accept?: (v: any) => boolean, trunk?: string }} request
 *   trunk: the trunk branch (default: the config's branches.trunk)
 * @param {Io} io
 * @returns {{ verdict: any, run: Run | null } | null}
 */
export function findTrunkVerdict({ sha, accept = () => true, trunk = branchKinds().trunk }, io) {
  const runs = commitRuns(io, sha);
  if (runs === null) return null;
  const ours = runs
    .filter((r) => r.headSha === sha && r.headBranch === trunk)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const r of ours) {
    if (r.status !== "completed") continue;
    const verdict = readVerdict(io, r.databaseId);
    if (!countsFor(r, verdict, sha) || !accept(verdict)) continue;
    return { verdict, run: r };
  }
  return { verdict: null, run: null };
}

/**
 * A landing merge's verdict from its landed branch tip: the merge's second parent,
 * when the two share a tree (RISA-3320), as findVerdict reads it, with that tip's
 * sha. No verdict for any other commit; null when GitHub can't be read. The gate's
 * trunk walk and blame's trunk read both use it (RISA-3627).
 * With `unsynced`, an unsynced landing's merge (the two trees differ) reads it too, when
 * the trunk's side shares no file with what the landing brought, as an unsynced landing
 * requires; `unsynced: true` then marks it, for the caller to vouch for the trunk's side
 * (RISA-3700).
 * @param {{ sha: string, accept?: (v: any, landed: string) => boolean, unsynced?: boolean }} request
 * @param {Io} io
 * @returns {{ verdict: any, run: Run | null, sha?: string, unsynced?: boolean } | null}
 */
export function findLandedVerdict({ sha, accept = () => true, unsynced = false }, io) {
  // The second parent and the two trees, in one read.
  const read = io.git(["rev-parse", `${sha}^2`, `${sha}^{tree}`, `${sha}^2^{tree}`]);
  const [landed, tree, landedTree] = read.ok ? read.out.split("\n") : [];
  const none = { verdict: null, run: null };
  if (!landed || !tree) return none;
  const apart = tree !== landedTree;
  if (apart && (!unsynced || !sidesApart(io, sha, landed))) return none;
  const found = findVerdict({ sha: landed, accept: (v) => accept(v, landed) }, io);
  return found && { ...found, sha: landed, ...(apart ? { unsynced: true } : {}) };
}

/**
 * Whether a landing merge's two sides share no file: what the landing brought (the
 * merge against its first parent) and what the trunk had that the landed tip lacked (the
 * merge against LANDED). False when git can't say.
 * @param {Io} io @param {string} merge @param {string} landed
 */
function sidesApart(io, merge, landed) {
  const files = (/** @type {string} */ from) => {
    const d = io.git(["diff", "--name-only", "--no-renames", from, merge]);
    return d.ok ? d.out.split("\n").filter(Boolean) : null;
  };
  const brought = files(`${merge}^1`);
  const trunk = files(landed);
  return !!brought && !!trunk && !brought.some((f) => trunk.includes(f));
}

/**
 * What a release gate reads: the newest finished run of this tier or higher on the
 * commit, and only that one. Unlike findVerdict, an unreadable newest verdict never
 * falls back to an older run's, and a run still going is reported. Null when GitHub
 * can't be read.
 * @param {{ sha: string, tier: string }} request
 * @param {Io} io
 * @returns {{ verdict: any, run: Run | null, going: Run | null } | null}
 */
export function findTipVerdict({ sha, tier }, io) {
  const runs = commitRuns(io, sha);
  if (runs === null) return null;
  const needed = ciTiers().TIERS.indexOf(/** @type {any} */ (tier));
  const ours = runs
    .filter((r) => {
      const ref = ciTiers().parseCiRef(r.headBranch ?? "");
      return r.headSha === sha && !!ref && ciTiers().TIERS.indexOf(/** @type {any} */ (ref.tier)) >= needed;
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const going = ours.find((r) => r.status !== "completed") ?? null;
  if (going) return { verdict: null, run: null, going };
  const run = ours.find((r) => r.conclusion !== "cancelled") ?? null;
  return { verdict: run ? readVerdict(io, run.databaseId) : null, run, going: null };
}
