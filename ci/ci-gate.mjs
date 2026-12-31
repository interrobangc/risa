// ci-gate.mjs: part of `ci` (ci.mjs has the map). `ci gate`, the landing
// gate: the verdict that still vouches for the tip, a run requested when there is
// none and none is going (an infra verdict found there gets one rerun first), blame when it's needed,
// then the decision (the pure rules are gate.mjs).
// The trunk is the config's branches.trunk, read once per command.
import { toolCmd } from "../loops/config/config.ts";
import { writeFileSync } from "node:fs";

import { guardCrossings, keepsVerdict, syncTier, tierRank } from "../loops/check-plan.mjs";
import { clearFixedNotices, tellBrakes } from "./brake-notice.mjs";
import { splitAgainstDev, trunkBranch } from "./ci-blame.mjs";
import { fileTrunkFailures } from "./ci-file.mjs";
import { DEFAULT_WAIT_MIN, EXIT, exitFor } from "./ci-io.mjs";
import {
  findLandedVerdict,
  findTrunkVerdict,
  findVerdict,
  joinRun,
  requestRun,
  rerunInfra,
  unknown,
  verdictLines,
} from "./ci-runs.mjs";
import { readInfra } from "./job-causes.mjs";
import {
  carries,
  decideGate,
  needsBlame,
  trunkPassed,
  trunkVouch,
  verdictMeets,
  walkVerdicts,
} from "./gate.mjs";
import { TABLE_FILE } from "./test-times.mjs";
import { browserNotRunLines, ciTiers } from "./tier-data.mjs";
import { kindOf } from "./verdict-shape.mjs";

/** Beside standingVerdict, for its caller. */
export { verdictMeets };

/**
 * @typedef {import("./backlog-calls.mjs").FilingIo} Io
 * @typedef {import("./ci-io.mjs").Run} Run
 */

/** How many first-parent commits the gate looks back for a verdict that still holds. */
const GATE_WALK = 20;
/** How many trunk first-parent commits a sync's vouch looks back from the merge's second parent. */
const TRUNK_WALK = 10;

/**
 * Whether a commit's own files keep the verdict before it: keepsVerdict's docs, tooling
 * and CI's lists, and a refresh of the durations table alone (it shards and times the
 * run, it changes no test; RISA-2709). The table beside any other file is that file's.
 * @param {string[]} files
 */
const tableOnly = (files) => files.length > 0 && files.every((f) => f === TABLE_FILE);

/**
 * The verdicts that still vouch for the tip at this tier (walkVerdicts): on the tip,
 * behind only docs, tooling, CI's lists or a durations-table refresh, behind trunk syncs the trunk vouches for,
 * or behind trunk syncs with a recheck of what they brought and the pre-sync verdict
 * carried. `RISA_SYNC_CARRY=off` vouches for no sync.
 * The table-only commits walked go into REFRESHES, for the report.
 * @param {{ sha: string, base: string, tier: string, touched: string[], refreshes: string[] }} request
 * @param {Io} io
 * @returns {import("./gate.mjs").Walked | null} null when git or GitHub can't be read
 */
