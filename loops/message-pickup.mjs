// The message pickup: the home machine moves a project's queued messages from the
// inbox store (`<project>.messages.json`, the project's store name: its inbox file's
// stem) into its local mailbox (messages.mjs), and only then removes them from the
// store, so none is lost or delivered twice: a mailbox file keeps its message's store
// id, and a create with an id already there writes nothing (a crash after the copy
// delivers it once and the next pickup still removes it). All git goes through
// backlog/inbox-store.mjs.
//
// The watcher (`watch`, this module's CLI) runs the pickup apart from the
// dispatcher's tick: every WATCH_SEC it asks the store for its branch's head (no
// fetch) and picks up when the head differs from the one its last successful pickup
// read (and once at its start). An unreachable store or a failed pickup doubles the
// wait up to BACKOFF_MAX_SEC, with one line when it first fails and one when it is
// back. The decisions are pure (watchStep, pickedStep); the CLI gathers and acts.
//
// With `messages` on the hub (fleet-state-2, RISA-1329; the store's marker, read by
// loops/live-backend.mjs liveBackend), the pickup reads the project's untaken rows
// (`messages.untaken`) instead of the queue file, creates the mailbox files the same way,
// then stamps the ids it copied (`messages.taken`); a hub that can't serve (viaHub, the
// claims' degraded mode) picks up nothing. The watcher reads the marker on each loop: on
// the hub it holds one listening connection (loops/hub-db.mjs listen on `messages`) and,
// as hubWatchStep says, picks up and drains the outbox (loops/outbox.mjs) when a
// notification names its project, each time the listen is (re)established, and every
// PICKUP_SEC. It listens on `store` too, and fetches the store (keeping the marker fresh) at
// its start, on each new listen, on a notification naming its store (`store.moved`, sent by
// any machine's store write: backlog/inbox-store.mjs storeIdOf), and every HEAD_SEC unless
// the marker lists all of QUIET_KINDS (fleet-state-2-2, RISA-1344): then nothing it reads
// from the store needs a timed fetch. A connect that fails waits longer each time, up to
// BACKOFF_MAX_SEC. A marker that changes moves it to the other mode, closing or opening the
// connection.
//
// A session-addressed entry (console-direct: `session` names a record other than
// `backlog`) goes to that session's own mailbox (messages.mjs sessionMailbox), and only
// when this machine's records hold that session live; otherwise it stays: left in the
// queue file, or untaken on the hub, for whichever machine runs the session. The home drops
// one sent more than SESSION_KEEP_MS ago, with one line: removed from the queue file, or
// stamped taken on the hub, with no copy. Every copy keeps `via`, `console` and `session`.
// The decision for each entry, copy, leave or drop, is pure (entryStep); with `home` false
// (a machine that isn't the project's home) only a live session's entries are copied and
// none is dropped.
//
// Every machine with the project's inbox runs the watcher (the dispatcher starts it): the
// home's as above, any other's with `--away` (awayTake): it picks up only entries for this
// machine's live sessions, never a backlog-addressed one, drops none (stale ones are the
// home's) and never drains the outbox.
//
//   node message-pickup.mjs watch --main <main> [--away]
//
// Its lock is `.loops/.messages-watch.lock` (its pid, taken exclusively: a live
// holder makes it exit 0), its log `.loops/.messages-watch.log`. It exits when the
// dispatcher's lock (`.loops/.dispatch.lock`, read again each poll) is missing,
// unreadable or names a dead pid, or on TERM; RISA_MESSAGES_WATCH=off makes it exit
// at once. The pickup's one-writer rule (createMessage's storeId check is a scan
// before the create) holds because only the lock's holder picks up.
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { storeFor, storeIdOf } from "../backlog/inbox-store.mjs";
import { CONFIG_NAME, configIn, inboxStore, loadConfig } from "./config.mjs";
import { connect as connectHub } from "./hub-db.mjs";
import { isMain } from "./is-main.mjs";
import {
  MARKER_FILE,
  cacheDir,
  defaultHub,
  hubEnv,
  liveBackend,
  parseMarker,
  viaHub,
} from "./live-backend.mjs";
import { HUB_VAR } from "./machine.mjs";
import {
  MessageError,
  createMessage,
  ownMailbox,
  parseQueue,
  removeFromQueue,
  sessionMailbox,
  storeFileFor,
} from "./messages.mjs";
import { drain } from "./outbox.mjs";
import { isLive, processOf, readRecords } from "./sessions.mjs";

