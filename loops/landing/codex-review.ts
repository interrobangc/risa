#!/usr/bin/env node
// Codex's verdict on a pull request's current head, from the PR's state as
// GitHub's GraphQL API returns it (landing/review.sh fetches it; PR_QUERY below):
//
//   waiting   no answer from Codex yet, or a review is running
//   stale     Codex last reviewed an older head (it reviews a PR's first push
//             by itself, a later one only on `@codex review`)
//   findings  Codex reviewed the head and threads of its own are unresolved
//   clean     Codex reviewed the head and none of its threads is unresolved
//   too-long  it would be clean, but the query read only the first page of the
//             review threads or of a thread's comments (unreadPages): an
//             unseen open thread or later comment may be there, so it isn't
//   out-of-credits  the head isn't reviewed and Codex's latest word on the PR
//             is its "reached your Codex usage limits" comment: no review is
//             coming until credits are added (landing/review.sh doesn't wait for one)
//   no-environment  the head isn't reviewed and Codex's latest word on the PR
//             is its "create an environment for this repo" comment: no review
//             is coming until one is set up at Codex's settings (RISA-2279)
//
// A clean verdict on an older head carries forward to the head (carried,
// below; it needs the repository, so only with --repo and --trunk) when all
// three hold, even while Codex is reviewing the new head, or is out of credits
// or without an environment (RISA-3894):
//   1. every commit since the reviewed head is a plain merge of dev: no
//      conflict resolved (but CHANGELOG.md's Unreleased lines rebuilt as
//      sync-changelog.ts does), nothing added, no new work by the branch; with
//      --docs, or a commit of the branch's own changing only docs files;
//   2. the PR's own diff against dev is the same as the reviewed one (patch id;
//      with --docs, over the files that aren't docs); after plain merges, its
//      diff taken with no context (-U0) is enough: a merge only shifting the
//      context lines beside a reviewed hunk keeps the go (RISA-2947);
//   3. the dev changes that came in touch none of the files the PR touches
//      (with --docs, none of its files that aren't docs).
// loops/checks/context-pairs.json is the exception to 1-3 where the head's copy
// differs from the reviewed one only in its pairs' counts (no pair added or
// removed), or is the reviewed one's change and the trunk's added up, a pair added or
// removed included (pairs-merge.ts, RISA-4819): `pnpm contexts` judges those, so it
// carries, named (RISA-3672).
// A merge that only gave the branch's own migration the next number, its SQL the same
// bytes, is the other (renumbered.ts, RISA-4659): the migration's files leave 2 and 3, and the
// line names both numbers; a code file of the PR that names the old number still refuses.
// Incoming code in another file that changes what the PR's code means is left
// to the check gate. With --docs=<regex> (land.sh passes lib.sh's docs_re:
// Markdown), it also carries when the head builds on the reviewed commit and
// every file changed since matches it: a Status commit after the approval
// (docsRefusal). With --docs, a commit changing only ci/test-times.json (a
// durations refresh) carries like docs too (RISA-2427), and so does one changing
// docs/context-map.json, a merge's conflict there resolved included (RISA-2711),
// when the trunk has one (mapOn: only Risa's own, RISA-2763).
// It carries too when the head builds on the reviewed commit and every file
// changed since is a test file (*.test.mjs) the reviewed diff already touched,
// or docs: a test fix after the approval, named in the line (testsRefusal,
// RISA-4051); any other file, or a test file new to the diff, still needs a review.
// Otherwise it is stale
// (or waiting) as before.
//
// Codex keeps one summary comment per PR up to date, with a machine-readable
// line `<!-- codex-review-state:v1 {"code_review":{"commit_sha":…,"status":…}} -->`
// naming the commit it is reviewing ("running") or last reviewed ("completed").
// While a review runs, the commit it last finished is read from that comment's
// edit history (userContentEdits). Codex can leave that line at "running" for good, so a
// receipt of its own newer than it, naming its commit or the head, is that commit's finished
// review (RISA-4718). That line is the signal: its 👍 on the PR carries no commit and outlives the
// review it was for. Findings are inline review threads opening with a
// priority badge (`![P2 Badge](…)`). Only Codex's own threads count: a human's
// comment never blocks. Codex doesn't resolve its threads when a fix lands
// (they turn outdated). An outdated thread stops counting once Codex's state
// on the head says has_unresolved_findings: false (its summary is trusted for
// the head); any other open thread, a declined or current one, is replied to
// and resolved before the verdict is clean; replies alone don't clear it.
//
//   node codex-review.ts [file] [--line|--text|--fields] [--repo=<dir> --trunk=<ref>] [--docs=<regex>]
//     the PR's JSON on stdin when no file; prints the verdict as JSON (--line:
//     one line; --text: the line and the findings, for people; --fields: the
//     head, the state, the URL and then --line's, for land.sh). With --repo
//     and --trunk (a checkout holding the PR's commits, and dev's ref there) a
//     clean verdict may carry over dev merges.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { CI_LIST_KEYS, DRIFT_SKIP_KEYS, getValue, loadConfig } from "../config/config.ts";
import { TABLE_FILE } from "../checks/test-table.ts";
import { isMain } from "../shared/is-main.mjs";
import { DEFAULT_MIGRATIONS } from "./land-migrations.ts";
import { numberOf, renumbered, type Rename } from "./renumbered.ts";
import { PAIRS_FILE, pairsAddUp } from "./pairs-merge.ts";
import { rebuildChangelog } from "./sync-changelog.ts";

/** Codex's GitHub login (GraphQL's author.login; reactions add "[bot]"). */
export const CODEX_LOGIN = "chatgpt-codex-connector";

