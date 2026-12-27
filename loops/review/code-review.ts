// A topic's code review as one call (landing-call-0): it picks the round, writes the diff, the
// evidence and the brief, runs the reviewer, reads its answer, has it recorded and says how it went.
// What a landing makes of it is the caller's (commands/code-review-front.ts), who hands in the trunk,
// CI's lists, the reviewer's launch and its row's flags, and what words a brief and keeps an answer.
//
// Nothing is reviewed, and the stored findings come back, where no round is left (codeNextRound's 0
// and 4) or the branch has no commit of its own since the blockers (unfixed): a rerun would spend
// a round on nothing. An answer that can't be read is recorded nowhere and has no second try here; why it
// can't is kept for the next review's brief, or a model's habit would spend that one too (RISA-5566).
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixDiff, gitOut, trunkRef, undoneSince } from "./code-diff.ts";
import { isWhy, lastAnswer, verdictOf } from "./last-answer.ts";
import { type ReviewerLaunch, type SkepticAnswer, runSkeptic } from "./skeptic-run.ts";
import type { Goal } from "./card-goals.ts";
import { findingLine, parseFindings } from "./findings.ts";
import { getRecord } from "./record-store.ts";
import { codeNextRound, codeReviewedBelow, lastCodeReview } from "./rounds.ts";
import {
  FIX_FIRST,
  type Finding,
  NO_ROUND_4,
  PREPARE_TRAILER,
  ANSWER_REFUSED,
  SkepticError,
  type SkepticRecord,
  answerRefused,
} from "./verdict-values.ts";

/** What a review of a diff came to. */
export type CodeReviewed = {
  /** `not-run`: no verdict (no diff or brief, a reviewer that gave none, an answer that can't be read or kept) */
  result: "passed" | "failed" | "not-run";
  /** one line: what it passed or failed on, or why there is no verdict */
  note: string;
  /** what blocks; its level where a reviewer gave one */
  findings: ReviewFinding[];
  /** what doesn't: follow-ups, tests to prune */
  others: ReviewFinding[];
  /** null: it never came to one */
  round: number | null;
  /** the answers to the card's goals, where its record has them */
  goals: Goal[] | null;
  /** the reviewer's whole answer, where there is one */
  files: string[];
};
type ReviewFinding = Pick<Finding, "where" | "what"> & { level?: Finding["level"] };

/** A review with no verdict, for NOTE. */
const notRun = (note: string, more: Partial<CodeReviewed> = {}): CodeReviewed => ({
  result: "not-run",
  note,
  findings: [],
  others: [],
  round: null,
  goals: null,
  files: [],
  ...more,
});

const asFinding = (f: Finding): ReviewFinding => ({ where: f.where, what: f.what, level: f.level });

/** FINDINGS split into those that block and the rest. */
const split = (findings: Finding[]) => ({
  findings: findings.filter((f) => f.level === "blocker").map(asFinding),
  others: findings.filter((f) => f.level !== "blocker").map(asFinding),
});

/**
 * A reviewer's final message read: the verdict on its first line, the why on its second, then its
 * findings; of an answer given twice, the last, and blockers under words of its own too (lastAnswer). Anything else throws a SkepticError:
 * the verdict is never guessed. Its goal lines are
 * the skeptic's `record` to read, which knows the card's goals.
 */
export function readCodeAnswer(text: string): {
  verdict: "go" | "blockers";
  why: string;
  findings: Finding[];
} {
  const [first = "", second = "", ...rest] = lastAnswer(text)
    .split("\n")
    .filter((l) => l.trim());
  const verdict = verdictOf(first);
  if (!verdict) throw answerRefused(`its first line is no verdict (go or blockers): ${first.trim()}`);
  if (!isWhy(verdict, second))
    throw answerRefused(`it has no why on its second line${second ? `: ${second.trim()}` : ""}`);
  return { verdict, why: second.trim(), findings: parseFindings([verdict, second, ...rest].join("\n")) };
}

/** Whether COMMIT only takes the trunk's copies of CI's LISTS, as `risa sync` commits them. */
function takesLists(repo: string, trunk: string, commit: string, lists: string[]): boolean {
  const files = (gitOut(repo, "show", "--format=", "--name-only", "--no-renames", "-z", commit) ?? "")
    .split("\0")
    .map((f) => f.trim())
    .filter(Boolean);
  return (
    files.length > 0 &&
    files.every((file) => {
      if (!lists.includes(file)) return false;
      const blob = gitOut(repo, "rev-parse", "-q", "--verify", `${commit}:${file}`)?.trim();
      return !!blob && !!gitOut(repo, "log", "-1", "--format=%H", `--find-object=${blob}`, trunk, "--", file);
    })
  );
}