/** Seconds between polls of the store's head. */
export const WATCH_SEC = 2;
/** The longest wait after failures, in seconds. */
export const BACKOFF_MAX_SEC = 60;
/** On the hub: seconds between pickups with no notification. */
export const PICKUP_SEC = 60;
/** On the hub: seconds between fetches of the store (its head check). */
export const HEAD_SEC = 30;
/** On the hub: with all of these in the marker, the store is fetched only when it moved. */
export const QUIET_KINDS = ["claims", "digests", "machines", "answers"];
/** How long the home keeps a session-addressed entry no machine has taken. */
export const SESSION_KEEP_MS = 24 * 60 * 60_000;

/**
 * The poll interval in seconds: RISA_MESSAGES_WATCH_SEC (a number above 0, fractions
 * allowed), else WATCH_SEC. @param {Record<string, string | undefined>} [env]
 */
export function watchSec(env = process.env) {
  const n = Number(env.RISA_MESSAGES_WATCH_SEC);
  return env.RISA_MESSAGES_WATCH_SEC && n > 0 ? n : WATCH_SEC;
}

/** A project's store name: its inbox file's stem, else its config's name. @param {Record<string, any>} config */
export const storeName = (config) => (inboxStore(config)?.file ?? `${config.name}.md`).replace(/\.md$/, "");

/**
 * One pickup: reads the project's queue (with a fetch), creates a mailbox file for
 * each entry entryStep copies (by its store id: one already there writes nothing), then
 * one store write removing exactly the ids it copied (those already in the mailbox
 * included) and those it dropped. A dry run reads and prints, writing neither side. A
 * StoreError propagates; an unreadable queue throws a MessageError. An entry the mailbox
 * refuses (no text, too long) is reported and left in the store.
 *
 * LIVE is the names of the sessions live on this machine (default: liveSessions, read only
 * when an entry names a session), NOW the time in ms, HOME whether this is the project's
 * home (entryStep).
 *
 * With `messages` on the hub (the store's marker) it reads the hub instead (pickupFromHub):
 * HUB is the hub call (default: hubCall with this machine's hub URL), STATEDIR viaHub's
 * state folder (default ~/.risa). A hub call that returns a promise makes the result one.
 * @param {{ main: string, store: ReturnType<typeof storeFor>, project: string, dryRun?: boolean,
 *   out?: (line: string) => void, env?: Record<string, string | undefined>,
 *   hub?: (op: string, args?: any) => any, stateDir?: string, live?: Set<string>, now?: number,
 *   home?: boolean }} opts
 * @returns {PickupResult}
 */
export function pickup({
  main,
  store,
  project,
  dryRun = false,
  out = (l) => console.log(l),
  env = process.env,
  hub,
  stateDir,
  live,
  now,
  home = true,
}) {
  if (liveBackend(store, "messages") === "hub")
    return /** @type {any} */ (
      pickupFromHub({ main, project, dryRun, out, env, hub, stateDir, live, now, home })
    );
  const file = storeFileFor(project);
  const queue = parseQueue(store.read(file), file);
  const r = sortEntries(queue, { main, env, live, now, home, dryRun, out, left: "left in the store" });
  const gone = [...r.copied, ...r.dropped];
  const result = { delivered: r.delivered, already: r.already, removed: [], dropped: [], commit: null };
  if (dryRun || !gone.length) return result;
  const what = r.dropped.length
    ? `picked up ${r.copied.length}, dropped ${r.dropped.length}`
    : `picked up ${r.copied.length}`;
  const commit = store.write(
    file,
    (text) => removeFromQueue(text, gone, file),
    `messages: ${project}'s ${home ? "home" : "machine"} ${what}`,
    { log: out },
  );
  return { ...result, removed: gone, dropped: r.dropped, commit };
}