/** The GraphQL query landing/review.sh runs ($owner, $name, $number). */
export const PR_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number url state headRefName headRefOid
      reviews(last: 50) { nodes { id author { login } state body submittedAt url commit { oid } } }
      reviewThreads(first: 100) { pageInfo { hasNextPage } nodes { id isResolved isOutdated path line originalLine
        comments(first: 50) { pageInfo { hasNextPage } nodes { id author { login } body url createdAt commit { oid } originalCommit { oid } } } } }
      comments(last: 100) { nodes { id author { login } body createdAt updatedAt url
        userContentEdits(first: 100) { nodes { editedAt diff } } } }
      reactions(last: 100) { nodes { content createdAt user { login } } }
    }
  }
}`;

const STATE_LINE = /<!--\s*codex-review-state:v1\s+(\{.*?\})\s*-->/s;
const RECEIPT = /<!--\s*codex-review-receipt:v1\s*-->/;
const RECEIPT_COMMIT = /\*\*Reviewed commit:\*\*\s*`([0-9a-f]{7,40})`/i;
const BADGE = /!\[P(\d)\s+Badge\]/i;
const OUT_OF_CREDITS = /reached your Codex usage limits/i;
const NO_ENVIRONMENT = /create an environment for this repo/i;

/** A GraphQL connection: its nodes and, where PR_QUERY asks, whether it has another page. */
type Conn<T> = { nodes?: T[] | null; pageInfo?: { hasNextPage?: boolean } | null } | null | undefined;
type Author = { login?: string | null } | null | undefined;
type Commit = { oid?: string | null } | null | undefined;
type PrComment = {
  id?: string;
  author?: Author;
  body?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  url?: string;
  userContentEdits?: Conn<{ editedAt?: string | null; diff?: string | null }>;
};
type ThreadComment = {
  id?: string;
  author?: Author;
  body?: string | null;
  url?: string;
  createdAt?: string | null;
  commit?: Commit;
  originalCommit?: Commit;
};
type Thread = {
  id?: string;
  isResolved?: boolean;
  isOutdated?: boolean;
  path?: string;
  line?: number | null;
  originalLine?: number | null;
  comments?: Conn<ThreadComment>;
};
type Review = {
  id?: string;
  author?: Author;
  state?: string;
  body?: string | null;
  submittedAt?: string | null;
  url?: string;
  commit?: Commit;
};
type Reaction = { content?: string; createdAt?: string | null; user?: Author };

/** The pullRequest node PR_QUERY reads. */
export type PullRequest = {
  number?: number | null;
  url?: string | null;
  state?: string;
  headRefName?: string;
  headRefOid?: string;
  reviews?: Conn<Review>;
  reviewThreads?: Conn<Thread>;
  comments?: Conn<PrComment>;
  reactions?: Conn<Reaction>;
};

/** Codex's code-review state line (`codex-review-state:v1`'s code_review). */
type CodeReview = {
  commit_sha?: string;
  status?: string;
  has_unresolved_findings?: boolean;
  [key: string]: unknown;
};

/** summaryState's answer. */
type Summary = CodeReview & { updatedAt: string | null; completedSha: string | null; cleanShas: string[] };

/** An open Codex thread, as openFindings lists it. */
export type Finding = {
  path: string | undefined;
  line: number | null;
  priority: string | null;
  body: string;
  url: string | undefined;
  threadId: string | undefined;
  outdated: boolean;
};

/** The verdict (verdict, then carried). */
export type Verdict = {
  state: string;
  findings: Finding[];
  headSha: string | undefined;
  reviewedSha: string | null;
  earlierClean: string[];
  reviewingSha: string | null;
  summaryAt: string | null;
  number: number | null;
  url: string | null;
  outOfCreditsAt?: string;
  noEnvironmentAt?: string;
  unread?: string;
  askedAt?: string;
  notCarried?: string;
  carriedFrom?: string;
  carriedOver?: string;
  carriedLists?: string[];
  carriedMap?: boolean;
  carriedPairs?: boolean;
  carriedTests?: string[];
  carriedRenames?: Rename[];
};

/** carryCheck's answer. */
export type CarryReport = {
  why: string | null;
  merges: number;
  docs: number;
  lists: string[];
  map: boolean;
  pairs: boolean;
  context: boolean;
  renames: Rename[];
};

/** A carried line's words for the migrations a trunk merge renumbered (RISA-4659). */
export const renamesTook = (renames: Rename[]): string =>
  `a renumbered migration (${renames.map((r) => `${r.from} to ${r.to}`).join(", ")})`;

/** Is this login Codex's (with or without the "[bot]" suffix)? */
export function isCodex(login: unknown): boolean {
  return typeof login === "string" && login.replace(/\[bot\]$/, "") === CODEX_LOGIN;
}

const nodes = <T>(conn: Conn<T>): T[] => conn?.nodes ?? [];

/**
 * Why the PR's state isn't read whole, or null: PR_QUERY reads one page of the
 * review threads and of each thread's comments, and either says it has
 * another. A verdict that would be clean is too-long instead, and nothing
 * carries: a thread or comment past the page could be an open finding.
 */
export function unreadPages(pr: PullRequest): string | null {
  if (pr.reviewThreads?.pageInfo?.hasNextPage) return "more than one page of review threads";
  const long = nodes(pr.reviewThreads).filter((t) => t.comments?.pageInfo?.hasNextPage).length;
  if (long) return `${long} review thread${long === 1 ? "" : "s"} with more than one page of comments`;
  return null;
}

/** Accept the full GraphQL response, its `data`, or the pullRequest node. */
export function pullRequestOf(json: unknown): PullRequest {
  type Wrapped = { pullRequest?: PullRequest } | null | undefined;
  const j = json as { data?: { repository?: Wrapped } | null; repository?: Wrapped } | null | undefined;
  return j?.data?.repository?.pullRequest ?? j?.repository?.pullRequest ?? (json as PullRequest);
}

/** The priority from a finding's badge (`![P1 Badge]` → "P1"), or null. */
export function parsePriority(body: string | null | undefined): string | null {
  const m = BADGE.exec(body ?? "");
  return m ? `P${m[1]}` : null;
}

/** A finding's title: its first line, without the badge markup or bold. */
export function findingTitle(body: string | null | undefined): string {
  const first = (body ?? "").split("\n").find((l) => l.trim()) ?? "";
  return first
    .replace(/<\/?sub>/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\*\*/g, "")
    .trim();
}

/** The code-review state in a summary comment's body, or null. */
function stateIn(body: string | null | undefined): CodeReview | null {
  try {
    return JSON.parse(STATE_LINE.exec(body ?? "")?.[1] ?? "null")?.code_review ?? null;
  } catch {
    // fallback: a torn state line reads as none
    return null;
  }
}

/** Codex's receipts: a comment when it found nothing, a PR review when it has findings. */
const receipts = (pr: PullRequest): { at: string; body: string }[] =>
  [
    ...nodes(pr.comments).map((c) => ({ author: c.author, at: c.createdAt, body: c.body })),
    ...nodes(pr.reviews).map((r) => ({ author: r.author, at: r.submittedAt, body: r.body })),
  ]
    .filter((r) => isCodex(r.author?.login) && RECEIPT.test(r.body ?? ""))
    .map((r) => ({ at: String(r.at ?? ""), body: String(r.body) }));

/**
 * The commit (CODE's own or the PR's head) that Codex's newest receipt names, when the receipt
 * is newer than the summary's last update (SINCE), else null: Codex can post the receipt and
 * never move its summary off "running" (RISA-4718).
 */
function receiptPast(pr: PullRequest, code: CodeReview, since: string): string | null {
  const last = receipts(pr)
    .filter((r) => r.at > since)
    .toSorted((a, b) => a.at.localeCompare(b.at))
    .at(-1);
  const named = RECEIPT_COMMIT.exec(last?.body ?? "")?.[1]?.toLowerCase();
  if (!named) return null;
  return [pr.headRefOid, code.commit_sha].find((sha) => sha?.startsWith(named)) ?? null;
}

/**
 * Codex's latest code-review state from its summary comment, or null:
 * { commit_sha, status, has_unresolved_findings, …, updatedAt, completedSha }.
 * completedSha is the commit of the last review it finished: this state's, or
 * while a review runs, the latest completed one in the comment's edit history.
 * cleanShas are the commits whose latest finished review (this state or an
 * edit's) listed no findings, newest first (RISA-2003). A newer receipt stands in for a
 * summary left behind (receiptPast): completed, with no word on unresolved findings, so every
 * open thread still counts.
 */
export function summaryState(pr: PullRequest): Summary | null {
  const summaries = nodes(pr.comments).filter(
    (c) => isCodex(c.author?.login) && STATE_LINE.test(c.body ?? ""),
  );
  summaries.sort((a, b) =>
    String(a.updatedAt ?? a.createdAt).localeCompare(String(b.updatedAt ?? b.createdAt)),
  );
  const last = summaries.at(-1);
  if (!last) return null;
  const said = stateIn(last.body);
  if (!said) return null;
  const received = receiptPast(pr, said, String(last.updatedAt ?? last.createdAt ?? ""));
  const code: CodeReview =
    received && !(said.status === "completed" && said.commit_sha === received)
      ? { commit_sha: received, status: "completed" }
      : said;
  const edits = nodes(last.userContentEdits)
    .toSorted((a, b) => String(b.editedAt).localeCompare(String(a.editedAt)))
    .map((e) => stateIn(e.diff));
  const finished = [code, said, ...edits].filter(
    (c): c is CodeReview & { commit_sha: string } => c?.status === "completed" && Boolean(c.commit_sha),
  );
  // A commit's latest finished review decides: one reviewed clean, then again with findings, isn't clean.
  const latest = new Map<string, CodeReview>();
  for (const c of finished) if (!latest.has(c.commit_sha)) latest.set(c.commit_sha, c);
  return {
    ...code,
    updatedAt: last.updatedAt ?? last.createdAt ?? null,
    completedSha: finished[0]?.commit_sha ?? null,
    cleanShas: [...latest.values()]
      .filter((c) => c.has_unresolved_findings === false)
      .map((c) => c.commit_sha as string),
  };
}

/**
 * The commit Codex last finished reviewing: the summary's (completedSha); with
 * no summary, its latest review's (a review with findings is a PR review).
 */
function reviewedCommit(pr: PullRequest, summary: Summary | null): string | null {
  if (summary) return summary.completedSha;
  const reviews = nodes(pr.reviews).filter((r) => isCodex(r.author?.login) && r.commit?.oid);
  reviews.sort((a, b) => String(a.submittedAt).localeCompare(String(b.submittedAt)));
  return reviews.at(-1)?.commit?.oid ?? null;
}

/**
 * When Codex last gave its verdict on the head, or null when its last finished
 * review is of another commit (a 👍 and some receipts name no commit, so they
 * count only once the head is the one reviewed): the latest of its completed
 * summary, its receipts and its 👍, or with no summary its reviews of the head.
 */
function headVerdictAt(pr: PullRequest, summary: Summary | null): string | null {
  if (!pr.headRefOid || reviewedCommit(pr, summary) !== pr.headRefOid) return null;
  const times = [
    summary?.updatedAt,
    ...receipts(pr).map((r) => r.at),
    ...nodes(pr.reactions)
      .filter((r) => r.content === "THUMBS_UP" && isCodex(r.user?.login))
      .map((r) => r.createdAt),
    ...nodes(pr.reviews)
      .filter((r) => !summary && isCodex(r.author?.login) && r.commit?.oid === pr.headRefOid)
      .map((r) => r.submittedAt),
  ];
  return (
    times
      .filter((t): t is string => Boolean(t))
      .toSorted()
      .at(-1) ?? null
  );
}

/**
 * Is a Codex review running now (the summary says so, or its 👀 is on the PR)?
 * A "failed" review (out of credits, say) isn't running. Codex can leave its 👀
 * on after its verdict, so one older than its verdict on the head doesn't count
 * (RISA-4209); one with no time does.
 */
function running(pr: PullRequest, summary: Summary | null): boolean {
  if (summary?.status && !["completed", "failed"].includes(summary.status)) return true;
  const eyes = nodes(pr.reactions).filter((r) => r.content === "EYES" && isCodex(r.user?.login));
  if (!eyes.length) return false;
  const verdictAt = headVerdictAt(pr, summary);
  return !verdictAt || eyes.some((r) => !r.createdAt || r.createdAt >= verdictAt);
}

/**
 * When Codex last said it is out of credits, if that is its latest word on the
 * PR, else null: newer than its other comments and its reviews. Its summary
 * marks the review it couldn't run "failed" in the same moment (on PR #48, a
 * second before the limit comment), so a failed summary doesn't count. Nor
 * does its 👀: Codex puts one on a new push or an `@codex review` before it
 * finds it has no credits, so a read in between (land's, after it pushes the
 * tip) would be waiting though no review is coming (RISA-1580); a review that
 * really starts updates the summary ("running"), which counts.
 */
export function outOfCreditsAt(pr: PullRequest): string | null {
  return latestCodexWord(pr, OUT_OF_CREDITS);
}

/**
 * When Codex last said the repo has no environment ("create an environment for
 * this repo"), if that is its latest word on the PR, else null: read as
 * outOfCreditsAt is (RISA-2279).
 */
export function noEnvironmentAt(pr: PullRequest): string | null {
  return latestCodexWord(pr, NO_ENVIRONMENT);
}

/**
 * When Codex's latest comment matching pattern was posted, if nothing of its
 * own came after it (another comment, a summary update that isn't "failed", a
 * review), else null. Its 👀 doesn't count (outOfCreditsAt says why).
 */
function latestCodexWord(pr: PullRequest, pattern: RegExp): string | null {
  const codexComments = nodes(pr.comments).filter((c) => isCodex(c.author?.login));
  const at = (c: PrComment) => String(c.updatedAt ?? c.createdAt ?? "");
  const said = codexComments
    .filter((c) => pattern.test(c.body ?? ""))
    .map(at)
    .toSorted()
    .at(-1);
  if (!said) return null;
  const counts = (c: PrComment) => !pattern.test(c.body ?? "") && stateIn(c.body)?.status !== "failed";
  const other = [
    ...codexComments.filter(counts).map(at),
    ...nodes(pr.reviews)
      .filter((r) => isCodex(r.author?.login))
      .map((r) => String(r.submittedAt ?? "")),
  ];
  return other.some((t) => t > said) ? null : said;
}

const ASK = /^\s*@codex\s+review\b/i;

/**
 * When the PR's latest `@codex review` (a comment of anyone's but Codex's own)
 * came after Codex's last word on it, else null: its last word is its summary's
 * update (summaryAt) or any later comment or review of its own (its receipt).
 * Codex's 👀 on the ask is not a word: it only takes the ask up, and its summary
 * moves within seconds. A clean head asked again reads waiting until Codex
 * answers (RISA-2072).
 */
export function unansweredAskAt(pr: PullRequest, summaryAt: string | null | undefined): string | null {
  const ask = nodes(pr.comments)
    .filter((c) => !isCodex(c.author?.login) && ASK.test(c.body ?? ""))
    .map((c) => String(c.createdAt ?? ""))
    .toSorted()
    .at(-1);
  if (!ask) return null;
  const words = [
    String(summaryAt ?? ""),
    ...nodes(pr.comments)
      .filter((c) => isCodex(c.author?.login))
      .map((c) => String(c.updatedAt ?? c.createdAt ?? "")),
    ...nodes(pr.reviews)
      .filter((r) => isCodex(r.author?.login))
      .map((r) => String(r.submittedAt ?? "")),
  ];
  return words.some((t) => t > ask) ? null : ask;
}

/**
 * Is Codex's state on the head clean: a completed review of headRefOid with
 * has_unresolved_findings false?
 */
function headStateClean(pr: PullRequest): boolean {
  const s = summaryState(pr);
  return (
    s?.status === "completed" &&
    Boolean(s.commit_sha) &&
    s.commit_sha === pr.headRefOid &&
    s.has_unresolved_findings === false
  );
}

/**
 * Codex's unresolved threads, as findings. An outdated one doesn't count when
 * Codex's state on the head is clean (headStateClean).
 */
export function openFindings(pr: PullRequest): Finding[] {
  const trustHead = headStateClean(pr);
  return nodes(pr.reviewThreads)
    .filter((t) => !t.isResolved && isCodex(nodes(t.comments)[0]?.author?.login))
    .filter((t) => !(trustHead && t.isOutdated))
    .map((t) => {
      const first = nodes(t.comments)[0] as ThreadComment;
      return {
        path: t.path,
        line: t.line ?? t.originalLine ?? null,
        priority: parsePriority(first.body),
        body: findingTitle(first.body),
        url: first.url,
        threadId: t.id,
        outdated: Boolean(t.isOutdated),
      };
    });
}

/**
 * The verdict on the PR's current head:
 * { state, findings, headSha, reviewedSha, earlierClean, reviewingSha, summaryAt, number, url }.
 * earlierClean are the other commits Codex's summary history reviewed clean, newest
 * first (carried tries them when the latest review doesn't carry; none without a summary).
 * reviewingSha is the commit a running review is on; summaryAt is when Codex
 * last updated its summary (landing/review.sh --again waits for it to change).
 * findings are listed for "findings", "stale" and "out-of-credits" (still open
 * from the older review); for "clean" and "waiting" they're empty. A head
 * Codex hasn't reviewed is "out-of-credits" instead of waiting or stale when
 * its usage-limit comment is its latest word (outOfCreditsAt), and
 * "no-environment" when its "create an environment" comment is (noEnvironmentAt;
 * findings kept as for out-of-credits). A clean one
 * is "too-long" (unread names why) when the state isn't read whole. A head that would
 * be clean is "waiting" instead (reviewingSha the head, askedAt the ask) while a later
 * `@codex review` has no answer from Codex yet (unansweredAskAt): the old clean is no
 * answer to it, so `review --wait` and land wait out the gap (RISA-2072). While a review runs,
 * reviewedSha is the commit of the review before it. A stale one has askedAt too while an
 * ask has no answer (`pr`'s, a moment ago), so `review --wait` asks no second time (RISA-4718). This reads the PR's state
 * only: carried (below) adds the rule that needs the repository.
 */
export function verdict(json: unknown): Verdict {
  const pr = pullRequestOf(json);
  const headSha = pr.headRefOid;
  const summary = summaryState(pr);
  const reviewedSha = reviewedCommit(pr, summary);
  const isRunning = running(pr, summary);
  const base: Omit<Verdict, "state" | "findings"> = {
    headSha,
    reviewedSha,
    earlierClean: (summary?.cleanShas ?? []).filter((sha) => sha !== reviewedSha),
    reviewingSha: isRunning ? (summary?.commit_sha ?? null) : null,
    summaryAt: summary?.updatedAt ?? null,
    number: pr.number ?? null,
    url: pr.url ?? null,
  };
  const headReviewed = !isRunning && Boolean(reviewedSha) && reviewedSha === headSha;
  const limitAt = headReviewed ? null : outOfCreditsAt(pr);
  if (limitAt)
    return { state: "out-of-credits", findings: openFindings(pr), outOfCreditsAt: limitAt, ...base };
  const noEnvAt = headReviewed ? null : noEnvironmentAt(pr);
  if (noEnvAt)
    return { state: "no-environment", findings: openFindings(pr), noEnvironmentAt: noEnvAt, ...base };
  if (isRunning || !reviewedSha) return { state: "waiting", findings: [], ...base };
  const findings = openFindings(pr);
  const askedAt = unansweredAskAt(pr, base.summaryAt);
  if (reviewedSha !== headSha) return { state: "stale", findings, ...base, ...(askedAt ? { askedAt } : {}) };
  if (findings.length) return { state: "findings", findings, ...base };
  const unread = unreadPages(pr);
  if (unread) return { state: "too-long", findings, unread, ...base };
  if (askedAt) return { state: "waiting", findings, ...base, reviewingSha: headSha, askedAt };
  return { state: "clean", findings, ...base };
}

/** The CI durations table (test-table.ts names it, RISA-2781): a refresh of it alone carries a review like docs (RISA-2392, RISA-2427). */
export const TEST_TIMES = TABLE_FILE;

/**
 * Risa's map of its contexts (context-map.mjs's MAP_PATH, the one the context check reads; not
 * imported: land's tests stub context-map.mjs as the check):
 * never a hot file (the user, p202: `pnpm check` catches a bad merge), so a commit or sync
 * merge changing it carries a review like docs, a conflict in it resolved included
 * (RISA-2711), in a project whose trunk has one (mapOn, RISA-2763).
 */
export const CONTEXT_MAP = "docs/context-map.json";

/**
 * Risa's allowed context pairs (context-report.ts's PAIRS_PATH, not imported, as CONTEXT_MAP isn't):
 * nearly every topic bumps a count there, which `pnpm contexts` judges (RISA-3672).
 */
export const CONTEXT_PAIRS = PAIRS_FILE;

/** A CONTEXT_PAIRS text without its counts, or null when it isn't one. */
function pairsShape(text: string): string | null {
  try {
    const { allowed, ...rest } = JSON.parse(text);
    if (!allowed || !Object.values(allowed as object).every(Number.isInteger)) return null;
    return JSON.stringify([rest, Object.keys(allowed)]);
  } catch {
    // fallback: not the list's JSON (conflict markers, or no file), so more than counts differ
    return null;
  }
}

/** The files beside docs that carry a review: the durations table and the context map. */
export const CARRIED_FILES = Object.freeze([TEST_TIMES, CONTEXT_MAP]);

const exact = (file: string): string => `^${file.replace(/[.]/g, "\\.")}$`;

/** A docs rule (a RegExp source) widened to CARRIED_FILES (without MAP, only TEST_TIMES), which aren't docs elsewhere. */
export const withTestTimes = (docs: string, map = true): string =>
  `(?:${docs})|${CARRIED_FILES.filter((f) => map || f !== CONTEXT_MAP)
    .map(exact)
    .join("|")}`;

/** Whether TRUNK in REPO has a context map: a project without one doesn't carry a change to it (RISA-2763). */
export function mapOn(repo: string, trunk: string): boolean {
  try {
    execFileSync("git", ["-C", repo, "cat-file", "-e", `${trunk}:${CONTEXT_MAP}`], { stdio: "ignore" });
    return true;
  } catch {
    // fallback: no such object, so the trunk has no context map
    return false;
  }
}

const short = (sha: string | null | undefined): string => (sha ? sha.slice(0, 7) : "none");

/**
 * CI's lists in CONFIG (the loaded one by default): the files a sync takes from the
 * trunk. A commit or merge taking only these (the trunk's copy), docs and the
 * durations table carries a review (RISA-2686). None when no config loads, saying
 * so on stderr (RISA-2717): no list then carries a go.
 */
export function ciListPaths(
  config?: Parameters<typeof getValue>[0],
  warn = (line: string) => process.stderr.write(`${line}\n`),
): string[] {
  let c = config;
  if (!c)
    try {
      c = loadConfig().config;
    } catch (e) {
      warn(
        `codex-review: no CI lists carry a review: the config didn't load (${e instanceof Error ? e.message : e})`,
      );
      return [];
    }
  return CI_LIST_KEYS.flatMap((key) => {
    const v = getValue(c, key).value;
    return typeof v === "string" && v ? [v] : [];
  });
}