/**
 * Whether TIP has no commit of the branch's own since REVIEWED, an earlier reviewed tip. A merge
 * of TRUNK (a ref), a commit only taking its CI lists and the commit made for `hooks.landPrepare`
 * are no fix. A commit of docs or tests is one.
 * @param lists the paths of CI's lists, which a sync takes from the trunk
 */
export function unfixed(
  repo: string,
  trunk: string,
  reviewed: string,
  tip: string,
  lists: string[],
): boolean {
  const own = gitOut(
    repo,
    "log",
    "--no-merges",
    `--format=%H%x09%(trailers:key=${PREPARE_TRAILER},valueonly,separator=%x2C)`,
    `${reviewed}..${tip}`,
    "--not",
    trunk,
  );
  if (own === null)
    throw new SkepticError(`can't read the commits ${reviewed.slice(0, 7)}..${tip.slice(0, 7)}`);
  return own
    .split("\n")
    .filter(Boolean)
    .map((l) => l.split("\t"))
    .every(([sha, prepared]) => !!prepared || takesLists(repo, trunk, sha!, lists));
}

/** Past the round-3 blockers of the review ID, with a commit on top: what is left to do. */
export const usersCall = (id: string): string =>
  `a commit is on top of ${id}'s round-3 blockers, and there is no round 4 to review it: it is the user's call. Once the other checks pass, ask them; on their word the same command with --by-user lands it, else close it for a replan`;

/** What a review of a diff is told, and what does what review doesn't know how to. */
export type CodeReviewAsk = {
  topic: string;
  tip: string;
  /** the folder its files go in: code-review.diff, -evidence.md, -earlier.md, -brief.md, -answer.md */
  dir: string;
  /** the file that keeps why the topic's last answer couldn't be read, from one review to the next */
  refused: string;
  /** the topic's worktree */
  cwd: string;
  /** the records' folder */
  records: string;
  /** the trunk's name */
  trunk: string;
  /** the paths of CI's lists */
  lists: string[];
  /** milliseconds */
  timeLimit: number;
  /** the topic row's flags, which may name the reviewer's model; asked for only when one starts */
  flags: () => readonly string[];
  launch: () => ReviewerLaunch;
  /**
   * the brief of ROUND, given the files naming the evidence, past blockers the last round's, and why the
   * last answer couldn't be read, where it couldn't
   */
  brief: (
    round: number,
    files: { evidence: string; earlier: string | null; refused: string | null },
  ) => string;
  /** keeps the reviewer's answer, whole in the file ANSWER, as ROUND's record with the MODEL that gave it, and gives its id */
  record: (
    round: number,
    said: { verdict: "go" | "blockers"; why: string; answer: string; model: string },
  ) => string;
};

/** Keep WHY in FILE for the next review, or drop what it holds (null): "", or that it failed, for a note. */
function keepRefused(file: string, why: string | null): string {
  try {
    if (why === null) rmSync(file, { force: true });
    else writeFileSync(file, `${why}\n`);
    return "";
  } catch (e) {
    const what = why === null ? "still tells of an older refused answer" : "won't tell of this one";
    return ` (the next review's brief ${what}: ${e instanceof Error ? e.message : String(e)})`;
  }
}

/** What the evidence says of code the branch took out again since its go GO: UNDONE, the files now as TRUNK has them. */
const takenOut = (go: string, trunk: string, undone: string[]): string =>
  `It starts at the last go, ${go}. Code that go covered and the branch has since taken out was taken out on purpose: it is a finding only where what is left still needs it.\n${
    undone.length
      ? `Not in the diff, as the branch no longer changes them against ${trunk}: ${undone.join(", ")}\n`
      : ""
  }`;

/** Review a topic's tip in its worktree; what stops one before its verdict is a `not-run`, never a throw. */
export async function codeReview(ask: CodeReviewAsk): Promise<CodeReviewed> {
  try {
    return await reviewed(ask);
  } catch (e) {
    if (!(e instanceof SkepticError)) throw e;
    return notRun(e.message);
  }
}

