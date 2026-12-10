// Waiting on the asks channel (fleet-state-3 slice 5, RISA-1330): the one call the three
// waiting loops (`ask --wait`, `asks --watch`, `tend --watch`) sleep on when an asks folder is
// on the hub, and the first two loops themselves.
//
// - asksWaiter({ project, env, connect }): one connection to the hub (connect and listen,
//   loops/store/hub-db.mjs) listening on the `asks` channel, whose payload is the project an ask
//   was created, changed or archived in (hub-ops.mjs). next(ms) resolves "notified" once a
//   notification names PROJECT, "listening" each time a listen starts (the first, and every
//   reconnect: a change may have been missed), else "timeout" after MS; one waiting for the
//   next call is kept, so nothing between two calls is lost. A connect or listen that fails
//   is retried with the message pickup watcher's backoff (doubling, up to BACKOFF_MAX_SEC);
//   meanwhile next only ever gives "timeout", and never throws. close() ends the connection,
//   any retry, and a pending next ("timeout").
// - waitAsk(dir, id, opts) and watchAsks(dir, opts): `ask --wait` and `asks --watch`
//   (ask.mjs, which passes its own fail, print, headless, label and sessions). Each pass
//   looks at the store's form (asks-store.mjs storeFor): on files it sleeps the
//   RISA_ASK_POLL poll as before; on the hub it sleeps on next(SAFETY_SEC), or the poll
//   while a deadline (the --timeout, a default, a relay turning overdue, a held question's
//   window) is within a minute, so each is still met on time. The waiter opens on the first
//   hub pass and closes on every way out. A read the hub can't answer (HubDown) is nothing
//   new: the loop goes on waiting. Both return the exit code (0, or 76 for the asker's own
//   push); fail ends them (75 at the timeout).
// - A wait on a queued id (q<n>, asks-queue.mjs, fleet-state-3-2): each look drains the queue
//   first; while the ask is still queued it is neither due nor overdue (the user can't see
//   it) and the loop sleeps the poll. Once filed it prints "<q id> is filed as <a id>" once
//   and waits on the hub id; an unanswered question with no push field (an attended asker's)
//   prints the push and --wait lines for the hub id and returns 76.
import { connect as connectHub, HubDown } from "./store/hub-db.mjs";
import { hubEnv } from "./store/live-backend.mjs";
import { HUB_VAR } from "./machine.mjs";
import { asksProjectOf, drainQueue, storeFor } from "./asks-store.mjs";
import { toolCmd } from "./config.mjs";
import {
  AskError,
  COORDINATOR_MIN,
  RELAY_MIN,
  TENDER_MIN,
  awaitsAnswer,
  clock,
  getAsk,
  heldFor,
  isDue,
  listAsks,
  markAskerPush,
  pushText,
  relayOverdue,
  settleAsk,
  span,
} from "./asks.mjs";

/** The safety-net wake, in seconds, of a loop waiting on the hub. */
export const SAFETY_SEC = 60;
/** The longest wait between reconnects, in seconds (message-pickup.mjs's BACKOFF_MAX_SEC). */
export const BACKOFF_MAX_SEC = 60;
/** The first wait after a failed connect, in ms; doubled per failure in a row. */
const RETRY_MS = 2000;
/** A deadline within this many ms makes a hub loop poll. */
const SOON_MS = 60_000;
const TIMED_OUT = 75;
const PUSH_YOURSELF = 76;

/**
 * A waiter on the `asks` channel for PROJECT.
 * @param {{ project: string, env?: Record<string, string | undefined>,
 *   connect?: (url: string, opts?: any) => Promise<any>, retryMs?: number }} opts
 * @returns {{ next: (ms: number) => Promise<"notified" | "listening" | "timeout">, close: () => Promise<void> }}
 */
