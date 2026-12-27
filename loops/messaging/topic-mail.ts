// What somebody wrote to a session and it hasn't done, for the dispatcher's idle lanes (RISA-5240): a word from
// a session or the user is work, a program's notice is none.
import { DISPATCH_SESSION } from "../shared/dispatch-names.ts";
import { RISA_SENDER, listMessages, mayHold, movedBox, sessionMailbox, undoneFiles } from "./messages.ts";
import type { HubOpts } from "./messages.ts";

/**
 * Whether SESSION is a program that reads no mail, whose notice a reply would only wait on until it is
 * dropped (RISA-3484).
 */
export const readsNoMail = (session: unknown): boolean => session === "ship" || session === DISPATCH_SESSION;

/** Whether M is a program's: Risa's own notice, one from a program that reads no mail, or a wait's end. */
const isNotice = (m: any): boolean =>
  m?.via !== "console" &&
  (m?.via === "wait" || m?.from?.session === RISA_SENDER || readsNoMail(m?.from?.session));

/**
 * The ids of the undone messages a session or the user sent SESSION of MAIN after SINCE (ms), oldest first.
 * Throws when its mailbox can't be read. No hub call while the pickup's note says it holds none,
 * unless it must be SURE: the note may be a minute and a half old, and a message file that can't be read throws.
 */
export function wordsSince(
  main: string,
  session: string,
  since: number,
  env: NodeJS.ProcessEnv = process.env,
  hubOpts?: HubOpts & { sure?: boolean },
): string[] {
  const dir = sessionMailbox(main, session, env);
  if (!hubOpts?.sure && !mayHold(dir)) return [];
  if (hubOpts?.sure && !movedBox(dir)) {
    const { bad } = undoneFiles(dir);
    if (bad.length) throw new Error(`${bad.join(", ")} in ${dir} can't be read`);
  }
  return listMessages(dir, {}, hubOpts)
    .filter((m) => !isNotice(m) && Date.parse(m.sentAt) > since)
    .map((m) => String(m.id));
}