/**
 * The files sync's drift test skips (CONFIG's DRIFT_SKIP_KEYS, the loaded config by
 * default: the backlog's files and CI's lists), the same keys lib.sh's trunk_drift reads.
 * None when no config loads, saying so on stderr: no file is skipped then.
 */
export function driftSkipped(
  config?: Parameters<typeof getValue>[0],
  warn = (line: string) => process.stderr.write(`${line}\n`),
): string[] {
  let c = config;
  if (!c)
    try {
      c = loadConfig().config;
    } catch (e) {
      warn(
        `codex-review: no backlog files carry a review: the config didn't load (${e instanceof Error ? e.message : e})`,
      );
      return [];
    }
  return DRIFT_SKIP_KEYS.flatMap((key) => {
    const v = getValue(c, key).value;
    return typeof v === "string" && v ? [v] : [];
  });
}

/** The migrations folder in CONFIG (the loaded one by default), or "" when none loads: no renumbering then carries. */
export function migrationsFolder(
  config?: Parameters<typeof getValue>[0],
  warn = (line: string) => process.stderr.write(`${line}\n`),
): string {
  try {
    const c = config ?? loadConfig().config;
    return String(getValue(c, "paths.migrations").value || DEFAULT_MIGRATIONS).replace(/\/+$/, "");
  } catch (e) {
    warn(
      `codex-review: no renumbered migration carries a review: the config didn't load (${e instanceof Error ? e.message : e})`,
    );
    return "";
  }
}