/**
 * `removed`: the ids taken out of the queue (or stamped taken), copied or dropped;
 * `dropped`: those of them dropped uncopied.
 * @typedef {{ delivered: object[], already: string[], removed: string[], dropped: string[],
 *   commit: string | null }} PickupResult
 */

/** Whether M is addressed to a recorded session other than the backlog. @param {any} m */
export const forSession = (m) =>
  typeof m?.session === "string" && m.session !== "" && m.session !== "backlog";

/**
 * The names of the sessions MAIN's records hold live on this machine (a record whose pid
 * runs, started when the record says).
 * @param {string} main @param {number} [now]
 */
export function liveSessions(main, now = Date.now()) {
  return new Set(
    readRecords(join(main, ".loops", ".sessions"))
      .filter(({ record }) => isLive(record, processOf(record.pid ?? 0, now), now))
      .map(({ name }) => name),
  );
}

/**
 * Acts on entryStep's decisions for ENTRIES (the queue's, or the hub's rows): creates the
 * mailbox file of each one copied (in its session's mailbox, or the project's), keeping
 * `via`, `console` and `session`; names each dropped one in a line. LEFT says where a
 * refused one stays.
 * @param {any[]} entries
 * @param {{ main: string, env: Record<string, string | undefined>, live?: Set<string>, now?: number,
 *   home: boolean, dryRun: boolean, out: (line: string) => void, left: string }} opts
 */
function sortEntries(entries, { main, env, live, now = Date.now(), home, dryRun, out, left }) {
  const here = live ?? (entries.some(forSession) ? liveSessions(main, now) : new Set());
  const steps = entryStep(entries, { live: here, now, home });
  /** @type {object[]} */
  const delivered = [];
  /** @type {string[]} */
  const already = [];
  /** @type {string[]} */
  const copied = [];
  /** @type {string[]} */
  const dropped = [];
  entries.forEach((m, i) => {
    const who = `${m.from.project} on ${m.from.machine}`;
    const step = steps[i];
    if (step === "leave") return;
    if (step === "drop") {
      out(
        `pickup: ${m.id} from ${who} for ${m.session} ${dryRun ? "would be" : "is"} dropped: no machine took it within 24 hours`,
      );
      if (!dryRun) dropped.push(m.id);
      return;
    }
    if (dryRun) {
      out(`pickup: would deliver ${m.id} from ${who}`);
      return;
    }
    let record;
    try {
      const dir = forSession(m) ? sessionMailbox(main, m.session, env) : ownMailbox(main, env);
      record = createMessage(dir, {
        from: m.from,
        to: m.to,
        text: m.text,
        sentAt: m.sentAt,
        storeId: m.id,
        via: m.via,
        console: m.console,
        session: m.session,
      });
    } catch (e) {
      if (!(e instanceof MessageError)) throw e;
      out(`pickup: ${m.id} from ${who} ${left}: ${e.message}`);
      return;
    }
    copied.push(m.id);
    if (record) {
      delivered.push(record);
      out(`pickup: ${m.id} from ${who} is ${record.id}`);
    } else {
      already.push(m.id);
      out(`pickup: ${m.id} from ${who} was in the mailbox already`);
    }
  });
  return { delivered, already, copied, dropped };
}

/** F applied to V, or to what V resolves to. @template T, U @param {T | Promise<T>} v @param {(t: T) => U} f */
const after = (v, f) =>
  typeof (/** @type {any} */ (v)?.then) === "function" ? Promise.resolve(v).then(f) : f(/** @type {T} */ (v));