export function asksWaiter({ project, env = process.env, connect = connectHub, retryMs = RETRY_MS }) {
  let closed = false;
  /** @type {any} */ let db = null;
  /** @type {(() => any) | null} */ let stop = null;
  let listening = false;
  let notified = false;
  let failures = 0;
  /** @type {ReturnType<typeof setTimeout> | null} */ let retry = null;
  /** @type {(() => void) | null} */ let wake = null;
  const nudge = () => {
    const w = wake;
    wake = null;
    w?.();
  };
  const end = async (/** @type {any} */ d, /** @type {(() => any) | null} */ s) => {
    try {
      await s?.();
    } catch {
      /* already gone */
    }
    try {
      await d?.end?.();
    } catch {
      /* already gone */
    }
  };
  const open = async () => {
    retry = null;
    if (closed) return;
    /** @type {any} */ let d = null;
    try {
      d = await connect(String(hubEnv(/** @type {NodeJS.ProcessEnv} */ (env))[HUB_VAR] ?? ""), { env });
      if (closed) return void (await end(d, null));
      const s = await d.listen(
        "asks",
        (/** @type {unknown} */ payload) => {
          if (String(payload) !== project) return;
          notified = true;
          nudge();
        },
        () => {
          listening = true;
          nudge();
        },
      );
      if (closed) return void (await end(d, s));
      db = d;
      stop = s;
      failures = 0;
    } catch {
      await end(d, null);
      if (closed) return;
      failures++;
      retry = setTimeout(open, Math.min(retryMs * 2 ** (failures - 1), BACKOFF_MAX_SEC * 1000));
      retry.unref?.();
    }
  };
  void open();
  /** @returns {"notified" | "listening" | null} */
  const taken = () => {
    if (listening) return ((listening = false), "listening");
    if (notified) return ((notified = false), "notified");
    return null;
  };
  return {
    next(ms) {
      const now = closed ? "timeout" : taken();
      if (now) return Promise.resolve(now);
      return new Promise((resolve) => {
        const t = setTimeout(
          () => {
            wake = null;
            resolve("timeout");
          },
          Math.max(0, ms),
        );
        wake = () => {
          clearTimeout(t);
          resolve((!closed && taken()) || "timeout");
        };
      });
    },
    async close() {
      closed = true;
      if (retry) clearTimeout(retry);
      retry = null;
      nudge();
      const d = db;
      const s = stop;
      db = null;
      stop = null;
      await end(d, s);
    },
  };
}

/**
 * The sleep the loops share: on files the poll, on the hub the waiter's next. A loop holds one
 * of these; close() ends its waiter, if one opened.
 * @param {string} dir
 * @param {{ env: Record<string, string | undefined>, poll: number, waiter?: any,
 *   store: (dir: string) => { form: string } }} opts
 */
function sleeper(dir, { env, poll, waiter, store }) {
  /** @type {any} */ let w = null;
  return {
    /** Sleep up to MS (the poll at most on files; SAFETY_SEC at most on the hub, the poll when SOON). */
    async sleep(/** @type {number} */ ms, /** @type {boolean} */ soon) {
      if (store(dir).form !== "hub") {
        if (w) await this.close();
        await new Promise((r) => setTimeout(r, Math.max(0, Math.min(poll, ms))));
        return;
      }
      w ??= waiter ?? asksWaiter({ project: asksProjectOf(dir, env), env });
      await w.next(Math.max(0, Math.min(soon ? poll : SAFETY_SEC * 1000, ms)));
    },
    async close() {
      const x = w;
      w = null;
      await x?.close();
    },
  };
}

/** RUN's result, or MISS when the hub doesn't answer (HubDown: nothing new). */
const orDown = (/** @type {() => any} */ run, /** @type {any} */ miss) => {
  try {
    return run();
  } catch (e) {
    if (e instanceof HubDown) return miss;
    throw e;
  }
};

const DOWN = Symbol("down");
const QUEUED_ID = /^q\d+$/;

