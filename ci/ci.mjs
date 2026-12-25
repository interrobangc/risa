#!/usr/bin/env node
// ci: ask GitHub for a CI run of a branch, and read its verdict.
//
//   ci run <tier> [--ref <branch>] [--sha <commit>] [--files <file>[,<file>]…] [--wait [min]]
//       pushes the commit to ci/<tier>/<branch>, the only thing that starts the
//       workflow. First it runs the project's doc budget on the commit (the config's
//       docBudget hook, as land does): a doc the commit grows past its budget refuses
//       (exit 64, the hook's lines naming the doc, its size and its budget) before any CI
//       time is spent; a hook that didn't run is a warning; no hook, no check. A ref already at the commit reuses its live run, or is deleted
//       and pushed again (a push of the same commit starts nothing). With --wait
//       (default 30 min) it blocks until the verdict: exit 0 green, 1 brake, 2 file,
//       3 flake, 4 infra, 5 unknown, 6 time, 75 at the timeout. The ref is deleted only
//       after a final verdict; at a timeout it stays for `tidy`.
//       --files narrows the run to those test files: a throwaway commit on top of
//       the target adds the list, on its own ref, and its verdict never counts as
//       the branch's.
//       --force-flake <check> (candidate only) is the proof of the browser rerun: a
//       throwaway commit makes that check fail once, on its own ref. Expect exit 3
//       (flake); its verdict never counts as the branch's and writes no status.
//   ci [<branch>]
//       the latest whole-tier verdict for the branch's tip (exits by kind).
//   ci blame [<branch>] [--json]
//       splits a file or brake verdict against a run on dev's tip and files dev's
//       failures: exit 0 all dev's, 2 some the branch's, 5 unknown. A flake verdict's
//       flaky tests (passed on rerun) are the branch's when it changed their file,
//       with the slices that did, else dev's; nothing runs or is filed: same exits.
//   ci file [<branch>] [--sha <commit>] [--base <sha>] [--run <id>[,<id>]] [--no-push]
//       files the verdict's flakes (--run: those runs'); a file the branch touched
//       (against --base, else origin/dev) is the branch's and writes nothing: exit 0,
//       2 some the branch's, 5 unknown. --no-push leaves a quarantine commit on local dev.
//   ci gate <branch> [--sha <commit>] --tier <t> --base <sha> [--fixes B-n,…] [--out <file>] [--peek]
//       the landing gate: finds a whole-tier verdict for <t> or higher on the tip (or
//       behind only docs and tooling commits; behind a dev sync, a recheck at the tier
//       dev brought, carrying the pre-sync verdict), requests the run when there is
//       none, and decides (gate.mjs). Exit 0 lands; else the verdict kind's code. --out writes
//       key=value lines for landing/land.sh; --peek reads only: no run, no blame, no filing.
//   ci cancel <sha>
//       cancels the commit's live runs on ci/ refs and deletes those refs, and any ci/ ref
//       at the commit no run has started for (land's
//       watcher, when the trunk moves under a landing's run): exit 0, or 5.
//   ci status <branch>…
//       each branch's latest whole-tier verdict, cached, for the status command.
//   ci candidate cut [<commit>] | fix <commit> | status
//       a release candidate: an rc/ branch of a fixed dev commit, its PR into staging
//       and its candidate run (candidate.mjs). Exit 6 is a refusal.
//   ci promote [--accept-time --by-user "<the user's words>"]
//       merges the open candidate into staging when the newest candidate verdict on
//       its exact tip passes (promote.mjs), deletes its rc/ and ci/ refs and files a
//       passing flake's tests. Exit 6 is a refusal; exit 5 means the merge couldn't be
//       confirmed. --accept-time and --by-user are read and change nothing: a tier over
//       its seconds ceiling warns, never refuses (RISA-2888).
//   ci release [--wait <min>] [--rerun]
//       the main gate: the release tier on the head of the open staging to main PR
//       (its finished verdict if it has one), written as the release-gate status, and
//       its second-zone failures filed (release-gate.mjs). Exit 6 is a refusal.
//   ci override <commit> --reason "…"
//       the user's recorded way through the main gate: a real terminal, never an agent
//       session, and the typed short commit. Writes a PR comment, the status and a notice.
//   ci release-test <commit>
//       proves the release-gate write on a throwaway commit: always `error`, never a
//       pass, and refused for any commit reachable from staging or main.
//
// An infra verdict is rerun once (--failed). A whole-tier run's final verdict is
// written as the commit status <name>-ci/<tier> (the project's name); a narrowed run gets none.
//
// A cancelled run (unless it finished its verdict first: a whole one counts), a run with no verdict (reread a few times, a poll apart, once it
// completes) and an unreachable GitHub read as unknown, never green. Env: RISA_CI_POLL (seconds between polls, 15).
//
// Where each part lives (open just the one you change; this file is the CLI,
// main's dispatch, and the names other modules import from it):
//   verdict-shape.mjs, finding-key.mjs   what every part knows of a verdict, and of a failure
//   ci-io.mjs       EXIT, exitFor, the Io, Run, Board and Cache types, realIo
//   ci-runs.mjs     requesting and waiting for a run, reading verdicts, commit
//                   statuses, finding a commit's verdict (latestVerdict, ci <branch>)
//   ci-commits.mjs  the throwaway commits of --files and --force-flake
//   ci-blame.mjs    ci blame (the pure rules: blame.mjs)
//   brake-notice.mjs  the notice of a trunk brake: its text, its posting, and the
//                   sweep of the ones a trunk verdict cleared
//   ci-gate.mjs     ci gate (the pure rules: gate.mjs)
//   ci-file.mjs     ci file and ci zone-file, and the filing of the trunk's failures
//   findings.mjs    what a failure says in the backlog (filing.mjs: how it is written)
//   backlog-calls.mjs  the backlog's three commands, joined to the Io by main
//   ci-status.mjs   ci status
//   ci-args.mjs     the arguments of run, blame and file, and gate
//   candidate.mjs, promote.mjs, release-gate.mjs   ci candidate, promote,
//                   release, override and release-test
import { toolCmd } from "../loops/config/config.ts";
import { isMain } from "../loops/shared/is-main.mjs";

