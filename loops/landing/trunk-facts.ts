// What git says of a branch and the trunk (cut from landed.ts, RISA-5042): the trunk's history, the
// local branches, and the merges that landed a branch.
//
//   - lastLanding(repo, branch, trunk): the trunk's newest first-parent merge
//     whose second parent is on the branch's own first-parent line (its own
//     commits, not the trunk's), or null when the branch never landed. A slice
//     merge or a dev sync on the branch is first-parent there too, so a sync
//     after the landing still finds it.
//   - landingsOf(repo, branch, trunk): every such merge, newest first, each with
//     the branch tip it brought ([] when the branch never landed): a PRD's earlier
//     waves, which the wave cap's proposal over the whole PRD reads (check-plan.ts).
//   - localBranches(repo): every local branch and its sha, one `git for-each-ref`
//     (RISA-3585): landedTopics and finish's landedWithCode read a topic's branch
//     there, never a `rev-parse` per topic; once a dispatcher tick (withTickMemo,
//     RISA-4427), its gather, resume and finish sharing it.
//   - trunkFactsAt(repo, trunk, heads): the trunk's history the landing search reads,
//     once per trunk sha within withTickMemo (a dispatcher tick: its gather, resume
//     and finish), never kept past it.
//   - eachTopic(topics, shared, judge, bounds): JUDGE's answer on each topic, over what SHARED reads
//     for them all; with BOUNDS (a dispatcher tick's) one git gives no answer on is unread, alone (RISA-5617).
import { execFileSync } from "node:child_process";
import { limitOf, msLeft, withDeadline } from "../shared/deadline.ts";
import { gitMissingPath } from "../shared/is-main.mjs";
import { LANDED_TRAILER, landingRef } from "./landing-ref.ts";
import { tickForget, tickRead } from "../shared/tick-memo.ts";

/** Whether a call under the gitWithin this runs in failed; its time is the shared one (shared/deadline.ts). */
let within: { failed: string | null } | null = null;

const git = (repo: string, args: string[]): string =>
  execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...(msLeft() !== undefined ? { timeout: msLeftHere(), killSignal: "SIGKILL" as const } : {}),
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
/** Tells the gitWithin this runs under, if any, that WHY couldn't be read: for one who then goes on without it. */
export const unreadHere = (why: string): void => {
  if (within) within.failed ??= why;
};
/** The time left to the read this runs under, never 0; undefined with none given. */
export const msLeftHere = (): number | undefined =>
  msLeft() === undefined ? undefined : limitOf(Number.MAX_SAFE_INTEGER);
/** How many of tryGit's calls have failed: a read made over one isn't kept for the tick. */
let failures = 0;
/** The commands whose exit 1 is an answer: no such ref, no ancestor. Any other's is a failure. */
const SAYS_NO = ["rev-parse", "merge-base"];
/** What the failure E of a git call says, on one line: git's own last words, else the error's, for who has to mend it. */
export function gitSaid(e: unknown): string {
  const { code, stderr, message } = e as Error & { stderr?: unknown; code?: string };
  if (code === "ETIMEDOUT") return "it gave no answer in time";
  const said = String(stderr ?? "")
    .split("\n")
    .filter((l) => l.trim());
  return said.at(-1)?.trim() ?? message.replace(/\s*\n\s*/g, " ").trim();
}
/** The same of git ARGS, named. */
const failureOf = (args: string[], e: unknown) =>
  (e as { code?: string }).code === "ETIMEDOUT"
    ? `git ${args[0]} gave no answer in time`
    : `git ${args[0]} failed: ${gitSaid(e)}`;
export const tryGit = (repo: string, args: string[]): string | null => {
  try {
    return git(repo, args);
  } catch (e) {
    // An exit 1 that says no, and a path the ref doesn't hold, are normal absences.
    const { status, stderr, message } = e as Error & { status?: number; stderr?: string };
    const no = status === 1 && SAYS_NO.includes(args[0] as string);
    if (!no && !gitMissingPath(stderr ?? "")) {
      console.error(`landed: git ${args[0]} failed: ${message}`);
      failures++;
      unreadHere(failureOf(args, e));
    }
    return null;
  }
};
/**
 * FN's answer with every git call under it, the backlog's and the store's too, ended by MS from now, for one who may
 * not act on a failed read: it throws when a call failed or the time ran out, though FN took that for an absence.
 */
