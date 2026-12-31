// An ask's life: filed, read, answered, settled, dismissed. The rules of a record are ask-record.ts's;
// its storage is asks-store.ts's (storeFor), the one code that touches a file or a row of it.
//
// Answering, settling and dismissing each take the ask's lock, re-read the ask inside it and write
// before letting go, so neither overwrites the other: whichever comes first stands and the other
// reports it. A defaulted ask stays listed ("decided for you") until dismissed, and can't be answered
// afterwards. Reading never settles: only a waiting session (`ask --wait`) and the dispatcher's tick
// call settleAsk.
import { toolCmd } from "../config/config.ts";
import {
  AskError,
  DEFAULT_WAIT_MIN,
  awaitsAnswer,
  isDue,
  isUsers,
  markNeedsUser,
  needsUser,
  noOrderOn,
  nowIso,
  sameStandingReport,
  validateAsk,
  wordAsked,
} from "./ask-record.ts";
import type { Answerer, Ask, AskInput, StandingReport, Word } from "./ask-record.ts";
import { clock } from "./ask-text.ts";
import { markMoved } from "./asks-aside.ts";
import { askNamed, storeFor } from "./asks-store.ts";
import type { AsksAt } from "./asks-store.ts";
import type { Stored } from "./asks-store.ts";
import { TENDER_ASKER, coordinatorsOwn, showAtOf } from "./reach.ts";

/** A write's options: when (ms) and how long to wait for the ask's lock. */
type WriteOpts = { now?: number; lockWaitMs?: number };

/**
 * File a question or a report; returns the stored ask.
 * defaults: the question may take its recommendation after waitMin minutes unanswered.
 * skeptic: the verdict it went past. chose: the option a skeptic decided (files it settled).
 * push: "go-between" for a question a live go-between, or its holder first, takes; null: nobody is live to.
 * blocks: how blocking a question is (BLOCKS; default "now"); a report has none.
 * for: "tender" for a stall question held for a live tender, "coordinator" for one held for a live
 * coordinator (heldFor): filed so (filedReach), or handed on (handToCoordinator, with `handedAt`).
 * notice: a report the go-between relays, then dismissed (openNotice): only an older release files one.
 * card: the question is its topic's card (`ask --card`); unwaited: a card no plan waits on
 * (`--no-wait`, a `no-card-wait` row). Each stored only when set.
 * queue: on a folder on the hub that can't reach it (HubDown), queue the ask on this machine
 * (asks-queue.ts) and return it with its q<n> id and `queued: true`; off by default.
 * once: a key it is filed under at most once in the project: the ask that has it already is returned, `reused`.
 * given: the answer another project's store holds for it, stored in the one write: nobody sees it waiting.
 */
export function createAsk(
  dir: string,
  {
    kind,
    topic,
    text,
    session = null,
    asker = null,
    options = [],
    ownWords = [],
    recommended = null,
    defaults = false,
    waitMin = DEFAULT_WAIT_MIN,
    skeptic = null,
    chose = null,
    push = null,
    blocks = null,
    for: forWhom = null,
    notice = false,
    card = false,
    unwaited = false,
    queue = false,
    once = null,
    given = null,
    now,
  }: AskInput,
) {
  const valid = validateAsk({
    kind,
    topic,
    text,
    options,
    ownWords,
    recommended,
    defaults,
    waitMin,
    chose,
    blocks,
    for: forWhom,
    notice,
    card,
    unwaited,
  });
  const rec = valid.recommended;
  if (valid.chose != null && skeptic?.verdict !== "decide")
    throw new AskError("only a skeptic's decide files a decided question");
  const at = now ?? Date.now();
  const base = {
    kind,
    session,
    ...(asker ? { asker } : {}),
    topic,
    text,
    options,
    ...(kind === "question" ? { ownWords: valid.ownWords } : {}),
    recommended: rec,
    defaults: Boolean(defaults),
    defaultAt: defaults ? nowIso(at + waitMin * 60_000) : null,
    askedAt: nowIso(at),
    ...(skeptic ? { skeptic } : {}),
    ...(push ? { push } : {}),
    ...(forWhom ? { for: forWhom } : {}),
    ...(notice ? { notice: true } : {}),
    ...(card ? { card: true } : {}),
    ...(unwaited ? { unwaited: true } : {}),
    ...(kind === "question" ? { blocks: blocks ?? "now", relayedAt: null } : {}),
    ...(kind === "question" && valid.chose == null
      ? { showAt: showAtOf({ kind, askedAt: nowIso(at), blocks, push, for: forWhom }) }
      : {}),
    ...(kind === "question" &&
    valid.chose == null &&
    !given &&
    (card || (!forWhom && (!defaults || push !== "go-between")))
      ? markNeedsUser(null, at)
      : {}),
  };
  const settled =
    valid.chose != null
      ? { answer: valid.chose, answeredAt: nowIso(at), defaulted: true }
      : { answer: null, answeredAt: null, defaulted: false, ...given };
  // A checkout with no ask of its own files where its project's are.
  markMoved(dir);
  return storeFor(dir).create({ ...base, ...settled, doneAt: null }, { queue, once });
}

