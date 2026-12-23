// How an ask reaches the user, and the tidy: what has not yet moved into loops/attention/ (RISA-4986,
// parts 3 and 5). The ask itself, its listing and its words are attention's.
//
// A question from a headless session (RISA-438) carries `push: "dispatcher"`: the
// session can't push it, so the dispatcher's tick does (toPush: the open ones not yet
// pushed, oldest first) and records `pushedAt` (markPushed, under the ask's lock) once
// its helper started; until then each tick tries again.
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
import { toolCmd } from "../config/config.ts";
import {
  AskError,
  DISPATCHER_SESSIONS,
  awaitsAnswer,
  changeAsk,
  clock,
  countdown,
  fromHere,
  isListed,
  markNeedsUser,
  needsUser,
  nowIso,
  openNotice,
  rankAsks,
  shorten,
  storeFor,
  toldAt,
} from "../attention/door.ts";
import type { Ask, AskFacts, Owed } from "../attention/door.ts";
import { kindOfName } from "../roles/door.ts";
import { coordinatorLive } from "../sessions/coordinator-live.ts";
import { age } from "../shared/age.ts";
import { thisMachine } from "../store/live-backend.ts";

/** A write's options: when (ms) and how long to wait for the ask's lock. */
type WriteOpts = { now?: number; lockWaitMs?: number };

/** How many days a report is listed before the tidy expires it (RISA_ASK_REPORT_DAYS). */
export const REPORT_DAYS = 2;

/** How many days after its answer or dismissal an unlisted ask moves to the archive (RISA_ASK_ARCHIVE_DAYS). */
export const ARCHIVE_DAYS = 1;

/** How old a report is before the relay marks it stale. */
export const STALE_MS = 86_400_000;

/** How long the tidy waits for an ask's lock before leaving it for the next tidy. */
const TIDY_LOCK_WAIT_MS = 500;

const DAY_MS = 86_400_000;

/** What still waits to reach the user: a question awaiting its answer, or an open notice. */
const awaitsUser = (ask: Ask): boolean => awaitsAnswer(ask) || openNotice(ask);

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
export const isArchivable = (
  ask: Ask,
  owed: Owed,
  now: number = Date.now(),
  days: number = ARCHIVE_DAYS,
): boolean => {
  if (isListed(ask, owed)) return false;
  const last = Math.max(
    ...[ask.answeredAt, ask.doneAt].map((t) => Date.parse(t ?? "")).filter((t) => !Number.isNaN(t)),
  );
  return Number.isFinite(last) && now - last > days * DAY_MS;
};

/** What the tidy retires reports on (tidyFacts gives them). */
type TopicFacts = {
  doneTopics?: Set<string>;
  landed?: (sha: string) => boolean;
  settledTopics?: Set<string>;
};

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
  {
    owed,
    now,
    days = ARCHIVE_DAYS,
    lockWaitMs = TIDY_LOCK_WAIT_MS,
  }: WriteOpts & { owed: Owed; days?: number },
): Ask[] {
  const at = now ?? Date.now();
  const due = (a: Ask) => isArchivable(a, owed, at, days);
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
 * The tidy (OWED: which answered asks are still owed a look, so stay): expire the old reports, those on a done topic (doneTopics, doneTopicsOf) and the
 * landing reports whose wave is in the trunk (landed, settledTopics: isLandedReport), then
 * archive what is no longer listed, and mark each question whose relay is overdue as needing
 * the user (markOverdue, relayMin minutes). Returns { expired, archived } (the asks) and
 * marked (the ids marked). An expired report is archived archiveDays after it expired.
 */
export function tidyAsks(
  dir: string,
  {
    owed,
    now,
    reportDays = REPORT_DAYS,
    archiveDays = ARCHIVE_DAYS,
    doneTopics = new Set(),
    lockWaitMs = TIDY_LOCK_WAIT_MS,
    landed,
    settledTopics,
    relayMin = RELAY_MIN,
  }: WriteOpts & {
    owed: Owed;
    reportDays?: number;
    archiveDays?: number;
    relayMin?: number;
  } & TopicFacts,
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
  const archived = archiveAsks(dir, { owed, now: at, days: archiveDays, lockWaitMs });
  const marked = markOverdue(dir, { now: at, relayMin, lockWaitMs });
  return { expired, archived, marked };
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
    .filter((a) => a.kind === "report" && !a.doneAt && !openNotice(a))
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
