// The words an ask reaches the user in: the push, the line a filing prints in its place, the go-between's list.
import { toolCmd } from "../config/config.ts";
import { age } from "../shared/age.ts";
import { awaitsAnswer, isUsers, needsUser, verdictOf } from "./ask-record.ts";
import type { Ask } from "./ask-record.ts";
import { clock, countdown, nameOfAsk, shorten } from "./ask-text.ts";
import type { RelayPlan } from "./reach.ts";

/** The line a filing prints in place of the push line while a go-between is live. */
export const RELAY_LINE =
  "The backlog session relays it to the user: send no PushNotification unless a wait on it prints one.";

/** The line a filing prints in place of the push line when the tender takes the question. */
export const TENDER_LINE = "The tender takes it: send no PushNotification.";

/** The line a filing prints in place of the push line when the coordinator takes the question. */
export const COORDINATOR_LINE = "The coordinator takes it: send no PushNotification.";

/** The push's own words (after the asker's LABEL): the topic, the text and any default's time. */
export const pushText = (ask: Ask, label: string = ""): string =>
  `${label}${ask.topic}: ${shorten(ask.text, 120)}` +
  (ask.defaults
    ? ` (takes "${shorten(ask.recommended, 40)}" at ${clock(ask.defaultAt)} unless answered)`
    : "");

/** The line that tells a session to push an ask. */
export const pushLine = (ask: Ask, label: string = ""): string =>
  `Now send a PushNotification: ${pushText(ask, label)}`;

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
    `push ${a.push ? "yes" : "no"}`,
    ...(a.defaults ? [countdown(a, now)] : []),
    ...(needsUser(a) ? ["needs you"] : []),
    ...(awaitsAnswer(a) ? [judged(a)] : []),
  ].join(", ");
  const body = [
    ...a.text.trim().split("\n"),
    ...a.options.map(
      (o: string, i: number) => `${i + 1}. ${o}${o === a.recommended ? "  (recommended)" : ""}`,
    ),
    ...(awaitsAnswer(a) && a.card !== true && isUsers(a)
      ? [
          `If an order of the user's plainly covers it: ${toolCmd.prd} answer ${nameOfAsk(a)} "<option>" --order <p-id>`,
        ]
      : []),
    ...(a.pushLine ? [a.pushLine] : []),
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
        `REPORTS (${reports.length}; a digest, never pushed)`,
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
