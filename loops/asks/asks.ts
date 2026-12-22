// The asks store: questions and reports for the dev keeper, one JSON file per
// ask in a directory (`.loops/.asks/<id>.json` in the main checkout; machine
// local, untracked). `asks/ask.ts` is its command line (`ask`, `asks`,
// `answer`); this module keeps the rules and reads and writes asks only through the
// store (asks-store.ts storeFor), the one code that touches their storage.
//
// An ask: { id, kind: "question" | "report", session, topic, text, options,
// recommended, defaults, defaultAt, askedAt, answer, answeredAt, defaulted,
// doneAt }. Ids are a1, a2, …: a create takes the next free one exclusively
// (link(2) of a fully written temp file, so a reader never sees half a file and
// two creates never share an id), retrying the next id when another create won.
//
// A question awaits an answer until it is answered or dismissed; a report is
// listed until it is dismissed (it can't be answered). A question filed with
// `defaults` (it needs a recommendation) may take its recommendation once
// `defaultAt` has passed (askedAt plus the wait at filing, moved once, when the user is first
// told of it by a relay or a push after filing, to that time plus the same wait: toldAt; one
// nobody is told of keeps its filed time): settleAsk writes it
// as the answer and marks the ask `defaulted`, only while the ask is still
// unanswered and not dismissed. A defaulted ask stays listed ("decided for
// you") until dismissed, and can't be answered afterwards. Answering, settling
// and dismissing each take the ask's lock (`.<id>.lock`, created exclusively;
// a dead holder's is taken over under `.<id>.takeover`, so two takers never
// both remove it and a fresh lock is never removed), re-read the ask inside
// it and write before letting go, so neither overwrites the other: whichever
// comes first stands and the other reports it. Reading never settles: only a
// waiting session (`ask --wait`) and the dispatcher's tick call settleAsk.
//
// A question that went past a skeptic carries `skeptic: { id, verdict, why }`,
// plus `kind: "hard"` and its `trigger` when Fable made the call.
// One the skeptic decided is filed already settled (`chose`): its answer is the
// option, `defaulted` is true so it lists and dismisses with the defaulted ones
// under "decided for you", and it is never pushed.
//
// A question from a headless session (RISA-438) carries `push: "dispatcher"`: the
// session can't push it, so the dispatcher's tick does (toPush: the open ones not yet
// pushed, oldest first) and records `pushedAt` (markPushed, under the ask's lock) once
// its helper started; until then each tick tries again.
//
// A question states how blocking it is (`blocks`: `now`, `soon` or `no`; default `now`,
// and an older ask with no field reads `now`: blocksOf) and carries `relayedAt` (null
// until a go-between relays it). A report has neither. rankAsks orders the listed asks
// over gathered facts (sessions, registry rows, the process table): a question's
// urgency is its `blocks`, raised to `now` when its asker is a live PRD session
// (`holds a slot`; a `no` one keeps `no`, the reason shown as context), runs `ask --wait` on it (`its session waits on it`), or a registry
// row is `after` its topic (`<topic> waits on it`); an asker whose record is no longer
// live adds `its session has ended`. factsPaths finds those facts from the asks folder.
//
// The go-between (asks-relay): while the main backlog session (record `backlog`, kind
// backlog) is live (goBetweenLive), a tab session's question is filed `push: "go-between"`:
// the backlog session relays it to the user and decides the push (relayPlan: push only a
// blocked-now one the user isn't there for, by the go-between's heartbeat `promptAt`), and
// marks it `relayedAt` (markRelayed, and `pushedAt` when it pushed). A relay overdue
// (relayOverdue: RELAY_MIN minutes, nobody relayed or pushed it) has the asker push it
// itself: markAskerPush sets `push: "asker"` and `pushedAt`. A headless asker's question
// is filed `push: "go-between"` too; one whose asker can't push (headless, ended, or the
// dispatcher) and that the go-between didn't relay in time, or whose go-between has gone,
// is handed back to the dispatcher (fallbackPushes picks them; handToDispatcher sets
// `push: "dispatcher"`, so toPush sends it). Every write takes the lock.
//
// The tender (queue-tender): a question from the dispatcher's stall session
// (TENDER_ASKER) filed while a tender is live (tenderLive: a live record `tender`, kind
// tender) carries `for: "tender"` and `push: "go-between"`. It is held for the tender
// (heldForTender) while the tender is live and it is under TENDER_MIN minutes old: relayPlan
// and fallbackPushes leave it out. Past that it reaches the user as a `push: "go-between"`
// question filed at the end of its window (relayOverdue counts from there); with no
// go-between live, fallbackPushes hands it to the dispatcher at once. handToUser drops `for`
// (the tender's `asks --to-user`), so the next relay or fallback takes it at once.
//
// The coordinator (agent-roles-tender): a stall question the tender gives up on climbs one
// rung. handToCoordinator (the tender's `asks --to-coordinator`) turns a `for: "tender"`
// question that still awaits an answer into `for: "coordinator"` with `handedAt`. It is held
// for the coordinator while one is live (coordinator-live.ts coordinatorLive) and it is
// under COORDINATOR_MIN minutes since `handedAt` (one without `handedAt`: since `askedAt`).
// heldFor is the one hold predicate, for both holders: relayPlan, fallbackPushes,
// relayOverdue and markAskerPush take `coordinatorMin` beside `tenderMin`, and a held
// question's relay clock starts at its window's end (relayFrom). handToUser drops either
// `for`, so the coordinator's `asks --to-user` passes it on at once.
//
// The tidy (asks-relay-2; tidyAsks, run by the dispatcher's tick and `asks --tidy`, never by a
// read): a report filed more than REPORT_DAYS ago expires (isExpired; dismissed with `doneAt`
// and `expired: true`), and so does one whose topic is done (its registry row flagged `done`, or
// archived: doneTopicsOf; never UPSTREAM_TOPIC, which has no row and retires by age only), and an ask no longer listed whose latest `answeredAt` or `doneAt` is
// more than ARCHIVE_DAYS old moves to `<dir>/archive/<id>.json` (isArchivable; one rename, so
// a reader sees it in one folder or the other). Nothing is deleted. Both write under the ask's
// lock with a short wait, re-reading it inside; a busy or changed ask is left for the next
// tidy. An archived ask is read-only: getAsk alone falls back to the archive (marking what it
// returns `archived: true`, not on disk), every write reads the folder only and refuses an id
// found only in the archive, and the id count reads the folder, then the archive, so no id is
// reused. relayPlan marks a report over STALE_MS old `stale` (re-check it before passing it on).
// The tidy also retires a landing report (isLandingReport: an orchestrator's `prd-` session
// reporting its wave landed) once that wave is in the trunk (isLandedReport, RISA-1320): the
// commit it names (landingCommitOf) is an ancestor of the trunk (the caller's `landed`), or,
// naming none, it is over STALE_MS old and its topic's row is done or idle. `asks --relay`'s
// text gives the reports as a count line (formatRelay) unless asked for them (`--reports`).
//
// A notice (chore-automation, RISA-1503: the watchdog's usage notice) is a report filed with
// `notice: true` and `push: "go-between"`: the one report that is pushed. It awaits no answer;
// until it is told (openNotice) it goes the way of a question's push: relayPlan lists it
// with the questions (its push line whenever the user isn't there, whatever its urgency),
// fallbackPushes and handToDispatcher hand it to the dispatcher, and toPush sends it. Once
// pushed (markPushed) or relayed (markRelayed) it is dismissed (`doneAt`): told, done.
//
// One queue per project across machines (fleet-state-3): an ask read from a folder on the
// hub carries the `machine` that filed it. One from another machine (fromHere false) is never
// judged by this machine's session records: rankAsks (so relayPlan) and fallbackPushes treat
// its asker as a live, attended one, and toPush leaves it to the filing machine's dispatcher,
// so two dispatchers on one queue never push it twice. Everything else covers it alike.
import { loadConfig, toolCmd } from "../config/config.ts";
import { execFileSync } from "node:child_process";
import { coordinatorLive } from "../sessions/coordinator-live.ts";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AskError, ARCHIVE, LOCK_WAIT_MS, storeFor, withAskLock } from "./asks-store.ts";
import type { Stored } from "./asks-store.ts";
import { headOf } from "../shared/is-main.mjs";
import { thisMachine } from "../store/live-backend.ts";
import { kindOfName } from "../roles/door.ts";

