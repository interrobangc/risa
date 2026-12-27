// The tidy of the asks (asks-relay-2; tidyAsks, run by the dispatcher's tick and `asks --tidy`, never by a
// read): a report filed more than REPORT_DAYS ago expires (isExpired; dismissed with `doneAt`
// and `expired: true`), and so does one whose topic is done (its registry row flagged `done`, or
// archived: doneTopicsOf; never UPSTREAM_TOPIC or KEPT_TOPIC, which have no row and retire by age only), and an ask no longer listed whose latest `answeredAt` or `doneAt` is
// more than ARCHIVE_DAYS old moves to `<dir>/archive/<id>.json` (isArchivable; one rename, so
// a reader sees it in one folder or the other). Nothing is deleted. Both write under the ask's
// lock with a short wait, re-reading it inside; a busy or changed ask is left for the next
// tidy. An archived ask is read-only: getAsk alone falls back to the archive (marking what it
// returns `archived: true`, not on disk), every write reads the folder only and refuses an id
// found only in the archive, and the id count reads the folder, then the archive, so no id is
// reused. relayPlan marks a report over STALE_MS old `stale` (re-check it before passing it on).
// The tidy also retires a landing report (isLandingReport: an orchestrator, by the caller's word,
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
import {
  ARCHIVE_DAYS,
  AskError,
  KEPT_TOPIC,
  REPORT_DAYS,
  UPSTREAM_TOPIC,
  markNeedsUser,
  needsUser,
  nowIso,
} from "./ask-record.ts";
import type { Ask, Owed } from "./ask-record.ts";
import { isListed } from "./ask-list.ts";
import { folderAsks } from "./asks.ts";
import { storeFor } from "./asks-store.ts";
import { RELAY_MIN, STALE_MS, relayOverdue } from "./reach.ts";

/** Whether the session named filed as an orchestrator: only its report can be a landing's. */
type FromOrchestrator = (session: string | null) => boolean;

/** A write's options: when (ms) and how long to wait for the ask's lock. */
type WriteOpts = { now?: number; lockWaitMs?: number };

/** How long the tidy waits for an ask's lock before leaving it for the next tidy. */
const TIDY_LOCK_WAIT_MS = 500;

const DAY_MS = 86_400_000;
/** The topics with no registry row of their own: a report on one retires by age only. */
const BY_AGE_ONLY = new Set([UPSTREAM_TOPIC, KEPT_TOPIC]);

/**
 * Whether the tidy expires a report: one not dismissed, filed more than days ago or on a topic
 * in doneTopics (never one of BY_AGE_ONLY). Pure.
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
    (!BY_AGE_ONLY.has(ask.topic) && doneTopics.has(ask.topic)));

/** A landing report: an orchestrator's report that its wave landed. */
export const isLandingReport = (ask: Ask, fromOrchestrator: FromOrchestrator): boolean =>
  ask.kind === "report" && fromOrchestrator(ask.session) && /\blanded\b/i.test(ask.text ?? "");

/**
 * The landing commit a landing report names: the first hash (7 to 40 hex digits, at least one
 * a letter, so a CI run or PR number isn't taken) after its "landed"; null when it names none.
 * Pure.
 */
export function landingCommitOf(ask: Ask, fromOrchestrator: FromOrchestrator): string | null {
  if (!isLandingReport(ask, fromOrchestrator)) return null;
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
  now: number,
  {
    fromOrchestrator,
    landed = () => false,
    settledTopics = new Set(),
  }: Pick<TopicFacts, "fromOrchestrator" | "landed" | "settledTopics">,
): boolean {
  if (ask.doneAt || !isLandingReport(ask, fromOrchestrator)) return false;
  const sha = landingCommitOf(ask, fromOrchestrator);
  if (sha) return landed(sha) === true;
  return now - Date.parse(ask.askedAt) > STALE_MS && settledTopics.has(ask.topic);
}