/** Whether R is a message record the mailbox can take. @param {any} r */
const isRecord = (r) =>
  typeof r?.id === "string" &&
  !!r.id &&
  typeof r.from?.project === "string" &&
  typeof r.from?.machine === "string";

/**
 * The pickup on the hub: PROJECT's untaken rows (messages.untaken) into the mailboxes, as the
 * queue's entries are (an id the mailbox holds is not created again; a refused one, or one
 * entryStep leaves, stays untaken), then one messages.taken with the ids copied and those
 * dropped. Both calls go through viaHub: a hub that can't serve picks up nothing (the empty
 * result), and a taken call that can't leaves the rows untaken, so the next pickup finds them
 * in the mailbox and stamps them then. `removed` is the ids stamped taken; `commit` is always
 * null.
 * @param {{ main: string, project: string, dryRun: boolean, out: (line: string) => void,
 *   env: Record<string, string | undefined>, hub?: (op: string, args?: any) => any, stateDir?: string,
 *   live?: Set<string>, now?: number, home?: boolean }} opts
 * @returns {PickupResult | Promise<PickupResult>}
 */
export function pickupFromHub({ main, project, dryRun, out, env, hub, stateDir, live, now, home = true }) {
  const call = hub ?? defaultHub(/** @type {NodeJS.ProcessEnv} */ (env));
  const dir = stateDir ?? cacheDir(/** @type {NodeJS.ProcessEnv} */ (env));
  const via = (/** @type {string} */ op, /** @type {any} */ args) =>
    viaHub(() => call(op, args), { log: out, dir, kind: "messages" });
  return after(via("messages.untaken", { project }), (r) => {
    /** @type {PickupResult} */
    const none = { delivered: [], already: [], removed: [], dropped: [], commit: null };
    if (r.down) return none;
    const rows = Array.isArray(r.result?.records) ? r.result.records : [];
    const records = rows.filter((/** @type {any} */ m) => {
      if (isRecord(m)) return true;
      out(`pickup: a row on the hub for ${project} is not a message, left untaken: ${JSON.stringify(m)}`);
      return false;
    });
    const s = sortEntries(records, {
      main,
      env,
      live,
      now,
      home,
      dryRun,
      out,
      left: "left untaken on the hub",
    });
    const result = { ...none, delivered: s.delivered, already: s.already };
    const gone = [...s.copied, ...s.dropped];
    if (dryRun || !gone.length) return result;
    return after(via("messages.taken", { ids: gone }), (t) => ({
      ...result,
      removed: t.down ? [] : gone,
      dropped: t.down ? [] : s.dropped,
    }));
  });
}

// ---- the watcher's decisions (pure) -------------------------------------------

/** @typedef {{ seen?: string, failures?: number, nextAt?: number }} WatchState */

/** The wait after N failures in a row, in ms: EVERY, doubled per failure past the first, up to the cap. */
const waitMs = (failures, every) =>
  1000 * Math.min(every * 2 ** Math.max(0, failures - 1), Math.max(every, BACKOFF_MAX_SEC));

/**
 * One poll: HEAD is the store's head (null: unreachable), NOW the time in ms, EVERY
 * the poll interval in seconds. Not due yet (NOW before nextAt): nothing. A null head
 * waits longer (a line on the first failure); a head the last successful pickup read
 * picks up nothing (a line when it is back after failures); any other (and at the
 * start, `seen` unset) picks up, then pickedStep moves the state.
 * @param {WatchState} state @param {{ head: string | null, now: number, every: number }} facts
 * @returns {{ pickup: boolean, state: WatchState, line: string | null }}
 */
export function watchStep(state, { head, now, every }) {
  const failures = state.failures ?? 0;
  if (state.nextAt !== undefined && now < state.nextAt) return { pickup: false, state, line: null };
  if (head === null) {
    const n = failures + 1;
    return {
      pickup: false,
      state: { ...state, failures: n, nextAt: now + waitMs(n, every) },
      line:
        n === 1
          ? `the inbox store can't be reached; retrying, waiting longer each time (up to ${BACKOFF_MAX_SEC}s)`
          : null,
    };
  }
  if (state.seen !== undefined && head === state.seen)
    return {
      pickup: false,
      state: { ...state, failures: 0, nextAt: now + every * 1000 },
      line: failures ? "the inbox store is back" : null,
    };
  return { pickup: true, state, line: null };
}