export { AskError, ARCHIVE, LOCK_WAIT_MS, withAskLock };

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
/** How many days a report is listed before the tidy expires it (RISA_ASK_REPORT_DAYS). */
export const REPORT_DAYS = 2;
/** How many days after its answer or dismissal an unlisted ask moves to the archive (RISA_ASK_ARCHIVE_DAYS). */
export const ARCHIVE_DAYS = 1;
/** How old a report is before the relay marks it stale. */
export const STALE_MS = 86_400_000;
/** How long the tidy waits for an ask's lock before leaving it for the next tidy. */
const TIDY_LOCK_WAIT_MS = 500;
const DAY_MS = 86_400_000;

/** An ask as stored: one JSON document (the store's own type for it is `any`). */
export interface Ask {
  id: string;
  kind: string;
  topic: string;
  text: string;
  askedAt: string;
  /** The machine that filed it, on a hub folder (fromHere). */
  machine?: string | null;
  [field: string]: any;
}
/** A skeptic's verdict a question went past. */
export type AskSkeptic = { id: string; verdict: string; why: string; kind?: string; trigger?: string };
/** What files an ask (createAsk; validateAsk reads all but session, skeptic, push, queue and now). */
export interface AskInput {
  kind: string;
  topic: string;
  text: string;
  session?: string | null;
  /** The session that filed it, by name (sessions/caller-session.ts): the one wait's key. */
  asker?: string | null;
  options?: string[];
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
  now?: number;
}
/** A session record as the ranking reads it. */
export type SessionFact = {
  name: string;
  kind?: string;
  topic?: string;
  live: boolean;
  headless?: boolean;
  pid?: number;
};
/** The ranking's facts: session records, registry rows and the process table. */
export type AskFacts = {
  sessions?: SessionFact[];
  rows?: { topic: string; after?: string[] }[];
  table?: Map<number, { ppid: number; args: string }>;
};
/** A write's options: when (ms) and how long to wait for the ask's lock. */
type WriteOpts = { now?: number; lockWaitMs?: number };

