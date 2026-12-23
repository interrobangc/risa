// What is asked of GitHub about a pull request for Codex's verdict (codex-verdict.ts), and what the answer
// holds. The reviewer's half, review's for its next topic.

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

const BADGE = /!\[P(\d)\s+Badge\]/i;

/** A GraphQL connection: its nodes and, where PR_QUERY asks, whether it has another page. */
type Conn<T> = { nodes?: T[] | null; pageInfo?: { hasNextPage?: boolean } | null } | null | undefined;
type Author = { login?: string | null } | null | undefined;
type Commit = { oid?: string | null } | null | undefined;
export type PrComment = {
  id?: string;
  author?: Author;
  body?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  url?: string;
  userContentEdits?: Conn<{ editedAt?: string | null; diff?: string | null }>;
};
export type ThreadComment = {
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

/** Is this login Codex's (with or without the "[bot]" suffix)? */
export function isCodex(login: unknown): boolean {
  return typeof login === "string" && login.replace(/\[bot\]$/, "") === CODEX_LOGIN;
}

export const nodes = <T>(conn: Conn<T>): T[] => conn?.nodes ?? [];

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
