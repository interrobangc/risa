// Whether a slice's branch is merged into its topic's prd branch: the one reading the watch
// (sessions/watch.ts readBranchesMerged) and the slice budget (dispatch/slice-budget.ts) share
// (RISA-2577), so the two never disagree.
import { execFileSync } from "node:child_process";
import { basename } from "node:path";

/**
 * Each worktree of the repo at MAIN, its folder to its HEAD's commit, from one git call, so a
 * pass over many slices needs no rev-parse in each (RISA-4554). One with no commit is left out,
 * and a repo git can't read gives none: readBranchMerged then asks in the worktree itself.
 */
export function worktreeHeads(main: string): Map<string, string> {
  const out = new Map<string, string>();
  let text = "";
  try {
    text = execFileSync("git", ["-C", main, "worktree", "list", "--porcelain"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    // fallback: none known here; each worktree's own read names git's error
  }
  let dir = "";
  for (const line of text.split("\n")) {
    if (line.startsWith("worktree ")) dir = line.slice("worktree ".length);
    else if (/^HEAD (?!0+$)[0-9a-f]+$/.test(line)) out.set(dir, line.slice("HEAD ".length));
  }
  return out;
}

/**
 * Whether DIR's HEAD is a second-or-later parent of a merge commit on PRD's first-parent
 * chain: the slice's branch merged (a fresh branch, only an ancestor, isn't, nor is one whose
 * tip a sync merge inside another merged slice names). `error` is git's failure, when git
 * couldn't be read (a missing branch, a broken worktree): then `merged` is false. MERGES, when
 * given, keeps PRD's merges for the other slices of one pass over one repo, so each topic's are
 * read once (RISA-4485). KNOWN is DIR's HEAD when the caller has it (worktreeHeads). A merge never reaches its own second parent, so HEAD leaves none out.
 */
export function readBranchMerged(
  dir: string,
  prd: string,
  merges?: Map<string, string>,
  known?: string,
): { merged: boolean; error: string | null } {
  const git = (args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  try {
    const head = known ?? git(["rev-parse", "HEAD"]).trim();
    const text =
      merges?.get(prd) ??
      git(["rev-list", "--first-parent", "--merges", "--parents", prd, ...(merges ? [] : ["^HEAD"])]);
    merges?.set(prd, text);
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

/** The slices whose merge git couldn't read (each counted not merged), for people, or "". Pure. */
export function sayUnread(unread: { slice: string; error: string }[]) {
  return unread
    .map((u) => `couldn't read whether ${basename(u.slice)} is merged (counted not merged): ${u.error}`)
    .join("\n");
}
