// What git and the hand-off files say of a topic's slices, for the watch (RISA-5043). Each answer that
// can't be read counts as no, so the watch never takes a failure for a merge.
import { execFileSync } from "node:child_process";
import { branchKinds } from "../config/config.ts";
import { checkedCommit } from "../testing/door.ts";
import { isFinal, readHandoff } from "./handoff.ts";
import { readWriter } from "./handoff-writer.ts";
import { readBranchMerged } from "./slice-merged.ts";
import type { WorkerFacts } from "./watch-facts.ts";
import { iso } from "./watch-settings.ts";

/** Whether a worktree has a merge under way. */
function mergingIn(dir: string) {
  try {
    execFileSync("git", ["-C", dir, "rev-parse", "-q", "--verify", "MERGE_HEAD"], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    return true;
  } catch (e) {
    // Exit 1: no MERGE_HEAD, no merge under way.
    if ((e as { status?: number }).status !== 1)
      console.error(`watch: reading MERGE_HEAD: ${(e as Error).message}`);
    return false;
  }
}

/** Whether HEAD is already in the topic's PRD branch (read in DIR); false on any error. */
function mergedInto(dir: string, head: string, topic: string) {
  try {
    execFileSync(
      "git",
      ["-C", dir, "merge-base", "--is-ancestor", head, branchKinds().branch("prd", topic)],
      {
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    return true;
  } catch (e) {
    // Exit 1: not an ancestor.
    if ((e as { status?: number }).status !== 1)
      console.error(`watch: reading whether a hand-off's head is merged: ${(e as Error).message}`);
    return false;
  }
}

/**
 * Whether each slice's branch is merged into the topic's PRD branch (slice-merged.ts,
 * the reading the slice budget shares), by number, and the
 * slices whose merge git couldn't read, each with git's error and counted not merged
 * (RISA-2796): the watch says so rather than reading a failure as "not merged".
 */
export function readBranchesMerged(slices: { n: string; name: string; dir: string }[], topic: string) {
  const merged: Record<string, boolean> = {};
  const unread: { slice: string; error: string }[] = [];
  for (const s of slices) {
    const r = readBranchMerged(s.dir, branchKinds().branch("prd", topic));
    merged[s.n] = r.merged;
    if (r.error !== null) unread.push({ slice: s.name, error: r.error });
  }
  return { merged, unread };
}

/**
 * Whether HEAD, DIR's tip on BRANCH, is in PRD (an ancestor) with commits past its fork, the
 * oldest commit of BRANCH's reflog (RISA-4468): merged by a fast-forward or inside another
 * merge, which readBranchMerged doesn't count. A fresh branch, its tip still its fork, isn't.
 * False on any error or with no reflog.
 */
export function readTipMerged(dir: string, head: string, branch: string, prd: string) {
  try {
    const git = (args: string[]) =>
      execFileSync("git", ["-C", dir, ...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    const fork = git(["log", "-g", "--format=%H", `refs/heads/${branch}`])
      .split("\n")
      .pop();
    if (!fork || fork === head) return false;
    git(["merge-base", "--is-ancestor", head, prd]);
    return true;
  } catch {
    // fallback: not an ancestor (exit 1), detached or unreadable: not merged
    return false;
  }
}

/**
 * When DIR's slice branch last merged into the topic's PRD branch (ms), or null: the newest
 * merge commit on the PRD branch's first-parent chain naming, as a later parent, a commit
 * on HEAD's first-parent chain (an earlier tip of the slice, before a fix round's merge and
 * commits; RISA-2645). Both bounded by the slice's fork, the oldest commit of its branch's
 * reflog (where it was created): a slice cut from a merged slice's branch has that slice's
 * merge below its fork, not its own (RISA-2666). Reads the newest 200 of each. Null with no
 * branch or reflog, and on any error.
 */
export function sliceMergedAt(dir: string, topic: string) {
  try {
    const git = (args: string[]) =>
      execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const ref = git(["symbolic-ref", "-q", "HEAD"]).trim();
    const fork = git(["log", "-g", "--format=%H", ref]).trim().split("\n").pop();
    if (!fork) return null;
    const chain = new Set(
      git(["rev-list", "--first-parent", "-n", "200", "HEAD", `^${fork}`])
        .split("\n")
        .filter(Boolean),
    );
    const merges = git([
      "log",
      "--first-parent",
      "--merges",
      "-n",
      "200",
      "--format=%ct %P",
      branchKinds().branch("prd", topic),
      `^${fork}`,
    ]);
    for (const l of merges.split("\n")) {
      const [ct, , ...later] = l.trim().split(" ");
      if (later.some((p: string) => chain.has(p))) return Number(ct) * 1000;
    }
    return null;
  } catch {
    // fallback: no branch or reflog, or no PRD branch to read: no earlier merge
    return null;
  }
}

/**
 * DIR's HEAD and the commit its passing check record names (testing's), each null when unreadable
 * (RISA-2557). One git call (RISA-3417).
 */
export function checkedHeadOf(dir: string) {
  let head: string | null = null;
  let gitDir: string | null = null;
  try {
    const out = execFileSync("git", ["-C", dir, "rev-parse", "HEAD", "--absolute-git-dir"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    [head = null, gitDir = null] = out.trim().split("\n");
  } catch {
    // fallback: no commit, or no repo: neither known
  }
  return { head: head || null, checked: gitDir ? checkedCommit(gitDir) : null };
}

/** What is read of each slice, by its number. */
export type SliceReads = {
  slices: { n: string; name: string; dir: string }[];
  /** Whether each slice's worktree, by name, has a merge under way. */
  merging: Record<string, boolean>;
  handoffs: Record<string, any>;
  /** What each slice's agents' hand-off writers are at, one still writing before any other. */
  writers: Record<string, { writing: boolean; said: string }>;
  handoffsMerged: Record<string, boolean>;
  branchesMerged: Record<string, boolean>;
  tipsMerged: Record<string, boolean>;
  mergedAt: Record<string, string>;
  checks: Record<string, { head: string | null; checked: string | null }>;
  /** The slices whose merge git couldn't read, with its error (RISA-2796). */
  unread: { slice: string; error: string }[];
};

/** Everything read of TOPIC's slices among FACTS, whose main checkout is MAIN and whose rows' states are PLAN. */
export function readSlices(
  facts: WorkerFacts[],
  topic: string,
  { main, plan, now }: { main: string; plan: Record<string, string>; now: number },
): SliceReads {
  const ours = facts.filter((f) => f.branch.startsWith(branchKinds().branch("slice", topic, "")));
  const merging = Object.fromEntries(ours.map((f) => [f.name, mergingIn(f.dir)]));
  const slices: SliceReads["slices"] = [];
  const handoffs: SliceReads["handoffs"] = {};
  const handoffsMerged: SliceReads["handoffsMerged"] = {};
  const writers: SliceReads["writers"] = {};
  const mergedAt: SliceReads["mergedAt"] = {};
  const checks: SliceReads["checks"] = {};
  const lastMerge = (n: string, dir: string) => {
    const t = sliceMergedAt(dir, topic);
    if (t !== null) mergedAt[n] = iso(t);
  };
  for (const f of ours) {
    const n = /-(\d+)$/.exec(f.name)?.[1];
    if (!n) continue;
    slices.push({ n, name: f.name, dir: f.dir });
    const h = (handoffs[n] = readHandoff(main, topic, n));
    if (h?.final === true && h.head) handoffsMerged[n] = mergedInto(f.dir, h.head, topic);
    // Only read for a final hand-off with no line of its own (RISA-2645): a fix round's stop.
    if (h?.final === true && h.via !== "handback" && !isFinal(h.text, n)) lastMerge(n, f.dir);
    checks[n] = checkedHeadOf(f.dir);
    const marks = f.agents.flatMap(({ agent }) =>
      agent ? (readWriter({ mainDir: main, topic, agent }, now) ?? []) : [],
    );
    const writer = marks.find((m) => m.writing) ?? marks.at(-1);
    if (writer) writers[n] = writer;
  }
  const { merged: branchesMerged, unread } = readBranchesMerged(slices, topic);
  // Read only where a lost hand-off could follow (RISA-4468): checked or headless, no final
  // hand-off of HEAD, the branch not merged.
  const tipsMerged: SliceReads["tipsMerged"] = {};
  for (const { n, name, dir } of slices) {
    const f = ours.find((x) => x.name === name);
    const { head, checked } = checks[n];
    if (!f || !head || branchesMerged[n] === true) continue;
    if (handoffs[n]?.final === true && handoffs[n].head === head) continue;
    if (checked !== head && !f.headless) continue;
    tipsMerged[n] = readTipMerged(dir, head, f.branch, branchKinds().branch("prd", topic));
  }
  // A row saying done on a branch not merged now (RISA-2151): when it merged once, the row is stale.
  for (const { n, dir } of slices)
    if (mergedAt[n] === undefined && branchesMerged[n] !== true && /handed off|merged/i.test(plan[n] ?? ""))
      lastMerge(n, dir);
  return {
    slices,
    merging,
    handoffs,
    writers,
    handoffsMerged,
    branchesMerged,
    tipsMerged,
    mergedAt,
    checks,
    unread,
  };
}
