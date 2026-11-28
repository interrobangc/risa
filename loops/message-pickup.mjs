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
//   node message-pickup.mjs watch --main <main>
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
import { storeFor } from "../backlog/inbox-store.mjs";
import { CONFIG_NAME, configIn, inboxStore, loadConfig } from "./config.mjs";
import { isMain } from "./is-main.mjs";
import {
  MessageError,
  createMessage,
  ownMailbox,
  parseQueue,
  removeFromQueue,
  storeFileFor,
} from "./messages.mjs";

/** Seconds between polls of the store's head. */
export const WATCH_SEC = 2;
/** The longest wait after failures, in seconds. */
export const BACKOFF_MAX_SEC = 60;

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
 * each entry (by its store id: one already there writes nothing), then one store
 * write removing exactly the ids it copied (those already in the mailbox included).
 * A dry run reads and prints, writing neither side. A StoreError propagates; an
 * unreadable queue throws a MessageError. An entry the mailbox refuses (no text, too
 * long) is reported and left in the store.
 * @param {{ main: string, store: ReturnType<typeof storeFor>, project: string, dryRun?: boolean,
 *   out?: (line: string) => void, env?: Record<string, string | undefined> }} opts
 * @returns {{ delivered: object[], already: string[], removed: string[], commit: string | null }}
 */
export function pickup({
  main,
  store,
  project,
  dryRun = false,
  out = (l) => console.log(l),
  env = process.env,
}) {
  const file = storeFileFor(project);
  const queue = parseQueue(store.read(file), file);
  const dir = ownMailbox(main, env);
  /** @type {object[]} */
  const delivered = [];
  /** @type {string[]} */
  const already = [];
  /** @type {string[]} */
  const copied = [];
  for (const m of queue) {
    const who = `${m.from.project} on ${m.from.machine}`;
    if (dryRun) {
      out(`pickup: would deliver ${m.id} from ${who}`);
      continue;
    }
    let record;
    try {
      record = createMessage(dir, { from: m.from, to: m.to, text: m.text, sentAt: m.sentAt, storeId: m.id });
    } catch (e) {
      if (!(e instanceof MessageError)) throw e;
      out(`pickup: ${m.id} from ${who} left in the store: ${e.message}`);
      continue;
    }
    copied.push(m.id);
    if (record) {
      delivered.push(record);
      out(`pickup: ${m.id} from ${who} is ${record.id}`);
    } else {
      already.push(m.id);
      out(`pickup: ${m.id} from ${who} was in the mailbox already`);
    }
  }
  if (dryRun || !copied.length) return { delivered, already, removed: [], commit: null };
  const commit = store.write(
    file,
    (text) => removeFromQueue(text, copied, file),
    `messages: ${project}'s home picked up ${copied.length}`,
    { log: out },
  );
  return { delivered, already, removed: copied, commit };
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

// ---- the watcher ----------------------------------------------------------------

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

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The watcher for MAIN's project: returns when the dispatcher's lock goes or names a
 * dead pid (TERM exits the process).
 * @param {{ main: string, env?: Record<string, string | undefined> }} opts
 */
export async function watch({ main, env = process.env }) {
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
  const every = watchSec(env);
  log(`watching ${project}'s messages in ${where.repo} every ${every}s, pid ${process.pid}`);
  /** @type {WatchState} */
  let state = {};
  for (;;) {
    if (!liveHolder(dispatchLock)) {
      log(`the dispatcher's lock is gone or names a dead pid: stopping, pid ${process.pid}`);
      return;
    }
    const now = Date.now();
    if (state.nextAt !== undefined && now < state.nextAt) {
      await sleep(Math.min(state.nextAt - now, every * 1000));
      continue;
    }
    const head = store.head();
    const step = watchStep(state, { head, now: Date.now(), every });
    state = step.state;
    if (step.line) log(step.line);
    if (step.pickup && head !== null) {
      let ok = true;
      let why = "";
      try {
        pickup({ main, store, project, out: log, env });
      } catch (e) {
        ok = false;
        why = e instanceof Error ? e.message : String(e);
      }
      const picked = pickedStep(state, { head, ok, now: Date.now(), every });
      state = picked.state;
      if (picked.line) log(why ? `${picked.line}: ${why}` : picked.line);
    }
  }
}

if (isMain(import.meta.url)) {
  const [verb, ...rest] = process.argv.slice(2);
  const at = rest.indexOf("--main");
  const main = at >= 0 ? rest[at + 1] : undefined;
  if (verb !== "watch" || !main || rest.length !== 2) {
    console.error("usage: message-pickup.mjs watch --main <main>");
    process.exit(2);
  }
  await watch({ main });
  process.exit(0);
}