function findGateVerdict({ sha, base, tier, touched, refreshes }, io) {
  const log = io.git(["rev-list", "--first-parent", `--max-count=${GATE_WALK}`, `${base}..${sha}`]);
  if (!log.ok) return null;
  /** A commit's own files against its first parent; null when git can't say. */
  const ownFiles = (/** @type {string} */ commit) => {
    const diff = io.git(["diff", "--name-only", "--no-renames", `${commit}^1`, commit]);
    return diff.ok ? (diff.out ? diff.out.split("\n") : []) : null;
  };
  /** @type {Map<string, string>} */ const seconds = new Map();
  return walkVerdicts({
    commits: log.out ? log.out.split("\n") : [],
    tier,
    touched,
    verdictAt: (commit, t) => findVerdict({ sha: commit, accept: (v) => verdictMeets(v, t) }, io),
    changeOf: (commit) => {
      const files = ownFiles(commit);
      if (files === null) return null;
      // A trunk sync: a merge whose second parent the base already holds.
      const second = io.git(["rev-parse", "--verify", "--quiet", `${commit}^2`]);
      if (second.ok && second.out && io.git(["merge-base", "--is-ancestor", second.out, base]).ok) {
        // A sync crossing a guard (the branch changed a guard test the trunk brought a file
        // for, or the reverse) carries no verdict: CI runs on the synced tip (RISA-3408).
        if (guardCrossings(touched, files).length) return null;
        seconds.set(commit, second.out);
        return { tier: syncTier(files, touched).tier, sync: true };
      }
      if (tableOnly(files)) {
        refreshes.push(commit);
        return "none";
      }
      return keepsVerdict(files) ? "none" : null;
    },
    vouches: (merge) => {
      if (process.env.RISA_SYNC_CARRY === "off") return null;
      const second = seconds.get(merge);
      const brought = ownFiles(merge);
      if (!second || brought === null) return null;
      // The trunk's side: the second parent, or the newest commit behind it on the
      // trunk's first parent past only commits whose own diff keeps a verdict.
      const trunkLog = io.git(["rev-list", "--first-parent", `--max-count=${TRUNK_WALK}`, second]);
      if (!trunkLog.ok || !trunkLog.out) return null;
      const accept = (/** @type {any} */ v) => verdictMeets(v, tier) && carries(v, touched);
      return trunkVouch({
        brought,
        touched,
        commits: trunkLog.out.split("\n"),
        verdictAt: (commit) => findTrunkVerdict({ sha: commit, accept }, io),
        landedAt: (commit) => findLandedVerdict({ sha: commit, accept, unsynced: true }, io),
        keeps: (commit) => {
          const own = ownFiles(commit);
          return own !== null && keepsVerdict(own);
        },
        // The branch held it before the sync: its own verdict covers it.
        held: (commit) => io.git(["merge-base", "--is-ancestor", commit, `${merge}^1`]).ok,
        // Files both sides changed that only docs or tooling read keep the vouch (RISA-4229).
        keepsShared: (files) => keepsVerdict(files),
      });
    },
  });
}

/**
 * The verdict that vouches for SHA at TIER as `ci gate` reads it, for a caller that asks before the
 * landing does (landing/ci-check.ts, RISA-5751): behind docs or a vouched sync no new run is due, and
 * behind any other sync only `need` is. The branch's own changes are its diff against BASE.
 * @param {{ sha: string, base: string, tier: string }} request
 * @param {Io} io
 * @returns {import("./gate.mjs").Walked | null} null when git or GitHub can't be read
 */
export function standingVerdict({ sha, base, tier }, io) {
  const touched = changedFiles(io, base, sha);
  return touched && findGateVerdict({ sha, base, tier, touched, refreshes: [] }, io);
}

/** What the branch at SHA changed against BASE; null when git can't say. */
function changedFiles(/** @type {Io} */ io, /** @type {string} */ base, /** @type {string} */ sha) {
  const diff = io.git(["diff", "--name-only", "--no-renames", `${base}...${sha}`]);
  return diff.ok ? (diff.out ? diff.out.split("\n") : []) : null;
}

/**
 * The commit's verdict at TIER or higher: of a run going (joinRun), else of one that ended since the caller
 * looked, else of a new one. A joined run that left no such verdict (cancelled, or it reached less) stands
 * for nothing, and a runner fault found is no answer: both ask a new run. The gate and a landing's tests
 * check share it (RISA-5780, RISA-5781). REFUSED is the run GitHub then started no job of, for billing.
 * @param {{ tier: string, branch: string, sha: string, waitMin: number }} request
 * @param {Io} io
 * @returns {Promise<{ code: number, verdict: any, run: Run | null, refused: Run | null }>}
 */
