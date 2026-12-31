// An ask as a record, and what stands of it: its fields, what may be filed, and the yes-or-no
// questions asked of one. Pure: no file, no hub.
//
// An ask: { id, kind: "question" | "report", session, topic, text, options, recommended, defaults,
// defaultAt, askedAt, answer, answeredAt, defaulted, doneAt }. A question awaits an answer until it is
// answered or dismissed; a report is listed until it is dismissed (it can't be answered).
//
// - `defaults`: it may take its recommendation once `defaultAt` has passed: askedAt plus the wait at
//   filing, moved once, when the user is first told of it by a relay or a push after filing, to that
//   time plus the same wait (toldAt); one nobody is told of keeps its filed time.
// - `skeptic: { id, verdict, why }`, plus `kind: "hard"` and its `trigger` when Fable made the call:
//   the verdict it went past. One the skeptic decided is filed settled: its answer is the option,
//   `defaulted` is true, so it lists and dismisses with the ones decided for the user, and it is never pushed.
// - `blocks` (`now`, `soon` or `no`): how blocking a question is; an older ask with none reads `now`
//   (blocksOf). `relayedAt`: null until a go-between relays it. A report has neither.
// - `push`, `pushedAt`, `for`, `handedAt`, `notice`: how it reaches the user (reach.ts).
// - `verdict` (`now` or `later`), `verdictAt`: whether the backlog session judged that a question needs the user now or
//   can wait; it may change, the newest counts. `showAt`: when one nobody judged is shown to the user anyway (shownNow).
//   Beside `needsUser`, which says whose it is to answer, never how soon.
// - `ended`: a report its filer ended (endReport), as `expired` marks one the tidy did.
// - `acceptedBy`, `awayBy`: the session that answered while away mode was on, a card and any other question.
// - `said`, `onOrder`: what a session's answer to the user's question rests on: the user's words, or their standing
//   order by its id in the ledger. One on an order was decided for them, not by them: it is stored `settled` too, the
//   mark a release that doesn't read `onOrder` goes by.
// - `machine`: on a hub folder, the machine that filed it (fromHere).
import { thisMachine } from "../store/live-backend.ts";

/** What this area refuses, in words for the caller. */
export class AskError extends Error {}

/** The ask ID of another PROJECT as a reader here names it. */
export const inProject = (project: string, id: string): string => `${project}/${id}`;

/** How many days a report is listed before the tidy expires it (RISA_ASK_REPORT_DAYS). */
export const REPORT_DAYS = 2;
/** How long a report message is left to a live tender (report-hold.ts), in minutes (RISA_REPORT_MIN). */
export const REPORT_MIN = 30;
/** The longest line a notice (notices.ts) may carry. */
export const MAX_TEXT = 400;

/** How many days after its answer or dismissal an unlisted ask moves to the archive (RISA_ASK_ARCHIVE_DAYS). */
export const ARCHIVE_DAYS = 1;

/** The topic of a report about an upstream fault: no registry row, so it retires by age only. */
export const UPSTREAM_TOPIC = "upstream";

/** The topic of a report on a standing session that is down: no registry row either. */
export const KEPT_TOPIC = "kept-sessions";

/** How long a defaulting question waits for an answer, in minutes (RISA_ASK_DEFAULT_MIN). */
export const DEFAULT_WAIT_MIN = 30;

/** Whom a question can be addressed to (`for`): held for them first (heldFor). */
export const FOR = ["tender", "coordinator"];

/** The questions that never default: they take --waits. */
export const NEVER_DEFAULT =
  "money (a paid service too), data loss or a change to existing data, a live deploy (staging or production), a destructive step (deleting unmerged work, a forced push), a new dependency (AGENTS.md: the user's approval), and compliance";

/** The dispatcher's own sessions: code, so their questions need no skeptic (the honor system). */
export const DISPATCHER_SESSIONS = [
  "dispatch",
  "dispatch-context",
  "dispatch-keep",
  "dispatch-stuck",
  "dispatch-login",
  "dispatch-watchdog",
];

/** How blocking a question is, most first: what `ask --blocks` takes. */
export const BLOCKS = ["now", "soon", "no"];

/** What the backlog session judges a question: it needs the user now, or it can wait. */
export type Verdict = "now" | "later";
/** How long a question filed for a backlog session waits for its verdict before the user is shown it, in minutes; one that blocks now, less. */
export const VERDICT_MIN = 10;
export const VERDICT_NOW_MIN = 2;