/**
 * Why a clean verdict on reviewedSha does not carry to headSha, or null when
 * it does (the three rules in the header). repo is a checkout that has both
 * commits; trunk is dev's ref there. Anything git can't answer is a refusal.
 * With docs (a RegExp source), commits of the branch's own that change only
 * files matching it pass rule 1 too, and rules 2 and 3 read only the files
 * that don't match it (carryCheck says which kinds of commit it saw).
 * With overlap, rule 3 is waived: trunk may have changed the PR's own files, so
 * long as rules 1 and 2 hold (plain merges, the PR's diff the same patch). The
 * code skeptic's go carries so across land's sync at the queue head (RISA-2606);
 * Codex's verdict keeps rule 3.
 * Where those refuse, a head whose tree is the reviewed one's but for docs and the files
 * sync's drift test skips (SKIPPED: driftSkipped; a CI list only in a copy taken from the
 * trunk) still carries, whatever its commits: the topic's own landing merge and backlog commits brought
 * in, or a hand merge changing nothing (RISA-3065).
 */
export function carryRefusal(
  repo: string,
  trunk: string,
  reviewedSha: string,
  headSha: string,
  docs: string,
  { overlap = false, lists, skipped }: { overlap?: boolean; lists?: string[]; skipped?: string[] } = {},
): string | null {
  return carryReport(repo, trunk, reviewedSha, headSha, docs, { overlap, lists, skipped }).why;
}