/**
 * `ask --wait <id>`: print the answer once there is one (0); a due default applied, then said;
 * a triager's settle (answer --settled) said the same way (RISA-3096);
 * 76 after the asker's own push; fail at the timeout (75) or for no ask, a report or a dismissal.
 * @param {string} dir @param {string} id
 * @param {{ timeout?: string | number | null, fail: (msg: string, code?: number) => never,
 *   print?: (line: string) => void, headless: (dir: string, session: string | null) => boolean,
 *   label: (session: string | null) => string, relayMin?: number, tenderMin?: number,
 *   coordinatorMin?: number, poll?: number, env?: Record<string, string | undefined>,
 *   waiter?: any, store?: (dir: string) => { form: string }, now?: () => number }} opts
 * @returns {Promise<number>}
 */
export async function waitAsk(
  dir,
  id,
  {
    timeout = null,
    fail,
    print = console.log,
    headless: isHeadless,
    label,
    relayMin = RELAY_MIN,
    tenderMin = TENDER_MIN,
    coordinatorMin = COORDINATOR_MIN,
    env = process.env,
    poll = (Number(env.RISA_ASK_POLL) || 2) * 1000,
    waiter,
    store = (d) => storeFor(d, { env }),
    now = Date.now,
  },
) {
  const limit = timeout == null ? Infinity : Number(timeout);
  if (!(limit >= 0)) fail("--timeout takes a number of seconds");
  const end = now() + limit * 1000;
  /** @type {boolean | null} whether the asker's record is headless (read once, on the first overdue look) */
  let headless = null;
  const nap = sleeper(dir, { env, poll, waiter, store });
  try {
    for (;;) {
      // A queued id (q<n>): file what waits here first (a down hub is no error).
      if (QUEUED_ID.test(id)) drainQueue(dir, { env });
      /** @type {any} */
      let a = orDown(() => getAsk(dir, id), DOWN);
      if (a !== DOWN) {
        a ??= fail(`no ask ${id}`);
        if (a.kind !== "question") fail(`${id} is a report: there's no answer to wait for`);
        if (a.queued) {
          // Unseen by the user until filed: no default, no push; look again after the poll.
          const t = now();
          if (t >= end) fail(`no answer to ${id} after ${limit}s`, TIMED_OUT);
          await new Promise((r) => setTimeout(r, Math.max(0, Math.min(poll, end - t))));
          continue;
        }
        if (a.id !== id) {
          print(`${id} is filed as ${a.id}`);
          id = a.id;
          // An attended asker's question (no push field): nobody else tells the user it is
          // there now, so the asker pushes it, as its own push does (RISA-1868).
          if (!a.push && !a.answeredAt && !a.doneAt) {
            print(`Now send a PushNotification: ${pushText(a, label(a.session))}`);
            print(`Then run --wait ${id} again: ${toolCmd.prd} ask --wait ${id}`);
            return PUSH_YOURSELF;
          }
        }
        if (isDue(a, now())) {
          // A waiting session applies its own default once due (a user's answer that got there first stands).
          try {
            a = orDown(() => settleAsk(dir, id, { now: now() }).ask, a);
          } catch (e) {
            if (!(e instanceof AskError)) throw e;
          }
        }
        if (a.answeredAt) {
          print(a.answer);
          if (a.defaulted && a.skeptic?.verdict === "decide")
            print(`(decided by skeptic ${a.skeptic.id}: ${a.skeptic.why}; listed under "decided for you")`);
          else if (a.defaulted)
            print(
              `(defaulted: no answer in ${span(Date.parse(a.defaultAt) - Date.parse(a.askedAt))}, so it took the recommendation at ${clock(a.answeredAt)}; the user sees it under "decided for you")`,
            );
          else if (a.settled)
            print(
              `(settled: a triager answered it at ${clock(a.answeredAt)}, not the user; the user sees it under "decided for you")`,
            );
          return 0;
        }
        if (a.doneAt) fail(`${id} was dismissed without an answer`);
        if (
          relayOverdue(a, now(), relayMin, tenderMin, coordinatorMin) &&
          !(headless ??= isHeadless(dir, a.session))
        ) {
          /** @type {any} */
          let mine = null;
          try {
            mine = orDown(
              () => markAskerPush(dir, id, { now: now(), relayMin, tenderMin, coordinatorMin }),
              DOWN,
            );
          } catch (e) {
            if (!(e instanceof AskError)) throw e; // busy: the next poll looks again
          }
          if (mine?.pushed) {
            print(`Now send a PushNotification: ${pushText(mine.ask, label(mine.ask.session))}`);
            print(`Then run --wait ${id} again: ${toolCmd.prd} ask --wait ${id}`);
            return PUSH_YOURSELF;
          }
          if (mine !== DOWN) continue;
        }
      }
      const t = now();
      if (t >= end) fail(`no answer to ${id} after ${limit}s`, TIMED_OUT);
      const ahead = t + SOON_MS;
      const soon =
        end <= ahead ||
        (a !== DOWN &&
          (isDue(a, ahead) ||
            (headless !== true && relayOverdue(a, ahead, relayMin, tenderMin, coordinatorMin))));
      await nap.sleep(end - t, soon);
    }
  } finally {
    await nap.close();
  }
}

