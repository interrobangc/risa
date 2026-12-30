// The diff a code review reads (landing-call-0), one rule for the brief's --stat (code-brief.ts)
// and the diff file beside it (code-review.ts).
import { spawnSync } from "node:child_process";

/** Git in REPO: its stdout, or null on a failure. */
export const gitOut = (repo: string, ...args: string[]): string | null => {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
};

/** The trunk's ref in REPO: the local branch, else its origin copy, else undefined. */
export const trunkRef = (repo: string, trunk: string): string | undefined =>
  [trunk, `origin/${trunk}`].find((ref) => gitOut(repo, "rev-parse", "--verify", "-q", ref) != null);

/**
 * The files the branch changes against the trunk (`own`), and those it has touched since REVIEWED or changed at it
 * (`since`): a merge that takes the trunk's version of one leaves no commit of the branch's own on it. Null when git
 * can't say.
 */
function branchFiles(repo: string, trunk: string, tip: string, reviewed: string) {
  const changed = (at: string) =>
    gitOut(repo, "diff", "--name-only", "--no-renames", "-z", `${trunk}...${at}`);
  const [own, then] = [changed(tip), changed(reviewed)];
  const since = gitOut(
    repo,
    ...["log", "--no-merges", "--format=", "--name-only", "--no-renames", "-z", `${reviewed}..${tip}`],
    ...["--not", trunk],
  );
  if (own === null || then === null || since === null) return null;
  const names = (out: string) => [...new Set(out.split("\0").map((f) => f.trim()))].filter(Boolean);
  return { own: names(own), since: names(`${since}\0${then}`) };
}

/**
 * The diff of a review at TIP, or its `--stat` with STAT; CONTEXT lines shown round each change (git's own 3 by default); null when git can't read it. From the
 * trunk (TRUNK, a ref) on a first review. Past REVIEWED, an earlier reviewed tip: from there,
 * and only the files the branch itself changed, now, then or since (branchFiles), so a sync's trunk files aren't in it. PASTGO: that review was a go, so a file put back as
 * the trunk has it is left out, and named in `undone`: all it could show is reviewed code taken away, which a reviewer
 * asks back for (RISA-5639). Past blockers it stays: taking the code out may be the fix.
 */
export function fixRead(
  repo: string,
  trunk: string,
  tip: string,
  reviewed: string | null,
  { stat = false, pastGo = false, context }: DiffOpts = {},
): { diff: string; undone: string[] } | null {
  const form = stat ? ["--stat"] : context === undefined ? [] : [`--unified=${context}`];
  const read = (diff: string | null, undone: string[] = []) => (diff === null ? null : { diff, undone });
  if (reviewed === null) return read(gitOut(repo, "diff", ...form, `${trunk}...${tip}`));
  const changed = branchFiles(repo, trunk, tip, reviewed);
  if (!changed) return null;
  const undone = changed.since.filter((f) => !changed.own.includes(f));
  const files = pastGo ? changed.own : [...changed.own, ...undone];
  if (!files.length) return read("", undone);
  return read(gitOut(repo, "--literal-pathspecs", "diff", ...form, reviewed, tip, "--", ...files), undone);
}
type DiffOpts = { stat?: boolean; pastGo?: boolean; context?: number };

/** fixRead's diff alone. */
export const fixDiff = (...args: Parameters<typeof fixRead>): string | null => fixRead(...args)?.diff ?? null;