async function reviewed({ topic, tip, dir, cwd, records, ...ask }: CodeReviewAsk): Promise<CodeReviewed> {
  const trunk = trunkRef(cwd, ask.trunk);
  if (!trunk) throw new SkepticError(`no trunk ${ask.trunk} in ${cwd}`);
  const last = lastCodeReview(records, topic, tip, cwd);
  const blocked = last?.verdict === "blockers" ? last : null;
  const round = codeNextRound(records, topic, tip, cwd);
  const stored = (r: SkepticRecord | null, note: string): CodeReviewed => {
    const { findings, others } = split(r?.findings ?? []);
    return {
      result: "failed",
      note,
      findings: findings.length ? findings : [{ where: topic, what: note }],
      others,
      round: r?.round ?? null,
      goals: r?.goals ?? null,
      files: [],
    };
  };
  const onTop = blocked && !unfixed(cwd, trunk, blocked.tip!, tip, ask.lists);
  // Its findings may be fixed and no review will say so: they aren't listed as to fix (RISA-4727).
  if (round === 4 && onTop) return { ...stored(blocked, usersCall(blocked.id)), findings: [], others: [] };
  if (round === 4) return stored(blocked, NO_ROUND_4);
  if (round === 0) return stored(blocked, FIX_FIRST);
  if (blocked && !onTop)
    return stored(
      blocked,
      `${blocked.id} found blockers, and no commit of the branch's own is on top: these are its findings, with no new review`,
    );

  mkdirSync(dir, { recursive: true });
  const file = (name: string) => join(dir, `code-review${name}`);
  const reviewed = codeReviewedBelow(records, topic, tip, cwd, trunk);
  const go = reviewed?.verdict === "go" ? reviewed : null;
  const diff = fixDiff(cwd, trunk, tip, reviewed?.tip ?? null, { pastGo: go !== null });
  if (diff === null) throw new SkepticError(`can't read the diff to ${tip.slice(0, 7)}`);
  writeFileSync(file(".diff"), diff);
  const undone = go && undoneSince(cwd, trunk, tip, go.tip!);
  writeFileSync(
    file("-evidence.md"),
    `The diff to review is the file ${file(".diff")}\n${go ? takenOut(go.id, trunk, undone ?? []) : ""}`,
  );
  const earlier = reviewed?.verdict === "blockers" ? reviewed : null;
  if (earlier)
    writeFileSync(
      file("-earlier.md"),
      `${["blockers", earlier.why, ...(earlier.findings ?? []).map(findingLine)].join("\n")}\n`,
    );
  const brief = ask.brief(round, {
    evidence: file("-evidence.md"),
    earlier: earlier ? file("-earlier.md") : null,
    refused: existsSync(ask.refused) ? ask.refused : null,
  });
  writeFileSync(file("-brief.md"), brief);

  const answerFile = file("-answer.md");
  let ran: SkepticAnswer;
  try {
    ran = await runSkeptic({
      brief: file("-brief.md"),
      out: answerFile,
      cwd,
      agent: "risa-code-skeptic",
      role: "review",
      flags: ask.flags(),
      launch: ask.launch,
      timeLimit: ask.timeLimit,
    });
  } catch (e) {
    if (!(e instanceof SkepticError)) throw e;
    return notRun(e.message, { round });
  }
  const unread = (why: string) =>
    notRun(`the reviewer's answer, ${answerFile}, can't be read and isn't recorded: ${why}`, {
      round,
      files: [answerFile],
    });
  let said: ReturnType<typeof readCodeAnswer>;
  try {
    said = readCodeAnswer(ran.answer);
  } catch (e) {
    if (!(e instanceof SkepticError)) throw e;
    return unread(`${e.message}${keepRefused(ask.refused, e.message)}`);
  }
  const stale = keepRefused(ask.refused, null);
  try {
    const { verdict, why, findings } = said;
    const id = ask.record(round, { verdict, why, answer: answerFile, model: ran.model });
    return {
      result: verdict === "go" ? "passed" : "failed",
      note: `${id} ${verdict}: ${why}${ran.note ? ` (${ran.note})` : ""}${stale}`,
      ...split(findings),
      round,
      goals: getRecord(records, id)?.goals ?? null,
      files: [answerFile],
    };
  } catch (e) {
    if (!(e instanceof SkepticError)) throw e;
    // The record itself failing (the hub) says nothing of the answer's form.
    return unread(`${e.message}${e.code === ANSWER_REFUSED ? keepRefused(ask.refused, e.message) : stale}`);
  }
}