export function gitWithin<T>(ms: number, fn: () => T): T {
  const outer = within;
  const mine = { failed: null as string | null };
  within = mine;
  try {
    return withDeadline(ms, () => {
      const answer = fn();
      if (mine.failed) throw new Error(mine.failed);
      // One of the backlog's or the store's that was ended tells nobody here.
      if ((msLeft() ?? 1) <= 0) throw new Error("git gave no answer in time");
      return answer;
    });
  } finally {
    within = outer;
  }
}
/**
 * How long many topics' reads may take: MS in all, TOPICMS for one. UNREAD is told why of each topic git gave no
 * answer on, and with no topic of what they all rest on: neither landed nor not landed, for whoever acts on it.
 */
export type Bounds = { ms: number; topicMs: number; unread: (why: string, topic?: string) => void };
/**
 * JUDGE's answers on TOPICS, by topic (undefined: none), each over what SHARED reads once for them all. With BOUNDS a
 * read that fails or runs out of time costs its own topic alone, and nothing is thrown; without, it is as it was.
 */
export function eachTopic<S, V>(
  topics: string[],
  shared: () => S,
  judge: (topic: string, s: S) => V | undefined,
  bounds?: Bounds,
): Record<string, V> {
  const out: Record<string, V> = {};
  const keep = (topic: string, v: V | undefined) => {
    if (v !== undefined) out[topic] = v;
  };
  if (!topics.length) return out;
  if (!bounds) {
    const s = shared();
    for (const topic of topics) keep(topic, judge(topic, s));
    return out;
  }
  const { ms, topicMs, unread } = bounds;
  const until = Date.now() + ms;
  let s: S;
  try {
    s = gitWithin(ms, shared);
  } catch (e) {
    unread((e as Error).message.split("\n")[0] as string);
    return out;
  }
  for (const topic of topics) {
    const left = until - Date.now();
    try {
      if (left <= 0) throw new Error("no time was left for it after the topics before it");
      keep(
        topic,
        gitWithin(Math.min(topicMs, left), () => judge(topic, s)),
      );
    } catch (e) {
      unread((e as Error).message.split("\n")[0] as string, topic);
    }
  }
  return out;
}
export const lines = (s: string | null): string[] => (s ? s.split("\n").filter(Boolean) : []);

/** The trunk's first-parent commits, its merges (each `<merge> <parents…>`, split) and their subjects. */
export type TrunkFacts = {
  firstParent: Set<string>;
  merges: string[][];
  subjects: string[];
  /** every local branch and its sha (localBranches), where the caller has read them */
  heads?: Map<string, string>;
};

/** The trunk's history the landing search reads, once for many branches. */
export function trunkFacts(repo: string, trunk: string): TrunkFacts {
  const firstParent = new Set(lines(tryGit(repo, ["rev-list", "--first-parent", trunk, "--"])));
  // rev-list heads each entry with a `commit <sha>` line, which holds no tab.
  const read = ["rev-list", "--first-parent", "--merges", "--format=%H %P%x09%s", trunk, "--"];
  const merges = lines(tryGit(repo, read)).filter((l) => l.includes("\t"));
  return {
    firstParent,
    merges: merges.map((l) => l.slice(0, l.indexOf("\t")).split(" ")),
    subjects: merges.map((l) => l.slice(l.indexOf("\t") + 1)),
  };
}

/**
 * Whether a merge on the trunk names TOPIC, as a whole word (its scope, its branch, `<topic> wave 2`):
 * with none it never landed, which T, already read for every topic, answers with no git call (the
 * dispatcher asks each tick).
 */
export const trunkNames = (t: TrunkFacts, topic: string): boolean =>
  t.subjects.some((s) => s.split(/[^\w-]+/).includes(topic));

