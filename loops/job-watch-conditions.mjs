// The readers of a wait's world conditions (RISA-1708): `commit:<text>`, `ci:<sha>` and
// `review:<topic>`. Each takes its reader as an argument (a git runner, the CI lookups,
// the review runner), so tests stub them; job-watch.mjs's READERS hands in the real ones
// (`runner`, `reviewRunner`, ci/ci-runs.mjs over ci-io's realIo). Each returns its result
// line when met, else null; a reader that fails is not met.
//
//   commitMet  origin's trunk tip by `git ls-remote`; only when it differs from WAIT_REF
//              is it fetched, into WAIT_REF (never origin/<trunk>: no opportunistic
//              remote-tracking update, no FETCH_HEAD), so it can't race a landing's or a
//              sync's fetch. Met by a commit on WAIT_REF not in `since` whose subject
//              holds the text as a whole word.
//   ciMet      a requested run's verdict, else the trunk's own run's, else a completed
//              run that isn't cancelled (its conclusion).
//   reviewMet  one plain call of the review script (no --wait, never --again): its exit
//              and line, with a count in SEEN of the same "no review under way" line.
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The local ref the commit condition fetches the trunk into; nothing else reads it. */
export const WAIT_REF = "refs/risa/wait-trunk";
/** Checks in a row of the same not-reviewing line that end a review wait. */
export const NO_REVIEW_CHECKS = 10;
/** The commits on the trunk past `since` a commit wait reads, newest first. */
const MAX_COMMITS = 500;
const REVIEW_SH = join(dirname(fileURLToPath(import.meta.url)), "review.sh");

/** @typedef {{ code: number | null, out: string }} Ran */
/** @typedef {(args: string[]) => Promise<Ran> | Ran} Git */

const short = (/** @type {string} */ sha) => String(sha ?? "").slice(0, 8);
const escape = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether SUBJECT holds TEXT as a whole word: no letter, digit or `-` right before or
 * after it (`RISA-150` is not in `RISA-1500`).
 * @param {string} subject @param {string} text
 */
export const holdsWord = (subject, text) =>
  !!text && new RegExp(`(?<![A-Za-z0-9-])${escape(text)}(?![A-Za-z0-9-])`).test(subject);

/**
 * `commit:<text>`: the short SHA and subject of a commit on origin's TRUNK, not in SINCE,
 * whose subject holds TEXT as a whole word; null when there is none or a read fails.
 * @param {string} text
 * @param {{ git: Git, trunk: string, since?: string | null }} o
 */
export async function commitMet(text, { git, trunk, since = null }) {
  const remote = await git(["ls-remote", "origin", `refs/heads/${trunk}`]);
  const tip = remote.code === 0 ? (remote.out.trim().split(/\s+/)[0] ?? "") : "";
  if (!/^[0-9a-f]{7,}$/.test(tip)) return null;
  const local = await git(["rev-parse", "--verify", "--quiet", `${WAIT_REF}^{commit}`]);
  if (local.code !== 0 || local.out.trim() !== tip) {
    const f = await git([
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-write-fetch-head",
      "--refmap=",
      "origin",
      `+refs/heads/${trunk}:${WAIT_REF}`,
    ]);
    if (f.code !== 0) return null;
  }
  const log = await git([
    "log",
    `--max-count=${MAX_COMMITS}`,
    "--format=%h%x09%s",
    WAIT_REF,
    ...(since ? [`^${since}`] : []),
    "--",
  ]);
  if (log.code !== 0) return null;
  for (const line of log.out.split("\n")) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const subject = line.slice(tab + 1);
    if (holdsWord(subject, text)) return `${line.slice(0, tab)} ${subject}`;
  }
  return null;
}

/**
 * `ci:<sha>`: a finished CI run for SHA. READERS are ci-runs.mjs's lookups bound to an
 * Io: `findVerdict` (a requested run), `findTrunkVerdict` (the trunk's own) and
 * `commitRuns` (every run on the commit). The result is the verdict, or a completed,
 * not cancelled run's conclusion; null while none is, or GitHub can't be read.
 * @param {string} sha
 * @param {{ findVerdict: (r: { sha: string }) => { verdict: any, run: any } | null, findTrunkVerdict: (r: { sha: string }) => { verdict: any, run: any } | null, commitRuns: (sha: string) => any[] | null }} readers
 */
