// A code review's rounds: which one a tip is on, which may still run, and where its diff starts.
//
// A code record is a fresh reviewer's verdict on a topic wave's merged tip (skeptic-placement):
// `go`, `blockers` or the coordinator's `override`, bound to its 40-hex tip and its round
// (codeRound: 2 for a tip descending from blockers recorded since the topic's last landing,
// else 1: a tip past a go is a new wave's round 1, or 2 for a fix past it, RISA-3145), and, in a project of short
// reviews, to the rounds it left the topic (`rounds`, RISA-6229). It is never
// spent and has no age limit.
import { toolCmd } from "../config/config.ts";
import { isAncestor } from "../shared/is-main.mjs";
import { lastLanded } from "./marks.ts";
import { type SkepticDir, listRecords } from "./record-store.ts";
import { SkepticError, type SkepticRecord, roundError } from "./verdict-values.ts";

/** The topic's code records since its last landing, oldest first. */
export function codeRecordsSince(dir: SkepticDir, topic: string): SkepticRecord[] {
  const since = lastLanded(dir, topic);
  return listRecords(dir, { topic }).filter((r) => r.kind === "code" && Date.parse(r.at) > since);
}

/**
 * The code review round TIP is on: 2 when the newest code record since the topic's last
 * landing on a tip TIP descends from found blockers (a fix past them), else 1: no such
 * record, or the newest was a go or override, so TIP's later code is a new wave's, reviewed
 * whole (RISA-3079). REPO: a checkout holding the tip.
 */
export function codeRound(dir: SkepticDir, topic: string, tip: string, repo: string): 1 | 2 {
  const last = codeRecordsSince(dir, topic).findLast((r) => isAncestor(repo, r.tip, tip));
  return last?.verdict === "blockers" ? 2 : 1;
}

/** The newest code record since the topic's last landing on TIP or a tip it descends from, or null. */
export const lastCodeReview = (
  dir: SkepticDir,
  topic: string,
  tip: string,
  repo: string,
): SkepticRecord | null => codeRecordsSince(dir, topic).findLast((r) => isAncestor(repo, r.tip, tip)) ?? null;

/**
 * How often a short review (RISA-6229) has sent TIP's work back: the tips with blockers it descends from since the
 * last go or override below it; 0 where one of those reviews left it three rounds (`rounds`, code-area.ts). Read
 * from the records alone, so a config changed midway changes no round; git is asked of no more of them than it takes.
 */
function shortReads(dir: SkepticDir, topic: string, tip: string, repo: string): number {
  const records = codeRecordsSince(dir, topic);
  const back = new Set<string | null>();
  if (!records.some((r) => r.rounds === 2)) return 0;
  for (const r of records.toReversed()) {
    if (!isAncestor(repo, r.tip, tip)) continue;
    if (r.verdict !== "blockers") break;
    if (r.rounds !== 2) return 0;
    back.add(r.tip);
  }
  return back.size;
}

/** Whether TIP's review is a short one's second, which checks the named faults alone. */
export const shortReview = (dir: SkepticDir, topic: string, tip: string, repo: string): boolean =>
  shortReads(dir, topic, tip, repo) > 0;

/**
 * Whether TIP answers blockers of a review that kept its three rounds: one that named an area (code-area.ts), or came
 * before the project's reviews were short. Its later rounds keep the full bar for a blocker (RISA-6234).
 */
export const keepsFullBar = (dir: SkepticDir, topic: string, tip: string, repo: string): boolean =>
  lastCodeReview(dir, topic, tip, repo)?.verdict === "blockers" && !shortReview(dir, topic, tip, repo);

/**
 * The review TIP's diff starts past, for a plan in parts (landing-call-0): the newest go or
 * blockers since the topic's last landing on another tip it descends from, not yet on the trunk
 * (TRUNK, a ref in REPO), or null: the diff starts at the trunk. codeBriefBase reads a go alone.
 */
export function codeReviewedBelow(
  dir: SkepticDir,
  topic: string,
  tip: string,
  repo: string,
  trunk: string | undefined,
): SkepticRecord | null {
  const last = codeRecordsSince(dir, topic).findLast(
    (r) => r.verdict !== "override" && isAncestor(repo, r.tip, tip),
  );
  if (!last || last.tip === tip) return null;
  return trunk != null && isAncestor(repo, last.tip, trunk) ? null : last;
}

/** Is the newest code record since the topic's last landing on an ancestor of TIP a go on another tip? */
const pastGo = (dir: SkepticDir, topic: string, tip: string, repo: string): boolean => {
  const last = codeRecordsSince(dir, topic).findLast((r) => isAncestor(repo, r.tip, tip));
  return last?.verdict === "go" && last.tip !== tip;
};

