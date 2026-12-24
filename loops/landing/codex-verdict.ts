// Codex's verdict on a pull request's current head, from the PR's state as GitHub's GraphQL API returns it
// (codex-query.ts's PR_QUERY). The reviewer's half, review's for its next topic. Pure:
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
import {
  type PrComment,
  type PullRequest,
  type ThreadComment,
  findingTitle,
  isCodex,
  nodes,
  parsePriority,
  pullRequestOf,
  unreadPages,
} from "./codex-query.ts";
import type { Rename } from "./renumbered.ts";

const STATE_LINE = /<!--\s*codex-review-state:v1\s+(\{.*?\})\s*-->/s;
const RECEIPT = /<!--\s*codex-review-receipt:v1\s*-->/;
const RECEIPT_COMMIT = /\*\*Reviewed commit:\*\*\s*`([0-9a-f]{7,40})`/i;
const OUT_OF_CREDITS = /reached your Codex usage limits/i;
const NO_ENVIRONMENT = /create an environment for this repo/i;
/** Codex's own words: "Codex Review: Something went wrong. Try again later by commenting …". */
const WENT_WRONG = /^\W*(?:codex review\W+)?something went wrong\b/i;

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
  /** how many passes Codex has answered on the PR: its receipts, a clean pass's comment or a review with findings */
  passes: number;
  outOfCreditsAt?: string;
  noEnvironmentAt?: string;
  unread?: string;
  askedAt?: string;
  /** when Codex answered the last ask with an error of its own, its latest word: that ask gets no review */
  erroredAt?: string;
  notCarried?: string;
  carriedFrom?: string;
  carriedOver?: string;
  carriedLists?: string[];
  carriedMap?: boolean;
  carriedPairs?: boolean;
  carriedTests?: string[];
  carriedRenames?: Rename[];
};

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
 * When Codex last said something went wrong on its side, if that is its latest word on the PR and nobody has
 * asked it again since, else null: the review asked for isn't coming (RISA-5012).
 */
export function erroredAt(pr: PullRequest): string | null {
  const at = latestCodexWord(pr, WENT_WRONG);
  return at && !nodes(pr.comments).some((c) => isAsk(c) && String(c.createdAt ?? "") > at) ? at : null;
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
/** Whether C asks Codex for a review: anyone's comment but its own. */
const isAsk = (c: PrComment): boolean => !isCodex(c.author?.login) && ASK.test(c.body ?? "");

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
    .filter(isAsk)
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
 * only: carried (carry-refusals.ts) adds the rule that needs the repository.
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
    passes: receipts(pr).length,
  };
  const headReviewed = !isRunning && Boolean(reviewedSha) && reviewedSha === headSha;
  const limitAt = headReviewed ? null : outOfCreditsAt(pr);
  if (limitAt)
    return { state: "out-of-credits", findings: openFindings(pr), outOfCreditsAt: limitAt, ...base };
  const noEnvAt = headReviewed ? null : noEnvironmentAt(pr);
  if (noEnvAt)
    return { state: "no-environment", findings: openFindings(pr), noEnvironmentAt: noEnvAt, ...base };
  const failedAt = headReviewed ? null : erroredAt(pr);
  const errored = failedAt ? { erroredAt: failedAt } : {};
  if (isRunning || !reviewedSha) return { state: "waiting", findings: [], ...base, ...errored };
  const findings = openFindings(pr);
  const askedAt = unansweredAskAt(pr, base.summaryAt);
  if (reviewedSha !== headSha)
    return { state: "stale", findings, ...base, ...(askedAt ? { askedAt } : {}), ...errored };
  if (findings.length) return { state: "findings", findings, ...base };
  const unread = unreadPages(pr);
  if (unread) return { state: "too-long", findings, unread, ...base };
  if (askedAt) return { state: "waiting", findings, ...base, reviewingSha: headSha, askedAt };
  return { state: "clean", findings, ...base };
}