export async function joinOrRequest({ tier, branch, sha, waitMin }, io) {
  const deadline = io.now() + waitMin * 60_000;
  const none = { verdict: null, run: null, refused: null };
  /** @type {{ verdict: any, run: Run | null, refused: Run | null }} */ let got = none;
  const onVerdict = (/** @type {any} */ verdict, /** @type {Run} */ run) => {
    got = { verdict, run, refused: null };
  };
  const joined = await joinRun({ tier, branch, sha, waitMin, onVerdict }, io);
  if (joined === EXIT.timeout || (joined !== null && got.verdict && verdictMeets(got.verdict, tier)))
    return { code: joined, ...got };
  if (joined === null) {
    const ended = findVerdict({ sha, accept: (v) => verdictMeets(v, tier) }, io);
    if (ended?.verdict && ended.run) {
      const verdict = readInfra(io, ended.verdict, ended.run.databaseId);
      const kind = kindOf(verdict);
      if (kind !== "infra") return { code: exitFor(kind), verdict, run: ended.run, refused: null };
    }
  }
  got = none;
  const onRefused = (/** @type {Run} */ refused) => {
    got = { ...none, refused };
  };
  io.log(`no ${tier} verdict for ${sha.slice(0, 8)}: requesting one`);
  const left = Math.max(1, Math.ceil((deadline - io.now()) / 60_000));
  const code = await requestRun({ tier, branch, sha, waitMin: left, onVerdict, onRefused }, io);
  return { code, ...got };
}

/**
 * `ci gate`: whether this branch's tip may land at this tier. Behind a trunk sync it may
 * wait for less: a recheck of what the trunk brought.
 * @param {{ branch: string, sha: string, tier: string, base: string, fixes?: string[], out?: string | null, peek?: boolean, waitMin?: number }} request
 * @param {Io} io
 */
export async function gate(
  { branch, sha, tier, base, fixes = [], out = null, peek = false, waitMin = DEFAULT_WAIT_MIN },
  io,
) {
  const touched = changedFiles(io, base, sha);
  if (!touched) return unknown(io, "could not read what the branch changed");
  /** @type {string[]} */ const refreshes = [];
  const found = findGateVerdict({ sha, base, tier, touched, refreshes }, io);
  if (found === null) return unknown(io, "GitHub can't be reached");
  const trunk = trunkBranch();
  let { verdict, run } = found;
  const { carried, need, vouched } = found;
  if (run) verdict = readInfra(io, verdict, run.databaseId);
  if (found.why) io.log(found.why);
  // The walk stops at the verdict's commit, so each refresh it passed is newer.
  const crossed = verdict && !carried ? refreshes : [];
  if (crossed.length)
    io.log(
      `carried past ${TABLE_FILE} (${crossed.map((c) => c.slice(0, 8)).join(", ")}): ` +
        `the ${verdict.kind} verdict on ${String(verdict.commit).slice(0, 8)}, run ${verdict.runId}, no new run`,
    );
  for (const v of vouched)
    io.log(
      `carried past the sync ${v.sync.slice(0, 8)}: ${trunk} ${v.tip.slice(0, 8)} was ${v.kind} at ${v.ranTier}`,
    );
  if (carried)
    io.log(
      `${trunk} synced in since the ${carried.verdict.ranTier} verdict on ${String(carried.verdict.commit).slice(0, 8)}: ` +
        `carrying its ${carried.verdict.kind}, with a recheck at ${need} of what ${trunk} brought`,
    );
  if (!verdict && peek) {
    io.log(`no ${need} verdict for ${sha.slice(0, 8)}: the landing will request one`);
    return EXIT.unknown;
  }
  const onVerdict = (/** @type {any} */ v, /** @type {Run} */ r) => {
    verdict = v;
    run = r;
  };
  /** @type {Run | null} */ let refused = null;
  const onRefused = (/** @type {Run} */ r) => {
    refused = r;
  };
  /** @type {number | null} */ let code = null;
  // An infra verdict found here proved nothing: one rerun of its failed jobs in place of
  // refusing on it, or a fresh run when GitHub won't rerun it (RISA-4199).
  if (verdict?.kind === "infra" && run && !peek) {
    for (const line of verdictLines(verdict)) io.log(line);
    const { tier: at } = verdict;
    verdict = null;
    code = await rerunInfra({ run, tier: at, branch, waitMin, onVerdict, onRefused }, io);
    if (code === null) io.log("infra: the rerun could not be started");
  }
  if (!verdict) {
    if (code === null)
      ({ code, verdict, run, refused } = await joinOrRequest({ tier: need, branch, sha, waitMin }, io));
    if (!verdict) {
      // Read by the landing, for a recorded check that may stand in (landing/local-check.ts).
      if (refused && out) writeFileSync(out, `refused=${refused.databaseId}\ncommit=${sha}\n`);
      io.log(`no verdict came back. Retry: ${toolCmd.prd} ci run ${need} --ref ${branch} --wait`);
      return code || EXIT.unknown;
    }
  }
  for (const line of verdictLines(verdict)) io.log(line);
  if (!verdictMeets(verdict, need)) {
    io.log(`the run reached ${verdict.ranTier ?? "no tier"}, below ${need}: refused`);
    return EXIT.unknown;
  }
  // A gate on the trunk itself reads a trunk verdict: the brake notices it cleared go.
  if (branch === trunk) clearFixedNotices(io, verdict, trunk);
  if (peek) return exitFor(kindOf(verdict));

  /** @type {import("./gate.mjs").Blamed | null} */ let blamed = null;
  if (needsBlame(verdict, touched)) {
    const result = await splitAgainstDev(
      { branch, verdict, run, waitMin, trunk, file: fileTrunkFailures, onCompared: tellBrakes },
      io,
    );
    if (typeof result === "string") io.log(`blame: ${result}`);
    else blamed = result;
  }
  const decision = decideGate({ verdict, tier: need, branch, touched, blamed, fixes });
  for (const line of decision.lines) io.log(line);
  // With a carried verdict: the wave's tier, both runs (ci file files each one's
  // flakes), and a flake if either flaked.
  const prior = carried?.verdict;
  // A carried verdict ran the branch's own files; a recheck may have run at a lower tier.
  if (decision.land) {
    const specs = touched.filter(
      (f) => ciTiers().isBrowserCheckFile(f) && io.git(["cat-file", "-e", `${sha}:${f}`]).ok,
    );
    for (const line of browserNotRunLines(ciTiers(), specs, (prior ?? verdict).ranTier)) io.log(line);
  }
  const kind = prior?.kind === "flake" && kindOf(verdict) === "green" ? "flake" : kindOf(verdict);
  const past = vouched.length ? ` (carried past ${vouched.map((v) => v.tip.slice(0, 8)).join(", ")})` : "";
  // A branch failure the trunk's comparison passed: land doesn't sync for it (RISA-3845).
  const passed = decision.land ? null : trunkPassed(blamed);
  if (out)
    writeFileSync(
      out,
      `${[
        `land=${decision.land ? 1 : 0}`,
        `kind=${kind}`,
        `ranTier=${prior ? `${prior.ranTier} (${verdict.ranTier} recheck)` : verdict.ranTier}${past}`,
        `commit=${verdict.commit}`,
        `run=${prior ? `${verdict.runId},${prior.runId}` : verdict.runId}`,
        `flakes=${decision.fileFlakes || (decision.land && (prior?.flaky ?? []).length > 0) ? 1 : 0}`,
        ...(passed ? [`trunkPassed=${passed}`] : []),
      ].join("\n")}\n`,
    );
  return decision.code;
}