import { backlogCalls } from "./backlog-calls.mjs";
import { clearFixedNotices, sweepFixedNotices, tellBrakes } from "./brake-notice.mjs";
import { parseGateArgs, parseReadArgs, parseRunArgs, resolve } from "./ci-args.mjs";
import { blame, trunkBranch } from "./ci-blame.mjs";
import { forcedFlakeCommit, narrowedCommit } from "./ci-commits.mjs";
import { fileFlakes, fileSecondZone, fileTrunkFailures, fileZoneVerdict } from "./ci-file.mjs";
import { gate } from "./ci-gate.mjs";
import { EXIT, WORKFLOW_NAME, exitFor, realIo } from "./ci-io.mjs";
import { noWorkflow } from "./outstanding.mjs";
import {
  cancelRuns,
  deleteRef,
  findTipVerdict,
  findVerdict,
  latestVerdict,
  readVerdict,
  remoteSha,
  requestRun,
  verdictLines,
} from "./ci-runs.mjs";
import { ciStatus } from "./ci-status.mjs";
import { ciPorts } from "../loops/landing/door.ts";
import { runCandidate } from "./candidate.mjs";
import { runPromote } from "./promote.mjs";
import { runOverride, runRelease, runReleaseTest } from "./release-gate.mjs";

/**
 * @typedef {import("./ci-io.mjs").Result} Result
 * @typedef {import("./ci-io.mjs").Run} Run
 * @typedef {import("./ci-io.mjs").Board} Board
 * @typedef {import("./ci-io.mjs").Cache} Cache
 * @typedef {import("./backlog-calls.mjs").FilingIo} Io
 */

// What other modules and the tests import from here.
export {
  EXIT,
  WORKFLOW_NAME,
  blame,
  ciStatus,
  deleteRef,
  exitFor,
  fileFlakes,
  fileSecondZone,
  fileZoneVerdict,
  findTipVerdict,
  forcedFlakeCommit,
  gate,
  latestVerdict,
  narrowedCommit,
  parseRunArgs,
  readVerdict,
  realIo,
  remoteSha,
  requestRun,
  verdictLines,
};

/**
 * Whether SHA breaks the project's doc budget, which land would refuse only after the run
 * (RISA-2550): the hook's lines and a refusal line when it does; a warning when the hook
 * didn't run (land will refuse on that too, but it is no breach); no hook, false.
 * @param {Io} io @param {string} sha @param {string} trunk
 */
function overBudget(io, sha, trunk) {
  const r = io.docBudget?.(sha, trunk);
  if (!r || r.status === 0) return false;
  if (r.status !== 1) {
    io.log(
      `warning: the doc budget (the config's docBudget hook) failed to run (exit ${r.status}): land will refuse until it runs${r.err ? `: ${r.err.split("\n")[0]}` : ""}`,
    );
    return false;
  }
  for (const line of r.out.split("\n").filter(Boolean)) io.log(line);
  io.log(
    `ci: ${sha.slice(0, 8)} grows a doc past its budget (the config's docBudget hook), which land refuses: trim it, commit, then run; no CI run was requested`,
  );
  return true;
}

/**
 * What `ci` reaches the machine through: the client's real Io, landing's ports, and the backlog's
 * calls. Tests hand main their own.
 * @returns {Io}
 */
