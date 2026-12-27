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

/** The files the branch changes against the trunk (`own`), and those its own commits since REVIEWED touched (`since`); null when git can't say. */
function branchFiles(repo: string, trunk: string, tip: string, reviewed: string) {
  const own = gitOut(repo, "diff", "--name-only", "--no-renames", "-z", `${trunk}...${tip}`);
  const since = gitOut(
    repo,
    ...["log", "--no-merges", "--format=", "--name-only", "--no-renames", "-z", `${reviewed}..${tip}`],
    ...["--not", trunk],
  );
  if (own === null || since === null) return null;
  const names = (out: string) => [...new Set(out.split("\0").map((f) => f.trim()))].filter(Boolean);
  return { own: names(own), since: names(since) };
}

/** The files the branch's commits since REVIEWED put back as the trunk has them; null when git can't say. */
export function undoneSince(repo: string, trunk: string, tip: string, reviewed: string): string[] | null {
  const files = branchFiles(repo, trunk, tip, reviewed);
  return files && files.since.filter((f) => !files.own.includes(f));
}

/**
 * The diff of a review at TIP, or its `--stat` with STAT; null when git can't read it. From the
 * trunk (TRUNK, a ref) on a first review. Past REVIEWED, an earlier reviewed tip: from there,
 * and only the files the branch itself changed, those in its diff against the trunk and those in its
 * own commits since, so a sync's trunk files aren't in it. PASTGO: that review was a go, so a file put back as
 * the trunk has it (undoneSince) is left out: all it could show is reviewed code taken away, which a reviewer
 * asks back for (RISA-5639). Past blockers it stays: taking the code out may be the fix.
 */
export function fixDiff(
  repo: string,
  trunk: string,
  tip: string,
  reviewed: string | null,
  { stat = false, pastGo = false }: { stat?: boolean; pastGo?: boolean } = {},
): string | null {
  const form = stat ? ["--stat"] : [];
  if (reviewed === null) return gitOut(repo, "diff", ...form, `${trunk}...${tip}`);
  const changed = branchFiles(repo, trunk, tip, reviewed);
  if (!changed) return null;
  const files = pastGo ? changed.own : [...new Set([...changed.own, ...changed.since])];
  if (!files.length) return "";
  return gitOut(repo, "--literal-pathspecs", "diff", ...form, reviewed, tip, "--", ...files);
}