/**
 * carryRefusal's whole answer, { why, merges, docs, lists, map } (carryCheck), for a
 * caller naming what the carry took (land-skeptic.ts's codeGo).
 */
export function carryReport(
  repo: string,
  trunk: string,
  reviewedSha: string,
  headSha: string,
  docs: string,
  { overlap = false, lists, skipped }: { overlap?: boolean; lists?: string[]; skipped?: string[] } = {},
): CarryReport {
  return carryCheck(repo, trunk, reviewedSha, headSha, docs, overlap, lists, skipped);
}

/**
 * A merge's tree as sync-changelog.ts leaves it: merge-tree's, with
 * CHANGELOG.md rebuilt (rebuildChangelog) when that is the only file that
 * differs. True when the merge commit's tree is merge-tree's, or is that; a CI
 * list (takenFrom) may differ from merge-tree's where the merge took theirs' copy, and so may the context
 * map (FREE: CONTEXT_MAP when docs cover it) in any copy: `pnpm check` judges its merge.
 * A file CODE says isn't code (the docs rule) may differ too, CHANGELOG.md apart (its
 * rebuild below): a conflict resolved only in docs is plain (RISA-3308); one resolved
 * in a code file still isn't. So may CONTEXT_PAIRS, where it differs from each side's
 * only in counts (countsOnly) or is both sides' changes added up (addedUp). So may the files SETTLED names, asked only when a file differs:
 * a renumbered migration's (renumbered.ts).
 */
function plainMerge(
  git: (...args: string[]) => string,
  run: (args: string[], input?: string) => string,
  sha: string,
  ours: string,
  theirs: string,
  lists: Set<string>,
  free: Set<string>,
  code: (file: string) => boolean,
  countsOnly: (from: string, to: string) => boolean,
  addedUp: (ours: string, theirs: string, sha: string) => boolean,
  settled: (files: string[]) => Set<string>,
): boolean {
  let tree: string;
  try {
    tree = git("merge-tree", "--write-tree", ours, theirs).split("\n")[0] ?? "";
  } catch (e) {
    // A conflict (exit 1): the tree with conflict markers is still the first line.
    tree = String((e as { stdout?: unknown }).stdout ?? "").split("\n")[0] ?? "";
    if (!/^[0-9a-f]{40,}$/.test(tree)) return false;
  }
  const mine = git("rev-parse", `${sha}^{tree}`);
  if (tree === mine) return true;
  const blob = (rev: string, file: string): string => {
    try {
      return git("rev-parse", "-q", "--verify", `${rev}:${file}`);
    } catch {
      // fallback: no such object at this rev
      return "";
    }
  };
  let differ = run(["diff", "--name-only", "--no-renames", "-z", tree, mine])
    .split("\0")
    .filter(
      (file: string) =>
        file &&
        (code(file) || file === CHANGELOG) &&
        !free.has(file) &&
        !(
          file === CONTEXT_PAIRS &&
          ((countsOnly(ours, sha) && countsOnly(theirs, sha)) || addedUp(ours, theirs, sha))
        ) &&
        !(lists.has(file) && blob(sha, file) === blob(theirs, file)),
    );
  if (!differ.length) return true;
  const others = settled(differ);
  differ = differ.filter((file) => !others.has(file));
  if (!differ.length) return true;
  if (differ.length !== 1 || differ[0] !== CHANGELOG) return false;
  const show = (rev: string): string => {
    try {
      return run(["show", `${rev}:${CHANGELOG}`]);
    } catch {
      // fallback: no such object at this rev
      return "";
    }
  };
  const branch = show(ours);
  const trunkText = show(theirs);
  if (!branch || !trunkText) return false;
  const rebuilt = rebuildChangelog({ branch, trunk: trunkText, base: show(git("merge-base", ours, theirs)) });
  return rebuilt !== null && rebuilt === show(sha);
}

const CHANGELOG = "CHANGELOG.md";

/** A failed git call's own words: its stderr's first line, else the error's message's. */
function gitError(err: unknown): string {
  const e = err as { stderr?: unknown; message?: string } | null;
  const text = String(e?.stderr ?? "").trim() || String(e?.message ?? err).trim();
  return text.split("\n")[0] ?? "";
}

/**
 * carryRefusal's answer, { why, merges, docs, lists, map, context }: why is the refusal or null;
 * merges and docs count the plain trunk merges and docs-only commits since; lists
 * names the CI lists (LISTS: ciListPaths) taken from the trunk since; pairs is whether
 * CONTEXT_PAIRS, a file of the PR's, carried on counts alone; map is whether a
 * commit since (a merge's own side or the branch's) changed CONTEXT_MAP. A commit's
 * list counts as taken when its copy is one the trunk had since the commit's
 * merge base with it (lib.sh's trunk_list_taken); a list the branch edited itself
 * is code. context is whether rule 2 held only on the zero-context diff: a clean
 * sync merge shifted the hunks' context lines, the branch's +/- lines the reviewed ones.
 * Rule 2 leaves out a file the trunk took in exactly its reviewed content (the trunk
 * made the branch's change too); with none left, the head's code is the reviewed code.
 * renames are the branch's migrations a merge renumbered (renumbered.ts, in the folder
 * MIGRATIONS; "" for none), from the reviewed name to the head's.
 */