/**
 * Every local branch of REPO and its sha, by short name, from one `git for-each-ref`
 * (RISA-3585): a topic's branch is looked up here, never with a `rev-parse` per topic.
 * Throws when REPO can't be read.
 */
export const localBranches = (repo: string): Map<string, string> =>
  tickRead(branchesKey(repo), () => readBranches(repo));

/** The key localBranches' read has within a tick. */
const branchesKey = (repo: string) => `local-branches\0${repo}`;

/** Drops the tick's read of REPO's branches: the next localBranches reads them as they are now. */
export const forgetLocalBranches = (repo: string) => tickForget(branchesKey(repo));

function readBranches(repo: string): Map<string, string> {
  const out = new Map<string, string>();
  const args = ["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads/"];
  let read: string;
  try {
    read = git(repo, args);
  } catch (e) {
    throw new Error(failureOf(args, e), { cause: e });
  }
  for (const l of lines(read)) {
    const at = l.indexOf(" ");
    out.set(l.slice(at + 1).replace(/^refs\/heads\//, ""), l.slice(0, at));
  }
  return out;
}

/**
 * The trunk's facts (trunkFacts) at the sha HEADS (localBranches) gives TRUNK: within
 * withTickMemo read once per sha; a trunk that isn't a local branch is read each time.
 */
export function trunkFactsAt(repo: string, trunk: string, heads: Map<string, string>): TrunkFacts {
  const sha = heads.get(trunk);
  if (!sha) return { ...trunkFacts(repo, trunk), heads };
  const key = `trunk-facts\0${repo}\0${sha}`;
  const before = failures;
  const facts = tickRead(key, () => trunkFacts(repo, sha));
  // Kept, the next topic would take what failed for a trunk with no merges (RISA-5585).
  if (failures !== before) tickForget(key);
  return { ...facts, heads };
}

/**
 * The branch's own first-parent line: its commits, not the trunk's; and the line of each landing that
 * worked beside it (landing-tree.ts), whose tip the trunk merged: the landing's branch while the builder's
 * lacks it, then the commit named on the merge that brought it in (LANDED_TRAILER).
 */
export function ownLine(repo: string, branch: string, t: TrunkFacts): Set<string> {
  const own = new Set<string>();
  const beside = (t.heads ?? localBranches(repo)).get(landingRef(branch));
  const starts = [branch, ...(beside ? [beside] : [])];
  // A commit, then `<branch> <commit>` for each landing its message names.
  const format = `--format=%H %(trailers:key=${LANDED_TRAILER},valueonly,separator=%x20)`;
  for (let i = 0; i < starts.length; i++) {
    const words = ["rev-list", "--first-parent", "--no-commit-header", format, starts[i] as string, "--"];
    for (const line of lines(tryGit(repo, words))) {
      const [commit = "", ...named] = line.trim().split(" ");
      if (t.firstParent.has(commit) || own.has(commit)) break;
      own.add(commit);
      starts.push(...named.filter((w) => /^[0-9a-f]{40,64}$/.test(w)));
    }
  }
  return own;
}

/** The landing merge, and the branch's tip it brought, or null. */
export function landingIn(repo: string, branch: string, t: TrunkFacts): { sha: string; tip: string } | null {
  const own = ownLine(repo, branch, t);
  if (!own.size) return null;
  const m = t.merges.find((parts) => parts.slice(2).some((p) => own.has(p)));
  return m ? { sha: m[0] ?? "", tip: m.slice(2).find((p) => own.has(p)) ?? "" } : null;
}

/** Every landing of the branch on the trunk, newest first. */
export function landingsOf(repo: string, branch: string, trunk: string): { sha: string; tip: string }[] {
  const t = trunkFacts(repo, trunk);
  const own = ownLine(repo, branch, t);
  return t.merges.flatMap((parts) => {
    const tip = parts.slice(2).find((p) => own.has(p));
    return tip ? [{ sha: parts[0] as string, tip }] : [];
  });
}

/** The branch's newest landing on the trunk (landingIn), or null. */
export function lastLanding(
  repo: string,
  branch: string,
  trunk: string,
): { sha: string; tip: string } | null {
  return landingIn(repo, branch, trunkFacts(repo, trunk));
}