/**
 * After a pickup watchStep asked for: OK moves `seen` to HEAD (the head read before
 * it, so a send landing mid-pickup is caught by the next poll) and resets the wait
 * (a line when it recovers); a failure keeps `seen`, so the next due poll picks up
 * again even with the head unchanged, and doubles the wait (a line on the first).
 * @param {WatchState} state @param {{ head: string, ok: boolean, now: number, every: number }} facts
 * @returns {{ state: WatchState, line: string | null }}
 */
export function pickedStep(state, { head, ok, now, every }) {
  const failures = state.failures ?? 0;
  if (ok)
    return {
      state: { ...state, seen: head, failures: 0, nextAt: now + every * 1000 },
      line: failures ? "the inbox store is back: picked up" : null,
    };
  const n = failures + 1;
  return {
    state: { ...state, failures: n, nextAt: now + waitMs(n, every) },
    line:
      n === 1 ? `the pickup failed; retrying, waiting longer each time (up to ${BACKOFF_MAX_SEC}s)` : null,
  };
}

/**
 * The pickup's decision for each of ENTRIES (queued entries or hub rows), in order: "copy"
 * (into its mailbox), "leave" (in the queue, untaken) or "drop" (out of the queue, stamped
 * taken, uncopied). An entry for a session (forSession) is copied when LIVE (this machine's
 * live session names) holds its session; else the home drops it once sent more than
 * SESSION_KEEP_MS before NOW, and leaves it before that. Any other entry is the home's: it
 * copies it, any other machine (HOME false) leaves it.
 * @param {any[]} entries @param {{ live: Set<string>, now: number, home?: boolean }} facts
 * @returns {("copy" | "leave" | "drop")[]}
 */
export function entryStep(entries, { live, now, home = true }) {
  return entries.map((m) => {
    if (!forSession(m)) return home ? "copy" : "leave";
    if (live.has(m.session)) return "copy";
    const sent = Date.parse(m.sentAt ?? "");
    return home && !Number.isNaN(sent) && now - sent > SESSION_KEEP_MS ? "drop" : "leave";
  });
}

/**
 * The away watcher's take of ENTRIES (a machine that isn't the project's home): only those
 * for a session live here (LIVE); a backlog-addressed entry and a stale one are not its own.
 * @param {any[]} entries @param {{ live: Set<string>, now: number }} facts
 */
export function awayTake(entries, { live, now }) {
  const steps = entryStep(entries, { live, now, home: false });
  return entries.filter((_, i) => steps[i] === "copy");
}

// ---- the watcher on the hub (pure) ----------------------------------------------

/** @typedef {{ lastPickup?: number, lastHead?: number, failures?: number, retryAt?: number }} HubWatchState */

/**
 * One step of the watcher on the hub. NOTIFIED: the payloads (project names) notified since
 * the last step; LISTENING: "new" (the listen was (re)established since the last step),
 * "up" (held) or "down" (no connection); NOW in ms; PROJECT this watcher's store name;
 * EVERY the poll interval in seconds (the first wait after a failed connect).
 * Picks up (and drains) on a notification naming PROJECT, a new listen, or PICKUP_SEC since
 * the last pickup (and at the start). The head check (a fetch of the store) is due at the
 * start, on a new listen, on MOVED (a notification naming this watcher's store) and, unless
 * QUIET (the marker lists every QUIET_KINDS kind), HEAD_SEC after the last. Down, it asks for a connect when no wait is pending, each one counted a
 * failure until a "new" resets them, the wait doubling up to BACKOFF_MAX_SEC. WAIT is the ms
 * until the next thing is due.
 * @param {HubWatchState} state
 * @param {{ notified?: string[] | string | null, listening: "new" | "up" | "down", now: number,
 *   project: string, every?: number, moved?: boolean, quiet?: boolean }} facts
 * @returns {{ pickup: boolean, head: boolean, connect: boolean, wait: number, state: HubWatchState,
 *   line: string | null }}
 */