function carryCheck(
  repo: string,
  trunk: string,
  reviewedSha: string,
  headSha: string,
  docs: string | null | undefined,
  overlap = false,
  lists: string[] = ciListPaths(),
  skipped: string[] = driftSkipped(),
  migrations: string = migrationsFolder(),
): CarryReport {
  const run = (args: string[], input?: string): string =>
    execFileSync("git", ["-C", repo, ...args], {
      encoding: "utf8",
      input,
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 1 << 28,
    });
  const git = (...args: string[]): string => run(args).trim();
  const ok = (...args: string[]): boolean => {
    try {
      run(args);
      return true;
    } catch {
      // fallback: a probe; false is its normal answer
      return false;
    }
  };
  const counts = {
    merges: 0,
    docs: 0,
    lists: [] as string[],
    map: false,
    pairs: false,
    context: false,
    renames: [] as Rename[],
  };
  // Set once both commits are known and the head builds on the reviewed one.
  let sameCode = (): boolean => false;
  // Whether the head's code is the reviewed code; git's error, when it couldn't compare,
  // goes into the refusal that then stands (RISA-3115).
  let carryError = "";
  const carries = () => {
    try {
      return sameCode();
    } catch (err) {
      carryError = gitError(err);
      return false;
    }
  };
  const refuse = (why: string | null): CarryReport => ({
    why:
      why && carries()
        ? null
        : why && carryError
          ? `${why} (git couldn't check for the reviewed code: ${carryError})`
          : why,
    ...counts,
    lists: [...new Set(counts.lists)],
  });
  const listSet = new Set(lists);
  const blob = (rev: string, file: string): string =>
    ok("cat-file", "-e", `${rev}:${file}`) ? git("rev-parse", `${rev}:${file}`) : "";
  /** FILE at SHA is a CI list in a copy the trunk had since their merge base. */
  const taken = (sha: string, file: string): boolean => {
    if (!listSet.has(file)) return false;
    const mine = blob(sha, file);
    const base = git("merge-base", sha, trunk);
    if (mine === blob(base, file)) return true;
    return git("rev-list", `${base}..${trunk}`, "--", file)
      .split("\n")
      .filter(Boolean)
      .some((c: string) => blob(c, file) === mine);
  };
  /** CONTEXT_PAIRS differs between the two commits, and only in its counts. */
  const countsOnly = (from: string, to: string): boolean => {
    if (blob(from, CONTEXT_PAIRS) === blob(to, CONTEXT_PAIRS)) return false;
    const [was, now] = [from, to].map((rev) =>
      blob(rev, CONTEXT_PAIRS) ? pairsShape(git("show", `${rev}:${CONTEXT_PAIRS}`)) : null,
    );
    return was !== null && was === now;
  };
  /** CONTEXT_PAIRS at SHA is OURS's with what THEIRS changed since their merge base added up (pairs-merge.ts). */
  const addedUp = (ours: string, theirs: string, sha: string): boolean => {
    const text = (rev: string) => (blob(rev, CONTEXT_PAIRS) ? run(["show", `${rev}:${CONTEXT_PAIRS}`]) : "");
    const base = git("merge-base", ours, theirs);
    return pairsAddUp({ branch: text(ours), trunk: text(theirs), base: text(base) }, text(sha));
  };
  const some = (files: string[]): string =>
    `${files[0]}${files.length > 1 ? ` and ${files.length - 1} more` : ""}`;
  try {
    const rule = docs ? new RegExp(docs) : null;
    const mapped = mapOn(repo, trunk);
    const code = (file: string): boolean => !rule?.test(file) || (file === CONTEXT_MAP && !mapped);
    const free = new Set<string>(mapped && rule?.test(CONTEXT_MAP) ? [CONTEXT_MAP] : []);
    const noteMap = (files: string[]) => {
      if (free.size && files.includes(CONTEXT_MAP)) counts.map = true;
    };
    // A file of the PR's own diff at TIP that is code: not docs, nor a CI list taken from the trunk.
    const ownCode = (tip: string) => (file: string) => code(file) && !taken(tip, file);
    for (const rev of [reviewedSha, headSha, trunk])
      if (!ok("cat-file", "-e", `${rev}^{commit}`))
        return refuse(`${rev === trunk ? rev : short(rev)} isn't in this checkout`);
    if (!ok("merge-base", "--is-ancestor", reviewedSha, headSha))
      return refuse(`the head doesn't build on ${short(reviewedSha)}`);
    const names = (from: string, to: string): string[] =>
      run(["diff", "--name-only", "--no-renames", "-z", from, to]).split("\0").filter(Boolean);

    // Last of all, a head whose code is the reviewed code carries: only docs and files sync's
    // drift test skips (the backlog's; a CI list in the trunk's copy) differ, as after the
    // topic's own landing merge and backlog commits, or a hand merge with an empty diff
    // (RISA-3065).
    sameCode = () => {
      if (reviewedSha === headSha) return false;
      const skip = new Set(skipped);
      const changed = names(reviewedSha, headSha);
      const reviewed = (file: string) =>
        !code(file) || (skip.has(file) && (!listSet.has(file) || taken(headSha, file)));
      if (!changed.every(reviewed)) return false;
      // The trunk side merged in since the review must hold no code either, as sync's drift
      // test asks of it: a merge resolving a conflict back to the reviewed side drops the
      // trunk's code, though the head's tree is the reviewed one's.
      const trunkWas = git("merge-base", reviewedSha, trunk);
      const trunkNow = git("merge-base", headSha, trunk);
      if (!names(trunkWas, trunkNow).every((file) => !code(file) || skip.has(file))) return false;
      Object.assign(counts, {
        merges: 0,
        docs: 0,
        lists: changed.filter((file) => listSet.has(file)),
        map: false,
        pairs: false,
        context: false,
        renames: [],
      });
      noteMap(changed);
      return true;
    };

    // The migration files a merge's renumbering settled, and the numbers it left.
    const settledFiles = new Set<string>();
    const leftNumbers = new Set<string>();
    const settle = (sha: string, ours: string, theirs: string) => (files: string[]) => {
      if (!migrations || !files.some((f) => f.startsWith(`${migrations}/`))) return new Set<string>();
      const moved = renumbered({ run, folder: migrations, ours, theirs, merge: sha });
      if (!moved) return new Set<string>();
      for (const file of moved.files) settledFiles.add(file);
      for (const { from, to } of moved.renames)
        if (numberOf(from) !== numberOf(to)) leftNumbers.add(numberOf(from));
      // The walk goes newest merge first: an older merge's new name is a later one's old name.
      const later = new Map(counts.renames.map((r) => [r.from, r.to]));
      counts.renames = moved.renames.map(({ from, to }) => ({ from, to: later.get(to) ?? to }));
      return new Set(moved.files);
    };

    // 1. Only plain merges of dev since the review (and, with docs, docs commits).
    const since = git("rev-list", "--parents", `${reviewedSha}..${headSha}`, "--not", trunk)
      .split("\n")
      .filter(Boolean)
      .map((line: string) => line.split(" ") as string[]);
    if (!since.length) return refuse("no commits of the branch's own since the review");
    for (const [sha = "", ...parents] of since) {
      if ((rule || listSet.size) && parents.length === 1) {
        const changed = names(parents[0] as string, sha as string);
        const other = changed.filter(code).filter((file) => !taken(sha, file));
        if (other.length)
          return refuse(
            `${short(sha)} isn't a merge of ${trunk}${rule ? `, and changes ${some(other)}, not only docs` : ""}`,
          );
        counts.lists.push(...changed.filter((file) => listSet.has(file)));
        noteMap(changed);
        counts.docs++;
        continue;
      }
      const [first = "", second = ""] = parents;
      if (parents.length !== 2 || !ok("merge-base", "--is-ancestor", second, trunk))
        return refuse(`${short(sha)} isn't a merge of ${trunk}`);
      const settled = settle(sha, first, second);
      if (!plainMerge(git, run, sha, first, second, listSet, free, code, countsOnly, addedUp, settled))
        return refuse(
          `${short(sha)} isn't a plain merge of ${trunk} (a conflict resolved, or changes added)`,
        );
      const took = names(first, sha);
      counts.lists.push(...took.filter((file) => listSet.has(file)));
      noteMap(took);
      counts.merges++;
    }

    // 2. The PR's own diff (with docs, its code files') is the reviewed one.
    const baseWas = git("merge-base", trunk, reviewedSha);
    const baseNow = git("merge-base", trunk, headSha);
    const ownWas = names(baseWas, reviewedSha).filter(ownCode(reviewedSha));
    const ownNow = names(baseNow, headSha).filter(ownCode(headSha));
    const own = new Set([...ownWas, ...ownNow]);
    if (!own.size) return refuse(`the PR has no ${rule ? "code " : ""}diff against ${trunk}`);
    // A file the trunk took in exactly its reviewed content is no longer the PR's own
    // (RISA-2353): it leaves the PR's diff, its head content the reviewed one.
    const nowSet = new Set(ownNow);
    const madeByTrunk = new Set(
      ownWas.filter((f) => !nowSet.has(f) && blob(headSha, f) === blob(reviewedSha, f)),
    );
    // A PR's context pairs whose counts alone moved since the review, or that are the reviewed
    // ones with the trunk's changes added up, leave rules 2 and 3 (RISA-3672, RISA-4819).
    const bumped =
      own.has(CONTEXT_PAIRS) &&
      (countsOnly(reviewedSha, headSha) ||
        (blob(reviewedSha, CONTEXT_PAIRS) !== blob(headSha, CONTEXT_PAIRS) &&
          addedUp(reviewedSha, baseNow, headSha)));
    const aside = new Set([...madeByTrunk, ...(bumped ? [CONTEXT_PAIRS] : []), ...settledFiles]);
    const left = [...own].filter((f) => !aside.has(f));
    // A renumbered migration's old number, named in the PR's other code or its SQL, is stale there.
    if (leftNumbers.size) {
      const old = new RegExp(`(?<!\\d)(?:${[...leftNumbers].join("|")})(?!\\d)`);
      const sql = counts.renames.map((r) => `${migrations}/${r.to}`);
      const stale = [...left, ...sql].filter(
        (f) => blob(headSha, f) && (old.test(run(["show", `${headSha}:${f}`])) || old.test(f)),
      );
      if (stale.length) return refuse(`${some(stale)} names a renumbered migration's old number`);
      counts.renames = counts.renames.filter((r) => r.from !== r.to);
    }
    const paths = rule
      ? ["--", ...left.map((f) => `:(literal)${f}`)]
      : aside.size
        ? ["--", ...[...aside].map((f) => `:(exclude,literal)${f}`)]
        : [];
    // --verbatim: a +/- line changed only in whitespace is a changed line (RISA-2626).
    const patchId = (base: string, tip: string, ...opts: string[]): string =>
      run(
        ["patch-id", "--verbatim"],
        run(["diff", "--no-ext-diff", "--no-color", ...opts, base, tip, ...paths]),
      ).split(" ")[0] ?? "";
    const idWas = left.length ? patchId(baseWas, reviewedSha) : "";
    if (left.length && !idWas) return refuse(`the PR has no ${rule ? "code " : ""}diff against ${trunk}`);
    if (left.length && idWas !== patchId(baseNow, headSha)) {
      // A clean sync merge may only shift the hunks' context (a line the trunk added
      // beside a reviewed one): rule 1 held, so the branch's own +/- lines decide,
      // compared with no context (RISA-2947, a2086). Any changed +/- line still refuses.
      const bare = (base: string, tip: string) => patchId(base, tip, "-U0");
      if (!counts.merges || bare(baseWas, reviewedSha) !== bare(baseNow, headSha))
        return refuse(`the PR's diff against ${trunk} changed`);
      counts.context = true;
    }

    counts.pairs = bumped;

    // 3. What came in from dev touches none of the PR's (code) files (waived by overlap).
    if (overlap) return refuse(null);
    const shared = names(baseWas, baseNow).filter(
      (file) => own.has(file) && !(bumped && file === CONTEXT_PAIRS) && !settledFiles.has(file),
    );
    if (shared.length) return refuse(`${trunk} changed ${some(shared)}, which the PR touches`);
    return refuse(null);
  } catch {
    return refuse("git couldn't compare the commits");
  }
}

