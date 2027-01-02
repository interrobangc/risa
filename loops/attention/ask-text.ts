// An ask in words: its lines in a listing, a review and an archive, and the small pieces they share.
// Pure. Who still owes an answered ask a look is the caller's to say (Owed).
import { toolCmd } from "../config/config.ts";
import { age } from "../shared/age.ts";
import { headOf } from "../shared/is-main.mjs";
import { span } from "../shared/span.ts";
import { awaitsAnswer, decidedForYou, inProject, optionLine } from "./ask-record.ts";
import type { Answerer, Ask, Owed } from "./ask-record.ts";

/** One line of at most max characters (whitespace folded, an ellipsis when cut). */
export function shorten(text: string, max: number = 100): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : headOf(one, max - 1).trimEnd() + "…";
}

/** The local time of day of iso, "14:05". */
export function clock(iso: string | null | undefined): string {
  const d = new Date(Date.parse(iso ?? ""));
  if (Number.isNaN(d.getTime())) return "?";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * When an awaiting, defaulting question takes its recommendation: `takes "<a>" in 18m`, or due.
 * The time left is span's: to the nearest second, then whole minutes rounded down (29m59s
 * left reads "29m"); the clock time beside it is exact.
 */
export function countdown(ask: Ask, now: number = Date.now()): string {
  const left = Date.parse(ask.defaultAt ?? "") - now;
  return left > 0
    ? `takes "${ask.recommended}" in ${span(left)} (at ${clock(ask.defaultAt)}) unless answered`
    : `takes "${ask.recommended}": due (still answerable)`;
}

/** An ask as a reader here names it: one of another project's, which carries its `project`, as `<project>/<id>`. */
export const nameOfAsk = (ask: Ask): string => (ask.project ? inProject(ask.project, ask.id) : ask.id);

/** One line on what waits on the user (`asks --short`): open questions oldest first, then counts. */
export function formatAsksShort(asks: Ask[], now: number = Date.now()): string {
  if (!asks.length) return "No open asks.";
  const decided = asks.filter(decidedForYou).length;
  const reports = asks.filter((a) => !decidedForYou(a) && a.kind === "report").length;
  const questions = asks
    .filter((a) => !decidedForYou(a) && a.kind !== "report")
    .sort((x, y) => Date.parse(x.askedAt) - Date.parse(y.askedAt))
    .map((a) => `${nameOfAsk(a)} ${a.topic} ${age(a.askedAt, now)}`);
  const open = questions.length
    ? `${questions.length} open question${questions.length === 1 ? "" : "s"} (${questions.join(", ")})`
    : "No open questions";
  return `${open}, ${reports} report${reports === 1 ? "" : "s"}, ${decided} decided for you.`;
}

/** Who decided a decided-for-you ask, from its record (RISA-3094): a skeptic, a triager, a session on the user's order, or no one. */
export const decidedHow = (ask: Ask): "skeptic" | "triager" | "order" | "unanswered" =>
  ask.defaulted && ask.skeptic?.verdict === "decide"
    ? "skeptic"
    : ask.onOrder && !ask.defaulted
      ? "order"
      : ask.settled && !ask.defaulted
        ? "triager"
        : "unanswered";

/** The DECIDED FOR YOU header's reason for each decidedHow. */
const DECIDED_WHY: Record<ReturnType<typeof decidedHow>, string> = {
  skeptic: "by a skeptic",
  triager: "settled by a triager",
  order: "answered on a standing order of yours",
  unanswered: "no answer came",
};

const byWhom = ({ project, session }: Answerer) => `${project}/${session}`;

/**
 * An answered ask's answer, for `asks --show`; "" when formatAsk already says it (one decided
 * for you, RISA-3094) or it has no answer.
 */
export const answeredLine = (ask: Ask, now: number = Date.now()): string =>
  ask.answeredAt && !decidedForYou(ask)
    ? `\n    → ${ask.acceptedBy ? `accepted by ${byWhom(ask.acceptedBy)} (away mode)` : `answered${ask.awayBy ? ` by ${byWhom(ask.awayBy)} (away mode)` : ""}`} "${ask.answer}" at ${clock(ask.answeredAt)}, ${age(ask.answeredAt, now)} ago${ask.said ? `, on the user's words: "${ask.said}"` : ""}`
    : "";

