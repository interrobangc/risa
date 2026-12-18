// Whether a slice's branch is merged into its topic's prd branch: the one reading the watch
// (sessions/watch.ts readBranchesMerged) and the slice budget (dispatch/slice-budget.ts) share
// (RISA-2577), so the two never disagree.
import { execFileSync } from "node:child_process";

/**
 * Whether DIR's HEAD is a second-or-later parent of a merge commit on PRD's first-parent
 * chain: the slice's branch merged (a fresh branch, only an ancestor, isn't, nor is one whose
 * tip a sync merge inside another merged slice names). `error` is git's failure, when git
 * couldn't be read (a missing branch, a broken worktree): then `merged` is false. MERGES, when
 * given, keeps PRD's merges for the other slices of one pass over one repo, so each topic's are
 * read once (RISA-4485). A merge never reaches its own second parent, so HEAD leaves none out.
 */
export function readBranchMerged(
  dir: string,
  prd: string,
  merges?: Map<string, string>,
): { merged: boolean; error: string | null } {
  const git = (args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  try {
    const head = git(["rev-parse", "HEAD"]).trim();
    let text = merges?.get(prd);
    if (text === undefined) {
      text = git(["rev-list", "--first-parent", "--merges", "--parents", prd, ...(merges ? [] : ["^HEAD"])]);
      merges?.set(prd, text);
    }
    return {
      merged: text.split("\n").some((l: string) => l.split(" ").slice(2).includes(head)),
      error: null,
    };
  } catch (e) {
    const err = e as { stderr?: unknown; message?: string };
    const text = String(err.stderr ?? "").trim() || err.message || String(e);
    return { merged: false, error: text.split("\n")[0] };
  }
}
