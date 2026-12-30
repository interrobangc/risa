// The console's messages a checkout holds as files: where its mailbox hasn't moved to the hub (mailbox-move.ts), a
// console's send is a file alone, so the hub's `console.lastSent` doesn't know of it.
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { backlogMailbox, listMessages, mailMoved, mailboxDir } from "./messages.ts";

/** Every mailbox folder of MAIN's: the project's, and each session's own. */
function boxesOf(main: string): string[] {
  const sessions = dirname(backlogMailbox(main));
  const there = existsSync(sessions) ? readdirSync(sessions, { withFileTypes: true }) : [];
  const own = there.filter((d: { isDirectory: () => boolean }) => d.isDirectory());
  return [mailboxDir(main), ...own.map((d: { name: string }) => join(sessions, d.name))];
}

/** When the newest console message filed in MAIN's mailboxes was sent, or null: none, or they are on the hub. */
export function lastConsoleFiled(main: string): string | null {
  if (mailMoved(main)) return null;
  const sent = boxesOf(main)
    .flatMap((dir) => listMessages(dir, { done: true }))
    .filter((m) => m.via === "console" && !Number.isNaN(Date.parse(m.sentAt)));
  return (
    sent
      .map((m) => new Date(m.sentAt).toISOString())
      .sort()
      .at(-1) ?? null
  );
}