/**
 * One ask in full, as the `asks` listing shows it: its header line, its whole text, each option
 * (the recommendation marked) and, for a defaulted one, who chose what. OWED: an answered one still
 * owed a look shows its late answer.
 */
export function formatAsk(a: Ask, owed: Owed, now: number = Date.now()): string {
  const who = a.session ? `, ${a.session}` : "";
  const lines = [`${nameOfAsk(a)}  ${a.kind}  ${a.topic}  ${age(a.askedAt, now)} ago${who}`];
  // A plain `now` (the default, nothing said of it) reads as before.
  if (a.urgency && (a.urgency !== "now" || a.reasons?.length))
    lines[0] += `, blocks ${a.urgency}${a.reasons?.length ? ` (${a.reasons.join("; ")})` : ""}`;
  if (awaitsAnswer(a) && a.defaults) lines[0] += `, ${countdown(a, now)}`;
  if (owed(a))
    lines[0] += `, late answer: "${shorten(a.answer ?? "", Infinity)}"${a.said && a.said !== a.answer ? ` (said: "${shorten(a.said, Infinity)}")` : ""}`;
  for (const l of a.text.trim().split("\n")) lines.push(`    ${l}`);
  (a.options ?? []).forEach((o: string, i: number) => lines.push(`    ${optionLine(a, o, i)}`));
  if (a.defaulted && a.skeptic?.verdict === "decide" && a.skeptic.kind === "hard")
    lines.push(
      `    → Fable chose "${a.answer}" at ${clock(a.answeredAt)}, ${age(a.answeredAt, now)} ago (HARD ${a.skeptic.trigger}, ${a.skeptic.id}): ${a.skeptic.why}`,
    );
  else if (a.defaulted && a.skeptic?.verdict === "decide")
    lines.push(
      `    → a skeptic chose "${a.answer}" at ${clock(a.answeredAt)}, ${age(a.answeredAt, now)} ago: ${a.skeptic.why}`,
    );
  else if (a.settled && !a.onOrder && !a.defaulted)
    lines.push(
      `    → a triager settled it with "${a.answer}" at ${clock(a.answeredAt)}, ${age(a.answeredAt, now)} ago`,
    );
  else if (a.onOrder && !a.defaulted)
    lines.push(
      `    → answered${a.awayBy ? ` by ${byWhom(a.awayBy)} (away mode)` : ""} on the user's order ${a.onOrder} with "${a.answer}" at ${clock(a.answeredAt)}, ${age(a.answeredAt, now)} ago`,
    );
  else if (a.defaulted)
    lines.push(
      `    → took "${a.answer}" at ${clock(a.answeredAt)}, ${age(a.answeredAt, now)} ago, unanswered`,
    );
  return lines.join("\n");
}

/**
 * The archived asks, one line each, oldest first (RISA-2333: an answered card stays readable
 * after the tidy archives it): id, kind, topic, `card` for a card, and its answer or dismissal.
 */
export function formatArchived(asks: Ask[], now: number = Date.now()): string {
  if (!asks.length) return "No archived asks.";
  const lines = asks.map((a) => {
    const end = a.answeredAt
      ? `${a.defaulted ? "took" : "answered"} ${age(a.answeredAt, now)} ago: "${shorten(a.answer ?? "", 80)}"`
      : a.doneAt
        ? `dismissed ${age(a.doneAt, now)} ago`
        : "open";
    const accepted = a.acceptedBy ? `, accepted by ${byWhom(a.acceptedBy)} (away mode)` : "";
    const order = a.onOrder ? `, on the user's order ${a.onOrder}` : "";
    return `${a.id}  ${a.kind}  ${a.topic}${a.card ? "  card" : ""}  ${end}${accepted}${order}`;
  });
  return [...lines, `(${toolCmd.prd} asks --show <id> prints one in full)`].join("\n");
}

/** A report asking for a hand check: one naming a to-test file or checks to run by hand. */
const TRY_BY_HAND =
  /\bto-test\b|\bto test by hand\b|\bby hand\b|\bhand[- ]checks?\b|\bmanual(ly)? (check|test)/i;

/** A report naming a risk, a skipped review or a forced landing. */
const RISKY =
  /\brisk(s|y)?\b|\bskipped (the |its |a |any )?(\w+ )?reviews?\b|\breview(s)? (was |were )?skipped\b|\bwithout (a |the )?review\b|\bforced?\b.{0,20}\bland|\bland\w*\b.{0,20}\b(by force|forced)\b|\bforce-land/i;