export function hubWatchStep(
  state,
  { notified = [], listening, now, project, every = WATCH_SEC, moved = false, quiet = false },
) {
  const s = { ...state };
  let line = null;
  let connect = false;
  if (listening === "new") {
    if (s.failures) line = "listening to the hub again";
    s.failures = 0;
    delete s.retryAt;
  } else if (listening === "down") {
    if (s.retryAt === undefined || now >= s.retryAt) {
      connect = true;
      const n = (s.failures ?? 0) + 1;
      if (n === 2)
        line = `the hub can't be listened to; retrying, waiting longer each time (up to ${BACKOFF_MAX_SEC}s)`;
      s.failures = n;
      s.retryAt = now + waitMs(n, every);
    }
  }
  const named = [notified ?? []].flat().some((p) => String(p) === project);
  const pick =
    listening === "new" || named || s.lastPickup === undefined || now - s.lastPickup >= PICKUP_SEC * 1000;
  if (pick) s.lastPickup = now;
  const head =
    moved ||
    listening === "new" ||
    s.lastHead === undefined ||
    (!quiet && now - s.lastHead >= HEAD_SEC * 1000);
  if (head) s.lastHead = now;
  const due = [/** @type {number} */ (s.lastPickup) + PICKUP_SEC * 1000];
  if (!quiet) due.push(/** @type {number} */ (s.lastHead) + HEAD_SEC * 1000);
  if (listening === "down" && s.retryAt !== undefined) due.push(s.retryAt);
  return { pickup: pick, head, connect, wait: Math.max(0, Math.min(...due) - now), state: s, line };
}

// ---- the watcher ----------------------------------------------------------------

/**
 * The kinds the store's last fetched marker lists (no fetch); none when it can't be read,
 * as liveBackend reads it.
 * @param {{ read: (file: string, opts?: { fetch?: boolean }) => string | null }} store
 * @returns {string[]}
 */
const markerKinds = (store) => {
  try {
    return parseMarker(store.read(MARKER_FILE, { fetch: false })).kinds;
  } catch {
    return [];
  }
};

/** Whether a pid is a live process. @param {number} pid */
const alive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === "EPERM";
  }
};

/** The live pid a lock file names, or null (missing, unreadable, dead). @param {string} file */
export function liveHolder(file) {
  try {
    const pid = Number(readFileSync(file, "utf8").trim());
    return alive(pid) ? pid : null;
  } catch {
    return null;
  }
}

/**
 * Takes LOCK for this process: true, or false when a live process holds it. A dead
 * holder's lock is taken over under a guard directory (`<lock>.takeover`, made
 * atomically), re-read under it, so of two takers exactly one wins.
 * @param {string} lock
 */
export function takeWatchLock(lock) {
  const mine = `${process.pid}\n`;
  for (let tries = 0; tries < 50; tries++) {
    try {
      writeFileSync(lock, mine, { flag: "wx" });
      return true;
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== "EEXIST") throw e;
    }
    const holder = liveHolder(lock);
    if (holder && holder !== process.pid) return false;
    if (holder === process.pid) return true;
    const guard = `${lock}.takeover`;
    try {
      mkdirSync(guard);
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== "EEXIST") throw e;
      try {
        if (Date.now() - statSync(guard).mtimeMs > 10_000) rmdirSync(guard);
      } catch {
        /* its taker just finished */
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      continue;
    }
    try {
      if (liveHolder(lock)) continue;
      try {
        unlinkSync(lock);
      } catch {
        /* already gone */
      }
    } finally {
      try {
        rmdirSync(guard);
      } catch {
        /* gone */
      }
    }
  }
  return false;
}