/** TIER, or FLOOR where that is higher. @param {string} tier @param {string} floor */
export const atLeast = (tier, floor) => (tierRank(tier) < tierRank(floor) ? floor : tier);

/** The tier data's staticTier, for a caller that may not read the tiers itself (landing/static-by.ts). */
export const staticTierOf = () => ciTiers().STATIC_TIER;

/**
 * Whether the run of verdict V finished the static check, and it passed: no job crashed or never ran, and
 * none failed without a test's name, as a static job does. A tier reached doesn't say so: a run whose
 * static job crashed is a flake when its tests pass on their rerun.
 * @param {any} v
 */
export const staticDone = (v) =>
  !v.infra?.crash && ![v.infra?.jobs, v.infra?.notRun, v.failed?.unnamedJobs].some((list) => list?.length);

/**
 * Whether the GitHub run a landing of SHA rests on makes the project's static check on SHA itself, by
 * its standing verdict (FOUND, standingVerdict's): its own verdict, or the run asked for, reaches
 * STATIC, the tier data's staticTier, and a verdict there says the check passed. One carried from an
 * earlier commit doesn't count: a sync's or a later commit's lines were in no static check (RISA-5774).
 * @param {import("./gate.mjs").Walked} found
 * @param {string} sha
 * @param {string | null} staticTier
 */
export function runsStatic({ verdict, need }, sha, staticTier) {
  if (!staticTier || (verdict && (verdict.commit !== sha || !staticDone(verdict)))) return false;
  return tierRank(verdict ? verdict.ranTier : need) >= tierRank(staticTier);
}