export const ciIo = () => ({ ...realIo(ciPorts()), ...backlogCalls() });

export async function main(/** @type {string[]} */ argv, io = ciIo()) {
  try {
    if (argv[0] === "run") {
      const { tier, ref, waitMin, files, forceFlake, ...asked } = parseRunArgs(argv.slice(1));
      const { branch, sha } = resolve(io, ref, asked.sha);
      if (noWorkflow(io, sha))
        throw new Error(
          `${sha.slice(0, 8)} holds no workflow in .github/workflows/, so no run would ever start: nothing was asked`,
        );
      // The trunk: land's budget base, and a requested run on it (whole or narrowed) clears the brake notices its verdict cleared.
      const trunk = trunkBranch();
      if (overBudget(io, sha, trunk)) return EXIT.usage;
      if (forceFlake) {
        const forced = forcedFlakeCommit({ sha, check: forceFlake }, io);
        return await requestRun(
          { tier, branch: `${branch}-forced-${forced.slice(0, 8)}`, sha: forced, waitMin },
          io,
        );
      }
      const onVerdict =
        branch === trunk ? (/** @type {any} */ v) => void clearFixedNotices(io, v, trunk) : undefined;
      if (!files.length) return await requestRun({ tier, branch, sha, waitMin, onVerdict }, io);
      const narrowed = narrowedCommit({ tier, sha, files }, io);
      return await requestRun(
        { tier, branch: `${branch}-narrowed-${narrowed.slice(0, 8)}`, sha: narrowed, waitMin, onVerdict },
        io,
      );
    }
    if (argv[0] === "candidate")
      return await runCandidate(argv.slice(1), io, {
        requestRun,
        findVerdict,
        deleteRef,
        verdictLines,
        exitFor,
      });
    if (argv[0] === "promote")
      return runPromote(argv.slice(1), io, { findTipVerdict, deleteRef, remoteSha, verdictLines });
    if (argv[0] === "release")
      return await runRelease(argv.slice(1), io, {
        findTipVerdict,
        requestRun,
        fileZoneVerdict,
        verdictLines,
        exitFor,
      });
    if (argv[0] === "override") return await runOverride(argv.slice(1), io);
    if (argv[0] === "release-test") return await runReleaseTest(argv.slice(1), io);
    if (argv[0] === "status") return ciStatus(argv.slice(1), io, (v) => sweepFixedNotices(io, v).swept);
    if (argv[0] === "zone-file") {
      const { ref, runId } = parseReadArgs("file", argv.slice(1));
      return fileSecondZone({ sha: resolve(io, ref).sha, runId }, io);
    }
    if (argv[0] === "blame" || argv[0] === "file") {
      const { ref, sha: asked, json, base, runId, noPush } = parseReadArgs(argv[0], argv.slice(1));
      const { branch, sha } = resolve(io, ref, asked);
      return argv[0] === "blame"
        ? await blame({ branch, sha, json, file: fileTrunkFailures, onCompared: tellBrakes }, io)
        : fileFlakes({ branch, sha, base, runId, noPush }, io);
    }
    if (argv[0] === "cancel") {
      if (argv.length !== 2) throw new Error("usage: ci cancel <sha>");
      return cancelRuns({ sha: resolve(io, argv[1]).sha }, io);
    }
    if (argv[0] === "gate") {
      const { ref, sha, ...request } = parseGateArgs(argv.slice(1));
      return await gate({ ...resolve(io, ref, sha), ...request }, io);
    }
    if (argv.length > 1 || argv[0]?.startsWith("-"))
      throw new Error(
        `usage: ${toolCmd.prd} ci [<branch>] | ci run <tier> [--ref <branch>] [--sha <commit>] [--files <file>…] [--force-flake <check>] [--wait [min]] | ci blame [<branch>] [--json] | ci file [<branch>] [--sha <commit>] [--base <sha>] [--run <id>[,<id>]] [--no-push] | ci gate <branch> [--sha <commit>] --tier <t> --base <sha> [--fixes B-n,…] [--out <file>] [--peek] | ci cancel <sha> | ci status <branch>… | ci candidate cut [<commit>] [--wait [min]] | ci candidate fix <commit> [--wait [min]] | ci candidate status | ci promote [--accept-time --by-user "…"] | ci release [--wait <min>] [--rerun] | ci override <commit> --reason "…" | ci release-test <commit> | ci zone-file [<branch>] [--run <id>]`,
      );
    return latestVerdict({ sha: resolve(io, argv[0] ?? null).sha }, io);
  } catch (e) {
    console.error(`ci: ${/** @type {Error} */ (e).message}`);
    return EXIT.usage;
  }
}

if (isMain(import.meta.url)) process.exit(await main(process.argv.slice(2)));