const releaseWatchLock = (/** @type {string} */ lock) => {
  try {
    if (Number(readFileSync(lock, "utf8").trim()) === process.pid) unlinkSync(lock);
  } catch {
    /* gone */
  }
};

/**
 * The watcher for MAIN's project: returns when the dispatcher's lock goes or names a
 * dead pid (TERM exits the process). CONNECT (default: hub-db.mjs connect) opens the hub
 * the watcher listens on, given the URL hubEnv resolves; HUB (default: hubCall with that
 * URL) is the hub call its pickup and drain make. Both are injectable so a test runs them
 * on one in-process database. AWAY (a machine that isn't the project's home): its pickups
 * take only this machine's live sessions' entries (awayTake) and it never drains the outbox.
 * @param {{ main: string, env?: Record<string, string | undefined>,
 *   connect?: (url: string) => Promise<any>, hub?: (op: string, args?: any) => any, away?: boolean }} opts
 */
export async function watch({ main, env = process.env, connect = connectHub, hub, away = false }) {
  if (env.RISA_MESSAGES_WATCH === "off") return;
  const loops = join(main, ".loops");
  mkdirSync(loops, { recursive: true });
  const logFile = join(loops, ".messages-watch.log");
  const log = (/** @type {string} */ line) => {
    try {
      appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`);
    } catch {
      /* the log is best effort */
    }
  };
  const lock = join(loops, ".messages-watch.lock");
  if (!takeWatchLock(lock)) return;
  process.on("exit", () => releaseWatchLock(lock));
  process.on("SIGTERM", () => {
    log(`stopped (TERM), pid ${process.pid}`);
    process.exit(0);
  });
  const dispatchLock = join(loops, ".dispatch.lock");
  const { config } = loadConfig({ path: configIn(main) ?? join(main, CONFIG_NAME), env });
  const where = inboxStore(config);
  if (!where) {
    log(`${config.name} has no inbox store: nothing to watch`);
    return;
  }
  const project = storeName(config);
  const store = storeFor(where.repo, { env });
  const storeId = storeIdOf(where.repo);
  const every = watchSec(env);
  const procEnv = /** @type {NodeJS.ProcessEnv} */ (env);
  const call = hub ?? defaultHub(procEnv);
  const home = !away;
  log(
    `watching ${project}'s messages in ${where.repo} every ${every}s${away ? ", away: this machine's sessions only" : ""}, pid ${process.pid}`,
  );

  // The listening connection, on the hub.
  /** @type {{ db: any, stop: (() => any) | null } | null} */
  let listener = null;
  /** @type {"new" | "up" | "down"} */
  let listening = "down";
  /** @type {string[]} */
  let notified = [];
  let moved = false;
  let why = "";
  /** @type {(() => void) | null} */
  let wake = null;
  const nudge = () => {
    const w = wake;
    wake = null;
    w?.();
  };
  /** Sleep MS, or until a notification or a new listen nudges. @param {number} ms */
  const rest = (ms) =>
    new Promise((resolve) => {
      const t = setTimeout(() => {
        wake = null;
        resolve(undefined);
      }, ms);
      wake = () => {
        clearTimeout(t);
        resolve(undefined);
      };
    });
  const close = async () => {
    const l = listener;
    listener = null;
    listening = "down";
    if (!l) return;
    try {
      await l.stop?.();
    } catch {
      /* already gone */
    }
    try {
      await l.db.end();
    } catch {
      /* already gone */
    }
  };
  const open = async () => {
    /** @type {{ db: any, stop: (() => any) | null }} */
    const l = { db: null, stop: null };
    /** @type {(() => any)[]} */
    const stops = [];
    l.stop = async () => {
      for (const stop of stops.splice(0)) await stop();
    };
    const onListen = () => {
      if (listener !== l) return;
      listening = "new";
      nudge();
    };
    try {
      l.db = await connect(String(hubEnv(procEnv)[HUB_VAR] ?? ""));
      listener = l;
      stops.push(
        await l.db.listen(
          "messages",
          (/** @type {unknown} */ payload) => {
            notified.push(String(payload));
            nudge();
          },
          onListen,
        ),
      );
      stops.push(
        await l.db.listen(
          "store",
          (/** @type {unknown} */ payload) => {
            if (String(payload) !== storeId) return;
            moved = true;
            nudge();
          },
          onListen,
        ),
      );
      // Listening once listen resolves; onListen says so again on each reconnect.
      if (listener === l) listening = "new";
      why = "";
    } catch (e) {
      why = e instanceof Error ? e.message : String(e);
      if (listener === l) await close();
      else await l.db?.end?.().catch?.(() => {});
    }
  };

  /** @type {"git" | "hub" | null} */
  let mode = null;
  /** @type {WatchState} */
  let state = {};
  /** @type {HubWatchState} */
  let hubState = {};
  try {
    for (;;) {
      if (!liveHolder(dispatchLock)) {
        log(`the dispatcher's lock is gone or names a dead pid: stopping, pid ${process.pid}`);
        return;
      }
      const kinds = markerKinds(store);
      const backend = kinds.includes("messages") ? "hub" : "git";
      if (backend !== mode) {
        if (mode !== null) log(`${project}'s messages are on ${backend === "hub" ? "the hub" : "git"} now`);
        if (backend === "git") {
          await close();
          state = {};
        } else hubState = {};
        mode = backend;
      }
      if (mode === "hub") {
        const quiet = QUIET_KINDS.every((k) => kinds.includes(k));
        const facts = {
          notified: notified.splice(0),
          listening,
          now: Date.now(),
          project,
          every,
          moved,
          quiet,
        };
        moved = false;
        if (listening === "new") listening = "up";
        const step = hubWatchStep(hubState, facts);
        hubState = step.state;
        if (step.line) log(why ? `${step.line}: ${why}` : step.line);
        if (step.head) {
          try {
            store.read(MARKER_FILE);
          } catch {
            /* an unreachable store: the marker stays as last fetched */
          }
        }
        if (step.pickup) {
          try {
            await pickup({ main, store, project, out: log, env, hub: call, home });
          } catch (e) {
            log(`the pickup from the hub failed: ${e instanceof Error ? e.message : String(e)}`);
          }
          if (home)
            try {
              await drain({ hub: call, log, env: procEnv });
            } catch (e) {
              log(`the outbox's drain failed: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        if (step.connect && !listener) {
          await open();
          if (listener) continue;
        }
        if (!notified.length && !moved && listening !== "new") await rest(Math.min(step.wait, every * 1000));
        continue;
      }
      const now = Date.now();
      if (state.nextAt !== undefined && now < state.nextAt) {
        await rest(Math.min(state.nextAt - now, every * 1000));
        continue;
      }
      const head = store.head();
      const step = watchStep(state, { head, now: Date.now(), every });
      state = step.state;
      if (step.line) log(step.line);
      if (step.pickup && head !== null) {
        let ok = true;
        let failed = "";
        try {
          pickup({ main, store, project, out: log, env, home });
        } catch (e) {
          ok = false;
          failed = e instanceof Error ? e.message : String(e);
        }
        const picked = pickedStep(state, { head, ok, now: Date.now(), every });
        state = picked.state;
        if (picked.line) log(failed ? `${picked.line}: ${failed}` : picked.line);
      }
    }
  } finally {
    await close();
  }
}

if (isMain(import.meta.url)) {
  const [verb, ...rest] = process.argv.slice(2);
  const away = rest.includes("--away");
  const args = rest.filter((a) => a !== "--away");
  const at = args.indexOf("--main");
  const main = at >= 0 ? args[at + 1] : undefined;
  if (verb !== "watch" || !main || args.length !== 2) {
    console.error("usage: message-pickup.mjs watch --main <main> [--away]");
    process.exit(2);
  }
  await watch({ main, away });
  process.exit(0);
}
