// What a landing and a Codex review came to, as values (RISA-5139): the one place that knows what an
// exit of `risa land` and of `risa review --wait` means, and which event of the run log says the rest.
// Whoever started the job asks here and decides on the state, never on the number or a log line.
//
//   landingOf       pure: the events, the branch, the job's start and its exit
//   landingOutcome  reads the run log, and for a landing the trunk's merge of the branch
//   landedCommit    that merge alone, for whoever asks once the landing's job is gone
//   reviewOf        pure: the events, the topic, the PR, the head, the job's start and its exit
//   reviewOutcome   reads the run log
//
// A landing (land.sh's exits):
//   0      landed   by the exit alone; `sha` is the branch's newest merge on the trunk, then on
//                   origin's (lastLanding: git only, so an earlier landing's when this one merged
//                   nothing, null when no ref holds one)
//   75     busy     the hub or a lease; the attempt's cause and why, when the log has one
//   other  refused  the cause and why of the branch's `land-end` since the start; with none, no
//                   cause and the why "exit N with no land-end event in the run log". An attempt
//                   that merged and then ended non-zero says `attempt.landed`, with no cause.
//
// A review (review.sh's exits):
//   0      clean     1  findings, with the count, head and PR of the topic's `codex` event since the
//   4      off          start, else of the newest on the same PR and head (review.sh writes one per
//   2, 75  waiting      PR and head, so a second job on them writes none), else null each
//   other  failed
//
// Both are total: an exit neither knows is `refused` or `failed`, never `busy` or `waiting`. A job
// that is live or lost has no exit and is not asked about here: that is jobs' fact.
import { lastAttempt, readRunLog, type Attempt } from "./run-log.ts";
import { lastLanding } from "./trunk-facts.ts";

type Events = Record<string, any>[];

/** What a landing's job came to. */
export type Landing = {
  state: "landed" | "busy" | "refused";
  /** The job's exit, as data. */
  exit: number;
  /** The branch's last attempt since the job's start (lastAttempt), or null. */
  attempt: Attempt | null;
  /** A refusal's or a busy run's cause, as the event names it; null when landed or unnamed. */
  cause: string | null;
  why: string | null;
};

/** The landing of BRANCH by the job that started at SINCE (an ISO time; null: any) and ended EXIT. */
export function landingOf(events: Events, branch: string, since: string | null, exit: number): Landing {
  const attempt = lastAttempt(events, branch, since);
  if (exit === 0) return { state: "landed", exit, attempt, cause: null, why: null };
  return {
    state: exit === 75 ? "busy" : "refused",
    exit,
    attempt,
    cause: attempt?.cause ?? null,
    why: attempt?.why ?? (attempt ? null : `exit ${exit} with no land-end event in the run log`),
  };
}

/** BRANCH's newest merge on TRUNK in REPO, then on origin's (lastLanding: git only), or null. */
export function landedCommit(repo: string, branch: string, trunk: string): string | null {
  for (const ref of [trunk, `origin/${trunk}`]) {
    const l = lastLanding(repo, branch, ref);
    if (l?.sha) return l.sha;
  }
  return null;
}

/** landingOf over the run log FILE; a landing adds `sha`, its commit on TRUNK in REPO (landedCommit). */
export function landingOutcome(q: {
  file: string;
  repo: string;
  branch: string;
  trunk: string;
  since: string | null;
  exit: number;
}): Landing & { sha?: string | null } {
  const o = landingOf(readRunLog(q.file), q.branch, q.since, q.exit);
  if (o.state !== "landed") return o;
  return { ...o, sha: landedCommit(q.repo, q.branch, q.trunk) };
}

/** What a review's job came to. */
export type Review = {
  state: "clean" | "findings" | "off" | "waiting" | "failed";
  /** The job's exit, as data. */
  exit: number;
  /** Of findings, what the `codex` event says: each null with no event, and for any other state. */
  findings: number | null;
  head: string | null;
  pr: number | string | null;
};

/** What to ask of a review: the topic, its PR and head when known, the job's start and its exit. */
export type ReviewAsk = {
  topic: string;
  pr: number | string | null;
  head: string | null;
  since: string | null;
  exit: number;
};

const REVIEW: Record<number, Review["state"]> = {
  0: "clean",
  1: "findings",
  2: "waiting",
  4: "off",
  75: "waiting",
};

/** The review of TOPIC by the job that started at SINCE and ended EXIT. */
export function reviewOf(events: Events, { topic, pr, head, since, exit }: ReviewAsk): Review {
  const state = REVIEW[exit] ?? "failed";
  const none = { state, exit, findings: null, head: null, pr: null };
  if (state !== "findings") return none;
  const mine = events.filter((x) => x?.kind === "codex" && x.topic === topic).reverse();
  const onHead = () =>
    head ? mine.find((x) => x.head === head && (pr === null || String(x.pr) === String(pr))) : undefined;
  const e = mine.find((x) => !since || String(x.time) >= since) ?? (since ? onHead() : undefined);
  if (!e) return none;
  return { state, exit, findings: e.findings ?? null, head: e.head ?? null, pr: e.pr ?? null };
}

/** reviewOf over the run log FILE. */
export function reviewOutcome({ file, ...ask }: ReviewAsk & { file: string }): Review {
  return reviewOf(readRunLog(file), ask);
}
