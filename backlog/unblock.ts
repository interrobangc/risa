// When a blocked item's wait is met: the one module that knows (backlog-blocked). Pure:
// it reads the items and digests it is given, never git, a store or a config.
//
//   waitState(waits, { own, digests, prefix })   { state, seen } for one waits-on id
//   unblockPlan(items, ctx)                       every blocked item's state; the ones to
//                                                 flip, each with its note and where TO
//
// An own-project id (PREFIX is this project's) reads OWN, the project's items, archive
// included, with derived statuses: landed, staging or live is `met`, dropped `dropped`,
// another status `open`; an id that isn't there is `unknown`. Another project's id reads
// the fleet digest whose `items.prefix` matches: its open row's status (landed or staging:
// `met`; dropped: `dropped`; else `open`); absent from a full open list with a number at
// or below the digest's `items.max`: `met`, seen `finished` (live or dropped there: the
// note says finished, never landed). No digest for the prefix, one without `prefix` or
// `max`, an absent id above `max`, or a list emptied or shortened for size: `unknown`,
// which never unblocks. A digest with only its titles cut still lists every open row.
// An ask's id (`a<n>`) reads ASKS, the asks by id as the asks module reads them: answered,
// defaulted or settled is `met`; dismissed (`doneAt`) or archived unanswered `dropped`;
// else `open`. An answer that parks the work (parksWork) is `met`, seen `parked`. A flip goes
// to triaged, but one on a dismissed, archived or parking ask goes to the inbox, out of its
// topic (RISA-4570): a running standing topic takes every triaged item, and a landed topic
// keeps its lane for an inbox item still naming it. A message's id (`m<n>`) reads MESSAGES, by id as the mailbox lists them:
// done (a reply marks it done) is `met`, else `open`. An id neither map holds: `unknown`.
// messagesById builds MESSAGES from the mailboxes' lists: the mailboxes number apart, each
// from m1, so an id listed in more than one is left out and its wait stays `unknown`.

export type WaitStateName = "met" | "dropped" | "open" | "unknown";
export interface WaitState {
  state: WaitStateName;
  seen: string | null;
  /** The answer that parked the work, only with seen `parked`. */
  answer?: string;
}
export interface WaitContext {
  own: { id: string; status: string }[];
  digests?: Record<string, any> | any[] | null;
  prefix?: string | null;
  /** The waited-on asks by id ("a12"), as getAsk returns them; absent ones aren't known. */
  asks?: Record<string, AskSeen | null> | null;
  /** The waited-on messages by id ("m3"), as the mailbox lists them. */
  messages?: Record<string, MessageSeen | null> | null;
}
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

/** An own item's or a digest row's status that meets a wait. */
const MET = ["landed", "staging", "live"];

/** A digest's or config's id prefix, "RISA-" or "RISA", as "RISA"; anything else null. */
export const prefixOf = (p: unknown) =>
  typeof p === "string" && p ? p.replace(/-$/, "").toUpperCase() : null;

/** "RC-11" → { prefix: "RC", n: 11 }, or null. */
const split = (id: string) => {
  const m = /^([A-Z][A-Z0-9]*)-(\d+)$/i.exec(id.trim());
  return m ? { prefix: m[1].toUpperCase(), n: Number(m[2]) } : null;
};

const fromStatus = (status: string): WaitState => ({
  state: MET.includes(status) ? "met" : status === "dropped" ? "dropped" : "open",
  seen: status,
});

const UNKNOWN: WaitState = { state: "unknown", seen: null };

/**
 * Whether ANSWER may park the work. An ask records no such sign, so the rule is its words: any
 * of these, anywhere, parks. It errs to the inbox on purpose ("don't park it" parks too): a
 * wrong yes costs one triage, a wrong no starts work the user put off.
 */
const PARKS =
  /\b(?:park(?:s|ed|ing)?|defer(?:s|red|ring)?|postpone[ds]?|shelved?|later|hold|wait(?:s|ing)?|pause[ds]?|someday|not (?:now|yet))\b/i;
export const parksWork = (answer: unknown) => typeof answer === "string" && PARKS.test(answer);

/**
 * An ask's wait: answered, defaulted or decided is met (seen `parked` when the answer, whoever
 * gave it, parks the work); dismissed or archived unanswered dropped.
 */
export function askState(ask: AskSeen | null | undefined): WaitState {
  if (!ask) return UNKNOWN;
  const answered = ask.defaulted === true || ask.settled === true || !!ask.answeredAt;
  if (answered && ask.answer && parksWork(ask.answer))
    return { state: "met", seen: "parked", answer: ask.answer };
  if (ask.defaulted === true) return { state: "met", seen: "defaulted" };
  if (ask.settled === true) return { state: "met", seen: "decided" };
  if (ask.answeredAt) return { state: "met", seen: "answered" };
  if (ask.doneAt) return { state: "dropped", seen: "dismissed" };
  if (ask.archived === true) return { state: "dropped", seen: "archived" };
  return { state: "open", seen: "open" };
}

/** A message's wait: done (replied ones are marked done) is met, else open. */
export function messageState(message: MessageSeen | null | undefined): WaitState {
  if (!message) return UNKNOWN;
  return message.doneAt ? { state: "met", seen: "done" } : { state: "open", seen: "open" };
}