/**
 * `asks --watch`: wait until an awaiting, unrelayed question appears that wasn't there at the
 * start (a held one counts once it no longer is), or one there turns overdue; print their ids
 * and return 0. The start is the first read the hub answers.
 * @param {string} dir
 * @param {{ print?: (line: string) => void, sessions: (dir: string) => any[], relayMin?: number,
 *   tenderMin?: number, coordinatorMin?: number, poll?: number, env?: Record<string, string | undefined>,
 *   waiter?: any, store?: (dir: string) => { form: string }, now?: () => number }} opts
 * @returns {Promise<number>}
 */
export async function watchAsks(
  dir,
  {
    print = console.log,
    sessions,
    relayMin = RELAY_MIN,
    tenderMin = TENDER_MIN,
    coordinatorMin = COORDINATOR_MIN,
    env = process.env,
    poll = (Number(env.RISA_ASK_POLL) || 2) * 1000,
    waiter,
    store = (d) => storeFor(d, { env }),
    now = Date.now,
  },
) {
  const held = (/** @type {any} */ a, /** @type {any} */ facts, /** @type {number} */ at) =>
    heldFor(a, facts, at, { tenderMin, coordinatorMin });
  // The asks awaiting an answer, unrelayed, and the session facts (the records only when one is for someone).
  const read = () => {
    const asks = listAsks(dir).filter((a) => awaitsAnswer(a) && !a.relayedAt);
    return { asks, facts: { sessions: asks.some((a) => a.for) ? sessions(dir) : [] } };
  };
  const due = (/** @type {any} */ a, /** @type {number} */ at) =>
    relayOverdue(a, at, relayMin, tenderMin, coordinatorMin);
  /** @type {Set<string> | null} */ let seen = null;
  /** @type {Set<string>} */ let overdue = new Set();
  /** @type {{ asks: any[], facts: any } | null} */ let last = null;
  const nap = sleeper(dir, { env, poll, waiter, store });
  try {
    const first = (/** @type {number} */ t0) => {
      const r = orDown(read, null);
      if (!r) return;
      const start = r.asks.filter((a) => !held(a, r.facts, t0));
      seen = new Set(start.map((a) => a.id));
      overdue = new Set(start.filter((a) => due(a, t0)).map((a) => a.id));
      last = r;
    };
    first(now());
    for (;;) {
      const t = now();
      const ahead = t + SOON_MS;
      const soon =
        last !== null &&
        /** @type {{ asks: any[], facts: any }} */ (last).asks.some(
          (a) =>
            (held(a, last?.facts, t) && !held(a, last?.facts, ahead)) ||
            (!overdue.has(a.id) && due(a, ahead)),
        );
      await nap.sleep(Infinity, soon);
      const at = now();
      if (!seen) {
        first(at);
        continue;
      }
      const r = orDown(read, null);
      if (!r) continue;
      last = r;
      const s = /** @type {Set<string>} */ (seen);
      const woke = r.asks
        .filter((a) => !held(a, r.facts, at))
        .filter((a) => !s.has(a.id) || (!overdue.has(a.id) && due(a, at)));
      if (woke.length) {
        print(woke.map((a) => a.id).join(" "));
        return 0;
      }
    }
  } finally {
    await nap.close();
  }
}
