// The asks store: questions and reports for the dev keeper, one JSON file per
// ask in a directory (`.loops/.asks/<id>.json` in the main checkout; machine
// local, untracked). `ask.mjs` is its command line (`ask`, `asks`,
// `answer`); this module only reads and writes the files it is handed.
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
// `defaultAt` (askedAt plus the wait at filing) has passed: settleAsk writes it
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
// for the coordinator while one is live (coordinator-live.mjs coordinatorLive) and it is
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
import { loadConfig, toolCmd } from "./config.mjs";
import { execFileSync } from "node:child_process";
import { coordinatorLive } from "./coordinator-live.mjs";
import {
  closeSync,
  fstatSync,
  linkSync,
  openSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

const ID_FILE = /^a(\d+)\.json$/;

/** How long a defaulting question waits for an answer, in minutes (RISA_ASK_DEFAULT_MIN). */
export const DEFAULT_WAIT_MIN = 30;
/** Whom a question can be addressed to (`for`): held for them first (heldFor). */
export const FOR = ["tender", "coordinator"];
/** The questions that never default: they take --waits. */
export const NEVER_DEFAULT =
  "money (a paid service too), data loss or a change to existing data, a live deploy (staging or production), a destructive step (deleting unmerged work, a forced push), a new dependency (AGENTS.md: the user's approval), and compliance";
/** How long answering, settling or dismissing waits for another one's lock on the same ask. */
export const LOCK_WAIT_MS = 5000;
/** The dispatcher's own sessions: code, so their questions need no skeptic (the honor system). */
export const DISPATCHER_SESSIONS = ["dispatch", "dispatch-context", "dispatch-keep", "dispatch-stuck"];
/** How blocking a question is, most first: what `ask --blocks` takes. */
export const BLOCKS = ["now", "soon", "no"];
/** A lock this old is taken over even if its holder looks alive (a reused pid). */
const LOCK_STALE_MS = 60_000;
/** How many days a report is listed before the tidy expires it (RISA_ASK_REPORT_DAYS). */
export const REPORT_DAYS = 3;
/** How many days after its answer or dismissal an unlisted ask moves to the archive (RISA_ASK_ARCHIVE_DAYS). */
export const ARCHIVE_DAYS = 1;
/** The archive folder's name, inside the asks folder. */
export const ARCHIVE = "archive";
/** How old a report is before the relay marks it stale. */
export const STALE_MS = 86_400_000;
/** How long the tidy waits for an ask's lock before leaving it for the next tidy. */
const TIDY_LOCK_WAIT_MS = 500;
const DAY_MS = 86_400_000;

export class AskError extends Error {}

const nowIso = (now) => new Date(now ?? Date.now()).toISOString();
const tmpName = (dir) => join(dir, `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);

/** @param {string} dir @returns {number[]} the numbers of the ids in dir (the folder only) */
const folderIds = (dir) => {
  let names;
  try {
    names = readdirSync(dir);
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  return names.flatMap((n) => {
    const m = ID_FILE.exec(n);
    return m ? [Number(m[1])] : [];
  });
};

/** @param {string} dir @returns {number[]} the ids in dir, then its archive (folder first: a move is seen in one) */
const idNumbers = (dir) => [...folderIds(dir), ...folderIds(join(dir, ARCHIVE))];

// An option given by its text or its 1-based number.
const pickOption = (options, value) =>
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
}) {
  if (kind !== "question" && kind !== "report") throw new AskError(`unknown kind ${kind}`);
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
  let rec = recommended ?? null;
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
  let picked = null;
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
 * @param {string} dir
 * defaults: the question may take its recommendation after waitMin minutes unanswered.
 * skeptic: the verdict it went past. chose: the option a skeptic decided (files it settled).
 * push: "dispatcher" for a headless session's question (the dispatcher pushes it), "go-between"
 * for one a live go-between relays.
 * blocks: how blocking a question is (BLOCKS; default "now"); a report has none.
 * for: "tender" for a stall question held for a live tender, "coordinator" for one the tender
 * handed on (heldFor; handToCoordinator sets it with `handedAt`).
 * notice: a report that is pushed, then dismissed (openNotice).
 * @param {{ kind: "question" | "report", topic: string, text: string, session?: string | null,
 *   options?: string[], recommended?: string | null, defaults?: boolean, waitMin?: number,
 *   skeptic?: { id: string, verdict: string, why: string, kind?: string, trigger?: string } | null,
 *   chose?: string | null, push?: "dispatcher" | "go-between" | null,
 *   blocks?: "now" | "soon" | "no" | null, for?: "tender" | "coordinator" | null, notice?: boolean,
 *   now?: number }} ask
 */
export function createAsk(
  dir,
  {
    kind,
    topic,
    text,
    session = null,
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
    now,
  },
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
  });
  const rec = valid.recommended;
  if (valid.chose != null && skeptic?.verdict !== "decide")
    throw new AskError("only a skeptic's decide files a decided question");
  mkdirSync(dir, { recursive: true });
  const at = now ?? Date.now();
  const base = {
    kind,
    session,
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
    ...(kind === "question" ? { blocks: blocks ?? "now", relayedAt: null } : {}),
  };
  const settled =
    valid.chose != null
      ? { answer: valid.chose, answeredAt: nowIso(at), defaulted: true }
      : { answer: null, answeredAt: null, defaulted: false };
  let n = Math.max(0, ...idNumbers(dir)) + 1;
  for (;;) {
    const id = `a${n}`;
    const record = { id, ...base, ...settled, doneAt: null };
    const tmp = tmpName(dir);
    writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n");
    try {
      linkSync(tmp, join(dir, `${id}.json`));
      return record;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      n++;
    } finally {
      unlinkSync(tmp);
    }
  }
}

/** The ask in one folder, or null when it has none. */
const readIn = (folder, id) => {
  if (!/^a\d+$/.test(id)) return null;
  try {
    return JSON.parse(readFileSync(join(folder, `${id}.json`), "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
};

/**
 * The ask from the folder, else from its archive (returned with `archived: true`); null when
 * there's none.
 * @param {string} dir @param {string} id @returns {any}
 */
export function getAsk(dir, id) {
  const ask = readIn(dir, id);
  if (ask) return ask;
  const old = readIn(join(dir, ARCHIVE), id);
  return old ? { ...old, archived: true } : null;
}

/** A question nobody has answered (or defaulted) and nobody dismissed. */
export const awaitsAnswer = (ask) => ask.kind === "question" && !ask.doneAt && !ask.answeredAt;

/** A notice not yet told: a report filed `notice: true`, neither pushed nor dismissed. */
export const openNotice = (ask) =>
  ask.kind === "report" && ask.notice === true && !ask.doneAt && !ask.pushedAt;

/** What still waits to reach the user: a question awaiting its answer, or an open notice. */
const awaitsUser = (ask) => awaitsAnswer(ask) || openNotice(ask);

/** Still shown to the user: an awaiting question, an undismissed report or defaulted question. */
export const isListed = (ask) =>
  !ask.doneAt && (ask.kind === "report" || !ask.answeredAt || ask.defaulted === true);

/** An awaiting question that may default and whose time has come. */
export const isDue = (ask, now = Date.now()) =>
  awaitsAnswer(ask) && ask.defaults === true && Date.parse(ask.defaultAt ?? "") <= now;

/** How blocking a question is: its `blocks`, or `now` for an older ask with none; null for a report. */
export const blocksOf = (ask) =>
  ask.kind !== "question" ? null : BLOCKS.includes(ask.blocks) ? ask.blocks : "now";

/**
 * Where the ranking's facts are, from the asks folder alone (prd.sh passes only it): the
 * sessions folder (RISA_SESSIONS_DIR, else the asks folder's sibling `.sessions`), the
 * heartbeat folder beside that (heartbeat.mjs heartbeatDirOf's rule; not imported, as
 * heartbeat.mjs imports context.mjs, which imports this), and the main checkout (the asks
 * folder's grandparent), whose config names the backlog file.
 * @param {string} asksDir @param {Record<string, string | undefined>} [env]
 * @returns {{ sessionsDir: string, heartbeatDir: string, main: string }}
 */
export function factsPaths(asksDir, env = process.env) {
  const sessionsDir = env.RISA_SESSIONS_DIR || join(dirname(asksDir), ".sessions");
  return {
    sessionsDir,
    heartbeatDir: join(dirname(sessionsDir), ".heartbeat"),
    main: dirname(dirname(asksDir)),
  };
}

/** Whether a process under PID (never PID itself) runs `ask --wait ID`. */
export function waitsUnder(
  /** @type {number} */ pid,
  /** @type {Map<number, { ppid: number, args: string }>} */ table,
  /** @type {string} */ id,
) {
  const wanted = new RegExp(`(^|\\s)ask\\s+(.*\\s)?--wait\\s+${id}(\\s|$)`);
  /** @type {Map<number, number[]>} */
  const children = new Map();
  for (const [p, row] of table) children.set(row.ppid, [...(children.get(row.ppid) ?? []), p]);
  const seen = new Set([pid]);
  const todo = [...(children.get(pid) ?? [])];
  while (todo.length) {
    const p = /** @type {number} */ (todo.pop());
    if (seen.has(p)) continue;
    seen.add(p);
    if (wanted.test(table.get(p)?.args ?? "")) return true;
    todo.push(...(children.get(p) ?? []));
  }
  return false;
}

/**
 * @typedef {{ name: string, kind?: string, topic?: string, live: boolean, headless?: boolean,
 *   pid?: number }} SessionFact
 * @typedef {{ sessions?: SessionFact[], rows?: { topic: string, after?: string[] }[],
 *   table?: Map<number, { ppid: number, args: string }> }} AskFacts
 */

/**
 * The listed asks, ranked, each with { urgency, reasons } (a report's and a decided
 * question's: null and none). Pure. Questions first, by urgency (BLOCKS' order), then by
 * how many reasons raised them, then oldest first; then reports, oldest first; then the
 * ones decided for you.
 * @param {any[]} asks @param {AskFacts} [facts]
 */
export function rankAsks(asks, facts = {}) {
  const sessions = new Map((facts.sessions ?? []).map((s) => [s.name, s]));
  const rows = facts.rows ?? [];
  const table = facts.table ?? new Map();
  const ranked = asks.map((a) => {
    if (!awaitsAnswer(a)) return { ...a, urgency: null, reasons: [], raised: 0 };
    const s = a.session ? sessions.get(a.session) : undefined;
    const raising = [];
    /** @type {string[]} */
    const context = [];
    // An asker that said `--blocks no` carries on either way: its slot is context, not a raise.
    if (s?.live && s.kind === "prd") (blocksOf(a) === "no" ? context : raising).push("holds a slot");
    if (s?.live && s.pid && waitsUnder(s.pid, table, a.id)) raising.push("its session waits on it");
    for (const r of rows)
      if (r.topic !== a.topic && (r.after ?? []).includes(a.topic)) raising.push(`${r.topic} waits on it`);
    const reasons = [...raising, ...context];
    if (s && !s.live && !DISPATCHER_SESSIONS.includes(a.session)) reasons.push("its session has ended");
    return { ...a, urgency: raising.length ? "now" : blocksOf(a), reasons, raised: raising.length };
  });
  const group = (a) => (a.urgency ? 0 : a.kind === "report" ? 1 : 2);
  const order = (a) => (a.urgency ? BLOCKS.indexOf(a.urgency) : 0);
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
 * @param {string} dir @param {{ all?: boolean }} [opts]
 */
export function listAsks(dir, { all = false } = {}) {
  return [...new Set(all ? idNumbers(dir) : folderIds(dir))]
    .sort((a, b) => a - b)
    .map((n) => getAsk(dir, `a${n}`))
    .filter((a) => a && (all || isListed(a)));
}

const save = (dir, ask) => {
  const tmp = tmpName(dir);
  writeFileSync(tmp, JSON.stringify(ask, null, 2) + "\n");
  renameSync(tmp, join(dir, `${ask.id}.json`));
  return ask;
};

/** The writers' read: the folder only; an id found only in the archive is refused. */
const mustGet = (dir, id) => {
  const ask = readIn(dir, id);
  if (ask) return ask;
  if (readIn(join(dir, ARCHIVE), id))
    throw new AskError(`${id} is archived (answered or dismissed): read-only`);
  throw new AskError(`no ask ${id}`);
};

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** A lock file's text and mtime, read from one open file, or null when it's gone. */
const readLock = (path) => {
  let fd;
  try {
    fd = openSync(path, "r");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
  try {
    return { mtimeMs: fstatSync(fd).mtimeMs, text: readFileSync(fd, "utf8") };
  } finally {
    closeSync(fd);
  }
};

/** Whether a read lock's holder is gone: its pid is dead, or it is older than LOCK_STALE_MS. */
const holderGone = ({ text, mtimeMs }) => {
  if (Date.now() - mtimeMs > LOCK_STALE_MS) return true;
  const pid = Number(text.split(" ")[0]);
  if (!Number.isInteger(pid) || pid <= 0) return false; // being written
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return e.code === "ESRCH";
  }
};

const lockIsStale = (lock) => {
  const read = readLock(lock);
  return read !== null && holderGone(read);
};

/** A takeover mutex this old belongs to a taker that died inside it (it holds one for a read and an unlink). */
const TAKEOVER_STALE_MS = 5000;

/**
 * Remove a stale lock under the ask's takeover mutex (`.<id>.takeover`, created
 * exclusively), judging it again inside: two takers that both saw it stale can't
 * both remove it, so neither deletes the lock the other took fresh after. Only
 * takers remove another's lock, and only here, so a lock judged inside the mutex
 * stays the one removed. Returns false when another taker holds the mutex.
 * @returns {boolean}
 */
const takeOver = (lock, mutex) => {
  try {
    writeFileSync(mutex, String(process.pid), { flag: "wx" });
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    const held = readLock(mutex);
    if (held && Date.now() - held.mtimeMs > TAKEOVER_STALE_MS) rmSync(mutex, { force: true });
    return false;
  }
  try {
    if (lockIsStale(lock)) rmSync(lock, { force: true });
    return true;
  } finally {
    rmSync(mutex, { force: true });
  }
};

/**
 * Run fn with the ask's lock held: the one exclusive step answering, settling
 * and dismissing share. Waits up to waitMs for another holder (a dead one is
 * taken over, atomically: see takeOver), then throws. `afterStaleCheck` is a
 * test hook, called between judging a lock stale and taking it over.
 * @template T @param {string} dir @param {string} id @param {() => T} fn
 * @param {{ waitMs?: number, afterStaleCheck?: () => void }} [opts] @returns {T}
 */
export function withAskLock(dir, id, fn, { waitMs = LOCK_WAIT_MS, afterStaleCheck } = {}) {
  if (!/^a\d+$/.test(id)) throw new AskError(`no ask ${id}`);
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, `.${id}.lock`);
  const mutex = join(dir, `.${id}.takeover`);
  const token = `${process.pid} ${Math.random().toString(36).slice(2)}`;
  const end = Date.now() + waitMs;
  for (;;) {
    try {
      writeFileSync(lock, token, { flag: "wx" });
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    if (lockIsStale(lock)) {
      afterStaleCheck?.();
      if (takeOver(lock, mutex)) continue;
    }
    if (Date.now() >= end)
      throw new AskError(`${id} is busy: another answer or default holds it (try again)`);
    pause(20);
  }
  try {
    return fn();
  } finally {
    try {
      if (readFileSync(lock, "utf8") === token) unlinkSync(lock);
    } catch {
      /* already gone */
    }
  }
}

/**
 * Answer a question by an option's number (1-based) or by text; returns the ask.
 * @param {string} dir @param {string} id @param {string} reply @param {{ now?: number }} [opts]
 */
export function answerAsk(dir, id, reply, { now, lockWaitMs } = {}) {
  const text = String(reply ?? "").trim();
  return withAskLock(
    dir,
    id,
    () => {
      const ask = mustGet(dir, id);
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
      return save(dir, { ...ask, answer, answeredAt: nowIso(now) });
    },
    { waitMs: lockWaitMs },
  );
}

/**
 * Apply the ask's default if it is due: write its recommendation as the answer
 * and mark it defaulted, only while it still awaits an answer. Returns
 * { settled, ask, why } (why: what stopped it, when nothing was written).
 * @param {string} dir @param {string} id @param {{ now?: number, lockWaitMs?: number }} [opts]
 */
export function settleAsk(dir, id, { now, lockWaitMs } = {}) {
  const at = now ?? Date.now();
  return withAskLock(
    dir,
    id,
    () => {
      const ask = mustGet(dir, id);
      if (isDue(ask, at))
        return {
          settled: true,
          ask: save(dir, { ...ask, answer: ask.recommended, answeredAt: nowIso(at), defaulted: true }),
        };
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
    },
    { waitMs: lockWaitMs },
  );
}

/** Settle every due ask in dir; returns the asks it defaulted. A busy one is left for next time. */
export function settleDue(dir, { now } = {}) {
  const at = now ?? Date.now();
  const settled = [];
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
export const isExpired = (ask, now = Date.now(), days = REPORT_DAYS, doneTopics = new Set()) =>
  ask.kind === "report" &&
  !ask.doneAt &&
  (now - Date.parse(ask.askedAt) > days * DAY_MS ||
    (ask.topic !== UPSTREAM_TOPIC && doneTopics.has(ask.topic)));

/** A landing report: an orchestrator's (a `prd-` session's) report that its wave landed. Pure. */
export const isLandingReport = (ask) =>
  ask.kind === "report" && /^prd-/.test(ask.session ?? "") && /\blanded\b/i.test(ask.text ?? "");

/**
 * The landing commit a landing report names: the first hash (7 to 40 hex digits, at least one
 * a letter, so a CI run or PR number isn't taken) after its "landed"; null when it names none.
 * Pure.
 */
export function landingCommitOf(ask) {
  if (!isLandingReport(ask)) return null;
  const text = ask.text.slice(ask.text.search(/\blanded\b/i));
  return /\b(?=[0-9]*[a-f])[0-9a-f]{7,40}\b/i.exec(text)?.[0].toLowerCase() ?? null;
}

/**
 * Whether the tidy retires a landing report because its wave is in the trunk: the commit it
 * names is landed (`landed(sha)`, the caller's ancestor check), or, naming none, it is over
 * STALE_MS old and its topic is in settledTopics (its row done or idle). Never a question, a
 * dismissed ask or a report that isn't a landing's. Pure (but for `landed`).
 * @param {any} ask @param {number} now
 * @param {{ landed?: (sha: string) => boolean, settledTopics?: Set<string> }} [opts]
 */
export function isLandedReport(
  ask,
  now = Date.now(),
  { landed = () => false, settledTopics = new Set() } = {},
) {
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
 * @param {any} ask @param {any[]} asks
 */
export function supersededLanding(ask, asks) {
  if (ask.doneAt || !isLandingReport(ask) || landingCommitOf(ask)) return false;
  const at = Date.parse(ask.askedAt);
  return asks.some(
    (o) => o.id !== ask.id && o.topic === ask.topic && isLandingReport(o) && Date.parse(o.askedAt) > at,
  );
}

/**
 * Why the state has moved past a report (RISA-1703), as the tidy judges it (expireReports: isExpired,
 * isLandedReport, supersededLanding over ASKS), or null when it hasn't (and for a question). No
 * rule of its own: the review (`asks --full`, `--show`) leaves these out. Pure (but for `landed`).
 * @param {any} ask @param {any[]} asks
 * @param {{ now?: number, days?: number, doneTopics?: Set<string>,
 *   landed?: (sha: string) => boolean, settledTopics?: Set<string> }} [opts]
 * @returns {string | null}
 */
export function movedPastWhy(
  ask,
  asks,
  { now = Date.now(), days = REPORT_DAYS, doneTopics = new Set(), landed, settledTopics } = {},
) {
  if (ask.kind !== "report" || ask.doneAt) return null;
  if (isExpired(ask, now, days, doneTopics)) return "expired (old, or on a done topic)";
  if (isLandedReport(ask, now, { landed, settledTopics })) return "its wave is in the trunk";
  if (supersededLanding(ask, asks)) return "a later landing report on its topic supersedes it";
  return null;
}

/** The topic of a report about an upstream fault: no registry row, so it retires by age only. */
export const UPSTREAM_TOPIC = "upstream";

/**
 * The done topics the tidy retires reports on: ROWS flagged `done` (or a `prd list` row in
 * state `done`) and every ARCHIVED row (`prd list` leaves them out); never UPSTREAM_TOPIC. Pure.
 * @param {{ topic: string, flags?: string[], state?: string }[]} rows
 * @param {{ topic: string }[]} [archived]
 * @returns {Set<string>}
 */
export function doneTopicsOf(rows, archived = []) {
  const done = rows.filter((r) => r.state === "done" || r.flags?.includes("done"));
  const topics = new Set([...done, ...archived].map((r) => r.topic));
  topics.delete(UPSTREAM_TOPIC);
  return topics;
}

/**
 * Whether the tidy archives an ask: not listed (isListed), and its latest of `answeredAt`
 * and `doneAt` more than days ago. Pure.
 */
export const isArchivable = (ask, now = Date.now(), days = ARCHIVE_DAYS) => {
  if (isListed(ask)) return false;
  const last = Math.max(
    ...[ask.answeredAt, ask.doneAt].map((t) => Date.parse(t ?? "")).filter((t) => !Number.isNaN(t)),
  );
  return Number.isFinite(last) && now - last > days * DAY_MS;
};

/**
 * Under each ask's lock (a short wait), re-read it from the folder and, when `due` still
 * holds, apply `write`; a busy or gone one is left for the next tidy. Returns what each write returned.
 */
const tidyEach = (dir, due, write, lockWaitMs) => {
  const done = [];
  for (const n of folderIds(dir).sort((x, y) => x - y)) {
    const a = readIn(dir, `a${n}`);
    if (!a || !due(a)) continue;
    try {
      const r = withAskLock(
        dir,
        a.id,
        () => {
          const fresh = readIn(dir, a.id);
          return fresh && due(fresh) ? write(fresh) : null;
        },
        { waitMs: lockWaitMs },
      );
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
 * over the folder's asks, read once; both marked `landed: true` too): dismissed with `doneAt`
 * and `expired: true`, under its lock. Returns the expired asks.
 * @param {string} dir
 * @param {{ now?: number, days?: number, doneTopics?: Set<string>, lockWaitMs?: number,
 *   landed?: (sha: string) => boolean, settledTopics?: Set<string> }} [opts]
 */
export function expireReports(
  dir,
  {
    now,
    days = REPORT_DAYS,
    doneTopics = new Set(),
    lockWaitMs = TIDY_LOCK_WAIT_MS,
    landed = () => false,
    settledTopics = new Set(),
  } = {},
) {
  const at = now ?? Date.now();
  const folder = folderIds(dir)
    .map((n) => readIn(dir, `a${n}`))
    .filter(Boolean);
  const inTrunk = (a) => isLandedReport(a, at, { landed, settledTopics }) || supersededLanding(a, folder);
  return tidyEach(
    dir,
    (a) => isExpired(a, at, days, doneTopics) || inTrunk(a),
    (a) =>
      save(dir, {
        ...a,
        doneAt: nowIso(at),
        expired: true,
        ...(!isExpired(a, at, days, doneTopics) ? { landed: true } : {}),
      }),
    lockWaitMs,
  );
}

/**
 * Move each archivable ask (isArchivable) to `<dir>/archive/<id>.json`, one rename under its
 * lock. Returns the archived asks (as they were).
 * @param {string} dir @param {{ now?: number, days?: number, lockWaitMs?: number }} [opts]
 */
export function archiveAsks(dir, { now, days = ARCHIVE_DAYS, lockWaitMs = TIDY_LOCK_WAIT_MS } = {}) {
  const at = now ?? Date.now();
  const archive = join(dir, ARCHIVE);
  return tidyEach(
    dir,
    (a) => isArchivable(a, at, days),
    (a) => {
      mkdirSync(archive, { recursive: true });
      renameSync(join(dir, `${a.id}.json`), join(archive, `${a.id}.json`));
      return a;
    },
    lockWaitMs,
  );
}

/**
 * The tidy: expire the old reports, those on a done topic (doneTopics, doneTopicsOf) and the
 * landing reports whose wave is in the trunk (landed, settledTopics: isLandedReport), then
 * archive what is no longer listed. Returns { expired, archived } (the asks). An expired report
 * is archived archiveDays after it expired.
 * @param {string} dir
 * @param {{ now?: number, reportDays?: number, archiveDays?: number, doneTopics?: Set<string>,
 *   lockWaitMs?: number, landed?: (sha: string) => boolean, settledTopics?: Set<string> }} [opts]
 */
export function tidyAsks(
  dir,
  {
    now,
    reportDays = REPORT_DAYS,
    archiveDays = ARCHIVE_DAYS,
    doneTopics = new Set(),
    lockWaitMs = TIDY_LOCK_WAIT_MS,
    landed,
    settledTopics,
  } = {},
) {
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
  return { expired, archived };
}

/**
 * What `asks --tidy` retires reports on, from MAIN: doneTopics (asks.mjs doneTopicsOf: the
 * registry rows flagged done and the archive's rows), settledTopics (those and the rows the
 * registry's stateOf calls idle: standing, no prd worktree, no triaged item) and landed (a
 * commit is an ancestor of the local trunk or its origin copy). The backlog is read
 * in-process through its home with no fetch, as the bye check reads it; a missing or
 * unreadable backlog gives no topics, and a commit git can't place is not landed.
 * Moved here from ask.mjs (importing it runs its CLI) so the watchdog runs the same tidy;
 * CONFIG (else the loaded one) names the trunk, the prd prefix and the backlog's home.
 * @param {string} main the project's main checkout @param {{ config?: any }} [opts]
 * @returns {Promise<{ doneTopics: Set<string>, settledTopics: Set<string>, landed: (sha: string) => boolean }>}
 */
export async function tidyFacts(main, { config = loadConfig().config } = {}) {
  const trunk = config.branches.trunk;
  const git = (/** @type {string[]} */ args) =>
    execFileSync("git", ["-C", main, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const seen = new Map();
  const landed = (/** @type {string} */ sha) => {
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
    return seen.get(sha);
  };
  try {
    const reg = await import("../backlog/registry.mjs");
    const { parse: parseBacklog } = await import("../backlog/format.mjs");
    const { backlogText, archiveText } = await import("../backlog/backlog-home.mjs");
    const text = backlogText(config, main, { fetch: false });
    const parsed = text === null ? null : reg.parseRegistry(text);
    const rows = parsed?.format === "new" ? parsed.rows : [];
    const doneTopics = doneTopicsOf(
      rows,
      reg.archivedRowsOf(archiveText(config, main, { fetch: false }) ?? ""),
    );
    const prd = config.branches.prefixes.prd;
    let worktrees = new Set();
    try {
      worktrees = new Set(
        [...git(["worktree", "list", "--porcelain"]).matchAll(/^branch refs\/heads\/(.+)$/gm)]
          .map((m) => m[1])
          .filter((b) => b.startsWith(prd))
          .map((b) => b.slice(prd.length)),
      );
    } catch {
      // no git: no worktrees
    }
    const waiting = new Map();
    try {
      for (const i of parseBacklog(text ?? "", { lenient: true }).items)
        if (i.prd && i.status === "triaged") waiting.set(i.prd, (waiting.get(i.prd) ?? 0) + 1);
    } catch {
      // no items section: none waiting
    }
    const idle = rows.filter((r) => reg.stateOf(r, { plans: new Set(), worktrees, waiting }) === "idle");
    return { doneTopics, settledTopics: new Set([...doneTopics, ...idle.map((r) => r.topic)]), landed };
  } catch {
    return { doneTopics: new Set(), settledTopics: new Set(), landed }; // no backlog (or no backlog/ beside loops/)
  }
}

/** The asks the dispatcher pushes now: open questions and notices with `push: "dispatcher"` and no `pushedAt`, oldest first. */
export const toPush = (/** @type {any[]} */ asks) =>
  asks
    .filter((a) => a.push === "dispatcher" && !a.pushedAt && awaitsUser(a))
    .sort(
      (x, y) =>
        Date.parse(x.askedAt) - Date.parse(y.askedAt) || Number(x.id.slice(1)) - Number(y.id.slice(1)),
    );

/** Record that an ask was pushed (`pushedAt`), under its lock, a notice dismissed with it (`doneAt`); returns the ask. */
export function markPushed(dir, id, at, { lockWaitMs } = {}) {
  return withAskLock(
    dir,
    id,
    () => {
      const a = mustGet(dir, id);
      const told = a.kind === "report" && a.notice === true && !a.doneAt ? { doneAt: nowIso(at) } : {};
      return save(dir, { ...a, pushedAt: nowIso(at), ...told });
    },
    { waitMs: lockWaitMs },
  );
}

/** How long a go-between has to relay a question before its asker pushes it (RISA_ASK_RELAY_MIN). */
export const RELAY_MIN = 10;
/** How recently the user typed to the go-between to count as there (RISA_ASK_IDLE_MIN). */
export const IDLE_MIN = 10;
/** The line a filing prints in place of the push line while a go-between is live. */
export const RELAY_LINE = "The backlog session relays it to the user: send no PushNotification.";

/** Whether a go-between is live: the main backlog session's record (`backlog`, kind backlog). Pure. */
export const goBetweenLive = (/** @type {AskFacts} */ facts = {}) =>
  (facts.sessions ?? []).some((s) => s.name === "backlog" && s.kind === "backlog" && s.live);

/** How long a stall question is held for a live tender, in minutes (RISA_TENDER_MIN). */
export const TENDER_MIN = 30;
/** The session whose questions a live tender takes first: the dispatcher's stall session. */
export const TENDER_ASKER = "dispatch-stuck";
/** The line a filing prints in place of the push line when the tender takes the question. */
export const TENDER_LINE = "The tender takes it: send no PushNotification.";

/** Whether a tender is live: a live record named `tender`, kind `tender`. Pure. */
export const tenderLive = (/** @type {AskFacts} */ facts = {}) =>
  (facts.sessions ?? []).some((s) => s.name === "tender" && s.kind === "tender" && s.live);

/**
 * Whether a question is held for the tender: it has `for: "tender"`, a tender is live
 * (tenderLive) and it is under tenderMin minutes old. Pure.
 * @param {any} ask @param {AskFacts} [facts] @param {number} [now] @param {number} [tenderMin]
 */
export const heldForTender = (ask, facts = {}, now = Date.now(), tenderMin = TENDER_MIN) =>
  ask.for === "tender" && tenderLive(facts) && now - Date.parse(ask.askedAt) < tenderMin * 60_000;

/** How long a question the tender handed on is held for a live coordinator, in minutes (RISA_COORDINATOR_MIN). */
export const COORDINATOR_MIN = 15;

/** When a `for: "coordinator"` question was handed on: its `handedAt`, else (none, or unreadable) its `askedAt`. */
const handedAtOf = (/** @type {any} */ ask) => {
  const at = Date.parse(ask.handedAt ?? "");
  return Number.isNaN(at) ? Date.parse(ask.askedAt) : at;
};

/**
 * Whether a question is held, for either holder: for the tender (heldForTender), or with
 * `for: "coordinator"` while a coordinator is live (coordinatorLive) and under
 * coordinatorMin minutes since it was handed on (`handedAt`, else `askedAt`). Pure.
 * @param {any} ask @param {AskFacts} [facts] @param {number} [now]
 * @param {{ tenderMin?: number, coordinatorMin?: number }} [opts]
 */
export const heldFor = (
  ask,
  facts = {},
  now = Date.now(),
  { tenderMin = TENDER_MIN, coordinatorMin = COORDINATOR_MIN } = {},
) =>
  heldForTender(ask, facts, now, tenderMin) ||
  (ask.for === "coordinator" && coordinatorLive(facts) && now - handedAtOf(ask) < coordinatorMin * 60_000);

/**
 * When a question reaches the go-between: when it was filed, a `for: "tender"` one's window's
 * end, or a `for: "coordinator"` one's (handedAt, else askedAt, plus coordinatorMin). Pure.
 */
export const relayFrom = (ask, tenderMin = TENDER_MIN, coordinatorMin = COORDINATOR_MIN) =>
  ask.for === "coordinator"
    ? handedAtOf(ask) + coordinatorMin * 60_000
    : Date.parse(ask.askedAt) + (ask.for === "tender" ? tenderMin * 60_000 : 0);

/**
 * Whether a question's relay is overdue: it awaits an answer (or is an open notice), a go-between took it
 * (`push: "go-between"`), nobody relayed or pushed it, and relayMin minutes have passed
 * since it was filed (a held one: since its window's end, relayFrom). Pure.
 */
export const relayOverdue = (
  ask,
  now = Date.now(),
  relayMin = RELAY_MIN,
  tenderMin = TENDER_MIN,
  coordinatorMin = COORDINATOR_MIN,
) =>
  awaitsUser(ask) &&
  ask.push === "go-between" &&
  !ask.relayedAt &&
  !ask.pushedAt &&
  now - relayFrom(ask, tenderMin, coordinatorMin) >= relayMin * 60_000;

/**
 * The go-between's list: the awaiting questions not yet relayed and not held (heldFor: for
 * the tender, tenderMin minutes; for the coordinator, coordinatorMin), ranked (rankAsks), each
 * with `push` (true only when its urgency is now, a go-between took it with no push yet,
 * and the user isn't active: no `facts.promptAt` within idleMin minutes) and `pushLine`
 * (the `Now send a PushNotification: …` line `ask` would have printed, label(ask) first,
 * on a pushable one; else null); then the listed reports, oldest first, as a digest. Pure.
 * @param {any[]} asks @param {AskFacts & { promptAt?: string | null }} facts @param {number} now
 * @param {{ idleMin?: number, tenderMin?: number, coordinatorMin?: number, label?: (ask: any) => string }} [opts]
 * @returns {{ questions: any[], reports: any[] }}
 */
export function relayPlan(
  asks,
  facts = {},
  now = Date.now(),
  { idleMin = IDLE_MIN, tenderMin = TENDER_MIN, coordinatorMin = COORDINATOR_MIN, label = () => "" } = {},
) {
  const prompt = Date.parse(facts.promptAt ?? "");
  const active = !Number.isNaN(prompt) && now - prompt < idleMin * 60_000;
  const ranked = rankAsks(asks, facts);
  const questions = ranked
    .filter((a) => awaitsUser(a) && !a.relayedAt && !heldFor(a, facts, now, { tenderMin, coordinatorMin }))
    .map((a) => {
      const push =
        (a.urgency === "now" || openNotice(a)) && a.push === "go-between" && !a.pushedAt && !active;
      return { ...a, push, pushLine: push ? `Now send a PushNotification: ${pushText(a, label(a))}` : null };
    });
  const reports = ranked
    .filter((a) => a.kind === "report" && isListed(a) && !openNotice(a))
    .map((a) => (isStale(a, now) ? { ...a, stale: true } : a));
  return { questions, reports };
}

/** Whether a report is over a day old (STALE_MS): the go-between re-checks it before passing it on. */
const isStale = (ask, now) => now - Date.parse(ask.askedAt) > STALE_MS;

/**
 * `asks --relay`'s text: each question in full with its urgency, reasons and push; then the
 * reports as one count line, or (withReports: `--relay --reports`) as the digest.
 * @param {{ questions: any[], reports: any[] }} plan @param {number} [now]
 * @param {{ reports?: boolean }} [opts]
 */
export function formatRelay({ questions, reports }, now = Date.now(), { reports: withReports = false } = {}) {
  if (!questions.length && !reports.length) return "Nothing to relay.";
  const parts = questions.map((a) => {
    const why = a.reasons.length ? ` (${a.reasons.join("; ")})` : "";
    const lines = [
      `${a.id}  ${a.topic}  ${age(a.askedAt, now)} ago${a.session ? `, ${a.session}` : ""}, ${a.urgency ? `blocks ${a.urgency}` : "notice"}${why}, push ${a.push ? "yes" : "no"}`,
    ];
    if (a.defaults) lines[0] += `, ${countdown(a, now)}`;
    for (const l of a.text.trim().split("\n")) lines.push(`    ${l}`);
    a.options.forEach((o, i) =>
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
 * Mark a question relayed (`relayedAt`), under its lock, and pushed (`pushedAt`, through
 * markPushed) when the go-between pushed it too; returns the ask. A notice relayed is told,
 * so dismissed (`doneAt`) as well; any other report is refused.
 * @param {string} dir @param {string} id @param {{ pushed?: boolean, now?: number, lockWaitMs?: number }} [opts]
 */
export function markRelayed(dir, id, { pushed = false, now, lockWaitMs } = {}) {
  const at = now ?? Date.now();
  let ask = withAskLock(
    dir,
    id,
    () => {
      const a = mustGet(dir, id);
      if (a.kind !== "question" && a.notice !== true)
        throw new AskError(`${id} is a report: there's nothing to relay`);
      const told = a.kind === "report" && !a.doneAt ? { doneAt: nowIso(at) } : {};
      return save(dir, { ...a, relayedAt: a.relayedAt ?? nowIso(at), ...told });
    },
    { waitMs: lockWaitMs },
  );
  if (pushed && !ask.pushedAt) ask = markPushed(dir, id, at, { lockWaitMs });
  return ask;
}

