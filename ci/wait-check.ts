// Whether CI has finished with a commit: the check of a wait declared `--for ci:<sha>`, run again and
// again by the wait (loops/jobs/waits.ts), which ends one that hangs.
//
//   node ci/wait-check.ts <sha>    prints the result and exits 0 once it has; else exits 1
//
// A requested run's verdict, else the trunk's own run's, else a completed run that is neither
// cancelled nor skipped (its conclusion), only once no run on the sha is still pending (RISA-2015). Where
// all that ran was cancelled, that is the result: no other run is coming (RISA-5796).
import { spawnSync } from "node:child_process";
import { isMain } from "../loops/shared/is-main.mjs";
import { realIo } from "./ci-io.mjs";
import { commitRuns, findTrunkVerdict, findVerdict } from "./ci-runs.mjs";

const short = (sha: string) => sha.slice(0, 8);

/**
 * `ci:<sha>`: a finished CI run for SHA. READERS are ci-runs.mjs's lookups bound to an
 * Io: `findVerdict` (a requested run), `findTrunkVerdict` (the trunk's own) and
 * `commitRuns` (every run on the commit). The result is the verdict, or the newest
 * completed run's conclusion that is neither cancelled nor skipped (a skipped run says
 * nothing of the commit's checks), and only when no run on the sha is still pending
 * (RISA-2015). With no such run, a cancelled one is the result, said as that: a landing that ends early
 * cancels its run, and a wait on it would never end (RISA-5796). Null while no run is over, while one is
 * pending, or GitHub can't be read.
 */
export function ciMet(
  sha: string,
  {
    findVerdict,
    findTrunkVerdict,
    commitRuns,
  }: {
    findVerdict: (r: { sha: string }) => { verdict: any; run: any } | null;
    findTrunkVerdict: (r: { sha: string }) => { verdict: any; run: any } | null;
    commitRuns: (sha: string) => any[] | null;
  },
) {
  const verdictOf = (found: { verdict: any; run: any }, whose: string) =>
    `${found.verdict.kind} (${found.verdict.tier}, ${whose}) on ${short(sha)}${found.run?.url ? ` ${found.run.url}` : ""}`;
  const requested = findVerdict({ sha });
  if (requested === null) return null;
  if (requested.verdict) return verdictOf(requested, "requested run");
  const trunk = findTrunkVerdict({ sha });
  if (trunk === null) return null;
  if (trunk.verdict) return verdictOf(trunk, "trunk run");
  const runs = (commitRuns(sha) ?? []).filter((r) => r.headSha === sha);
  if (runs.some((r) => r.status !== "completed")) return null;
  const newest = runs
    .filter((r) => r.conclusion !== "skipped")
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const run = newest.find((r) => r.conclusion !== "cancelled") ?? newest[0];
  if (!run) return null;
  const said = `run ${run.conclusion || "completed"} on ${short(sha)}, no verdict`;
  const again = run.conclusion === "cancelled" ? ": ask for a new run" : "";
  return `${said}${again}${run.url ? ` ${run.url}` : ""}`;
}

/** SHA whole, a short one looked up in this folder's repo; null when it names no commit here. */
function wholeSha(sha: string): string | null {
  if (sha.length === 40) return sha;
  const r = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${sha}^{commit}`], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

if (isMain(import.meta.url)) {
  const sha = wholeSha(process.argv[2] ?? "");
  const io = { ...realIo(), log: () => {} };
  // The wait that runs this again and again is its parent: named as waiting for the commit's CI before any run
  // is read, so that a landing that ends early leaves that run going (RISA-5770). Its end ends that too.
  const done = sha ? io.waits?.().hold(sha, process.ppid) : undefined;
  const met =
    sha &&
    ciMet(sha, {
      findVerdict: (r) => findVerdict(r, io),
      findTrunkVerdict: (r) => findTrunkVerdict(r, io),
      commitRuns: (s) => commitRuns(io, s),
    });
  if (met) {
    console.log(met);
    done?.();
  }
  process.exitCode = met ? 0 : 1;
}
