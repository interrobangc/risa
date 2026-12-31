// What an ask or a message says to an item that waits on it, for the unblock pass
// (dispatch/unblock-states.ts): what an answer means is decided here and nowhere in the backlog.
import type { Wait } from "../../backlog/door.ts";
import type { SentState } from "../messaging/door.ts";

/** The fields of an ask its wait reads. */
export interface AskSeen {
  answeredAt?: string | null;
  answer?: string | null;
  defaulted?: boolean;
  settled?: boolean;
  doneAt?: string | null;
  archived?: boolean;
  [field: string]: unknown;
}
/** The fields of a message its wait reads. */
export interface MessageSeen {
  doneAt?: string | null;
  [field: string]: unknown;
}

const UNKNOWN: Wait = { state: "unknown", seen: null };

/**
 * Whether ANSWER may park the work. An ask records no such sign, so the rule is its words: any
 * of these, anywhere, parks. It errs to the inbox on purpose ("don't park it" parks too): a
 * wrong yes costs one triage, a wrong no starts work the user put off.
 */
const PARKS =
  /\b(?:park(?:s|ed|ing)?|defer(?:s|red|ring)?|postpone[ds]?|shelved?|later|hold|wait(?:s|ing)?|pause[ds]?|someday|not (?:now|yet))\b/i;
export const parksWork = (answer: unknown) => typeof answer === "string" && PARKS.test(answer);

/**
 * An ask's wait: answered, defaulted or decided is met. One whose answer, whoever gave it, parks the
 * work, and one dismissed or archived unanswered, gave no go: parked (RISA-4570).
 */
export function askState(ask: AskSeen | null | undefined): Wait {
  if (!ask) return UNKNOWN;
  const met = (seen: string): Wait => ({ state: "met", seen, how: `was ${seen}` });
  const noGo = (seen: string): Wait => ({ state: "parked", seen, how: `was ${seen} unanswered` });
  const answered = ask.defaulted === true || ask.settled === true || !!ask.answeredAt;
  if (answered && ask.answer && parksWork(ask.answer)) {
    const said = ask.answer.replace(/\s+/g, " ").trim();
    return { state: "parked", seen: "parked", how: `was answered "${said}"` };
  }
  if (ask.defaulted === true) return met("defaulted");
  if (ask.settled === true) return met("decided");
  if (ask.answeredAt) return met("answered");
  if (ask.doneAt) return noGo("dismissed");
  if (ask.archived === true) return noGo("archived");
  return { state: "open", seen: "open" };
}

/** A message's wait: done (a replied one is marked done) is met, else open. */
export function messageState(message: MessageSeen | null | undefined): Wait {
  if (!message) return UNKNOWN;
  return message.doneAt ? { state: "met", seen: "done", how: "is done" } : { state: "open", seen: "open" };
}

/** A sent message's wait: read, as one is when it is replied to or marked done, is met. */
export function sentState(sent: SentState | undefined): Wait {
  if (!sent) return UNKNOWN;
  if (sent.state === "read") return { state: "met", seen: "read", how: "was replied to or marked done" };
  if (sent.state === "dropped")
    return {
      state: "dropped",
      seen: "dropped",
      how: `was dropped unread${sent.dropReason ? ` (${sent.dropReason})` : ""}`,
    };
  return { state: "open", seen: sent.state };
}

/** An ask's or a message's id ("A12" → { kind: "a", key: "a12" }), else null. */
export const askOrMessage = (waits: string) => {
  const m = /^([am])(\d+)$/i.exec(waits.trim());
  return m ? { kind: m[1].toLowerCase() as "a" | "m", key: `${m[1].toLowerCase()}${Number(m[2])}` } : null;
};

/**
 * The waited-on messages by id ("m3"), from each mailbox's list: an id in IDS listed by exactly one
 * mailbox. The mailboxes number apart, each from m1, so one that more than one lists is left out
 * (which message the wait means can't be told) and its wait stays unknown (RISA-4462).
 */
export function messagesById(mailboxes: any[][], ids: Iterable<string>): Record<string, MessageSeen> {
  const wanted = new Set(ids);
  const found: Record<string, MessageSeen> = {};
  const inMailboxes = new Map<string, number>();
  for (const listed of mailboxes) {
    const here = new Set<string>();
    for (const m of listed ?? []) {
      const id = String(m?.id ?? "").toLowerCase();
      if (!wanted.has(id) || here.has(id)) continue;
      here.add(id);
      inMailboxes.set(id, (inMailboxes.get(id) ?? 0) + 1);
      found[id] = m;
    }
  }
  for (const [id, n] of inMailboxes) if (n > 1) delete found[id];
  return found;
}