const nowIso = (now?: number | null) => new Date(now ?? Date.now()).toISOString();
const tmpName = (dir: string) => join(dir, `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);

// An option given by its text or its 1-based number.
const pickOption = (options: string[], value: string): string =>
  /^\d+$/.test(value) && !options.includes(value) ? (options[Number(value) - 1] ?? value) : value;

/**
 * Throws an AskError unless the ask can be filed, and returns its recommendation
 * and chosen option as option text. Writes nothing, so a caller can check before
 * it spends a skeptic's record.
 */
export function validateAsk({
  kind,
  topic,
  text,
  options = [],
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
  return { recommended: rec, chose: picked };
}

/**
 * File a question or a report; returns the stored ask.
 * defaults: the question may take its recommendation after waitMin minutes unanswered.
 * skeptic: the verdict it went past. chose: the option a skeptic decided (files it settled).
 * push: "dispatcher" for a headless session's question (the dispatcher pushes it), "go-between"
 * for one a live go-between relays.
 * blocks: how blocking a question is (BLOCKS; default "now"); a report has none.
 * for: "tender" for a stall question held for a live tender, "coordinator" for one the tender
 * handed on (heldFor; handToCoordinator sets it with `handedAt`).
 * notice: a report that is pushed, then dismissed (openNotice).
 * card: the question is its topic's card (`ask --card`); unwaited: a card no plan waits on
 * (`--no-wait`, a `no-card-wait` row). Each stored only when set.
 * queue: on a folder on the hub that can't reach it (HubDown), queue the ask on this machine
 * (asks-queue.ts) and return it with its q<n> id and `queued: true`; off by default.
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
    now,
  }: AskInput,
) {
  const valid = validateAsk({
    kind,
    topic,
    text,
    options,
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
    ...(kind === "question" &&
    valid.chose == null &&
    (card || (!forWhom && (!defaults || push !== "go-between")))
      ? markNeedsUser(null, at)
      : {}),
  };
  const settled =
    valid.chose != null
      ? { answer: valid.chose, answeredAt: nowIso(at), defaulted: true }
      : { answer: null, answeredAt: null, defaulted: false };
  return storeFor(dir).create({ ...base, ...settled, doneAt: null }, { queue });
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
 * The ask from the folder, else from its archive (returned with `archived: true`); null when
 * there's none.
 */
export function getAsk(dir: string, id: string): Ask | null {
  const got = storeFor(dir).read(id);
  return got ? asRead(got) : null;
}

/** A stored ask as getAsk returns it: an archived one marked `archived: true` (not stored). */
const asRead = ({ ask, archived }: Stored): Ask => (archived ? { ...ask, archived: true } : ask);

/**
 * Whether this machine judges ASK by its own session records and pushes it: an ask with no
 * `machine` (the files form) or this machine's.
 */
export const fromHere = (ask: { machine?: string | null }, machine: string = thisMachine()) =>
  ask.machine == null || ask.machine === machine;

/**
 * Whether SESSION's one wait (sessions/wait-any.ts) covers ASK: a question it filed itself, on this
 * machine. One a skeptic decided was answered as it was filed: its asker has carried on.
 */
export const inOneWait = (ask: Partial<Ask>, session: string): boolean =>
  ask.kind === "question" &&
  (ask.asker ?? ask.session) === session &&
  fromHere(ask) &&
  ask.skeptic?.verdict !== "decide";

/** Decided for the user, not by them: defaulted after no answer, or settled by a triager. */
export const decidedForYou = (ask: Ask | null): boolean => ask?.defaulted === true || ask?.settled === true;

/** A question nobody has answered (or defaulted) and nobody dismissed. */
export const awaitsAnswer = (ask: Ask): boolean => ask.kind === "question" && !ask.doneAt && !ask.answeredAt;

/** A notice not yet told: a report filed `notice: true`, neither pushed nor dismissed. */
export const openNotice = (ask: Ask): boolean =>
  ask.kind === "report" && ask.notice === true && !ask.doneAt && !ask.pushedAt;

/** What still waits to reach the user: a question awaiting its answer, or an open notice. */
const awaitsUser = (ask: Ask): boolean => awaitsAnswer(ask) || openNotice(ask);

/** The card's answer that keeps a finished plan standing: the one late answer that holds nothing. */
export const AS_CARDED = "Build it as carded";

/**
 * A late card: a card stamped `planned` (its plan finished unwaited), since answered with
 * anything but exactly AS_CARDED, and not dismissed. It holds its topic's row from starting.
 */
export const isLateCard = (ask: Ask): boolean =>
  ask.card === true &&
  ask.planned != null &&
  !!ask.answeredAt &&
  !ask.doneAt &&
  String(ask.answer ?? "").trim() !== AS_CARDED;

/**
 * A question that holds its topic: one awaiting its answer and marked `now` or `soon`. One marked
 * `no` holds only the items that wait on it (`waits=a<n>`: blocked, so in no waiting count;
 * RISA-4676). A card holds it whatever its mark, unless filed `unwaited`.
 */
export const holdsTopic = (ask: Ask): boolean =>
  awaitsAnswer(ask) && (ask.card === true ? ask.unwaited !== true : blocksOf(ask) !== "no");

/**
 * Still shown to the user: an awaiting question, an undismissed report or defaulted question,
 * or a late card (isLateCard), so it is listed, reaches the dispatcher and is not archived.
 */
export const isListed = (ask: Ask): boolean =>
  (!ask.doneAt && (ask.kind === "report" || !ask.answeredAt || decidedForYou(ask))) || isLateCard(ask);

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
export const blocksOf = (ask: Ask): string | null =>
  ask.kind !== "question" ? null : BLOCKS.includes(ask.blocks) ? ask.blocks : "now";

/**
 * Where the ranking's facts are, from the asks folder alone (prd.sh passes only it): the
 * sessions folder (RISA_SESSIONS_DIR, else the asks folder's sibling `.sessions`), the
 * heartbeat folder beside that (heartbeat.ts heartbeatDirOf's rule; not imported, as
 * heartbeat.ts imports context.ts, which imports this), and the main checkout (the asks
 * folder's grandparent), whose config names the backlog file.
 */
export function factsPaths(
  asksDir: string,
  env: Record<string, string | undefined> = process.env,
): { sessionsDir: string; heartbeatDir: string; main: string } {
  const sessionsDir = env.RISA_SESSIONS_DIR || join(dirname(asksDir), ".sessions");
  return {
    sessionsDir,
    heartbeatDir: join(dirname(sessionsDir), ".heartbeat"),
    main: dirname(dirname(asksDir)),
  };
}

/** Whether a process under PID (never PID itself) runs `ask --wait ID`. */
export function waitsUnder(
  pid: number,
  table: Map<number, { ppid: number; args: string }>,
  id: string,
): boolean {
  const wanted = new RegExp(`(^|\\s)ask\\s+(.*\\s)?--wait\\s+${id}(\\s|$)`);
  const children = new Map<number, number[]>();
  for (const [p, row] of table) children.set(row.ppid, [...(children.get(row.ppid) ?? []), p]);
  const seen = new Set([pid]);
  const todo = [...(children.get(pid) ?? [])];
  while (todo.length) {
    const p = todo.pop() as number;
    if (seen.has(p)) continue;
    seen.add(p);
    if (wanted.test(table.get(p)?.args ?? "")) return true;
    todo.push(...(children.get(p) ?? []));
  }
  return false;
}

/**
 * The listed asks, ranked, each with { urgency, reasons } (a report's and a decided
 * question's: null and none). Pure. Questions first, by urgency (BLOCKS' order), then by
 * how many reasons raised them, then oldest first; then reports, oldest first; then the
 * ones decided for you. Another machine's ask (fromHere) reads no session record here: its
 * asker counts as live and attended.
 */
export function rankAsks(
  asks: Ask[],
  facts: AskFacts = {},
  { machine = thisMachine() }: { machine?: string } = {},
): Ask[] {
  const sessions = new Map((facts.sessions ?? []).map((s) => [s.name, s]));
  const rows = facts.rows ?? [];
  const table = facts.table ?? new Map();
  const ranked: Ask[] = asks.map((a) => {
    if (!awaitsAnswer(a)) return { ...a, urgency: null, reasons: [], raised: 0 };
    const s = a.session && fromHere(a, machine) ? sessions.get(a.session) : undefined;
    const raising: string[] = [];
    const context: string[] = [];
    // An asker that said `--blocks no` carries on either way: its slot is context, not a raise.
    if (s?.live && s.kind === "prd") (blocksOf(a) === "no" ? context : raising).push("holds a slot");
    if (s?.live && s.pid && waitsUnder(s.pid, table, a.id)) raising.push("its session waits on it");
    for (const r of rows)
      if (r.topic !== a.topic && (r.after ?? []).includes(a.topic)) raising.push(`${r.topic} waits on it`);
    const reasons = [...raising, ...context];
    if (s && !s.live && !DISPATCHER_SESSIONS.includes(a.session)) reasons.push("its session has ended");
    return { ...a, urgency: raising.length ? "now" : blocksOf(a), reasons, raised: raising.length };
  });
  const group = (a: Ask) => (a.urgency ? 0 : a.kind === "report" ? 1 : 2);
  const order = (a: Ask) => (a.urgency ? BLOCKS.indexOf(a.urgency) : 0);
  return ranked
    .sort(
      (x, y) =>
        group(x) - group(y) ||
        order(x) - order(y) ||
        y.raised - x.raised ||
        Date.parse(x.askedAt) - Date.parse(y.askedAt) ||
        Number(x.id.slice(1)) - Number(y.id.slice(1)),
    )
    .map(({ raised: _raised, ...a }) => a);
}

/**
 * The asks (listed ones unless all; all adds the archive's), oldest first.
 */
export function listAsks(dir: string, { all = false }: { all?: boolean } = {}): Ask[] {
  return storeFor(dir)
    .list({ archived: all })
    .map(asRead)
    .filter((a) => all || isListed(a));
}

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
 */
export function answerAsk(
  dir: string,
  id: string,
  reply: string,
  { now, lockWaitMs, settled, by }: WriteOpts & { settled?: boolean; by?: string | null } = {},
): Ask {
  const text = String(reply ?? "").trim();
  return storeFor(dir).change(
    id,
    (ask: Ask) => {
      if (ask.kind !== "question")
        throw new AskError(`${id} is a report: it can't be answered (dismiss it with --done)`);
      if (ask.defaulted && ask.skeptic?.verdict === "decide")
        throw new AskError(
          `${id} was decided by a skeptic: it took "${ask.answer}" (${ask.skeptic.why}), and its session has acted on it, so it can't be answered now. Tell that session if you disagree; dismiss it with ${toolCmd.prd} asks --done ${id}`,
        );
      if (ask.defaulted)
        throw new AskError(
          `${id} was decided for you: it took "${ask.answer}" at ${clock(ask.answeredAt)} after no answer, and its session has acted on it, so it can't be answered now. Tell that session if you disagree; dismiss it with ${toolCmd.prd} asks --done ${id}`,
        );
      if (ask.answeredAt) throw new AskError(`${id} is already answered: ${ask.answer}`);
      if (ask.doneAt) throw new AskError(`${id} was dismissed`);
      if (!text) throw new AskError("an answer needs a number or some text");
      const answer =
        /^\d+$/.test(text) && ask.options[Number(text) - 1] != null ? ask.options[Number(text) - 1] : text;
      // A card and a question that won't default are always the user's: one filed before the
      // mark existed may carry none.
      if (settled && (needsUser(ask) || ask.card === true || ask.defaults === false))
        throw new AskError(
          `${id} ${needsUser(ask) ? "is marked as needing the user" : ask.card === true ? "is a card" : "waits for the user"}: it can't be settled; ${relayStep(id, by)}`,
        );
      return { ...ask, answer, answeredAt: nowIso(now), ...(settled ? { settled: true } : {}) };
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

/** Settle every due ask in dir; returns the asks it defaulted. A busy one is left for next time. */
export function settleDue(dir: string, { now }: { now?: number } = {}): Ask[] {
  const at = now ?? Date.now();
  const settled: Ask[] = [];
  for (const a of listAsks(dir)) {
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

/**
 * Whether the tidy expires a report: one not dismissed, filed more than days ago or on a topic
 * in doneTopics (never UPSTREAM_TOPIC's). Pure.
 */
export const isExpired = (
  ask: Ask,
  now: number = Date.now(),
  days: number = REPORT_DAYS,
  doneTopics: Set<string> = new Set(),
): boolean =>
  ask.kind === "report" &&
  !ask.doneAt &&
  (now - Date.parse(ask.askedAt) > days * DAY_MS ||
    (ask.topic !== UPSTREAM_TOPIC && doneTopics.has(ask.topic)));

/** A landing report: an orchestrator's (a `prd-` session's) report that its wave landed. Pure. */
export const isLandingReport = (ask: Ask): boolean =>
  ask.kind === "report" && kindOfName(ask.session ?? "") === "prd" && /\blanded\b/i.test(ask.text ?? "");

/**
 * The landing commit a landing report names: the first hash (7 to 40 hex digits, at least one
 * a letter, so a CI run or PR number isn't taken) after its "landed"; null when it names none.
 * Pure.
 */
export function landingCommitOf(ask: Ask): string | null {
  if (!isLandingReport(ask)) return null;
  const text = ask.text.slice(ask.text.search(/\blanded\b/i));
  return /\b(?=[0-9]*[a-f])[0-9a-f]{7,40}\b/i.exec(text)?.[0].toLowerCase() ?? null;
}

/**
 * Whether the tidy retires a landing report because its wave is in the trunk: the commit it
 * names is landed (`landed(sha)`, the caller's ancestor check), or, naming none, it is over
 * STALE_MS old and its topic is in settledTopics (its row done or idle). Never a question, a
 * dismissed ask or a report that isn't a landing's. Pure (but for `landed`).
 */
export function isLandedReport(
  ask: Ask,
  now: number = Date.now(),
  {
    landed = () => false,
    settledTopics = new Set(),
  }: { landed?: (sha: string) => boolean; settledTopics?: Set<string> } = {},
): boolean {
  if (ask.doneAt || !isLandingReport(ask)) return false;
  const sha = landingCommitOf(ask);
  if (sha) return landed(sha) === true;
  return now - Date.parse(ask.askedAt) > STALE_MS && settledTopics.has(ask.topic);
}

/**
 * Whether a landing report the state has moved past (RISA-1502): one naming no commit (a PR
 * number only, so the trunk check can't place it), not dismissed, whose topic has a later
 * landing report (by `askedAt`) among ASKS. Never a question or a report that isn't a
 * landing's. Pure.
 */
export function supersededLanding(ask: Ask, asks: Ask[]): boolean {
  if (ask.doneAt || !isLandingReport(ask) || landingCommitOf(ask)) return false;
  const at = Date.parse(ask.askedAt);
  return asks.some(
    (o) => o.id !== ask.id && o.topic === ask.topic && isLandingReport(o) && Date.parse(o.askedAt) > at,
  );
}

/** A report the tidy command files (commands/tidy-cli.ts main: topic and session `tidy`), not the cleanup agent's (no session `tidy`). Pure. */
export const isTidyReport = (ask: Ask): boolean =>
  ask.kind === "report" && ask.topic === "tidy" && ask.session === "tidy";

/**
 * Whether a later tidy report supersedes ASK (RISA-2112): an open report the tidy command filed
 * (isTidyReport) with a later one (by `askedAt`) from the same `machine` among ASKS. Never a
 * question, a dismissed ask or the cleanup agent's report. Pure.
 */
export function supersededTidy(ask: Ask, asks: Ask[]): boolean {
  if (ask.doneAt || !isTidyReport(ask)) return false;
  const at = Date.parse(ask.askedAt);
  const machine = ask.machine ?? null;
  return asks.some(
    (o) =>
      o.id !== ask.id && isTidyReport(o) && (o.machine ?? null) === machine && Date.parse(o.askedAt) > at,
  );
}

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

/**
 * Why the state has moved past a report (RISA-1703), as the tidy judges it (expireReports: isExpired,
 * isLandedReport, supersededLanding and supersededTidy over ASKS), or null when it hasn't (and for a question). No
 * rule of its own: the review (`asks --full`, `--show`) leaves these out. Pure (but for `landed`).
 */
export function movedPastWhy(
  ask: Ask,
  asks: Ask[],
  {
    now = Date.now(),
    days = REPORT_DAYS,
    doneTopics = new Set(),
    landed,
    settledTopics,
  }: { now?: number; days?: number } & TopicFacts = {},
): string | null {
  if (ask.kind !== "report" || ask.doneAt) return null;
  if (isExpired(ask, now, days, doneTopics)) return "expired (old, or on a done topic)";
  if (isLandedReport(ask, now, { landed, settledTopics })) return "its wave is in the trunk";
  if (supersededLanding(ask, asks)) return "a later landing report on its topic supersedes it";
  if (supersededTidy(ask, asks)) return "a later tidy report supersedes it";
  return null;
}

/** The topic of a report about an upstream fault: no registry row, so it retires by age only. */
export const UPSTREAM_TOPIC = "upstream";

/**
 * The done topics the tidy retires reports on: ROWS flagged `done` (or a `prd list` row in
 * state `done`) and every ARCHIVED row (`prd list` leaves them out); never UPSTREAM_TOPIC. Pure.
 */
export function doneTopicsOf(
  rows: { topic: string; flags?: string[]; state?: string }[],
  archived: { topic: string }[] = [],
): Set<string> {
  const done = rows.filter((r) => r.state === "done" || r.flags?.includes("done"));
  const topics = new Set([...done, ...archived].map((r) => r.topic));
  topics.delete(UPSTREAM_TOPIC);
  return topics;
}

/**
 * Whether the tidy archives an ask: not listed (isListed), and its latest of `answeredAt`
 * and `doneAt` more than days ago. Pure.
 */
export const isArchivable = (ask: Ask, now: number = Date.now(), days: number = ARCHIVE_DAYS): boolean => {
  if (isListed(ask)) return false;
  const last = Math.max(
    ...[ask.answeredAt, ask.doneAt].map((t) => Date.parse(t ?? "")).filter((t) => !Number.isNaN(t)),
  );
  return Number.isFinite(last) && now - last > days * DAY_MS;
};

/** The report sameStandingReport looks for. */
type StandingReport = { topic: string; session: string | null; text: string };
/** What the tidy retires reports on (tidyFacts gives them). */
type TopicFacts = {
  doneTopics?: Set<string>;
  landed?: (sha: string) => boolean;
  settledTopics?: Set<string>;
};

/** sameStandingReport over DIR's folder (not its archive). */
export const standingReportIn = (dir: string, report: StandingReport) =>
  sameStandingReport(folderAsks(dir), report);

/**
 * Under each ask's lock (a short wait), re-read it from the folder and, when `due` still
 * holds, write what `write` returns (the store's change); a busy or gone one is left for the
 * next tidy. ASKS are the folder's asks, read once. Returns what each write wrote.
 */
const tidyEach = (
  dir: string,
  asks: Ask[],
  due: (ask: Ask) => boolean,
  write: (ask: Ask) => Ask,
  lockWaitMs: number,
): Ask[] => {
  const store = storeFor(dir);
  const done: Ask[] = [];
  for (const a of asks) {
    if (!due(a)) continue;
    try {
      const r = store.change(a.id, (fresh: Ask) => (due(fresh) ? write(fresh) : null), { lockWaitMs });
      if (r) done.push(r);
    } catch (e) {
      if (!(e instanceof AskError)) throw e;
    }
  }
  return done;
};

/** The asks in DIR's folder (not its archive), by number: one list from the store. */
const folderAsks = (dir: string): Ask[] =>
  storeFor(dir)
    .list()
    .filter((s) => !s.archived)
    .map((s) => s.ask);

/**
 * Under the ask's lock (the store's change), WRITE(ask) gives the ask to write, or null to
 * leave it. Returns { written, ask }: the ask written, else the one read.
 */
const changeAsk = (
  dir: string,
  id: string,
  write: (ask: Ask) => Ask | null,
  lockWaitMs?: number,
): { written: boolean; ask: Ask } => {
  let read: Ask | undefined;
  const written = storeFor(dir).change(id, (a: Ask) => ((read = a), write(a)), { lockWaitMs });
  return { written: written != null, ask: written ?? read };
};

/**
 * Expire each report filed more than days ago, or on a topic in doneTopics (isExpired), and
 * each landing report whose wave is in the trunk (isLandedReport, over landed and
 * settledTopics) or that a later landing report on its topic supersedes (supersededLanding,
 * over the folder's asks, read once; both marked `landed: true` too), and each tidy report a later
 * one supersedes (supersededTidy, no `landed` mark): dismissed with `doneAt` and `expired: true`,
 * under its lock. Returns the expired asks.
 */
export function expireReports(
  dir: string,
  {
    now,
    days = REPORT_DAYS,
    doneTopics = new Set(),
    lockWaitMs = TIDY_LOCK_WAIT_MS,
    landed = () => false,
    settledTopics = new Set(),
  }: { now?: number; days?: number; lockWaitMs?: number } & TopicFacts = {},
): Ask[] {
  const at = now ?? Date.now();
  const folder = folderAsks(dir);
  const inTrunk = (a: Ask) =>
    isLandedReport(a, at, { landed, settledTopics }) || supersededLanding(a, folder);
  return tidyEach(
    dir,
    folder,
    (a: Ask) => isExpired(a, at, days, doneTopics) || inTrunk(a) || supersededTidy(a, folder),
    (a: Ask) => ({
      ...a,
      doneAt: nowIso(at),
      expired: true,
      ...(!isExpired(a, at, days, doneTopics) && inTrunk(a) ? { landed: true } : {}),
    }),
    lockWaitMs,
  );
}

/**
 * Move each archivable ask (isArchivable) to `<dir>/archive/<id>.json`, one rename under its
 * lock. Returns the archived asks (as they were).
 */
export function archiveAsks(
  dir: string,
  { now, days = ARCHIVE_DAYS, lockWaitMs = TIDY_LOCK_WAIT_MS }: WriteOpts & { days?: number } = {},
): Ask[] {
  const at = now ?? Date.now();
  const due = (a: Ask) => isArchivable(a, at, days);
  const ids = folderAsks(dir)
    .filter(due)
    .map((a) => a.id);
  return storeFor(dir).archive(ids, at, { lockWaitMs, still: due });
}

/**
 * The safety net: mark each unmarked question whose relay is overdue (relayOverdue, relayMin
 * minutes) as needing the user, under its lock (re-checked inside the change; a held lock
 * skips it until the next tidy). Returns the marked ids.
 */
export function markOverdue(
  dir: string,
  { now, relayMin = RELAY_MIN, lockWaitMs = TIDY_LOCK_WAIT_MS }: WriteOpts & { relayMin?: number } = {},
): string[] {
  const at = now ?? Date.now();
  const due = (a: Ask) => a.kind === "question" && !needsUser(a) && relayOverdue(a, at, relayMin);
  return tidyEach(dir, folderAsks(dir), due, (a: Ask) => ({ ...a, ...markNeedsUser(a, at) }), lockWaitMs).map(
    (a: Ask): string => a.id,
  );
}

/**
 * The tidy: expire the old reports, those on a done topic (doneTopics, doneTopicsOf) and the
 * landing reports whose wave is in the trunk (landed, settledTopics: isLandedReport), then
 * archive what is no longer listed, and mark each question whose relay is overdue as needing
 * the user (markOverdue, relayMin minutes). Returns { expired, archived } (the asks) and
 * marked (the ids marked). An expired report is archived archiveDays after it expired.
 */
export function tidyAsks(
  dir: string,
  {
    now,
    reportDays = REPORT_DAYS,
    archiveDays = ARCHIVE_DAYS,
    doneTopics = new Set(),
    lockWaitMs = TIDY_LOCK_WAIT_MS,
    landed,
    settledTopics,
    relayMin = RELAY_MIN,
  }: WriteOpts & { reportDays?: number; archiveDays?: number; relayMin?: number } & TopicFacts = {},
): { expired: Ask[]; archived: Ask[]; marked: string[] } {
  const at = now ?? Date.now();
  const expired = expireReports(dir, {
    now: at,
    days: reportDays,
    doneTopics,
    lockWaitMs,
    landed,
    settledTopics,
  });
  const archived = archiveAsks(dir, { now: at, days: archiveDays, lockWaitMs });
  const marked = markOverdue(dir, { now: at, relayMin, lockWaitMs });
  return { expired, archived, marked };
}

/**
 * What `asks --tidy` retires reports on, from MAIN: doneTopics (asks.ts doneTopicsOf: the
 * registry rows flagged done and the archive's rows), settledTopics (those and the rows the
 * registry's stateOf calls idle: standing, no prd worktree, no triaged item) and landed (a
 * commit is an ancestor of the local trunk or its origin copy). The backlog is read
 * in-process through its home with no fetch, as the bye check reads it; a missing or
 * unreadable backlog gives no topics, and a commit git can't place is not landed.
 * Moved here from asks/ask.ts (importing it runs its CLI) so the watchdog runs the same tidy;
 * CONFIG (else the loaded one) names the trunk, the prd prefix and the backlog's home.
 * MAIN: the project's main checkout.
 */
export async function tidyFacts(
  main: string,
  { config = loadConfig().config }: { config?: Record<string, any> } = {},
): Promise<{ doneTopics: Set<string>; settledTopics: Set<string>; landed: (sha: string) => boolean }> {
  const trunk = config.branches.trunk;
  const git = (args: string[]): string =>
    execFileSync("git", ["-C", main, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const seen = new Map<string, boolean>();
  const landed = (sha: string): boolean => {
    if (!seen.has(sha))
      seen.set(
        sha,
        [trunk, `origin/${trunk}`].some((ref) => {
          try {
            git(["merge-base", "--is-ancestor", sha, ref]);
            return true;
          } catch {
            return false;
          }
        }),
      );
    return seen.get(sha) === true;
  };
  try {
    const reg = await import("../../backlog/registry.ts");
    const { parse: parseBacklog } = await import("../../backlog/format.ts");
    const checks = await import("../../backlog/registry-checks.ts");
    const { backlogText, archiveText } = await import("../../backlog/backlog-home.ts");
    const text = backlogText(config, main, { fetch: false });
    const parsed = text === null ? null : reg.parseRegistry(text);
    const rows = parsed?.format === "new" ? parsed.rows : [];
    const doneTopics = doneTopicsOf(
      rows,
      checks.archivedRowsOf(archiveText(config, main, { fetch: false }) ?? ""),
    );
    const prd = config.branches.prefixes.prd;
    let worktrees = new Set<string>();
    try {
      worktrees = new Set(
        [...git(["worktree", "list", "--porcelain"]).matchAll(/^branch refs\/heads\/(.+)$/gm)]
          .map((m: RegExpMatchArray) => m[1])
          .filter((b: string) => b.startsWith(prd))
          .map((b: string) => b.slice(prd.length)),
      );
    } catch {
      // no git: no worktrees
    }
    const waiting = new Map<string, number>();
    try {
      for (const i of parseBacklog(text ?? "", { lenient: true }).items)
        if (i.prd && i.status === "triaged") waiting.set(i.prd, (waiting.get(i.prd) ?? 0) + 1);
    } catch {
      // no items section: none waiting
    }
    const idle = rows.filter((r) => reg.stateOf(r, { plans: new Set(), worktrees, waiting }) === "idle");
    return { doneTopics, settledTopics: new Set([...doneTopics, ...idle.map((r) => r.topic)]), landed };
  } catch {
    return { doneTopics: new Set<string>(), settledTopics: new Set<string>(), landed }; // no backlog (or no backlog/ beside loops/)
  }
}

/**
 * The asks the dispatcher pushes now: open questions and notices with `push: "dispatcher"` and
 * no `pushedAt`, filed on this machine (fromHere: the filing machine's dispatcher pushes it),
 * oldest first.
 */
export const toPush = (asks: Ask[], { machine = thisMachine() }: { machine?: string } = {}): Ask[] =>
  asks
    .filter((a) => a.push === "dispatcher" && !a.pushedAt && awaitsUser(a) && fromHere(a, machine))
    .sort(
      (x, y) =>
        Date.parse(x.askedAt) - Date.parse(y.askedAt) || Number(x.id.slice(1)) - Number(y.id.slice(1)),
    );

/**
 * Record that an ask was pushed (`pushedAt`), under its lock, a notice dismissed with it
 * (`doneAt`), a question marked as needing the user (markNeedsUser) and, told for the first
 * time, its default moved (toldAt); returns the ask.
 */
export function markPushed(
  dir: string,
  id: string,
  at: number,
  { lockWaitMs }: { lockWaitMs?: number } = {},
): Ask {
  return storeFor(dir).change(
    id,
    (a: Ask) => {
      const told = a.kind === "report" && a.notice === true && !a.doneAt ? { doneAt: nowIso(at) } : {};
      const mark = a.kind === "question" ? markNeedsUser(a, at) : {};
      return { ...toldAt(a, at), pushedAt: nowIso(at), ...told, ...mark };
    },
    { lockWaitMs },
  );
}

/** Gives an open question nobody is to push (`push` null) to the dispatcher's push step. */
export function queuePush(dir: string, id: string): void {
  changeAsk(dir, id, (a) => (awaitsUser(a) && !a.push && !a.pushedAt ? { ...a, push: "dispatcher" } : null));
}

/** How long a go-between has to relay a question before its asker pushes it (RISA_ASK_RELAY_MIN). */
export const RELAY_MIN = 10;
/** How recently the user typed to the go-between to count as there (RISA_ASK_IDLE_MIN). */
export const IDLE_MIN = 10;
/** The line a filing prints in place of the push line while a go-between is live. */
export const RELAY_LINE = "The backlog session relays it to the user: send no PushNotification.";

/** Whether a go-between is live: the main backlog session's record (`backlog`, kind backlog). Pure. */
export const goBetweenLive = (facts: AskFacts = {}): boolean =>
  (facts.sessions ?? []).some((s) => s.name === "backlog" && s.kind === "backlog" && s.live);

/** How long a stall question is held for a live tender, in minutes (RISA_TENDER_MIN). */
export const TENDER_MIN = 30;
/** The session whose questions a live tender takes first: the dispatcher's stall session. */
export const TENDER_ASKER = "dispatch-stuck";
/** The line a filing prints in place of the push line when the tender takes the question. */
export const TENDER_LINE = "The tender takes it: send no PushNotification.";

/** Whether a tender is live: a live record named `tender`, kind `tender`. Pure. */
export const tenderLive = (facts: AskFacts = {}): boolean =>
  (facts.sessions ?? []).some((s) => s.name === "tender" && s.kind === "tender" && s.live);

/**
 * Whether a question is held for the tender: it has `for: "tender"`, a tender is live
 * (tenderLive) and it is under tenderMin minutes old. Pure.
 */
export const heldForTender = (
  ask: Ask,
  facts: AskFacts = {},
  now: number = Date.now(),
  tenderMin: number = TENDER_MIN,
): boolean => ask.for === "tender" && tenderLive(facts) && now - Date.parse(ask.askedAt) < tenderMin * 60_000;

/** How long a held question waits for each holder, in minutes (heldFor). */
type HoldMins = { tenderMin?: number; coordinatorMin?: number };
/** The go-between's list (relayPlan). */
export type RelayPlan = { questions: Ask[]; reports: Ask[] };

/** How long a question the tender handed on is held for a live coordinator, in minutes (RISA_COORDINATOR_MIN). */
export const COORDINATOR_MIN = 15;

/** When a `for: "coordinator"` question was handed on: its `handedAt`, else (none, or unreadable) its `askedAt`. */
const handedAtOf = (ask: Ask): number => {
  const at = Date.parse(ask.handedAt ?? "");
  return Number.isNaN(at) ? Date.parse(ask.askedAt) : at;
};

/**
 * Whether a question is held, for either holder: for the tender (heldForTender), or with
 * `for: "coordinator"` while a coordinator is live (coordinatorLive) and under
 * coordinatorMin minutes since it was handed on (`handedAt`, else `askedAt`). Pure.
 */
export const heldFor = (
  ask: Ask,
  facts: AskFacts = {},
  now: number = Date.now(),
  { tenderMin = TENDER_MIN, coordinatorMin = COORDINATOR_MIN }: HoldMins = {},
): boolean =>
  heldForTender(ask, facts, now, tenderMin) ||
  (ask.for === "coordinator" && coordinatorLive(facts) && now - handedAtOf(ask) < coordinatorMin * 60_000);

/**
 * When a question reaches the go-between: when it was filed, a `for: "tender"` one's window's
 * end, or a `for: "coordinator"` one's (handedAt, else askedAt, plus coordinatorMin). Pure.
 */
export const relayFrom = (
  ask: Ask,
  tenderMin: number = TENDER_MIN,
  coordinatorMin: number = COORDINATOR_MIN,
): number =>
  ask.for === "coordinator"
    ? handedAtOf(ask) + coordinatorMin * 60_000
    : Date.parse(ask.askedAt) + (ask.for === "tender" ? tenderMin * 60_000 : 0);

/**
 * Whether a question's relay is overdue: it awaits an answer (or is an open notice), a go-between took it
 * (`push: "go-between"`), nobody relayed or pushed it, and relayMin minutes have passed
 * since it was filed (a held one: since its window's end, relayFrom). Pure.
 */
export const relayOverdue = (
  ask: Ask,
  now: number = Date.now(),
  relayMin: number = RELAY_MIN,
  tenderMin: number = TENDER_MIN,
  coordinatorMin: number = COORDINATOR_MIN,
): boolean =>
  awaitsUser(ask) &&
  ask.push === "go-between" &&
  !ask.relayedAt &&
  !ask.pushedAt &&
  now - relayFrom(ask, tenderMin, coordinatorMin) >= relayMin * 60_000;

/**
 * The go-between's list: the awaiting questions not yet relayed and not held (heldFor: for
 * the tender, tenderMin minutes; for the coordinator, coordinatorMin), ranked (rankAsks), each
 * with `needsUser` (its needs-you mark, true or false), `push` (true only when its urgency is now, a go-between took it with no push yet,
 * and the user isn't active: no `facts.promptAt` within idleMin minutes) and `pushLine`
 * (the `Now send a PushNotification: …` line `ask` would have printed, label(ask) first,
 * on a pushable one; else null), its default's time as if told now (toldAt), in the question
 * and its pushLine alike: the one markRelayed then stores; then the listed reports, oldest first, as a digest. Pure.
 * Another machine's ask is ranked as a live, attended asker's (rankAsks).
 */
export function relayPlan(
  asks: Ask[],
  facts: AskFacts & { promptAt?: string | null } = {},
  now: number = Date.now(),
  {
    idleMin = IDLE_MIN,
    tenderMin = TENDER_MIN,
    coordinatorMin = COORDINATOR_MIN,
    label = () => "",
    machine = thisMachine(),
  }: HoldMins & { idleMin?: number; label?: (ask: Ask) => string; machine?: string } = {},
): RelayPlan {
  const prompt = Date.parse(facts.promptAt ?? "");
  const active = !Number.isNaN(prompt) && now - prompt < idleMin * 60_000;
  const ranked = rankAsks(asks, facts, { machine });
  const questions = ranked
    .filter((a) => awaitsUser(a) && !a.relayedAt && !heldFor(a, facts, now, { tenderMin, coordinatorMin }))
    .map((filed) => {
      const a = toldAt(filed, now);
      const push =
        (a.urgency === "now" || openNotice(a)) && a.push === "go-between" && !a.pushedAt && !active;
      return {
        ...a,
        needsUser: needsUser(a),
        push,
        pushLine: push ? `Now send a PushNotification: ${pushText(a, label(a))}` : null,
      };
    });
  const reports = ranked
    .filter((a) => a.kind === "report" && isListed(a) && !openNotice(a))
    .map((a) => (isStale(a, now) ? { ...a, stale: true } : a));
  return { questions, reports };
}

/** Whether a report is over a day old (STALE_MS): the go-between re-checks it before passing it on. */
const isStale = (ask: Ask, now: number): boolean => now - Date.parse(ask.askedAt) > STALE_MS;

/**
 * `asks --relay`'s text: each question in full with its urgency, reasons and push; then the
 * reports as one count line, or (withReports: `--relay --reports`) as the digest.
 */
export function formatRelay(
  { questions, reports }: RelayPlan,
  now: number = Date.now(),
  { reports: withReports = false }: { reports?: boolean } = {},
): string {
  if (!questions.length && !reports.length) return "Nothing to relay.";
  const parts = questions.map((a) => {
    const why = a.reasons.length ? ` (${a.reasons.join("; ")})` : "";
    const lines = [
      `${a.id}  ${a.topic}  ${age(a.askedAt, now)} ago${a.session ? `, ${a.session}` : ""}, ${a.urgency ? `blocks ${a.urgency}` : "notice"}${why}, push ${a.push ? "yes" : "no"}`,
    ];
    if (a.defaults) lines[0] += `, ${countdown(a, now)}`;
    if (needsUser(a)) lines[0] += ", needs you";
    for (const l of a.text.trim().split("\n")) lines.push(`    ${l}`);
    a.options.forEach((o: string, i: number) =>
      lines.push(`    ${i + 1}. ${o}${o === a.recommended ? "  (recommended)" : ""}`),
    );
    if (a.pushLine) lines.push(`    ${a.pushLine}`);
    return lines.join("\n");
  });
  if (reports.length && !withReports) {
    const stale = reports.filter((r) => r.stale || isStale(r, now)).length;
    parts.push(
      `reports: ${reports.length} (${stale} stale): ${toolCmd.prd} asks --relay --reports to read them`,
    );
  } else if (reports.length)
    parts.push(
      [
        `REPORTS (${reports.length}; a digest, never pushed)`,
        ...reports.map(
          (r) =>
            `${r.id}  ${r.topic}  ${age(r.askedAt, now)} ago${r.stale || isStale(r, now) ? ", stale: re-check before passing on" : ""}: ${shorten(r.text, 160)}`,
        ),
      ].join("\n"),
    );
  return parts.join("\n\n");
}

/**
 * Mark a question relayed (`relayedAt`) and needing the user (markNeedsUser), under its lock, and pushed (`pushedAt`, through
 * markPushed) when the go-between pushed it too; returns the ask. A notice relayed is told,
 * so dismissed (`doneAt`) as well; any other report is refused. A question told for the first
 * time has its default moved (toldAt).
 */
export function markRelayed(
  dir: string,
  id: string,
  { pushed = false, now, lockWaitMs }: WriteOpts & { pushed?: boolean } = {},
): Ask {
  const at = now ?? Date.now();
  let ask: Ask = storeFor(dir).change(
    id,
    (a: Ask) => {
      if (a.kind !== "question" && a.notice !== true)
        throw new AskError(`${id} is a report: there's nothing to relay`);
      const told = a.kind === "report" && !a.doneAt ? { doneAt: nowIso(at) } : {};
      const mark = a.kind === "question" ? markNeedsUser(a, at) : {};
      return { ...toldAt(a, at), relayedAt: a.relayedAt ?? nowIso(at), ...told, ...mark };
    },
    { lockWaitMs },
  );
  if (pushed && !ask.pushedAt) ask = markPushed(dir, id, at, { lockWaitMs });
  return ask;
}

/**
 * The asker's own push after an overdue relay: under the lock, while the relay is still
 * overdue, sets `push: "asker"` and `pushedAt`, moves its default (toldAt) and marks it needing the user. Returns { pushed, ask } (pushed false
 * when it was relayed, pushed or answered meanwhile).
 */
export function markAskerPush(
  dir: string,
  id: string,
  {
    now,
    relayMin = RELAY_MIN,
    tenderMin = TENDER_MIN,
    coordinatorMin = COORDINATOR_MIN,
    lockWaitMs,
  }: WriteOpts & HoldMins & { relayMin?: number } = {},
): { pushed: boolean; ask: Ask } {
  const at = now ?? Date.now();
  const { written, ask } = changeAsk(
    dir,
    id,
    (a) =>
      relayOverdue(a, at, relayMin, tenderMin, coordinatorMin)
        ? { ...toldAt(a, at), push: "asker", pushedAt: nowIso(at), ...markNeedsUser(a, at) }
        : null,
    lockWaitMs,
  );
  return { pushed: written, ask };
}

/**
 * The questions the dispatcher pushes in the go-between's place: awaiting ones with
 * `push: "go-between"`, no `relayedAt` and no `pushedAt`, whose relay is overdue
 * (relayOverdue, relayMin minutes) or whose go-between has gone (goBetweenLive false), and
 * whose asker can't push it: the dispatcher's own (DISPATCHER_SESSIONS), a headless
 * session's, or an ended one's (its record not live, or no record). A live tab asker
 * pushes its own (`ask --wait`'s exit 76). A held question (heldFor: for the tender or the
 * coordinator) is left out, and so is another machine's ask (fromHere): its asker counts as a
 * live, attended one, and the filing machine's dispatcher hands it on. Pure; oldest first, as
 * the asks come.
 */
export function fallbackPushes(
  asks: Ask[],
  facts: AskFacts = {},
  now: number = Date.now(),
  {
    relayMin = RELAY_MIN,
    tenderMin = TENDER_MIN,
    coordinatorMin = COORDINATOR_MIN,
    machine = thisMachine(),
  }: HoldMins & { relayMin?: number; machine?: string } = {},
): Ask[] {
  const live = goBetweenLive(facts);
  const sessions = new Map((facts.sessions ?? []).map((s) => [s.name, s]));
  return asks.filter((a) => {
    if (!awaitsUser(a) || a.push !== "go-between" || a.relayedAt || a.pushedAt) return false;
    if (!fromHere(a, machine)) return false;
    if (heldFor(a, facts, now, { tenderMin, coordinatorMin })) return false;
    if (live && !relayOverdue(a, now, relayMin, tenderMin, coordinatorMin)) return false;
    if (DISPATCHER_SESSIONS.includes(a.session)) return true;
    const s = a.session ? sessions.get(a.session) : undefined;
    return !s?.live || s.headless === true;
  });
}

/**
 * Hand a question back to the dispatcher (`push: "dispatcher"`), under its lock, while it
 * still awaits an answer with `push: "go-between"` and nobody relayed or pushed it.
 * Returns { handed, ask }.
 */
export function handToDispatcher(
  dir: string,
  id: string,
  { lockWaitMs }: { lockWaitMs?: number } = {},
): { handed: boolean; ask: Ask } {
  const { written, ask } = changeAsk(
    dir,
    id,
    (a) =>
      !awaitsUser(a) || a.push !== "go-between" || a.relayedAt || a.pushedAt
        ? null
        : { ...a, push: "dispatcher" },
    lockWaitMs,
  );
  return { handed: written, ask };
}

/**
 * Hand a question the tender holds to the coordinator (`asks --to-coordinator`): under its
 * lock, an ask that still awaits an answer with `for: "tender"` gets `for: "coordinator"`
 * and `handedAt` (now). Returns { handed, ask } (handed false, the ask untouched, for
 * anything else: answered, dismissed, no `for`, already the coordinator's).
 */
export function handToCoordinator(
  dir: string,
  id: string,
  { now, lockWaitMs }: WriteOpts = {},
): { handed: boolean; ask: Ask } {
  const at = now ?? Date.now();
  const { written, ask } = changeAsk(
    dir,
    id,
    (a) =>
      !awaitsAnswer(a) || a.for !== "tender" ? null : { ...a, for: "coordinator", handedAt: nowIso(at) },
    lockWaitMs,
  );
  return { handed: written, ask };
}

/**
 * Hand a held question (the tender's or the coordinator's) to the user (`asks --to-user`): under its lock, drops
 * `for` while it still awaits an answer, so the next relay or fallback takes it at once, and
 * marks it needing the user (markNeedsUser).
 * Returns { handed, ask } (handed false when it has no `for` or is answered or dismissed).
 */
export function handToUser(
  dir: string,
  id: string,
  { now, lockWaitMs }: WriteOpts = {},
): { handed: boolean; ask: Ask } {
  const at = now ?? Date.now();
  const { written, ask } = changeAsk(
    dir,
    id,
    (a) => {
      if (!awaitsAnswer(a) || a.for == null) return null;
      const { for: _gone, ...rest } = a;
      return { ...rest, ...markNeedsUser(a, at) };
    },
    lockWaitMs,
  );
  return { handed: written, ask };
}

/** The push line `ask` prints for a question (after the session's LABEL): topic, text and any default's time. */
export const pushText = (ask: Ask, label: string = ""): string =>
  `${label}${ask.topic}: ${shorten(ask.text, 120)}` +
  (ask.defaults
    ? ` (takes "${shorten(ask.recommended, 40)}" at ${clock(ask.defaultAt)} unless answered)`
    : "");

/** Dismiss an ask (a read report, a question no longer needed); returns the ask. */
export function dismissAsk(dir: string, id: string, { now, lockWaitMs }: WriteOpts = {}): Ask {
  return storeFor(dir).change(
    id,
    (ask: Ask) => {
      if (ask.doneAt) throw new AskError(`${id} was already dismissed`);
      return { ...ask, doneAt: nowIso(now) };
    },
    { lockWaitMs },
  );
}

/** "45s", "12m", "3h", "2d" since iso */
export function age(iso: string | null | undefined, now: number = Date.now()): string {
  return span(now - Date.parse(iso ?? ""));
}

/** A length of time, ms: "45s", "12m", "3h", "2d" (never negative). */
export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/** One line of at most max characters (whitespace folded, an ellipsis when cut). */
export function shorten(text: string, max: number = 100): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : headOf(one, max - 1).trimEnd() + "…";
}

/** The local time of day of iso, "14:05". */
export function clock(iso: string | null | undefined): string {
  const d = new Date(Date.parse(iso ?? ""));
  if (Number.isNaN(d.getTime())) return "?";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * When an awaiting, defaulting question takes its recommendation: `takes "<a>" in 18m`, or due.
 * The time left is span's: to the nearest second, then whole minutes rounded down (29m59s
 * left reads "29m"); the clock time beside it is exact.
 */
export function countdown(ask: Ask, now: number = Date.now()): string {
  const left = Date.parse(ask.defaultAt ?? "") - now;
  return left > 0
    ? `takes "${ask.recommended}" in ${span(left)} (at ${clock(ask.defaultAt)}) unless answered`
    : `takes "${ask.recommended}": due (still answerable)`;
}

/** One line on what waits on the user (`asks --short`): open questions oldest first, then counts. */
export function formatAsksShort(asks: Ask[], now: number = Date.now()): string {
  if (!asks.length) return "No open asks.";
  const decided = asks.filter(decidedForYou).length;
  const reports = asks.filter((a) => !decidedForYou(a) && a.kind === "report").length;
  const questions = asks
    .filter((a) => !decidedForYou(a) && a.kind !== "report")
    .sort((x, y) => Date.parse(x.askedAt) - Date.parse(y.askedAt))
    .map((a) => `${a.id} ${a.topic} ${age(a.askedAt, now)}`);
  const open = questions.length
    ? `${questions.length} open question${questions.length === 1 ? "" : "s"} (${questions.join(", ")})`
    : "No open questions";
  return `${open}, ${reports} report${reports === 1 ? "" : "s"}, ${decided} decided for you.`;
}

/**
 * One ask in full, as the `asks` listing shows it: its header line, its whole text, each option
 * (the recommendation marked) and, for a defaulted one, who chose what.
 */
export function formatAsk(a: Ask, now: number = Date.now()): string {
  const who = a.session ? `, ${a.session}` : "";
  const lines = [`${a.id}  ${a.kind}  ${a.topic}  ${age(a.askedAt, now)} ago${who}`];
  // A plain `now` (the default, nothing said of it) reads as before.
  if (a.urgency && (a.urgency !== "now" || a.reasons?.length))
    lines[0] += `, blocks ${a.urgency}${a.reasons?.length ? ` (${a.reasons.join("; ")})` : ""}`;
  if (awaitsAnswer(a) && a.defaults) lines[0] += `, ${countdown(a, now)}`;
  if (isLateCard(a)) lines[0] += `, late answer: "${shorten(a.answer ?? "", 80)}"`;
  for (const l of a.text.trim().split("\n")) lines.push(`    ${l}`);
  (a.options ?? []).forEach((o: string, i: number) =>
    lines.push(`    ${i + 1}. ${o}${o === a.recommended ? "  (recommended)" : ""}`),
  );
  if (a.defaulted && a.skeptic?.verdict === "decide" && a.skeptic.kind === "hard")
    lines.push(
      `    → Fable chose "${a.answer}" at ${clock(a.answeredAt)}, ${age(a.answeredAt, now)} ago (HARD ${a.skeptic.trigger}, ${a.skeptic.id}): ${a.skeptic.why}`,
    );
  else if (a.defaulted && a.skeptic?.verdict === "decide")
    lines.push(
      `    → a skeptic chose "${a.answer}" at ${clock(a.answeredAt)}, ${age(a.answeredAt, now)} ago: ${a.skeptic.why}`,
    );
  else if (a.settled && !a.defaulted)
    lines.push(
      `    → a triager settled it with "${a.answer}" at ${clock(a.answeredAt)}, ${age(a.answeredAt, now)} ago`,
    );
  else if (a.defaulted)
    lines.push(
      `    → took "${a.answer}" at ${clock(a.answeredAt)}, ${age(a.answeredAt, now)} ago, unanswered`,
    );
  return lines.join("\n");
}

/**
 * The archived asks, one line each, oldest first (RISA-2333: an answered card stays readable
 * after the tidy archives it): id, kind, topic, `card` for a card, and its answer or dismissal.
 */
export function formatArchived(asks: Ask[], now: number = Date.now()): string {
  if (!asks.length) return "No archived asks.";
  const lines = asks.map((a) => {
    const end = a.answeredAt
      ? `${a.defaulted ? "took" : "answered"} ${age(a.answeredAt, now)} ago: "${shorten(a.answer ?? "", 80)}"`
      : a.doneAt
        ? `dismissed ${age(a.doneAt, now)} ago`
        : "open";
    return `${a.id}  ${a.kind}  ${a.topic}${a.card ? "  card" : ""}  ${end}`;
  });
  return [...lines, `(${toolCmd.prd} asks --show <id> prints one in full)`].join("\n");
}

/** A report asking for a hand check: one naming a to-test file or checks to run by hand. */
const TRY_BY_HAND =
  /\bto-test\b|\bto test by hand\b|\bby hand\b|\bhand[- ]checks?\b|\bmanual(ly)? (check|test)/i;
/** A report naming a risk, a skipped review or a forced landing. */
const RISKY =
  /\brisk(s|y)?\b|\bskipped (the |its |a |any )?(\w+ )?reviews?\b|\breview(s)? (was |were )?skipped\b|\bwithout (a |the )?review\b|\bforced?\b.{0,20}\bland|\bland\w*\b.{0,20}\b(by force|forced)\b|\bforce-land/i;

/** The review groups `asks --full` shows, in order: [key, heading]. */
export const REVIEW_GROUPS: [string, string][] = [
  ["needs", "NEEDS YOU"],
  ["try", "TO TRY BY HAND"],
  ["risks", "RISKS"],
  ["routine", "ROUTINE"],
];

/** Which review group an ask goes under (REVIEW_GROUPS): an open question, a hand check, a risk, else routine. Pure. */
export function reviewGroup(ask: Ask): string {
  if (awaitsAnswer(ask)) return "needs";
  const text = ask.text ?? "";
  if (ask.kind === "report" && TRY_BY_HAND.test(text)) return "try";
  if (ask.kind === "report" && RISKY.test(text)) return "risks";
  return "routine";
}

/**
 * `asks --full` (RISA-1703): the listed asks (rankAsks's order) under REVIEW_GROUPS's headings.
 * Needs you, to try by hand and risks in full (formatAsk); routine ones one line each, their
 * whole text folded onto it. LEFT is how many reports the state has moved past (left out).
 */
export function formatReview(
  asks: Ask[],
  now: number = Date.now(),
  { left = 0 }: { left?: number } = {},
): string {
  const leftLine = left
    ? `${left} report${left === 1 ? "" : "s"} left out: the state has moved past ${left === 1 ? "it" : "them"}.`
    : "None left out.";
  if (!asks.length) return `No open asks. ${leftLine}`;
  const parts = [`${asks.length} ask${asks.length === 1 ? "" : "s"} to review. ${leftLine}`];
  for (const [key, heading] of REVIEW_GROUPS) {
    const these = asks.filter((a) => reviewGroup(a) === key);
    if (!these.length) continue;
    const body =
      key === "routine"
        ? these
            .map(
              (a) => `${a.id}  ${a.topic}  ${age(a.askedAt, now)} ago: ${a.text.replace(/\s+/g, " ").trim()}`,
            )
            .join("\n")
        : these.map((a) => formatAsk(a, now)).join("\n\n");
    parts.push(`${heading} (${these.length})\n${body}`);
  }
  parts.push(
    `Dismiss this batch: ${toolCmd.prd} asks --done --shown (or a list: ${toolCmd.prd} asks --done a1,a2)`,
  );
  return parts.join("\n\n");
}

/** Where `asks --full` records the ids it showed (`asks --done --shown` reads it). */
const shownFile = (dir: string) => join(dir, ".shown.json");

/** Record IDS as the batch last shown. */
export function recordShown(dir: string, ids: string[], { now }: { now?: number } = {}): void {
  mkdirSync(dir, { recursive: true });
  const tmp = tmpName(dir);
  writeFileSync(tmp, JSON.stringify({ at: nowIso(now), ids }, null, 2) + "\n");
  renameSync(tmp, shownFile(dir));
}

/** The ids of the batch last shown, or null when none is recorded. */
export function lastShown(dir: string): string[] | null {
  try {
    const ids = JSON.parse(readFileSync(shownFile(dir), "utf8")).ids;
    return Array.isArray(ids) ? ids : null;
  } catch (e) {
    if ((e as { code?: string }).code === "ENOENT" || e instanceof SyntaxError) return null;
    throw e;
  }
}

/** Forget the batch last shown. */
export const clearShown = (dir: string): void => rmSync(shownFile(dir), { force: true });

/**
 * Dismiss each of IDS (dismissAsk, under its lock), one line each: `<id> dismissed`, or
 * `<id> not dismissed: <why>` for a missing or already-dismissed one, and the rest go on.
 */
export function dismissAsks(
  dir: string,
  ids: string[],
  { now, lockWaitMs }: WriteOpts = {},
): { lines: string[]; dismissed: string[] } {
  const lines: string[] = [];
  const dismissed: string[] = [];
  for (const id of ids) {
    try {
      dismissAsk(dir, id, { now, lockWaitMs });
      dismissed.push(id);
      lines.push(`${id} dismissed`);
    } catch (e) {
      if (!(e instanceof AskError)) throw e;
      lines.push(`${id} not dismissed: ${e.message}`);
    }
  }
  return { lines, dismissed };
}

/** Who decided a decided-for-you ask, from its record (RISA-3094): a skeptic, a triager, or no one. */
export const decidedHow = (ask: Ask): "skeptic" | "triager" | "unanswered" =>
  ask.defaulted && ask.skeptic?.verdict === "decide"
    ? "skeptic"
    : ask.settled && !ask.defaulted
      ? "triager"
      : "unanswered";

/** The DECIDED FOR YOU header's reason for each decidedHow. */
const DECIDED_WHY: Record<ReturnType<typeof decidedHow>, string> = {
  skeptic: "by a skeptic",
  triager: "settled by a triager",
  unanswered: "no answer came",
};

/**
 * An answered ask's answer, for `asks --show`; "" when formatAsk already says it (one decided
 * for you, RISA-3094) or it has no answer.
 */
export const answeredLine = (ask: Ask, now: number = Date.now()): string =>
  ask.answeredAt && !decidedForYou(ask)
    ? `\n    → answered "${ask.answer}" at ${clock(ask.answeredAt)}, ${age(ask.answeredAt, now)} ago`
    : "";

/**
 * The `asks` listing of asks (as listAsks or rankAsks returns them): open ones, then the
 * defaulted; a ranked question shows its urgency and reasons on its first line (a
 * plain `now` with no reasons, the default, says nothing).
 */
export function formatAsks(asks: Ask[], now: number = Date.now()): string {
  if (!asks.length) return "No open asks.";
  const one = (a: Ask) => formatAsk(a, now);
  const open = asks.filter((a) => !decidedForYou(a)).map(one);
  const decided = asks.filter(decidedForYou).map(one);
  const parts = [...open];
  if (decided.length) {
    const how = [...new Set(asks.filter(decidedForYou).map(decidedHow))]
      .map((k) => DECIDED_WHY[k])
      .join(", or ");
    parts.push(
      [`DECIDED FOR YOU (${how}; dismiss each once read: ${toolCmd.prd} asks --done <id>)`, ...decided].join(
        "\n\n",
      ),
    );
  }
  return parts.join("\n\n");
}