export function ciMet(sha, { findVerdict, findTrunkVerdict, commitRuns }) {
  const verdictOf = (/** @type {{ verdict: any, run: any }} */ found, /** @type {string} */ whose) =>
    `${found.verdict.kind} (${found.verdict.tier}, ${whose}) on ${short(sha)}${found.run?.url ? ` ${found.run.url}` : ""}`;
  const requested = findVerdict({ sha });
  if (requested === null) return null;
  if (requested.verdict) return verdictOf(requested, "requested run");
  const trunk = findTrunkVerdict({ sha });
  if (trunk === null) return null;
  if (trunk.verdict) return verdictOf(trunk, "trunk run");
  const run = (commitRuns(sha) ?? [])
    .filter((r) => r.headSha === sha && r.status === "completed" && r.conclusion !== "cancelled")
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
  if (!run) return null;
  return `run ${run.conclusion || "completed"} on ${short(sha)}, no verdict${run.url ? ` ${run.url}` : ""}`;
}

/**
 * `review:<topic>`: one plain call of the review script (RUN, returning its exit and its
 * stdout and stderr together). Met on 0 (clean), 1 (findings), 4 (out of credits), and 3
 * when its output says there is no open PR or the review is too long; 3 for any other
 * reason is not. Exit 2 with a `codex: reviewing` line clears SEEN; with any other line
 * (stale, waiting: no review under way) it counts the line in SEEN, a different line
 * starting at 1, and ends the wait at NO_REVIEW_CHECKS in a row: "no review coming".
 * SEEN is the running poll's own object; nothing stores it.
 * @param {string} topic
 * @param {(topic: string) => Promise<Ran> | Ran} run
 * @param {{ line?: string, count?: number }} seen
 */
export async function reviewMet(topic, run, seen) {
  const { code, out } = await run(topic);
  const lines = String(out ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const line = lines.find((l) => l.startsWith("codex: ")) ?? lines.at(-1) ?? "";
  const said = (/** @type {string} */ what) => (line ? `${what}: ${line}` : what);
  if (code === 0) return said("clean");
  if (code === 1) return said("findings");
  if (code === 4) return said("out of credits");
  if (code === 3) {
    const noPr = lines.find((l) => /no open PR/.test(l));
    if (noPr) return `no open PR: ${noPr}`;
    if (lines.some((l) => /too long/.test(l))) return said("too long");
    return null;
  }
  if (code !== 2) return null;
  if (line.startsWith("codex: reviewing")) {
    delete seen.line;
    delete seen.count;
    return null;
  }
  seen.count = seen.line === line ? (seen.count ?? 0) + 1 : 1;
  seen.line = line;
  if (seen.count < NO_REVIEW_CHECKS) return null;
  return `no review coming: ${line}; ask with \`risa review ${topic} --again\`, then declare the wait again`;
}

/**
 * A command run in its own process group in CWD: its exit code and its stdout and stderr
 * together (the last 64 KiB). An abort of SIGNAL ends the group and reads as exit null.
 * @param {string} bin @param {string[]} args @param {{ cwd: string, signal: AbortSignal }} o
 * @returns {Promise<Ran>}
 */
export const runner = (bin, args, { cwd, signal }) =>
  new Promise((resolve) => {
    let out = "";
    const child = spawn(bin, args, { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const kill = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // the group is gone
      }
      resolve({ code: null, out });
    };
    if (signal.aborted) return kill();
    signal.addEventListener("abort", kill, { once: true });
    const take = (/** @type {Buffer} */ d) => {
      out = (out + d).slice(-65_536);
    };
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);
    child.on("error", () => resolve({ code: null, out }));
    child.on("close", (code) => {
      signal.removeEventListener("abort", kill);
      resolve({ code, out });
    });
  });

/** The review script, run plainly on a topic in CWD. @param {{ cwd: string, signal: AbortSignal }} o */
export const reviewRunner = (o) => (/** @type {string} */ topic) => runner("bash", [REVIEW_SH, topic], o);