/**
 * Whether a landing report the state has moved past (RISA-1502): one naming no commit (a PR
 * number only, so the trunk check can't place it), not dismissed, whose topic has a later
 * landing report (by `askedAt`) among ASKS. Never a question or a report that isn't a
 * landing's. Pure.
 */
export function supersededLanding(ask: Ask, asks: Ask[], fromOrchestrator: FromOrchestrator): boolean {
  if (ask.doneAt || !isLandingReport(ask, fromOrchestrator) || landingCommitOf(ask, fromOrchestrator))
    return false;
  const at = Date.parse(ask.askedAt);
  return asks.some(
    (o) =>
      o.id !== ask.id &&
      o.topic === ask.topic &&
      isLandingReport(o, fromOrchestrator) &&
      Date.parse(o.askedAt) > at,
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
    fromOrchestrator,
    now = Date.now(),
    days = REPORT_DAYS,
    doneTopics = new Set(),
    landed,
    settledTopics,
  }: { now?: number; days?: number } & TopicFacts,
): string | null {
  if (ask.kind !== "report" || ask.doneAt) return null;
  if (isExpired(ask, now, days, doneTopics)) return "expired (old, or on a done topic)";
  if (isLandedReport(ask, now, { fromOrchestrator, landed, settledTopics }))
    return "its wave is in the trunk";
  if (supersededLanding(ask, asks, fromOrchestrator))
    return "a later landing report on its topic supersedes it";
  if (supersededTidy(ask, asks)) return "a later tidy report supersedes it";
  return null;
}

/**
 * The done topics the tidy retires reports on: ROWS flagged `done` (or a `prd list` row in
 * state `done`) and every ARCHIVED row (`prd list` leaves them out); never one of BY_AGE_ONLY. Pure.
 */
export function doneTopicsOf(
  rows: { topic: string; flags?: string[]; state?: string }[],
  archived: { topic: string }[] = [],
): Set<string> {
  const done = rows.filter((r) => r.state === "done" || r.flags?.includes("done"));
  return new Set([...done, ...archived].map((r) => r.topic).filter((t) => !BY_AGE_ONLY.has(t)));
}

/**
 * Whether the tidy archives an ask: not listed (isListed), and its latest of `answeredAt`
 * and `doneAt` more than days ago. A report on KEPT_TOPIC the user dismissed stays until its filer ends it: the
 * outage it tells of lasts, and the dismissal must be found for as long. Pure.
 */
export const isArchivable = (
  ask: Ask,
  owed: Owed,
  now: number = Date.now(),
  days: number = ARCHIVE_DAYS,
): boolean => {
  if (isListed(ask, owed)) return false;
  if (ask.kind === "report" && ask.topic === KEPT_TOPIC && !ask.ended && !ask.expired) return false;
  const last = Math.max(
    ...[ask.answeredAt, ask.doneAt].map((t) => Date.parse(t ?? "")).filter((t) => !Number.isNaN(t)),
  );
  return Number.isFinite(last) && now - last > days * DAY_MS;
};

/** What the tidy retires reports on (tidyFacts gives them). */
type TopicFacts = {
  fromOrchestrator: FromOrchestrator;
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
    fromOrchestrator,
    now,
    days = REPORT_DAYS,
    doneTopics = new Set(),
    lockWaitMs = TIDY_LOCK_WAIT_MS,
    landed = () => false,
    settledTopics = new Set(),
  }: { now?: number; days?: number; lockWaitMs?: number } & TopicFacts,
): Ask[] {
  const at = now ?? Date.now();
  const folder = folderAsks(dir);
  const inTrunk = (a: Ask) =>
    isLandedReport(a, at, { fromOrchestrator, landed, settledTopics }) ||
    supersededLanding(a, folder, fromOrchestrator);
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
  const due = (a: Ask) => a.kind === "question" && !needsUser(a) && relayOverdue(a, at, { relayMin });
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
    fromOrchestrator,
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
    fromOrchestrator,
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
