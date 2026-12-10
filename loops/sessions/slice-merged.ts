// Whether a slice's branch is merged into its topic's prd branch: the one reading the watch
// (sessions/watch.ts readBranchesMerged) and the slice budget (dispatch/slice-budget.ts) share
// (RISA-2577), so the two never disagree.
import { execFileSync } from "node:child_process";

/**
 * Whether DIR's HEAD is a second-or-later parent of a merge commit on PRD's first-parent
 * chain: the slice's branch merged (a fresh branch, only an ancestor, isn't, nor is one whose
 * tip a sync merge inside another merged slice names). `error` is git's failure, when git
 * couldn't be read (a missing branch, a broken worktree): then `merged` is false.
 */
export function readBranchMerged(dir: string, prd: string): { merged: boolean; error: string | null } {
  const git = (args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  try {
    const head = git(["rev-parse", "HEAD"]).trim();
    const merges = git(["rev-list", "--first-parent", "--merges", "--parents", prd, "^HEAD"]);
    return {
      merged: merges.split("\n").some((l: string) => l.split(" ").slice(2).includes(head)),
      error: null,
    };
  } catch (e) {
    const err = e as { stderr?: unknown; message?: string };
    const text = String(err.stderr ?? "").trim() || err.message || String(e);
    return { merged: false, error: text.split("\n")[0] };
  }
}
