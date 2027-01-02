// The words an ask reaches the user in: what a filing says comes of it, and the go-between's list.
import { toolCmd } from "../config/config.ts";
import { age } from "../shared/age.ts";
import { awaitsAnswer, isUsers, needsUser, optionLine, verdictOf } from "./ask-record.ts";
import type { Ask } from "./ask-record.ts";
import { clock, countdown, nameOfAsk, shorten } from "./ask-text.ts";
import type { RelayPlan } from "./reach.ts";

/** What a filing says comes of its question while a go-between is live. */
export const RELAY_LINE =
  "The backlog session judges it and relays it to the user: their phone rings only for one it judges to need them now.";

/** The same with no go-between live. */
export const UNRELAYED_LINE =
  "No backlog session is live: the user finds it in the console, and their phone doesn't ring for it until one judges it.";

/** The same when the tender takes the question. */
export const TENDER_LINE = "The tender takes it first.";

/** The same when the coordinator takes the question. */
export const COORDINATOR_LINE = "The coordinator takes it first.";

/** What the backlog session judged of a question, or by when it must. */
function judged(a: Ask): string {
  const verdict = verdictOf(a);
  if (verdict) return verdict === "now" ? "judged: needs the user now" : "judged: can wait";
  return a.showAt ? `not judged: the user is shown it at ${clock(a.showAt)}` : "not judged";
}

/** A question of the go-between's list, in full. */
function relayedQuestion(a: Ask, now: number): string {
  const head = [
    `${nameOfAsk(a)}  ${a.topic}  ${age(a.askedAt, now)} ago${a.session ? `, ${a.session}` : ""}`,
    `${a.urgency ? `blocks ${a.urgency}` : "notice"}${a.reasons.length ? ` (${a.reasons.join("; ")})` : ""}`,
    ...(a.push ? ["rings their phone"] : []),
    ...(a.defaults ? [countdown(a, now)] : []),
    ...(needsUser(a) ? ["needs you"] : []),
    ...(awaitsAnswer(a) ? [judged(a)] : []),
  ].join(", ");
  const body = [
    ...a.text.trim().split("\n"),
    ...a.options.map((o: string, i: number) => optionLine(a, o, i)),
    ...(awaitsAnswer(a) && a.card !== true && isUsers(a)
      ? [
          `If an order of the user's plainly covers it: ${toolCmd.prd} answer ${nameOfAsk(a)} "<option>" --order <p-id>`,
        ]
      : []),
  ];
  return [head, ...body.map((l) => `    ${l}`)].join("\n");
}

/** `asks --relay`'s text: each question in full, then the reports as one count, or (REPORTS) as a digest. */
export function formatRelay(
  { questions, reports }: RelayPlan,
  now: number = Date.now(),
  { reports: digest = false }: { reports?: boolean } = {},
): string {
  if (!questions.length && !reports.length) return "Nothing to relay.";
  const parts = questions.map((a) => relayedQuestion(a, now));
  if (reports.length && digest)
    parts.push(
      [
        `REPORTS (${reports.length}; a digest)`,
        ...reports.map(
          (r) =>
            `${nameOfAsk(r)}  ${r.topic}  ${age(r.askedAt, now)} ago${r.stale ? ", stale: re-check before passing on" : ""}: ${shorten(r.text, 160)}`,
        ),
      ].join("\n"),
    );
  else if (reports.length)
    parts.push(
      `reports: ${reports.length} (${reports.filter((r) => r.stale).length} stale): ${toolCmd.prd} asks --relay --reports to read them`,
    );
  return parts.join("\n\n");
}
