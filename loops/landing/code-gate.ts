// A landing's code review, as the skeptic's records answer it: the gate of a topic wave, and the
// review that stands in for Codex where none of its is coming. The records' own rules are
// land-skeptic.ts's, asked as a program; here is what its answer means for the landing.
import type { PhaseResult } from "./phase-result.ts";
import type { Row } from "./pr-ready.ts";

const short = (sha: string) => sha.slice(0, 7);

/** A topic wave, which lands on its code review: a prd/ branch whose row isn't standing, or is a builder's (RISA-4689), its diff owed a review (review-need.ts). */
export const isTopicWave = (prd: boolean, row: Row, noneOwed: () => boolean): boolean =>
  prd && row !== "standing" && !noneOwed();

/** What a landing's reading of the code review stands on. */
export type Review = {
  tip: string;
  byUser: boolean;
  /** the landing report's verdict lines so far: a line already there isn't added again */
  noted: string;
  /** `land-skeptic.ts code` (or `credits`) on the tip: 0 passes, 1 a no-go, past it a gate that couldn't be read */
  ask(): { code: number; out: string };
  say(line: string): void;
};

const refuse = (why: string): PhaseResult => ({ outcome: "refuse", cause: "code-review", why, exit: 1 });
/** A go, naming `verdicts`: LINE for the landing's report, unless it is there. */
const go = (r: Review, line = ""): PhaseResult => ({
  outcome: "go",
  values: { verdicts: line && !r.noted.includes(`- ${line}\n`) ? `- ${line}\n` : "" },
});
const unreadable = (code: number, out: string) =>
  refuse(
    `the code gate couldn't be read (landing/land-skeptic.ts code exited ${code}: ${out || "no output"}); not a no-go: rerun once it reads`,
  );
const USERS_WORD = "the user's word (--by-user)";
const sayWord = (r: Review, word: string) =>
  r.say(`code review: none for ${short(r.tip)}: landing on ${word}`);
type OnOrder = { word: string } | { no: string };
/** What an order of the user's says of the landing, asked now: why it doesn't hold, or its word; both "" with none. */
const onTheirOrder = (r: { byUser: boolean; order?: () => OnOrder }): { no: string; word: string } => ({
  no: "",
  word: "",
  ...(r.byUser ? r.order?.() : {}),
});
/** A go on WORD, said and noted. */
const onTheWord = (r: Review, word: string): PhaseResult => {
  sayWord(r, word);
  return go(r, `code review: none for ${short(r.tip)}, landed on ${word}`);
};

/**
 * A topic wave lands only on its code review for the tip: a go or an override passes, an override's
 * line joining the report; else, with the topic's row unread (UNREAD says why), Codex's clean verdict
 * on this very tip; else the user's word, noted. Asked afresh every time: a sync moves the tip, and
 * blockers can be recorded for the same tip while the landing waits (RISA-2247). ORDER, where the user's word
 * is an order of theirs (on-order.ts), is asked afresh too, first: its no stops whatever
 * else would pass, and its yes is what the report names (RISA-5627).
 */
export function codeGate(
  r: Review & { unread: string; codexClean: boolean; order?: () => OnOrder },
): PhaseResult {
  const { no, word } = onTheirOrder(r);
  if (no) return refuse(no);
  const { code, out } = r.ask();
  if (code !== 0 && code !== 1) return unreadable(code, out);
  if (word) return onTheWord(r, word);
  if (code === 0) {
    const line = r.unread ? `${out}; ${r.unread}` : out;
    r.say(line);
    return go(r, line.startsWith("code review: override ") ? line : "");
  }
  if (r.unread && r.codexClean) {
    r.say(`code review: none for ${short(r.tip)}; landing on Codex's clean verdict: ${r.unread}`);
    return go(r);
  }
  if (r.byUser) return onTheWord(r, USERS_WORD);
  return refuse(r.unread ? `${out} (${r.unread}: a clean Codex verdict on the tip would pass it too)` : out);
}

/**
 * No review of Codex's is coming (BECAUSE: out of credits under --no-review, or turned off for the PR's
 * type, RISA-4567) for a standing row's branch or a hotfix's: the code skeptic's review of the tip stands
 * in, as a topic wave's does (its go names `reviewed`); else the user's word (RISA-2329). Both are noted. ORDER as codeGate's: asked first.
 */
export function creditsGate(
  r: Review & { because: string; branch: string; noReview: boolean; order?: () => OnOrder },
): PhaseResult {
  const { no, word } = onTheirOrder(r);
  if (no) return refuse(no);
  const { code, out } = r.ask();
  const flag = r.noReview ? "`--no-review`: " : "";
  if (word && (code === 0 || code === 1)) {
    sayWord(r, word);
    return go(r, `${flag}${r.because} and no code review passed ${short(r.tip)}: landed on ${word}`);
  }
  if (code === 0) {
    r.say(out);
    const on = go(r, `${flag}${r.because}; ${out}`);
    return { ...on, values: { ...on.values, reviewed: "1" } };
  }
  if (code !== 1) return unreadable(code, out);
  if (r.byUser) {
    sayWord(r, USERS_WORD);
    return go(
      r,
      `${flag}${r.because} and no code review is recorded for ${short(r.tip)}: landed on ${USERS_WORD}`,
    );
  }
  const instead = `${r.because}, so ${r.branch} lands on the code skeptic's go for its tip instead`;
  return refuse(out.replace("a topic wave lands on a go for its tip", () => instead));
}