/**
 * The asker's own push after an overdue relay: under the lock, while the relay is still
 * overdue, sets `push: "asker"` and `pushedAt`. Returns { pushed, ask } (pushed false
 * when it was relayed, pushed or answered meanwhile).
 * @param {string} dir @param {string} id
 * @param {{ now?: number, relayMin?: number, tenderMin?: number, coordinatorMin?: number, lockWaitMs?: number }} [opts]
 */
export function markAskerPush(
  dir,
  id,
  { now, relayMin = RELAY_MIN, tenderMin = TENDER_MIN, coordinatorMin = COORDINATOR_MIN, lockWaitMs } = {},
) {
  const at = now ?? Date.now();
  return withAskLock(
    dir,
    id,
    () => {
      const a = mustGet(dir, id);
      if (!relayOverdue(a, at, relayMin, tenderMin, coordinatorMin)) return { pushed: false, ask: a };
      return { pushed: true, ask: save(dir, { ...a, push: "asker", pushedAt: nowIso(at) }) };
    },
    { waitMs: lockWaitMs },
  );
}

/**
 * The questions the dispatcher pushes in the go-between's place: awaiting ones with
 * `push: "go-between"`, no `relayedAt` and no `pushedAt`, whose relay is overdue
 * (relayOverdue, relayMin minutes) or whose go-between has gone (goBetweenLive false), and
 * whose asker can't push it: the dispatcher's own (DISPATCHER_SESSIONS), a headless
 * session's, or an ended one's (its record not live, or no record). A live tab asker
 * pushes its own (`ask --wait`'s exit 76). A held question (heldFor: for the tender or the
 * coordinator) is left out. Pure; oldest first, as the asks come.
 * @param {any[]} asks @param {AskFacts} [facts] @param {number} [now]
 * @param {{ relayMin?: number, tenderMin?: number, coordinatorMin?: number }} [opts]
 */
