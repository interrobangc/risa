// Whether a commit has landed, or Codex has reviewed a topic's PR: the checks of a wait declared
// `--for commit:<text>` or `--for review:<topic>`, run again and again by the wait (jobs/waits.ts),
// which ends one that hangs. Each prints its result and exits 0 once met; else, or when it can't
// read what it needs, it exits 1.
//
//   node loops/landing/wait-check.ts commit <text> [<since>]
//       origin's trunk tip by `git ls-remote`; only when it differs from WAIT_REF is it fetched,
//       into WAIT_REF (never origin/<trunk>: no opportunistic remote-tracking update, no
//       FETCH_HEAD), so it can't race a landing's or a sync's fetch. Met by a commit on WAIT_REF
//       whose full SHA starts with the text (7 to 40 hex characters; a SHA needs no SINCE, so one
//       already on the trunk is met at the first check, RISA-2109), or by one not in SINCE, the
//       declarer's commit, whose subject or body holds the text as a whole word (RISA-2108,
//       RISA-3253): a boundary is needed only at an end of the text that is a letter, digit or
//       `-`, so `(fixes-perf)` is met by `feat(fixes-perf): …` (RISA-3663). The log is read in
//       pages that stay under OUT_CAP, newest first.
//   node loops/landing/wait-check.ts review <topic> <seen file>
//       one plain call of the review script (no --wait, never --again): its exit and line, with a
//       count in the seen file of the same "no review under way" line.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { branchKinds } from "../config/config.ts";
import { isMain } from "../shared/is-main.mjs";

/** The local ref the commit condition fetches the trunk into; nothing else reads it. */
export const WAIT_REF = "refs/risa/wait-trunk";
/** Checks in a row of the same not-reviewing line that end a review wait. */
export const NO_REVIEW_CHECKS = 10;
/** The commits on the trunk past `since` a commit wait reads, newest first. */
const MAX_COMMITS = 500;
/** The commits a commit wait reads in one `git log` call, halved while a page overflows. */
const PAGE = 50;
/** The output a `runner` keeps: its tail, this many characters; more is cut from the head. */
export const OUT_CAP = 65_536;
const REVIEW_SH = join(import.meta.dirname, "review.sh");

/** The last line that said no review is under way, and how often in a row. */
type Seen = { line?: string; count?: number };
export type Ran = { code: number | null; out: string };
export type Git = (args: string[]) => Promise<Ran> | Ran;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const WORDISH = /[A-Za-z0-9-]/;

/**
 * Whether SUBJECT holds TEXT as a whole word: no letter, digit or `-` right before it
 * when TEXT starts with one, nor right after it when TEXT ends with one (`RISA-150` is
 * not in `RISA-1500`; `(fixes-perf)` is in `feat(fixes-perf): …`, RISA-3663).
 */
export const holdsWord = (subject: string, text: string) =>
  !!text &&
  new RegExp(
    `${WORDISH.test(text[0] ?? "") ? "(?<![A-Za-z0-9-])" : ""}${escape(text)}${
      WORDISH.test(text.at(-1) ?? "") ? "(?![A-Za-z0-9-])" : ""
    }`,
  ).test(subject);

/**
 * `commit:<text>`: the short SHA and subject of a commit on origin's TRUNK whose full SHA
 * starts with TEXT (7 to 40 hex characters, any case; an ancestor of the fetched trunk,
 * `since` or not: a SHA names one commit, so one already landed is met at once,
 * RISA-2109), or of a commit not in SINCE whose subject or body (merge branch names,
 * trailers) holds TEXT as a whole word; null when there is none or a read fails.
 */
