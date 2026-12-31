// What a code review's brief says of its diff: whether the round may run, the commit it starts from and
// the diff's --stat. What was merged since, and what those slices or parts are, is the caller's to say.
import { type AddedCase, addedCases } from "./added-cases.ts";
import type { Goal } from "./card-goals.ts";
import { fixDiff, trunkRef } from "./code-diff.ts";
import type { SkepticDir } from "./record-store.ts";
import {
  codeBriefBase,
  codeBriefRefusal,
  codeReviewedBelow,
  codeRoundRefusal,
  keepsFullBar,
  shortReview,
} from "./rounds.ts";
import { SkepticError } from "./verdict-values.ts";

/** The review a brief is of: TIP of TOPIC in REPO, whose trunk is the branch TRUNK, its records in RECORDS. */
export type CodeTip = { records: SkepticDir; topic: string; tip: string; repo: string; trunk: string };

/**
 * Where a brief of slices starts, which its diff and its merge list both read: the latest go's tip past
 * a go (`from`, codeBriefBase, RISA-3089), else the trunk's ref (`base`). An answer's slices are
 * checked from the same start, so a blocker names a slice the brief showed (RISA-3136).
 */
export function codeBriefStart({ records, topic, tip, repo, trunk }: CodeTip): {
  base: string | undefined;
  from: string | null;
  start: string | undefined;
} {
  const base = trunkRef(repo, trunk);
  const from = codeBriefBase(records, topic, tip, repo, base);
  return { base, from, start: from ?? base };
}

/** A code brief's own part (briefParts' `code`), and where its merges start. */
export type CodePart = {
  tip: string;
  round: 1 | 2 | 3;
  /** a short review's second round, which checks the named faults alone */
  namedOnly: boolean;
  /** a later round of a review that kept its three rounds, and so the full bar for a blocker */
  keepsBar: boolean;
  diffStat: string;
  from: string | null;
  fromBlockers: boolean;
  earlierGoals: Goal[];
  start: string | undefined;
  /** the cases the diff adds, read when called; null: git can't read it */
  added: () => AddedCase[] | null;
};

/** More lines round a change than a file has: the diff shows each changed file whole (addedCases). */
const WHOLE_FILES = 1_000_000;

/**
 * The round checked against the tip's, a third round-2 refused, and the diff's --stat from the trunk
 * (the local trunk branch, else its origin copy); a refusal is thrown.
 * A WHOLE one (a plan in parts, a hotfix) starts past the newest reviewed tip, one with blockers too,
 * and its --stat holds only the branch's own files (fixDiff, the diff file's rule: code-review.ts).
 * @param round as it was given
 */
export function codePart(of: CodeTip, round: string, whole: boolean): CodePart {
  const { records, topic, tip, repo, trunk } = of;
  const refused = codeRoundRefusal(records, topic, tip, repo, round);
  if (refused) throw refused;
  if (round === "2") {
    const third = codeBriefRefusal(records, topic);
    if (third) throw new SkepticError(third);
  }
  // A tip past a go reviews only the code since that go (RISA-3089).
  const { base, ...sliced } = codeBriefStart(of);
  const reviewed = whole ? codeReviewedBelow(records, topic, tip, repo, base) : null;
  const from = whole ? (reviewed?.tip ?? null) : sliced.from;
  const start = whole ? (from ?? base) : sliced.start;
  const diff = (form: { stat: true } | { context: number }) =>
    start == null
      ? null
      : whole
        ? fixDiff(repo, base ?? start, tip, from, { ...form, pastGo: reviewed?.verdict === "go" })
        : fixDiff(repo, start, tip, null, form);
  const diffStat = diff({ stat: true });
  if (diffStat == null)
    throw new SkepticError(`can't read git diff --stat ${from ?? trunk}...${tip.slice(0, 7)} in ${repo}`);
  return {
    tip,
    round: Number(round) as 1 | 2 | 3,
    namedOnly: shortReview(records, topic, tip, repo),
    keepsBar: keepsFullBar(records, topic, tip, repo),
    diffStat,
    from,
    fromBlockers: reviewed?.verdict === "blockers",
    earlierGoals: reviewed?.goals ?? [],
    start,
    added: () => {
      const text = diff({ context: WHOLE_FILES });
      return text === null ? null : addedCases(text);
    },
  };
}