export function fallbackPushes(
  asks,
  facts = {},
  now = Date.now(),
  { relayMin = RELAY_MIN, tenderMin = TENDER_MIN, coordinatorMin = COORDINATOR_MIN } = {},
) {
  const live = goBetweenLive(facts);
  const sessions = new Map((facts.sessions ?? []).map((s) => [s.name, s]));
  return asks.filter((a) => {
    if (!awaitsUser(a) || a.push !== "go-between" || a.relayedAt || a.pushedAt) return false;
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
 * @param {string} dir @param {string} id @param {{ lockWaitMs?: number }} [opts]
 */
export function handToDispatcher(dir, id, { lockWaitMs } = {}) {
  return withAskLock(
    dir,
    id,
    () => {
      const a = mustGet(dir, id);
      if (!awaitsUser(a) || a.push !== "go-between" || a.relayedAt || a.pushedAt)
        return { handed: false, ask: a };
      return { handed: true, ask: save(dir, { ...a, push: "dispatcher" }) };
    },
    { waitMs: lockWaitMs },
  );
}

/**
 * Hand a question the tender holds to the coordinator (`asks --to-coordinator`): under its
 * lock, an ask that still awaits an answer with `for: "tender"` gets `for: "coordinator"`
 * and `handedAt` (now). Returns { handed, ask } (handed false, the ask untouched, for
 * anything else: answered, dismissed, no `for`, already the coordinator's).
 * @param {string} dir @param {string} id @param {{ now?: number, lockWaitMs?: number }} [opts]
 */
export function handToCoordinator(dir, id, { now, lockWaitMs } = {}) {
  const at = now ?? Date.now();
  return withAskLock(
    dir,
    id,
    () => {
      const a = mustGet(dir, id);
      if (!awaitsAnswer(a) || a.for !== "tender") return { handed: false, ask: a };
      return { handed: true, ask: save(dir, { ...a, for: "coordinator", handedAt: nowIso(at) }) };
    },
    { waitMs: lockWaitMs },
  );
}

/**
 * Hand a held question (the tender's or the coordinator's) to the user (`asks --to-user`): under its lock, drops
 * `for` while it still awaits an answer, so the next relay or fallback takes it at once.
 * Returns { handed, ask } (handed false when it has no `for` or is answered or dismissed).
 * @param {string} dir @param {string} id @param {{ lockWaitMs?: number }} [opts]
 */
export function handToUser(dir, id, { lockWaitMs } = {}) {
  return withAskLock(
    dir,
    id,
    () => {
      const a = mustGet(dir, id);
      if (!awaitsAnswer(a) || a.for == null) return { handed: false, ask: a };
      const { for: _gone, ...rest } = a;
      return { handed: true, ask: save(dir, rest) };
    },
    { waitMs: lockWaitMs },
  );
}

/** The push line `ask` prints for a question (after the session's LABEL): topic, text and any default's time. */
export const pushText = (ask, label = "") =>
  `${label}${ask.topic}: ${shorten(ask.text, 120)}` +
  (ask.defaults
    ? ` (takes "${shorten(ask.recommended, 40)}" at ${clock(ask.defaultAt)} unless answered)`
    : "");

/** Dismiss an ask (a read report, a question no longer needed); returns the ask. */
export function dismissAsk(dir, id, { now, lockWaitMs } = {}) {
  return withAskLock(
    dir,
    id,
    () => {
      const ask = mustGet(dir, id);
      if (ask.doneAt) throw new AskError(`${id} was already dismissed`);
      return save(dir, { ...ask, doneAt: nowIso(now) });
    },
    { waitMs: lockWaitMs },
  );
}

/** "45s", "12m", "3h", "2d" since iso */
export function age(iso, now = Date.now()) {
  return span(now - Date.parse(iso));
}

/** A length of time, ms: "45s", "12m", "3h", "2d" (never negative). */
export function span(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/** One line of at most max characters (whitespace folded, an ellipsis when cut). */
export function shorten(text, max = 100) {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= max ? one : one.slice(0, max - 1).trimEnd() + "…";
}

/** The local time of day of iso, "14:05". */
export function clock(iso) {
  const d = new Date(Date.parse(iso ?? ""));
  if (Number.isNaN(d.getTime())) return "?";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * When an awaiting, defaulting question takes its recommendation: `takes "<a>" in 18m`, or due.
 * The time left is span's: to the nearest second, then whole minutes rounded down (29m59s
 * left reads "29m"); the clock time beside it is exact.
 */
export function countdown(ask, now = Date.now()) {
  const left = Date.parse(ask.defaultAt ?? "") - now;
  return left > 0
    ? `takes "${ask.recommended}" in ${span(left)} (at ${clock(ask.defaultAt)}) unless answered`
    : `takes "${ask.recommended}": due (still answerable)`;
}

/** One line on what waits on the user (`asks --short`): open questions oldest first, then counts. */
export function formatAsksShort(asks, now = Date.now()) {
  if (!asks.length) return "No open asks.";
  const decided = asks.filter((a) => a.defaulted).length;
  const reports = asks.filter((a) => !a.defaulted && a.kind === "report").length;
  const questions = asks
    .filter((a) => !a.defaulted && a.kind !== "report")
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
export function formatAsk(a, now = Date.now()) {
  const who = a.session ? `, ${a.session}` : "";
  const lines = [`${a.id}  ${a.kind}  ${a.topic}  ${age(a.askedAt, now)} ago${who}`];
  // A plain `now` (the default, nothing said of it) reads as before.
  if (a.urgency && (a.urgency !== "now" || a.reasons?.length))
    lines[0] += `, blocks ${a.urgency}${a.reasons?.length ? ` (${a.reasons.join("; ")})` : ""}`;
  if (awaitsAnswer(a) && a.defaults) lines[0] += `, ${countdown(a, now)}`;
  for (const l of a.text.trim().split("\n")) lines.push(`    ${l}`);
  (a.options ?? []).forEach((o, i) =>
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
  else if (a.defaulted)
    lines.push(
      `    → took "${a.answer}" at ${clock(a.answeredAt)}, ${age(a.answeredAt, now)} ago, unanswered`,
    );
  return lines.join("\n");
}

/** A report asking for a hand check: one naming a to-test file or checks to run by hand. */
const TRY_BY_HAND =
  /\bto-test\b|\bto test by hand\b|\bby hand\b|\bhand[- ]checks?\b|\bmanual(ly)? (check|test)/i;
/** A report naming a risk, a skipped review or a forced landing. */
const RISKY =
  /\brisk(s|y)?\b|\bskipped (the |its |a |any )?(\w+ )?reviews?\b|\breview(s)? (was |were )?skipped\b|\bwithout (a |the )?review\b|\bforced?\b.{0,20}\bland|\bland\w*\b.{0,20}\b(by force|forced)\b|\bforce-land/i;

/** The review groups `asks --full` shows, in order: [key, heading]. */
export const REVIEW_GROUPS = [
  ["needs", "NEEDS YOU"],
  ["try", "TO TRY BY HAND"],
  ["risks", "RISKS"],
  ["routine", "ROUTINE"],
];

/** Which review group an ask goes under (REVIEW_GROUPS): an open question, a hand check, a risk, else routine. Pure. */
export function reviewGroup(ask) {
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
 * @param {any[]} asks @param {number} [now] @param {{ left?: number }} [opts]
 */
export function formatReview(asks, now = Date.now(), { left = 0 } = {}) {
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
const shownFile = (dir) => join(dir, ".shown.json");

/** Record IDS as the batch last shown. @param {string} dir @param {string[]} ids */
export function recordShown(dir, ids, { now } = {}) {
  mkdirSync(dir, { recursive: true });
  const tmp = tmpName(dir);
  writeFileSync(tmp, JSON.stringify({ at: nowIso(now), ids }, null, 2) + "\n");
  renameSync(tmp, shownFile(dir));
}

/** The ids of the batch last shown, or null when none is recorded. @param {string} dir @returns {string[] | null} */
export function lastShown(dir) {
  try {
    const ids = JSON.parse(readFileSync(shownFile(dir), "utf8")).ids;
    return Array.isArray(ids) ? ids : null;
  } catch (e) {
    if (e.code === "ENOENT" || e instanceof SyntaxError) return null;
    throw e;
  }
}

/** Forget the batch last shown. @param {string} dir */
export const clearShown = (dir) => rmSync(shownFile(dir), { force: true });

/**
 * Dismiss each of IDS (dismissAsk, under its lock), one line each: `<id> dismissed`, or
 * `<id> not dismissed: <why>` for a missing or already-dismissed one, and the rest go on.
 * @param {string} dir @param {string[]} ids @returns {{ lines: string[], dismissed: string[] }}
 */
export function dismissAsks(dir, ids, { now, lockWaitMs } = {}) {
  const lines = [];
  const dismissed = [];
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

/**
 * The `asks` listing of asks (as listAsks or rankAsks returns them): open ones, then the
 * defaulted; a ranked question shows its urgency and reasons on its first line (a
 * plain `now` with no reasons, the default, says nothing).
 */
export function formatAsks(asks, now = Date.now()) {
  if (!asks.length) return "No open asks.";
  const one = (a) => formatAsk(a, now);
  const open = asks.filter((a) => !a.defaulted).map(one);
  const decided = asks.filter((a) => a.defaulted).map(one);
  const parts = [...open];
  if (decided.length) {
    const how = asks.some((a) => a.defaulted && a.skeptic?.verdict === "decide")
      ? "by a skeptic, or no answer came"
      : "no answer came";
    parts.push(
      [`DECIDED FOR YOU (${how}; dismiss each once read: ${toolCmd.prd} asks --done <id>)`, ...decided].join(
        "\n\n",
      ),
    );
  }
  return parts.join("\n\n");
}
