// prior-verdict.mjs: a passing `ci/` verdict this run can carry instead of running its
// suite. A main-push or PR run of a project's CI runs it first: when the commit, or a
// parent with the same tree (a `--no-ff` landing that was in sync, a release merge), has
// a passing verdict of the trunk tier from a `ci/` run, it writes that verdict for this
// run's commit and the workflow skips its tests. Anything else (no match, GitHub or the
// tier data unreadable, any error) runs the suite as before; it always exits 0.
// It imports only Node built-ins and Risa's own files, so a project's workflow runs it
// from a plain clone of its pinned tag, with RISA_CONFIG naming the project's config.
// Its inputs, from the workflow's env:
//   PRIOR_SHA        the commit whose tree is matched (github.sha: on a PR, the merge
//                    commit); VERDICT_COMMIT when unset
//   VERDICT_COMMIT   the commit the run's verdict names (as the verdict job sets it)
//   VERDICT_RUN_ID   the run's id
//   VERDICT_OUT      the file the carried verdict goes to (verdict.json)
//   GITHUB_OUTPUT    the step's outputs file: `found=true` once the verdict file is
//                    written, else `found=false`
//   RISA_CONFIG      the project's config, as every CI part reads it
// Its output: the verdict file (write-verdict.mjs's format, version 1, with
// `carriedFrom: { commit, runId }` naming the verdict it carries), `found`, and one line.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { isMain } from "../loops/shared/is-main.mjs";
import { realIo } from "./ci-io.mjs";
import { findVerdict } from "./ci-runs.mjs";
import { releasePasses } from "./gate.mjs";
import { tierData } from "./tier-data.mjs";

/**
 * @typedef {import("./ci-io.mjs").Io} Io
 * @typedef {import("./ci-io.mjs").Run} Run
 * @typedef {{ verdict: any, run: Run | null, from: string | null }} Prior
 */

/**
 * The commits whose verdict holds for SHA's tree: SHA, then each parent with the same
 * tree, in parent order. A git call that fails leaves only SHA.
 * @param {string} sha @param {Io} io
 */
function candidates(sha, io) {
  const tree = io.git(["rev-parse", `${sha}^{tree}`]);
  const parents = io.git(["log", "-1", "--format=%P", sha]);
  if (!tree.ok || !parents.ok || !tree.out) return [sha];
  const same = parents.out
    .split(/\s+/)
    .filter(Boolean)
    .filter((p) => {
      const t = io.git(["rev-parse", `${p}^{tree}`]);
      return t.ok && t.out === tree.out;
    });
  return [sha, ...same];
}

/**
 * The first passing verdict of the tier for SHA's tree: `{ verdict, run, from }` (from:
 * the commit it names), `{ verdict: null, run: null, from: null }` for none, or null when
 * GitHub can't be read.
 * @param {{ sha: string, tier: string }} request
 * @param {Io} io
 * @returns {Prior | null}
 */
export function priorVerdict({ sha, tier }, io) {
  for (const c of candidates(sha, io)) {
    const found = findVerdict({ sha: c, accept: (v) => releasePasses(v, tier, c).pass }, io);
    if (found === null) return null;
    if (found.verdict) return { verdict: found.verdict, run: found.run, from: c };
  }
  return { verdict: null, run: null, from: null };
}

/**
 * The verdict this run records: the found one, named for COMMIT and this run, with
 * `carriedFrom` the verdict it came from.
 * @param {Prior} found @param {{ commit: string, runId: string }} run
 */
export const carryVerdict = (found, { commit, runId }) => ({
  ...found.verdict,
  commit,
  target: commit,
  runId: String(runId),
  carriedFrom: { commit: found.from, runId: found.verdict.runId },
});

/**
 * The entry's work: find a prior verdict, write it to VERDICT_OUT and `found` to
 * GITHUB_OUTPUT. Never throws. IO defaults to the real one.
 * @param {Record<string, string | undefined>} env
 * @param {Io} [io]
 * @returns {{ found: boolean, line: string }}
 */
export function recordPrior(env, io) {
  let found = false;
  let line;
  try {
    const tier = tierData().TRUNK_TIER;
    const live = io ?? realIo();
    const commit = env.VERDICT_COMMIT ?? "";
    const sha = env.PRIOR_SHA || commit;
    if (!sha) throw new Error("no commit given (PRIOR_SHA, VERDICT_COMMIT)");
    const hit = priorVerdict({ sha, tier }, live);
    if (hit === null) line = "GitHub unreadable";
    else if (!hit.verdict || !hit.from) line = "no passing verdict for this tree";
    else {
      const verdict = carryVerdict(hit, { commit, runId: env.VERDICT_RUN_ID ?? "" });
      const out = env.VERDICT_OUT || "verdict.json";
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, `${JSON.stringify(verdict, null, 2)}\n`);
      found = true;
      line = `prior verdict: ${verdict.kind} · ${tier} · carried from ${hit.from.slice(0, 8)} (run ${hit.verdict.runId})`;
    }
  } catch (e) {
    const err = /** @type {any} */ (e);
    line = Array.isArray(err?.problems) ? err.problems.join("; ") : String(err?.message ?? err);
  }
  if (!found) line = `prior verdict: ${line}; running the suite`;
  if (env.GITHUB_OUTPUT) {
    try {
      appendFileSync(env.GITHUB_OUTPUT, `found=${found}\n`);
    } catch (e) {
      line += ` (could not write GITHUB_OUTPUT: ${e instanceof Error ? e.message : e})`;
    }
  }
  return { found, line };
}

if (isMain(import.meta.url)) {
  console.log(recordPrior(process.env).line);
  process.exitCode = 0;
}