/** An ask's or a message's id ("A12" → { kind: "a", key: "a12" }), else null. */
export const askOrMessage = (waits: string) => {
  const m = /^([am])(\d+)$/i.exec(String(waits ?? "").trim());
  return m ? { kind: m[1].toLowerCase() as "a" | "m", key: `${m[1].toLowerCase()}${Number(m[2])}` } : null;
};

/**
 * The waited-on messages by id ("m3"), from each mailbox's list: an id in IDS listed by
 * exactly one mailbox, as that mailbox lists it. One more than one mailbox lists is left
 * out (which message the wait means can't be told), so its wait reads `unknown`.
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

/** The state of the wait on WAITS. */
export function waitState(
  waits: string,
  { own, digests, prefix = null, asks = null, messages = null }: WaitContext,
): WaitState {
  const am = askOrMessage(waits);
  if (am?.kind === "a") return askState(asks?.[am.key]);
  if (am?.kind === "m") return messageState(messages?.[am.key]);
  const id = split(waits ?? "");
  if (!id) return UNKNOWN;
  const key = `${id.prefix}-${id.n}`;
  const mine = own.find((i) => i.id.toUpperCase() === key);
  if (mine) return fromStatus(mine.status);
  if (id.prefix === prefixOf(prefix)) return UNKNOWN;
  const all = Array.isArray(digests) ? digests : Object.values(digests ?? {});
  const d = all.find((x) => prefixOf(x?.items?.prefix) === id.prefix);
  const items = d?.items;
  if (!items || typeof items.max !== "number" || !Array.isArray(items.list)) return UNKNOWN;
  const row = items.list.find((r: any) => String(r?.id ?? "").toUpperCase() === key);
  if (row) return fromStatus(String(row.status ?? ""));
  // An absent id reads as finished only from a full list: one emptied or shortened for
  // size can't say the id isn't open.
  const total = Object.values(items.counts ?? {}).reduce(
    (s: number, n: unknown) => s + (typeof n === "number" ? n : 0),
    0,
  );
  if (items.list.length < total) return UNKNOWN;
  if (!items.list.length && Array.isArray(d.cut) && d.cut.includes("items")) return UNKNOWN;
  if (id.n > items.max) return UNKNOWN;
  return { state: "met", seen: "finished" };
}

/** Where a flipped item goes: the inbox when its ask gave no go, else triaged. */
export const flipTo = (s: WaitState): "inbox" | "triaged" =>
  s.seen === "dismissed" || s.seen === "archived" || s.seen === "parked" ? "inbox" : "triaged";

/** The note a flipped item gets. */
export function unblockNote(waits: string, s: WaitState): string {
  if (s.seen === "parked")
    return `unblocked: ${waits} was answered "${(s.answer ?? "").replace(/\s+/g, " ").trim()}"`;
  if (s.seen === "dismissed" || s.seen === "archived") return `unblocked: ${waits} was ${s.seen} unanswered`;
  if (s.state === "dropped") return `unblocked: ${waits} was dropped`;
  if (s.seen === "answered" || s.seen === "defaulted" || s.seen === "decided")
    return `unblocked: ${waits} was ${s.seen}`;
  if (s.seen === "done") return `unblocked: ${waits} is done`;
  if (s.seen === "finished") return `unblocked: ${waits} finished in its project`;
  if (s.seen === "staging") return `unblocked: ${waits} reached staging`;
  if (s.seen === "live") return `unblocked: ${waits} is live`;
  return `unblocked: ${waits} landed`;
}

export interface Resolved {
  id: string;
  waits: string;
  state: WaitStateName;
  seen: string | null;
  flip: boolean;
  /** The status a flip gives it; null with no flip. An inbox one leaves its topic. */
  to: "inbox" | "triaged" | null;
  note: string | null;
}

/**
 * Every blocked item of ITEMS with its wait's state; `flip` the met and dropped ones,
 * each with its note.
 */
export function unblockPlan(
  items: { id: string; status: string; waits?: string; prd?: string }[],
  ctx: WaitContext,
): { items: Resolved[]; flips: Resolved[] } {
  const resolved = items
    .filter((i) => i.status === "blocked" && i.waits)
    .map((i) => {
      const waits = i.waits as string;
      const s = waitState(waits, ctx);
      const flip = s.state === "met" || s.state === "dropped";
      const to = flip ? flipTo(s) : null;
      const back = to === "inbox" ? `; back to the inbox${i.prd ? ` from ${i.prd}` : ""}` : "";
      const note = flip ? `${unblockNote(waits, s)}${back}` : null;
      return { id: i.id, waits, state: s.state, seen: s.seen, flip, to, note };
    });
  return { items: resolved, flips: resolved.filter((r) => r.flip) };
}

/**
 * Whether WAITS names another project's item (not PREFIX's); an ask's or a message's id
 * (`a<n>`, `m<n>`) names none.
 */
export const crossProject = (waits: string, prefix: string | null) =>
  !/^[am]\d+$/i.test(waits.trim()) && split(waits)?.prefix !== prefixOf(prefix);
