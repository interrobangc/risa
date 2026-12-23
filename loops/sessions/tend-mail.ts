// tend-mail: the tender's own mail (RISA-4138). A send `--to tender` with the tender's record
// live here (messaging's consoleTarget), or a hub row addressed to it (messaging/pickup.ts), is
// filed in the tender's own box (messages.ts sessionMailbox: `.loops/.messages-to/tender`, a
// hub box in a moved checkout), not the project mailbox the tender reads for reports; nothing
// read that box, so such mail sat delivered, never read. `tend` lists each undone message
// there as a `read` item, and `tend --done <id>` marks it done (read). `tend --watch` wakes on
// one not yet shown to the tender's session (messages.ts isShownTo, its record's `started`)
// and stamps it shown as it exits (markShown): a watch started again, after a restart or a
// worker that died, still wakes on mail that came while none ran, and never twice on one.
// Its hub calls run in this process (RISA-4586): no Node starts per call.

import {
  MessageError,
  isShownTo,
  listMessagesHere,
  markDoneHere,
  markShownHere,
  mayHold,
  sessionMailbox,
} from "../messaging/door.ts";
import type { Who } from "../messaging/door.ts";

/** The tender's session name, its own box's. */
export const TENDER = "tender";

/** One undone message in the tender's box: `fresh` when not yet shown to its session. */
export type TenderMail = { id: string; text: string; from?: string; fresh: boolean };

/** Who sent M, as `<session> in <project>`, `<project>` or undefined. Pure. */
export const senderOf = (m: any): string | undefined => {
  const f = m?.from;
  if (!f?.project) return undefined;
  return f.session ? `${f.session} in ${f.project}` : String(f.project);
};

/**
 * The tender's box in MAIN, who its session is (STARTED: its record's `started`, else null)
 * and the undone mail there, oldest first. Rejects as listMessages throws (a hub that can't serve).
 */
export async function tenderMail(
  main: string,
  started: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
  now: number = Date.now(),
): Promise<{ box: string; who: Who | null; mail: TenderMail[] }> {
  const box = sessionMailbox(main, TENDER, env);
  const who = started ? { session: TENDER, started } : null;
  const list = mayHold(box, now) ? await listMessagesHere(box, { now }) : [];
  const mail = list.map((m: any) => ({
    id: String(m.id),
    text: String(m.text ?? ""),
    ...(senderOf(m) ? { from: senderOf(m) } : {}),
    fresh: !isShownTo(m, who),
  }));
  return { box, who, mail };
}

/** Stamps the mail IDS in BOX shown to WHO, so the next watch doesn't wake on them again. */
export const stampShown = async (box: string, ids: string[], who: Who | null): Promise<void> => {
  if (ids.length) await markShownHere(box, ids, who);
};

/**
 * Marks the message ID (`m<n>`, or a bare number) of the tender's box in MAIN done: read. One
 * already done (`message --reply` marks it, RISA-4539) is returned as it is; an unknown id is refused.
 */
export async function tenderDone(main: string, id: string, env: NodeJS.ProcessEnv = process.env) {
  const box = sessionMailbox(main, TENDER, env);
  const mid = /^\d+$/.test(id) ? `m${id}` : id;
  try {
    return await markDoneHere(box, mid);
  } catch (e) {
    if (!(e instanceof MessageError)) throw e;
    const done = (await listMessagesHere(box, { done: true })).find((m) => m.id === mid && m.doneAt);
    if (!done) throw e;
    return done;
  }
}