/**
 * The round TIP's next code review runs, as land's refusal names it (RISA-2975): 4 (none:
 * NO_ROUND_4, the user's call) at or past round-3 blockers, or a short review's second; once round 2 is spent (two
 * round-2 blockers since the topic's last landing, codeBriefRefusal), 0 (none: FIX_FIRST)
 * at the newest round-2 blockers tip itself, where no fix is on top yet, and 3 on a tip
 * past it (RISA-3137); else codeRound.
 */
export function codeNextRound(dir: SkepticDir, topic: string, tip: string, repo: string): 0 | 1 | 2 | 3 | 4 {
  // Read from the refusals themselves, never a copy of their rules: round 4 is what
  // codeRoundRefusal refuses at any --round; round 3 once codeBriefRefusal refuses round 2.
  if (codeRoundRefusal(dir, topic, tip, repo, 1)?.code === "round-4") return 4;
  const records = codeRecordsSince(dir, topic);
  const below2 = records.some(
    (r) => r.verdict === "blockers" && r.round === 2 && isAncestor(repo, r.tip, tip),
  );
  if (!codeBriefRefusal(dir, topic) || !below2) return codeRound(dir, topic, tip, repo);
  // Round 3 reviews a fix: at the blockers tip itself there is none yet (RISA-3137).
  const last = records.findLast((r) => isAncestor(repo, r.tip, tip));
  return last?.verdict === "blockers" && last.round === 2 && last.tip === tip ? 0 : 3;
}

/**
 * Where TIP's round-1 code brief starts: the tip of the newest code record since the topic's
 * last landing on a tip TIP descends from, when that record was a go on another tip not yet
 * on the trunk (TRUNK, a ref in REPO); else null, and the brief starts from the trunk
 * (RISA-3089). Code past a go already has its go: only the code since is reviewed.
 */
export function codeBriefBase(
  dir: SkepticDir,
  topic: string,
  tip: string,
  repo: string,
  trunk: string | undefined,
): string | null {
  const last = codeRecordsSince(dir, topic).findLast((r) => isAncestor(repo, r.tip, tip));
  if (last?.verdict !== "go" || last.tip === tip) return null;
  return trunk != null && isAncestor(repo, last.tip, trunk) ? null : last.tip;
}

/**
 * The refusal (a SkepticError: "round-mismatch", "round-3-unblocked" or "round-4") for a
 * --round that isn't TIP's round, or null. Round 3 is a fix past round-2
 * blockers: TIP descends from a round-2 blockers tip since the topic's last landing, and
 * from no round-3 blockers tip. A tip at or past round-3 blockers is round 4 at any --round, the
 * user's call (RISA-2916), and so is one at or past the second blockers of a short review (shortReview).
 */
export function codeRoundRefusal(
  dir: SkepticDir,
  topic: string,
  tip: string,
  repo: string,
  round: number | string | null | undefined,
): SkepticError | null {
  if (Number(round) > 3) return roundError(Number(round));
  // Round-3 blockers at TIP or below it: any further review is round 4, whatever --round says.
  const blocked = codeRecordsSince(dir, topic).filter(
    (r) => r.verdict === "blockers" && isAncestor(repo, r.tip, tip),
  );
  if (blocked.some((r) => r.round === 3)) return roundError(4);
  if (shortReads(dir, topic, tip, repo) > 1) return roundError(4);
  if (Number(round) === 3) {
    if (blocked.some((r) => r.round === 2 && r.tip !== tip)) return null;
    return new SkepticError(
      `${tip.slice(0, 7)} descends from no round-2 blockers tip of ${topic}'s since its last landing: round 3 follows round-2 blockers, so run it with --round ${codeRound(dir, topic, tip, repo)}`,
      "round-3-unblocked",
    );
  }
  const right = codeRound(dir, topic, tip, repo);
  // A fix past a go (a red CI's or a land refusal's) is that go's round 2 on the fix's diff,
  // as the orchestrator brief's rounds rule says; a new wave past it may still run round 1
  // (RISA-3079). Either way the brief's diff starts at the go's tip (codeBriefBase, RISA-3145).
  if (Number(round) === 2 && right === 1 && pastGo(dir, topic, tip, repo)) return null;
  return Number(round) === right
    ? null
    : new SkepticError(
        `${tip.slice(0, 7)} is ${topic}'s round ${right}, not ${round}: run it with --round ${right}`,
        "round-mismatch",
      );
}

/**
 * A round-2 code brief past two round-2 blockers since the topic's last landing is the
 * coordinator's call, not a third review: the refusal naming its moves, or null.
 */
export function codeBriefRefusal(dir: SkepticDir, topic: string): string | null {
  const blocked = codeRecordsSince(dir, topic).filter((r) => r.verdict === "blockers" && r.round === 2);
  if (blocked.length < 2) return null;
  return `${topic} has had two round-2 code reviews with blockers since its last landing (${blocked.map((r) => r.id).join(", ")}): no third. The coordinator overrides (${toolCmd.prd} skeptic record --kind code --verdict override --tip <tip> --why "<the urgent item's id>: …") or closes the topic for a replan.`;
}