/** What a session gives with an answer of the user's: what they said, or the id of a standing order of theirs. */
export type Word = { said: string } | { order: string };

/** A session that answered an ask in away mode. */
export type Answerer = { project: string; session: string };

/** An ask as stored: one JSON document (the store's own type for it is `any`). */
export interface Ask {
  id: string;
  kind: string;
  topic: string;
  text: string;
  askedAt: string;
  /** The machine that filed it, on a hub folder (fromHere). */
  machine?: string | null;
  verdict?: Verdict;
  verdictAt?: string;
  showAt?: string;
  /** The session that accepted it, a card, in the user's place while away mode was on (RISA-5788). */
  acceptedBy?: Answerer;
  /** The session that answered it, no card, while away mode was on. */
  awayBy?: Answerer;
  /** Its options that take the user's own words with them; unset: an older release's, which marked none (RISA-6110). */
  ownWords?: string[];
  /** The user's words its answer was given on, by a session. */
  said?: string;
  /** The user's standing order its answer was given on, by a session. */
  onOrder?: string;
  /** A report ended by whoever filed it, what it told of being over (endReport); the tidy's end is `expired`, and neither is a dismissal. */
  ended?: boolean;
  [field: string]: any;
}

/**
 * Whether an answered ask is still owed a look by whoever asked it: what an answer means is theirs to
 * say, so every listing and the tidy are handed it, with no default (a late card would drop out in silence).
 */
export type Owed = (ask: Ask) => boolean;
/** A skeptic's verdict a question went past. */
export type AskSkeptic = { id: string; verdict: string; why: string; kind?: string; trigger?: string };

/** What files an ask (createAsk; validateAsk reads all but session, skeptic, push, queue and now). */
export interface AskInput {
  kind: string;
  topic: string;
  text: string;
  session?: string | null;
  /** The session that filed it, by name: the one wait's key. */
  asker?: string | null;
  options?: string[];
  /** The options, by text or number, that need the user's own words; a card's Steer is one by itself. */
  ownWords?: string[];
  recommended?: string | null;
  defaults?: boolean;
  waitMin?: number;
  skeptic?: AskSkeptic | null;
  chose?: string | null;
  push?: string | null;
  blocks?: string | null;
  for?: string | null;
  notice?: boolean;
  card?: boolean;
  unwaited?: boolean;
  queue?: boolean;
  once?: string | null;
  /** The answer it was given already, elsewhere: it is filed answered. */
  given?: {
    answer: string;
    answeredAt: string;
    said?: string;
    acceptedBy?: Answerer;
    copyOf?: string;
  } | null;
  now?: number;
}

export const nowIso = (now?: number | null) => new Date(now ?? Date.now()).toISOString();

// An option given by its text or its 1-based number.
const pickOption = (options: string[], value: string): string =>
  /^\d+$/.test(value) && !options.includes(value) ? (options[Number(value) - 1] ?? value) : value;

/** A card's option that sends it back with the user's words (planner's handbook, _The card_). */
const STEER = /^steer\b/i;

/** Option O of A as a listing shows it, numbered from I, with its marks. */
export const optionLine = (
  a: { recommended?: string | null; ownWords?: string[] },
  o: string,
  i: number,
): string =>
  `${i + 1}. ${o}${o === a.recommended ? "  (recommended)" : ""}${a.ownWords?.includes(o) ? "  (with your own words)" : ""}`;

/**
 * Throws an AskError unless the ask can be filed, and returns its recommendation,
 * chosen option and options that need the user's own words as option text. Writes nothing, so a caller can check before
 * it spends a skeptic's record.
 */