/**
 * The ask from the folder, else from its archive (returned with `archived: true`); null when
 * there's none.
 */
export function getAsk(at: AsksAt, id: string): Ask | null {
  const got = storeFor(at).read(id);
  return got ? asRead(got) : null;
}

/** A stored ask as getAsk returns it: an archived one marked `archived: true` (not stored). */
export const asRead = ({ ask, archived }: Stored): Ask => (archived ? { ...ask, archived: true } : ask);

/**
 * The step that passes a question on to the user, for the caller's role (BY): the coordinator
 * hands it on (`asks --to-user`), the backlog session relays it (`asks --relayed`); an
 * unknown caller is told both (RISA-3106).
 */
const relayStep = (id: string, by: string | null | undefined) => {
  const toUser = `${toolCmd.prd} asks --to-user ${id}`;
  const relayed = `${toolCmd.prd} asks --relayed ${id}`;
  if (by === "coordinator") return `pass it to the user with ${toUser}`;
  if (by === "backlog") return `relay it with ${relayed}`;
  return `pass it to the user with ${toUser} (the coordinator) or relay it with ${relayed} (the backlog session)`;
};

/**
 * Answer a question by an option's number (1-based) or by text; returns the ask. BY: the
 * caller's role ("coordinator", "backlog"), which names the way on in a --settled refusal.
 * COORDINATED: the caller is a live coordinator, or the backlog session while one is live: it settles
 * the coordinator's own questions (coordinatorsOwn), marked or not. ACCEPTEDBY, AWAYBY: the
 * session that answers a card, or another question, while away mode is on; the caller judged it may.
 * SESSION: the session that answers; none: the user's own terminal or the console. It answers the user's question
 * (isUsers) only on a WORD of theirs, which the ask keeps; whether an order holds the caller has checked. CLOSEOUT: it
 * is the tender closing an idle lane out, which needs none on a stuck question.
 */