/**
 * Why a clean verdict on reviewedSha does not carry to headSha over docs
 * commits, or null when it does: the head builds on the reviewed commit and
 * every file changed between them (both sides of a rename) matches docs, the
 * caller's file rule (a RegExp source; land.sh passes lib.sh's docs_re).
 */
export function docsRefusal(repo: string, docs: string, reviewedSha: string, headSha: string): string | null {
  const git = (...args: string[]): string =>
    execFileSync("git", ["-C", repo, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 1 << 28,
    });
  try {
    const rule = new RegExp(docs);
    try {
      git("merge-base", "--is-ancestor", reviewedSha, headSha);
    } catch {
      // fallback: the refusal returned here reports it
      return `the head doesn't build on ${short(reviewedSha)}`;
    }
    const other = git("diff", "--name-only", "--no-renames", "-z", reviewedSha, headSha)
      .split("\0")
      .filter((file: string) => file && !rule.test(file));
    if (other.length)
      return `${other[0]}${other.length > 1 ? ` and ${other.length - 1} more` : ""} changed since, not only docs`;
    return null;
  } catch {
    // fallback: the refusal returned here reports it
    return "git couldn't compare the commits";
  }
}

/** A test file (`*.test.mjs`, a scratch one included): one the reviewed diff already had may change after a clean review (RISA-4051). */
export const TEST_FILE = /\.test\.mjs$/;

/**
 * Why a clean verdict on reviewedSha does not carry to headSha over test fixes,
 * or null when it does (RISA-4051): the head builds on the reviewed commit with no
 * merge between them (one could drop the trunk's changes unseen), and
 * every file changed between them (both sides of a rename) is a test file
 * (TEST_FILE) the PR's reviewed diff against TRUNK already touched, or matches
 * docs (a RegExp source, when given). A non-test file, or a test file new to the
 * diff, refuses: a reviewer hasn't seen it. tests lists the test files it carried over;
 * tried is whether any test file changed since (a refusal without one adds nothing to the reason).
 */
export function testsRefusal(
  repo: string,
  trunk: string,
  reviewedSha: string,
  headSha: string,
  docs?: string | null,
): { why: string | null; tests: string[]; tried: boolean } {
  const git = (...args: string[]): string =>
    execFileSync("git", ["-C", repo, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 1 << 28,
    });
  const names = (from: string, to: string): string[] =>
    git("diff", "--name-only", "--no-renames", "-z", from, to).split("\0").filter(Boolean);
  try {
    const rule = docs ? new RegExp(docs) : null;
    try {
      git("merge-base", "--is-ancestor", reviewedSha, headSha);
    } catch {
      // fallback: the refusal returned here reports it
      return { why: `the head doesn't build on ${short(reviewedSha)}`, tests: [], tried: false };
    }
    // Only the branch's own plain commits: a merge since could drop the trunk's changes,
    // which reviewedSha..headSha wouldn't show (carryCheck judges merges).
    if (git("rev-list", "--merges", `${reviewedSha}..${headSha}`).trim())
      return { why: "a merge came since the review", tests: [], tried: false };
    const reviewed = new Set(names(git("merge-base", trunk, reviewedSha).trim(), reviewedSha));
    const changed = names(reviewedSha, headSha).filter((file) => !rule?.test(file));
    const tests = changed.filter((file) => TEST_FILE.test(file) && reviewed.has(file));
    const other = changed.filter((file) => !tests.includes(file));
    const tried = changed.some((file) => TEST_FILE.test(file));
    if (other.length)
      return {
        why: `${other[0]}${other.length > 1 ? ` and ${other.length - 1} more` : ""} changed since, not only the reviewed diff's tests`,
        tests: [],
        tried,
      };
    if (!tests.length) return { why: "no test file of the reviewed diff changed since", tests: [], tried };
    return { why: null, tests, tried };
  } catch {
    // fallback: the refusal returned here reports it
    return { why: "git couldn't compare the commits", tests: [], tried: false };
  }
}

/**
 * The verdict, with a clean one carried: when Codex last finished on an older
 * head with none of its threads open, and carryRefusal (plain dev merges and,
 * with docs, docs commits) or,
 * with docs, docsRefusal (only docs since) or testsRefusal (only the reviewed
 * diff's test files, and docs, since: carriedTests names them) finds nothing, the state is "clean"
 * and carriedFrom names the reviewed commit (carriedOver: "merges", "docs", "tests" or
 * "mixed": plain dev merges and docs commits both, the PR's code diff unchanged),
 * even while Codex reviews the new head or says it is out of credits or has no
 * environment (RISA-3894). A refused stale verdict gets
 * notCarried (why). When the latest review doesn't carry, the earlier clean
 * reviews of the same PR (earlierClean, newest first) are tried the same way, so a
 * revert bringing the head's code back to one carries from it (RISA-2003); none
 * carrying, notCarried is the latest review's refusal. Without repo and trunk
 * this is verdict().
 */