export function validateAsk({
  kind,
  topic,
  text,
  options = [],
  ownWords = [],
  recommended = null,
  defaults = false,
  waitMin = DEFAULT_WAIT_MIN,
  chose = null,
  blocks = null,
  for: forWhom = null,
  notice = false,
  card = false,
  unwaited = false,
}: Omit<AskInput, "session" | "skeptic" | "push" | "queue" | "now">) {
  if (kind !== "question" && kind !== "report") throw new AskError(`unknown kind ${kind}`);
  if (card && kind !== "question") throw new AskError("only a question is a card");
  if (card && defaults) throw new AskError("a card waits for the user: it never defaults");
  if (unwaited && !card) throw new AskError("only a card is filed unwaited");
  if (notice && kind !== "report") throw new AskError("only a report is a notice");
  if (forWhom != null && kind !== "question") throw new AskError("only a question is addressed to someone");
  if (forWhom != null && !FOR.includes(forWhom))
    throw new AskError(`a question is for one of ${FOR.join(", ")}, not ${forWhom}`);
  if (blocks != null && kind === "report") throw new AskError("a report blocks nothing: it has no blocks");
  if (blocks != null && !BLOCKS.includes(blocks))
    throw new AskError(`blocks is one of ${BLOCKS.join(", ")}, not ${blocks}`);
  if (!topic) throw new AskError("an ask needs a topic");
  if (!text?.trim()) throw new AskError(`a ${kind} needs its text`);
  if (kind === "report" && (options.length || recommended)) throw new AskError("a report has no options");
  if (new Set(options).size !== options.length) throw new AskError("options must differ");
  const marked = ownWords.map((o) => pickOption(options, o));
  const unknown = marked.findIndex((o) => !options.includes(o));
  if (unknown >= 0)
    throw new AskError(`"${ownWords[unknown]}", marked for the user's own words, isn't one of the options`);
  const worded = options.filter((o) => marked.includes(o) || (card && STEER.test(o)));
  let rec: string | null = recommended ?? null;
  if (rec != null) {
    // --recommend takes an option's text or its number.
    rec = pickOption(options, rec);
    if (!options.includes(rec))
      throw new AskError(`the recommendation "${recommended}" isn't one of the options`);
  }
  if (defaults && kind === "report") throw new AskError("a report has no answer to default to");
  if (defaults && rec == null)
    throw new AskError("a question that defaults needs a recommendation (--recommend) to take");
  if (defaults && !(Number.isFinite(waitMin) && waitMin >= 0))
    throw new AskError(`the wait before a default is a number of minutes, not ${waitMin}`);
  let picked: string | null = null;
  if (chose != null) {
    if (kind !== "question") throw new AskError("only a question can be decided");
    if (rec != null || defaults) throw new AskError("a decided question has no recommendation or default");
    picked = pickOption(options, chose);
    if (!options.includes(picked)) throw new AskError(`the choice "${chose}" isn't one of the options`);
  }
  return { recommended: rec, chose: picked, ownWords: worded };
}

/**
 * Whether a question is marked as needing the user (`needsUser: true`, set once, never
 * cleared): a card, one that won't default, one no go-between took, or one relayed, pushed,
 * handed to the user or overdue for its relay. Pure.
 */
export const needsUser = (ask: Ask | null): boolean => ask?.needsUser === true;

/**
 * The fields that mark ASK as needing the user, to spread into the document a change writes:
 * `{ needsUser: true, needsUserAt }`, an already-marked ask keeping its first `needsUserAt`. Pure.
 */
export const markNeedsUser = (ask: Ask | null, at: number): { needsUser: true; needsUserAt: string } => ({
  needsUser: true,
  needsUserAt: needsUser(ask) && ask?.needsUserAt ? ask.needsUserAt : nowIso(at),
});

/**
 * Whether this machine judges ASK by its own session records and pushes it: an ask with no
 * `machine` (the files form) or this machine's.
 */
export const fromHere = (ask: { machine?: string | null }, machine: string = thisMachine()) =>
  ask.machine == null || ask.machine === machine;

/**
 * Whether SESSION's one wait covers ASK: a question it filed itself, on this
 * machine. One a skeptic decided was answered as it was filed: its asker has carried on.
 */
export const inOneWait = (ask: Partial<Ask>, session: string): boolean =>
  ask.kind === "question" &&
  (ask.asker ?? ask.session) === session &&
  fromHere(ask) &&
  ask.skeptic?.verdict !== "decide";

/**
 * Whether a question is the user's to answer: one marked, a card, or one that won't default. The last two are always
 * theirs: one filed before the mark existed may carry none.
 */
export const isUsers = (ask: Ask): boolean => needsUser(ask) || ask.card === true || ask.defaults === false;

/**
 * Why ANSWER to the ask NAME, a card or not, can't be given on a standing order, whoever gives it, or null. A yes to a
 * tag proposal (`Tag v<x>`) is one: v0.60.0's dispatcher ships on that text alone, whatever else the ask holds.
 */
export const noOrderOn = (name: string, card: boolean, answer: string): string | null => {
  const own = `it takes the user's own words (--said "<their words>")`;
  if (card) return `${name} is a card: a standing order alone never approves one; ${own}`;
  return /^tag v\d+\.\d+\.\d+\S*$/i.test(answer.trim())
    ? `${name} proposes a release: a standing order alone never says yes to one; ${own}`
    : null;
};