export function answerAsk(
  at: AsksAt,
  id: string,
  reply: string,
  {
    now,
    lockWaitMs,
    settled,
    by,
    coordinated = false,
    acceptedBy,
    awayBy,
    session = null,
    word = null,
    closeOut = false,
  }: WriteOpts & {
    settled?: boolean;
    by?: string | null;
    coordinated?: boolean;
    acceptedBy?: Answerer;
    awayBy?: Answerer;
    session?: string | null;
    word?: Word | null;
    closeOut?: boolean;
  } = {},
): Ask {
  const text = String(reply ?? "").trim();
  const name = askNamed(at, id);
  return storeFor(at).change(
    id,
    (ask: Ask) => {
      if (ask.kind !== "question")
        throw new AskError(`${name} is a report: it can't be answered (dismiss it with --done)`);
      if (ask.defaulted && ask.skeptic?.verdict === "decide")
        throw new AskError(
          `${name} was decided by a skeptic: it took "${ask.answer}" (${ask.skeptic.why}), and its session has acted on it, so it can't be answered now. Tell that session if you disagree; dismiss it with ${toolCmd.prd} asks --done ${name}`,
        );
      if (ask.defaulted)
        throw new AskError(
          `${name} was decided for you: it took "${ask.answer}" at ${clock(ask.answeredAt)} after no answer, and its session has acted on it, so it can't be answered now. Tell that session if you disagree; dismiss it with ${toolCmd.prd} asks --done ${name}`,
        );
      if (ask.answeredAt) throw new AskError(`${name} is already answered: ${ask.answer}`);
      if (ask.doneAt) throw new AskError(`${name} was dismissed`);
      if (!text) throw new AskError("an answer needs a number or some text");
      const answer =
        /^\d+$/.test(text) && ask.options[Number(text) - 1] != null ? ask.options[Number(text) - 1] : text;
      const users = isUsers(ask);
      if (settled && users && !(coordinated && coordinatorsOwn(ask)))
        throw new AskError(
          `${id} ${needsUser(ask) ? "is marked as needing the user" : ask.card === true ? "is a card" : "waits for the user"}: it can't be settled; ${relayStep(id, by)}`,
        );
      const orderless = word && "order" in word ? noOrderOn(name, ask.card === true, answer) : null;
      if (orderless) throw new AskError(orderless);
      const exempt = settled || (closeOut && ask.session === TENDER_ASKER && coordinatorsOwn(ask));
      if (users && session && !word && !acceptedBy && !exempt)
        throw new AskError(wordAsked(name, ask.card === true));
      return {
        ...ask,
        answer,
        answeredAt: nowIso(now),
        ...(settled ? { settled: true } : {}),
        ...(acceptedBy ? { acceptedBy } : {}),
        ...(awayBy ? { awayBy } : {}),
        // Settled too: v0.60.0 and older read no `onOrder`, and would take the answer for the user's own go.
        ...(word ? ("said" in word ? { said: word.said } : { onOrder: word.order, settled: true }) : {}),
      };
    },
    { lockWaitMs },
  );
}

/**
 * Apply the ask's default if it is due: write its recommendation as the answer
 * and mark it defaulted, only while it still awaits an answer. Returns
 * { settled, ask, why } (why: what stopped it, when nothing was written).
 */
export function settleAsk(
  dir: string,
  id: string,
  { now, lockWaitMs }: WriteOpts = {},
): { settled: boolean; ask: Ask; why?: string } {
  const at = now ?? Date.now();
  const { written, ask } = changeAsk(
    dir,
    id,
    (a) => (isDue(a, at) ? { ...a, answer: a.recommended, answeredAt: nowIso(at), defaulted: true } : null),
    lockWaitMs,
  );
  if (written) return { settled: true, ask };
  const why =
    ask.kind !== "question"
      ? "a report"
      : ask.defaulted
        ? "already defaulted"
        : ask.answeredAt
          ? "answered"
          : ask.doneAt
            ? "dismissed"
            : ask.defaults !== true
              ? "waits for an answer"
              : `not due until ${clock(ask.defaultAt)}`;
  return { settled: false, ask, why };
}

/** The asks in DIR's folder (not its archive), by number: one list from the store. */
export const folderAsks = (dir: string): Ask[] =>
  storeFor(dir)
    .list()
    .filter((s) => !s.archived)
    .map((s) => s.ask);

/** sameStandingReport over DIR's folder (not its archive). */
export const standingReportIn = (dir: string, report: StandingReport) =>
  sameStandingReport(folderAsks(dir), report);

/**
 * Under the ask's lock (the store's change), WRITE(ask) gives the ask to write, or null to
 * leave it. Returns { written, ask }: the ask written, else the one read.
 */