export async function commitMet(
  text: string,
  { git, trunk, since = null }: { git: Git; trunk: string; since?: string | null },
) {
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
  const sha = /^[0-9a-f]{7,40}$/i.test(text) ? text.toLowerCase() : null;
  // A SHA reads its commit straight, with no `since` cut (RISA-2109): one the declarer
  // already holds is still the commit waited for. Not found (unfetched, ambiguous) or not
  // on the trunk falls through to the log below.
  if (sha) {
    const found = await git(["rev-parse", "--verify", "--quiet", `${sha}^{commit}`]);
    const full = found.code === 0 ? found.out.trim() : "";
    if (/^[0-9a-f]{40,}$/.test(full)) {
      const on = await git(["merge-base", "--is-ancestor", full, WAIT_REF]);
      if (on.code === 0) {
        const line = await git(["log", "-1", "--format=%h %s", full, "--"]);
        if (line.code === 0 && line.out.trim()) return line.out.trim();
      }
    }
  }
  // Paged, newest first, so a page never reaches the runner's cap, which keeps the tail and
  // would drop the newest commits (bodies make 500 commits run past it). A page that does
  // is read again at half the size; a single commit too long reads without its body.
  let skip = 0;
  let size = PAGE;
  let withBody = true;
  while (skip < MAX_COMMITS) {
    const count = Math.min(size, MAX_COMMITS - skip);
    const log = await git([
      "log",
      `--skip=${skip}`,
      `--max-count=${count}`,
      withBody ? "--format=%H%x1f%h%x1f%s%x1f%b%x1e" : "--format=%H%x1f%h%x1f%s%x1e",
      WAIT_REF,
      ...(since ? [`^${since}`] : []),
      "--",
    ]);
    if (log.code !== 0) return null;
    if (log.out.length >= OUT_CAP) {
      if (size > 1) size = Math.ceil(size / 2);
      else if (withBody) withBody = false;
      else return null;
      continue;
    }
    let read = 0;
    for (const record of log.out.split("\x1e")) {
      const [full, abbrev, subject, body] = record.replace(/^\n/, "").split("\x1f");
      if (!full || abbrev === undefined || subject === undefined) continue;
      read++;
      if (
        (sha && full.toLowerCase().startsWith(sha)) ||
        holdsWord(subject, text) ||
        holdsWord(body ?? "", text)
      )
        return `${abbrev} ${subject}`;
    }
    if (read < count) return null;
    skip += read;
    size = PAGE;
    withBody = true;
  }
  return null;
}

/**
 * `review:<topic>`: one plain call of the review script (RUN, returning its exit and its
 * stdout and stderr together). Met on 0 (clean), 1 (findings), 4 (out of credits), and 3
 * when its output says there is no open PR or the review is too long; 3 for any other
 * reason is not. Exit 2 with a `codex: reviewing` line clears SEEN; with any other line
 * (stale, waiting: no review under way) it counts the line in SEEN, a different line
 * starting at 1, and ends the wait at NO_REVIEW_CHECKS in a row: "no review coming".
 * The caller keeps SEEN from one check to the next (`seenBy`).
 */
export async function reviewMet(topic: string, run: (topic: string) => Promise<Ran> | Ran, seen: Seen) {
  const { code, out } = await run(topic);
  const lines = String(out ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const line = lines.find((l) => l.startsWith("codex: ")) ?? lines.at(-1) ?? "";
  const said = (what: string) => (line ? `${what}: ${line}` : what);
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

/** A command run here: its exit code and its stdout and stderr together (the last OUT_CAP characters). */
export const runner = (bin: string, args: string[], cwd: string = process.cwd()): Promise<Ran> =>
  new Promise((resolve) => {
    let out = "";
    const child = spawn(bin, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    const take = (d: Uint8Array) => {
      out = (out + d).slice(-OUT_CAP);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", () => resolve({ code: null, out }));
    child.on("close", (code: number | null) => resolve({ code, out }));
  });

/**
 * CHECK given what the checks before it saw, kept in FILE between them. Only those of the same RUN of
 * the wait (the process that started this one) count: one brought back after a reboot starts again.
 */
export async function seenBy<T>(file: string, run: number, check: (seen: Seen) => Promise<T>): Promise<T> {
  let kept: { run?: number; seen?: Seen } = {};
  try {
    kept = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    // none yet on the first check; anything else starts the count again, so it is said
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`couldn't read what the last checks saw: ${e instanceof Error ? e.message : e}`);
  }
  const seen = kept.run === run ? (kept.seen ?? {}) : {};
  const result = await check(seen);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ run, seen }));
  return result;
}

async function check([kind, value = "", extra = ""]: string[]): Promise<string | null> {
  if (kind === "commit")
    return commitMet(value, {
      git: (args) => runner("git", args),
      trunk: branchKinds().trunk,
      since: extra || null,
    });
  if (kind === "review")
    return seenBy(extra, process.ppid, (seen) =>
      reviewMet(value, (topic) => runner("bash", [REVIEW_SH, topic]), seen),
    );
  throw new Error("usage: wait-check.ts commit <text> [<since>] | review <topic> <seen file>");
}

if (isMain(import.meta.url)) {
  const met = await check(process.argv.slice(2));
  if (met) console.log(met);
  process.exitCode = met ? 0 : 1;
}
