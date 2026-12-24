// Whether merging the trunk into a branch would stop on a conflict, asked of git merge-tree: no
// worktree is touched. And, once a sync has stopped on one, which of the trunk's commits it is with.
import { spawnSync } from "node:child_process";

import { type GitIn, gitIn, trimmed } from "./phase-run.ts";
import {
  BUDGETS_FILE,
  TIMES_FILE,
  budgetsResolveInMerge,
  pairsResolveInMerge,
  resolvesInMerge,
  timesResolveInMerge,
} from "./sync-changelog.ts";
import { CONTEXT_PAIRS } from "./ci-paths.ts";
import { listTaken } from "./trunk-drift.ts";

/** The files whose conflict a sync settles itself (sync-changelog.ts), each with who says whether it does. */
const SETTLED: Record<string, (repo: string, trunk: string, branch: string) => boolean> = {
  "CHANGELOG.md": resolvesInMerge,
  [BUDGETS_FILE]: budgetsResolveInMerge,
  [TIMES_FILE]: timesResolveInMerge,
  [CONTEXT_PAIRS]: pairsResolveInMerge,
};

/** Whether a merge stops, and the files it would stop on that a sync settles: the caller syncs first. */
export type TrialMerge = { conflicts: boolean; taken: string[] };

/**
 * TRUNK merged into BRANCH in REPO. A conflict on one of CI's LISTS the branch only took is none, since a
 * sync takes the trunk's copy again (RISA-1448); nor, with SETTLES, is one a sync settles. Both are named
 * in `taken`. A merge-tree that can't run says nothing: a later merge still judges it.
 */
export function trialMerge(
  repo: string,
  trunk: string,
  branch: string,
  lists: string[],
  { settles }: { settles: boolean },
): TrialMerge {
  const none: TrialMerge = { conflicts: false, taken: [] };
  const words = ["merge-tree", "--write-tree", "--no-messages", "--name-only", trunk, branch];
  const r = spawnSync("git", ["-C", repo, ...words], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 1) return none;
  const ask = gitIn(repo, "ignore");
  const taken: string[] = [];
  for (const file of trimmed(r.stdout).split("\n").slice(1).filter(Boolean)) {
    if (settles && settledBySync(repo, trunk, branch, file)) taken.push(file);
    else {
      const base = lists.includes(file) ? ask("merge-base", branch, trunk) : null;
      if (base === null || !listTaken(ask, branch, file, trunk, base)) return { conflicts: true, taken: [] };
      taken.push(file);
    }
  }
  return { conflicts: false, taken };
}

function settledBySync(repo: string, trunk: string, branch: string, file: string): boolean {
  const settles = Object.hasOwn(SETTLED, file) ? SETTLED[file] : undefined;
  try {
    return settles?.(repo, trunk, branch) ?? false;
  } catch {
    // fallback: a side that can't be read isn't settled: the conflict stands
    return false;
  }
}

/** The files the merge of TRUNK into BRANCH stops on, for a refusal's words. */
export function conflictedFiles(repo: string, trunk: string, branch: string): string[] {
  const words = ["merge-tree", "--write-tree", "--no-messages", "--name-only", trunk, branch];
  const r = spawnSync("git", ["-C", repo, ...words], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  return trimmed(r.stdout).split("\n").slice(1).filter(Boolean);
}

const CLASHES = 3;

/**
 * After a sync stopped in WORKTREE: the trunk's commits the branch lacks that touch the conflicted files,
 * as landed (a merge counts against the trunk before it, which a pathspec log can drop), three at most,
 * `<hash> <subject>`, a hotfix's marked: by its subject naming a merged hotfix branch, or a hotfix ref
 * at its merged tip; never by a `fix(` subject, which every fix topic's landing has (RISA-1975).
 */
export function syncClash(ask: GitIn, worktree: string, range: string, hotfix: string): string {
  const unmerged = gitIn(worktree, "ignore")("diff", "--name-only", "--diff-filter=U");
  const files = new Set((unmerged ?? "").split("\n").filter(Boolean));
  if (!files.size) return "";
  const log = [
    "log",
    "--first-parent",
    "--diff-merges=first-parent",
    "--name-only",
    "--format=%x01%h %s",
    range,
  ];
  const found: string[] = [];
  for (const commit of (ask(...log) ?? "").split("\x01").slice(1)) {
    const [head = "", ...changed] = commit.split("\n");
    if (!changed.some((file) => files.has(file))) continue;
    const [sha = ""] = head.split(" ");
    const refs = () =>
      (
        ask(
          "for-each-ref",
          ...["--points-at", `${sha}^2`, "--format=%(refname:lstrip=2)", "refs/heads", "refs/remotes"],
        ) ?? ""
      ).split("\n");
    const named = head.includes(`'${hotfix}`) || head.includes(`/${hotfix}`);
    const own = (ref: string) => ref.startsWith(hotfix) || ref.replace(/^[^/]*\//, "").startsWith(hotfix);
    found.push(named || refs().some(own) ? `${head} (hotfix)` : head);
    if (found.length === CLASHES) break;
  }
  return found.join(", ");
}
