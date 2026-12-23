// Mail as the lines a session reads: a listing, what was sent, a thread. Pure.
import { age } from "../shared/age.ts";
import { speakerOf } from "./messages.ts";
import type { SentRow } from "./reply.ts";

/**
 * The listing's lines: a console message that verifies under KEY from the user, one
 * that doesn't marked an unverified claim.
 */
export function formatMessages(
  list: any[],
  now: number = Date.now(),
  key: Parameters<typeof speakerOf>[1] = null,
): string {
  if (!list.length) return "no messages";
  return list
    .map((m: any) => {
      const who = speakerOf(m, key);
      const from =
        who === "user"
          ? "from the user (console)"
          : `${m.from.project}@${m.from.machine}${who === "claim" ? " (unverified console claim)" : ""}`;
      return `${m.id}  ${from}  ${age(m.sentAt, now)} ago  ${m.text}`;
    })
    .join("\n");
}

/** The plain `--sent` listing. */
export function formatSent(rows: SentRow[], hubDown: boolean, now: number = Date.now()): string {
  const lines = rows.map(
    (s) =>
      `${s.id}  to ${s.to}${s.session ? `/${s.session}` : ""}  ${s.state}${s.dropReason ? ` (${s.dropReason})` : ""}${s.note ? ` (${s.note})` : ""}${s.shownAt ? `, shown ${age(s.shownAt, now)} ago` : ""}  ${age(s.sentAt, now)} ago${s.inReplyTo ? `  (reply to ${s.inReplyTo})` : ""}  ${s.text}`,
  );
  if (!lines.length) lines.push("no sent messages");
  if (hubDown) lines.push("the hub is down: only this machine's outbox is listed (queued)");
  return lines.join("\n");
}

/** A thread's ROWS, oldest first, a line each; MISSING: its first message's id when that is gone from the hub. */
export function formatThread(rows: { record: any }[], missing: string | null): string {
  const lines = missing ? [`first message ${missing} is not on the hub`] : [];
  for (const { record: m } of rows) {
    const from = `${m.from?.project ?? "?"}${m.from?.session ? `/${m.from.session}` : ""}${m.from?.machine ? ` on ${m.from.machine}` : ""}`;
    lines.push(
      `${m.sentAt}  ${from}  to ${m.to}${m.session ? `/${m.session}` : ""}${m.inReplyTo ? `  reply to ${m.inReplyTo}` : ""}  ${m.text}`,
    );
  }
  return lines.join("\n");
}