/** The review groups `asks --full` shows, in order: [key, heading]. */
export const REVIEW_GROUPS: [string, string][] = [
  ["needs", "NEEDS YOU"],
  ["try", "TO TRY BY HAND"],
  ["risks", "RISKS"],
  ["routine", "ROUTINE"],
];

/** Which review group an ask goes under (REVIEW_GROUPS): an open question, a hand check, a risk, else routine. Pure. */
export function reviewGroup(ask: Ask): string {
  if (awaitsAnswer(ask)) return "needs";
  const text = ask.text ?? "";
  if (ask.kind === "report" && TRY_BY_HAND.test(text)) return "try";
  if (ask.kind === "report" && RISKY.test(text)) return "risks";
  return "routine";
}

/**
 * `asks --full` (RISA-1703): the listed asks (rankAsks's order) under REVIEW_GROUPS's headings.
 * Needs you, to try by hand and risks in full (formatAsk); routine ones one line each, their
 * whole text folded onto it. LEFT is how many reports the state has moved past (left out).
 */
export function formatReview(
  asks: Ask[],
  owed: Owed,
  now: number = Date.now(),
  { left = 0 }: { left?: number } = {},
): string {
  const leftLine = left
    ? `${left} report${left === 1 ? "" : "s"} left out: the state has moved past ${left === 1 ? "it" : "them"}.`
    : "None left out.";
  if (!asks.length) return `No open asks. ${leftLine}`;
  const parts = [`${asks.length} ask${asks.length === 1 ? "" : "s"} to review. ${leftLine}`];
  for (const [key, heading] of REVIEW_GROUPS) {
    const these = asks.filter((a) => reviewGroup(a) === key);
    if (!these.length) continue;
    const body =
      key === "routine"
        ? these
            .map((a) =>
              // One owed a look is dismissed by the line below: what was answered is shown first.
              owed(a)
                ? formatAsk(a, owed, now)
                : `${a.id}  ${a.topic}  ${age(a.askedAt, now)} ago: ${a.text.replace(/\s+/g, " ").trim()}`,
            )
            .join("\n")
        : these.map((a) => formatAsk(a, owed, now)).join("\n\n");
    parts.push(`${heading} (${these.length})\n${body}`);
  }
  parts.push(
    `Dismiss this batch: ${toolCmd.prd} asks --done --shown (or a list: ${toolCmd.prd} asks --done a1,a2)`,
  );
  return parts.join("\n\n");
}

/**
 * The `asks` listing of asks (as listAsks or rankAsks returns them): open ones, then the
 * defaulted; a ranked question shows its urgency and reasons on its first line (a
 * plain `now` with no reasons, the default, says nothing).
 */
export function formatAsks(asks: Ask[], owed: Owed, now: number = Date.now()): string {
  if (!asks.length) return "No open asks.";
  const one = (a: Ask) => formatAsk(a, owed, now);
  const open = asks.filter((a) => !decidedForYou(a)).map(one);
  const decided = asks.filter(decidedForYou).map(one);
  const parts = [...open];
  if (decided.length) {
    const how = [...new Set(asks.filter(decidedForYou).map(decidedHow))]
      .map((k) => DECIDED_WHY[k])
      .join(", or ");
    parts.push(
      [`DECIDED FOR YOU (${how}; dismiss each once read: ${toolCmd.prd} asks --done <id>)`, ...decided].join(
        "\n\n",
      ),
    );
  }
  return parts.join("\n\n");
}

/** What whoever asked is told of ASK's answer: it, then who gave it where the user didn't. */
export function answerLines(ask: Ask): string[] {
  const at = clock(ask.answeredAt);
  const listed = `under "decided for you"`;
  const how = {
    skeptic: `(decided by skeptic ${ask.skeptic?.id}: ${ask.skeptic?.why}; listed ${listed})`,
    unanswered: `(defaulted: no answer in ${span(Date.parse(ask.defaultAt ?? "") - Date.parse(ask.askedAt))}, so it took the recommendation at ${at}; the user sees it ${listed})`,
    triager: `(settled: a triager answered it at ${at}, not the user; the user sees it ${listed})`,
    order: `(answered on the user's order ${ask.onOrder} at ${at}, not by the user; they see it ${listed})`,
  };
  return [String(ask.answer), ...(decidedForYou(ask) ? [how[decidedHow(ask)]] : [])];
}
