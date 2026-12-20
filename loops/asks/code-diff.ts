// The diff a code review reads (landing-call-0), one rule for the brief's --stat (skeptic.ts)
// and the diff file beside it (code-review.ts). Apart from code-review.ts so that the skeptic's
// command line loads none of the backlog's modules.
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
 * The diff of a review at TIP, or its `--stat` with STAT; null when git can't read it. From the
 * trunk (TRUNK, a ref) on a first review. Past REVIEWED, an earlier reviewed tip: from there,
 * and only the files the branch itself changed, those in its diff against the trunk and those in its
 * own commits since, so a sync's trunk files aren't in it.
 */
export function fixDiff(
  repo: string,
  trunk: string,
  tip: string,
  reviewed: string | null,
  { stat = false }: { stat?: boolean } = {},
): string | null {
  const form = stat ? ["--stat"] : [];
  if (reviewed === null) return gitOut(repo, "diff", ...form, `${trunk}...${tip}`);
  const own = gitOut(repo, "diff", "--name-only", "--no-renames", "-z", `${trunk}...${tip}`);
  const since = gitOut(
    repo,
    ...["log", "--no-merges", "--format=", "--name-only", "--no-renames", "-z", `${reviewed}..${tip}`],
    ...["--not", trunk],
  );
  if (own === null || since === null) return null;
  const files = [...new Set([...own.split("\0"), ...since.split("\0")].map((f) => f.trim()))].filter(Boolean);
  if (!files.length) return "";
  return gitOut(repo, "--literal-pathspecs", "diff", ...form, reviewed, tip, "--", ...files);
}