export const changeAsk = (
  at: AsksAt,
  id: string,
  write: (ask: Ask) => Ask | null,
  lockWaitMs?: number,
): { written: boolean; ask: Ask } => {
  let read: Ask | undefined;
  const written = storeFor(at).change(id, (a: Ask) => ((read = a), write(a)), { lockWaitMs });
  return { written: written != null, ask: written ?? read };
};

/** Dismiss an ask (a read report, a question no longer needed); returns the ask. */
export function dismissAsk(at: AsksAt, id: string, { now, lockWaitMs }: WriteOpts = {}): Ask {
  return storeFor(at).change(
    id,
    (ask: Ask) => {
      if (ask.doneAt) throw new AskError(`${askNamed(at, id)} was already dismissed`);
      return dismissed(ask, now);
    },
    { lockWaitMs },
  );
}

/** ASK as dismissed at NOW: the one dismissal write. */
const dismissed = (ask: Ask, now?: number): Ask => ({ ...ask, doneAt: nowIso(now) });

/**
 * Dismiss an ask unless it was answered or dismissed meanwhile, read and written under its one
 * lock, so an answer given in between is never dismissed unread. Returns { written, ask }
 * (changeAsk): the ask left alone tells which it was.
 */
export const dismissUnanswered = (dir: string, id: string, { now, lockWaitMs }: WriteOpts = {}) =>
  changeAsk(dir, id, (a) => (a.answeredAt || a.doneAt ? null : dismissed(a, now)), lockWaitMs);

/**
 * End report ID, what it told of being over: marked `ended`, and dismissed at NOW when it isn't yet. One expired,
 * ended already, archived or gone is left as it is, and with OPENONLY one the user dismissed by now, judged under
 * its lock. Returns whether it wrote.
 */
export function endReport(
  dir: string,
  id: string,
  { now, lockWaitMs, openOnly = false }: WriteOpts & { openOnly?: boolean } = {},
): boolean {
  const found = getAsk(dir, id);
  if (!found || found.archived) return false;
  if (found.kind !== "report") throw new AskError(`${id} is no report: it can't be ended`);
  const end = (a: Ask) =>
    a.expired || a.ended || (openOnly && a.doneAt)
      ? null
      : { ...a, ended: true, doneAt: a.doneAt ?? nowIso(now) };
  return changeAsk(dir, id, end, lockWaitMs).written;
}

/**
 * Dismiss each of IDS (dismissAsk, under its lock), one line each: `<id> dismissed`, or
 * `<id> not dismissed: <why>` for a missing or already-dismissed one, and the rest go on.
 */
export function dismissAsks(
  at: AsksAt,
  ids: string[],
  { now, lockWaitMs }: WriteOpts = {},
): { lines: string[]; dismissed: string[] } {
  const lines: string[] = [];
  const dismissed: string[] = [];
  for (const id of ids) {
    const name = askNamed(at, id);
    try {
      dismissAsk(at, id, { now, lockWaitMs });
      dismissed.push(id);
      lines.push(`${name} dismissed`);
    } catch (e) {
      if (!(e instanceof AskError)) throw e;
      lines.push(`${name} not dismissed: ${e.message}`);
    }
  }
  return { lines, dismissed };
}

/** The questions awaiting an answer at AT, oldest first. */
export const awaitingAsks = (at: AsksAt): Ask[] => storeFor(at).list().map(asRead).filter(awaitsAnswer);

/** Settle every due ask in dir; returns the asks it defaulted. A busy one is left for next time. */
export function settleDue(dir: string, { now }: { now?: number } = {}): Ask[] {
  const at = now ?? Date.now();
  const settled: Ask[] = [];
  for (const a of awaitingAsks(dir)) {
    if (!isDue(a, at)) continue;
    try {
      const r = settleAsk(dir, a.id, { now: at, lockWaitMs: 500 });
      if (r.settled) settled.push(r.ask);
    } catch (e) {
      if (!(e instanceof AskError)) throw e;
    }
  }
  return settled;
}