/** What a session is told that answers the user's question NAME with no word of theirs. */
export const wordAsked = (name: string, card: boolean): string =>
  `${name} is the user's to answer, and nothing was answered: add their words, --said "<what they said>"${card ? "" : ", or a standing order of theirs that covers it, --order <p-id>"}; with ${card ? "none" : "neither"}, relay the question to them`;

/** Decided for the user, not by them: defaulted after no answer, settled by a triager, or answered on a standing order. */
export const decidedForYou = (ask: Ask | null): boolean =>
  ask?.defaulted === true || ask?.settled === true || !!ask?.onOrder;

/** A question nobody has answered (or defaulted) and nobody dismissed. */
export const awaitsAnswer = (ask: Ask): boolean => ask.kind === "question" && !ask.doneAt && !ask.answeredAt;

/** A notice not yet told: a report filed `notice: true`, neither pushed nor dismissed. */
export const openNotice = (ask: Ask): boolean =>
  ask.kind === "report" && ask.notice === true && !ask.doneAt && !ask.pushedAt;

/**
 * A question that holds its topic: one awaiting its answer and marked `now` or `soon`. One marked
 * `no` holds only the items that wait on it (`waits=a<n>`: blocked, so in no waiting count;
 * RISA-4676). A card holds it whatever its mark, unless filed `unwaited`.
 */
export const holdsTopic = (ask: Ask): boolean =>
  awaitsAnswer(ask) && (ask.card === true ? ask.unwaited !== true : blocksOf(ask) !== "no");

/** An awaiting question that may default and whose time has come. */
export const isDue = (ask: Ask, now: number = Date.now()): boolean =>
  awaitsAnswer(ask) && ask.defaults === true && Date.parse(ask.defaultAt ?? "") <= now;

/**
 * ASK as it stands once the user is told of it at AT: an awaiting question that may default,
 * told for the first time, has its `defaultAt` moved to AT plus its own wait (`defaultAt` less
 * `askedAt`), never earlier. Any other comes back as it is: one already relayed or pushed, or
 * one with no `push`, whose asker told the user at filing. Pure; call it before setting
 * `relayedAt` or `pushedAt`.
 */
export function toldAt(ask: Ask, at: number): Ask {
  if (!awaitsAnswer(ask) || ask.defaults !== true || !ask.push || ask.relayedAt || ask.pushedAt) return ask;
  const late = at - Date.parse(ask.askedAt);
  const due = Date.parse(ask.defaultAt ?? "");
  return late > 0 && !Number.isNaN(due) ? { ...ask, defaultAt: nowIso(due + late) } : ask;
}

/** How blocking a question is: its `blocks`, or `now` for an older ask with none; null for a report. */
export const blocksOf = (ask: { kind: string; blocks?: string | null }): string | null =>
  ask.kind !== "question" ? null : ask.blocks && BLOCKS.includes(ask.blocks) ? ask.blocks : "now";

/** The report sameStandingReport looks for. */
export type StandingReport = { topic: string; session: string | null; text: string };

/**
 * The newest report with REPORT's topic and session from this machine (fromHere) that hasn't
 * expired by age (open, or dismissed by the user: `doneAt` without `expired`), when its text is
 * REPORT's; else null (`ask --report --unless-same`, RISA-2112). Pure.
 */
export function sameStandingReport(
  asks: Ask[],
  { topic, session, text }: StandingReport,
  { machine = thisMachine() }: { machine?: string } = {},
): Ask | null {
  const newest = asks
    .filter(
      (a) =>
        a.kind === "report" &&
        a.topic === topic &&
        (a.session ?? null) === (session ?? null) &&
        fromHere(a, machine) &&
        !a.expired &&
        !a.archived,
    )
    .reduce<Ask | null>((x, a) => (!x || Date.parse(a.askedAt) >= Date.parse(x.askedAt) ? a : x), null);
  return newest && newest.text === text ? newest : null;
}

/** ASK's verdict, or null: nobody judged it. */
export const verdictOf = (ask: Ask): Verdict | null =>
  ask.verdict === "now" || ask.verdict === "later" ? ask.verdict : null;

/**
 * Whether a question is one to put before the user at NOW, on a phone too: judged `now`, or unjudged with its time
 * passed (one with no `showAt`, filed by an older release, at once). The hub's rule is the same (`public.ask_shows`).
 */
export function shownNow(ask: Ask, now: number): boolean {
  const verdict = verdictOf(ask);
  if (verdict) return verdict === "now";
  const at = Date.parse(ask.showAt ?? "");
  return Number.isNaN(at) || at <= now;
}
