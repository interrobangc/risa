// The oldest message each headless slice hasn't read (RISA-3078), from its own mailbox: an idle session
// has nothing to wake it, so the watch says so (watch-decision.ts).
import { isShownTo, listMessages, mayHold, sessionMailbox } from "../messaging/door.ts";
import { recordOf } from "./slice-name.ts";

/**
 * Each headless slice's oldest unread message's `sentAt`, by number (RISA-3078), from its
 * record's own mailbox under MAIN: live or ended (RISA-3016; watchFacts reads it only for a
 * headless one). A moved checkout's mailbox is listed only when its note says it may hold one
 * (messages.ts mayHold); on a hub that can't serve (HubDown) the slice's is left out and
 * named in LEFTOUT with the error. Any other failure is thrown: it fails the reading (rule 7).
 */
export function readUnreadMail(
  slices: { n: string; name: string }[],
  records: { name: string; record: any }[],
  { main, env, now }: { main: string; env: NodeJS.ProcessEnv; now: number },
) {
  const unread: Record<string, string> = {};
  const leftOut: { slice: string; error: string }[] = [];
  for (const s of slices) {
    const rec = records.find((r) => r.name === recordOf(s.name));
    if (!rec) continue;
    const who = rec.record.started ? { session: rec.name, started: rec.record.started } : null;
    const box = sessionMailbox(main, rec.name, env);
    if (!mayHold(box, now)) continue;
    try {
      // A missing mailbox lists none (messages.ts).
      const oldest = listMessages(box, { now }).find((m: any) => !isShownTo(m, who));
      if (oldest?.sentAt) unread[s.n] = oldest.sentAt;
    } catch (e) {
      if ((e as Error).name !== "HubDown") throw e;
      leftOut.push({ slice: s.name, error: (e as Error).message });
    }
  }
  return { unread, leftOut };
}

/** The slices whose unread mail the hub couldn't give, in one line. Pure. */
export const sayLeftOut = (leftOut: { slice: string; error: string }[]) =>
  `couldn't read the unread mail of ${leftOut.map((l) => l.slice).join(", ")} (left out): ${leftOut[0].error}`;