export function carried(
  json: unknown,
  { repo, trunk, docs: docsOnly }: { repo?: string; trunk?: string; docs?: string } = {},
): Verdict {
  const v = verdict(json);
  if (!repo || !trunk || !["stale", "waiting", "out-of-credits", "no-environment"].includes(v.state))
    return v;
  // A commit changing only ci/test-times.json (a durations refresh) or the trunk's context map carries like docs.
  const docs = docsOnly && withTestTimes(docsOnly, mapOn(repo, trunk));
  if (!v.reviewedSha || v.reviewedSha === v.headSha) return v;
  if (openFindings(pullRequestOf(json)).length) return v;
  const unread = unreadPages(pullRequestOf(json));
  if (unread) return { ...v, notCarried: `the review is too long to read whole (${unread})` };
  const head = v.headSha as string;
  const attempt = (from: string) => {
    const seen = carryCheck(repo, trunk, from, head, docs);
    let why: string | null = seen.why;
    let over = !seen.docs ? "merges" : seen.merges ? "mixed" : "docs";
    let tests: string[] = [];
    if (why && docs) {
      const docsWhy = docsRefusal(repo, docs, from, head);
      if (docsWhy) why = `${why}; ${docsWhy}`;
      else [why, over] = [null, "docs"];
    }
    // A fix to the reviewed diff's own tests only (a baseline, say) keeps the go (RISA-4051).
    if (why) {
      const t = testsRefusal(repo, trunk, from, head, docs);
      if (t.why) why = t.tried ? `${why}; ${t.why}` : why;
      else [why, over, tests] = [null, "tests", t.tests];
    }
    return { from, seen, why, over, tests };
  };
  const latest = attempt(v.reviewedSha);
  let got = latest;
  // An earlier clean review whose code the head is again (a revert, RISA-2003); one the
  // head doesn't build on is refused by carryCheck and skipped.
  for (const from of latest.why ? (v.earlierClean ?? []) : []) {
    const next = attempt(from);
    if (!next.why) {
      got = next;
      break;
    }
  }
  const { seen, why, over } = got;
  if (why) return { ...v, notCarried: why };
  const clean: Verdict = { ...v, state: "clean", findings: [], carriedFrom: got.from, carriedOver: over };
  // The test files the carry took, named in the line (RISA-4051).
  if (over === "tests") clean.carriedTests = got.tests;
  // The CI lists the carry took from the trunk, named in the line (RISA-2686).
  if (!why && seen.lists.length && !seen.why) clean.carriedLists = seen.lists;
  // The context map the carry took, named too (RISA-2711).
  if (!why && seen.map && !seen.why) clean.carriedMap = true;
  // The context pairs' counts the carry took, named too (RISA-3672).
  if (!why && seen.pairs && !seen.why) clean.carriedPairs = true;
  // The migration a merge renumbered, named too (RISA-4659).
  if (!why && seen.renames.length && !seen.why) clean.carriedRenames = seen.renames;
  delete clean.outOfCreditsAt;
  return clean;
}

/** One line, for reports: "codex: clean on abc1234". */
export function verdictLine(v: Verdict): string {
  switch (v.state) {
    case "clean":
      if (!v.carriedFrom) return `codex: clean on ${short(v.headSha)}`;
      if (v.carriedOver === "tests")
        return `codex: clean on ${short(v.headSha)} (approved on ${short(v.carriedFrom)}: only the reviewed diff's tests changed since: ${(v.carriedTests ?? []).join(", ")})`;
      if (v.carriedLists?.length || v.carriedMap || v.carriedPairs || v.carriedRenames?.length) {
        const took = [
          v.carriedMap && CONTEXT_MAP,
          v.carriedPairs && `${CONTEXT_PAIRS} counts`,
          v.carriedLists?.length && `the trunk's CI lists (${v.carriedLists.join(", ")})`,
          v.carriedRenames?.length && renamesTook(v.carriedRenames),
        ].filter(Boolean);
        return `codex: clean on ${short(v.headSha)} (carried from ${short(v.carriedFrom)}: only plain dev merges, docs and ${took.join(" and ")} since, the PR's code diff unchanged)`;
      }
      if (v.carriedOver === "mixed")
        return `codex: clean on ${short(v.headSha)} (carried from ${short(v.carriedFrom)}: only plain dev merges and docs commits since, the PR's code diff unchanged)`;
      return v.carriedOver === "docs"
        ? `codex: clean on ${short(v.headSha)} (approved on ${short(v.carriedFrom)}: only docs changed since)`
        : `codex: clean on ${short(v.headSha)} (carried from ${short(v.carriedFrom)}: only plain dev merges since, the PR's diff unchanged)`;
    case "findings":
      return `codex: ${v.findings.length} open finding${v.findings.length === 1 ? "" : "s"} on ${short(v.headSha)}`;
    case "too-long":
      return `codex: not clean on ${short(v.headSha)}: the review is too long to read whole (${v.unread}); read the PR on GitHub, then land with --no-review`;
    case "out-of-credits":
      return `codex: out of credits, no review of ${short(v.headSha)} is coming (last reviewed ${short(v.reviewedSha)}); run a code skeptic on the tip (prompt skeptic code), record its go (skeptic record --kind code), then land with --no-review (no land skeptic is needed), or add credits and ask again with --again`;
    case "no-environment":
      return `codex: no environment for this repo at Codex, no review of ${short(v.headSha)} is coming; set one up at Codex's settings, then ask again with --again, or run a code skeptic on the tip (prompt skeptic code), record its go (skeptic record --kind code), then land with --no-review (no land skeptic is needed)`;
    case "stale":
      return `codex: stale (last reviewed ${short(v.reviewedSha)}, head ${short(v.headSha)}${v.notCarried ? `; not carried: ${v.notCarried}` : ""}): review --wait asks again itself (or --again)`;
    default:
      return v.reviewingSha
        ? `codex: reviewing ${short(v.reviewingSha)}${v.reviewingSha === v.headSha ? "" : ` (head ${short(v.headSha)})`}`
        : `codex: waiting for a review of ${short(v.headSha)}`;
  }
}

/** The line, then one line per finding (priority, file:line, title, thread). */
export function verdictText(v: Verdict): string {
  const lines = [verdictLine(v)];
  for (const f of v.findings) {
    lines.push(
      `  ${f.priority ?? "P?"} ${f.path}${f.line ? `:${f.line}` : ""}${f.outdated ? " (outdated)" : ""}  ${f.body}`,
    );
    lines.push(`     ${f.url}  thread ${f.threadId}`);
  }
  return lines.join("\n");
}

/** The head, the state and the URL, a line each (empty when unknown), then verdictLine's. */
export function verdictFields(v: Verdict): string {
  return [v.headSha ?? "", v.state, v.url ?? "", verdictLine(v)].join("\n");
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const file = args.find((a: string) => !a.startsWith("--"));
  const option = (name: string) =>
    args.find((a: string) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const v = carried(JSON.parse(readFileSync(file ?? 0, "utf8")), {
    repo: option("repo"),
    trunk: option("trunk"),
    docs: option("docs"),
  });
  if (args.includes("--line")) console.log(verdictLine(v));
  else if (args.includes("--text")) console.log(verdictText(v));
  else if (args.includes("--fields")) console.log(verdictFields(v));
  else console.log(JSON.stringify(v, null, 2));
}
