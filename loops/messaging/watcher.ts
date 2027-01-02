// The message watcher: it runs the pickup (pickup.ts) apart from the dispatcher's tick:
// it holds one listening connection (loops/store/hub-db.ts listen on `messages`) and, as
// hubWatchStep says, picks up and drains the outbox (outbox.ts) when a notification
// names its project, each time the listen is (re)established, and every PICKUP_SEC. It
// listens on `store` too, and fetches the store at its start, on
// each new listen and on a notification naming its store (`store.moved`, sent by any machine's
// store write: loops/store/private-store-read.ts storeIdOf), never on time alone. A connect that fails waits longer each time, up to BACKOFF_MAX_SEC. After each
// pickup, and at every turn on files, it tells each live session the mail it reads
// (PickupFacts.sweep).
//
// Every machine with the project's inbox runs it (the dispatcher starts it), all in one mode: each
// pickup takes the rows that are this machine's (deliver-here.ts, asked anew each time through
// PickupFacts.where: the lead moves, and so do claims) and drains this machine's outbox. Where
// that can't be read, a pickup takes only its live sessions' rows and drops none.
//
// Its lock is watch-lock.ts's (a live holder makes it exit 0), its log
// `.loops/.messages-watch.log`. It stays up while the
// dispatcher runs (asked again each poll) or a
// session recorded on this machine is live (asked at most every SESSIONS_SEC while
// the dispatcher is gone), so a drained dispatcher cuts off no session's mail; with neither it
// exits, and on TERM; RISA_MESSAGES_WATCH=off makes it exit at once. With no inbox store it
// neither picks up nor connects: it only sweeps. `--auto` (a watcher no dispatcher started)
// records its inbox store beside the
// lock (watch-record.ts recordWatchedInbox), so a dispatcher that starts later leaves it.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { storeIdOf } from "../store/private-store-read.ts";
import { storeFor } from "../store/private-store-write.ts";
import { CONFIG_NAME, configIn, inboxStore, loadConfig } from "../config/config.ts";
import { HUB_VAR } from "../config/machine.ts";
import { connect as connectHub } from "../store/hub-db.ts";
import { defaultHub, hubEnv } from "../store/live-backend.ts";
import { mailboxDir, movedBox } from "./messages.ts";
import { drain, outboxDir } from "./outbox.ts";
import type { Where } from "./deliver-here.ts";
import { PICKUP_SEC, pickup, storeName, tellSetAside, whereIn } from "./pickup.ts";
import type { Backoff } from "./inbox-sweep.ts";
import type { PickupFacts } from "./pickup.ts";
import { releaseWatchLock, takeWatchLock, watchLockOf } from "./watch-lock.ts";
import { inboxKey, recordWatchedInbox } from "./watch-record.ts";

type Env = Record<string, string | undefined>;
/** A hub call: an op and its args, its answer (or a promise of it). */
type HubCall = (op: string, args?: any) => any;

/** Seconds the watcher rests at most between its steps, and its first wait after a failed connect. */
export const WATCH_SEC = 2;
/** The longest wait after failed connects, in seconds. */
export const BACKOFF_MAX_SEC = 60;
/** While the dispatcher is gone: seconds between the watcher's reads of the live sessions. */
export const SESSIONS_SEC = 30;

/** A turn that takes this long says in the log what each of its steps took. */
export const SLOW_TURN_MS = 1000;

/** What a turn that took SLOW_TURN_MS or more says of its STEPS (each one's end, in ms since START); null: it was quicker. */
export function slowTurn(start: number, steps: readonly (readonly [string, number])[]): string | null {
  const end = steps.at(-1)?.[1] ?? start;
  if (end - start < SLOW_TURN_MS) return null;
  const each = steps.map(([name, at], i) => `${name} ${Math.round(at - (steps[i - 1]?.[1] ?? start))}`);
  return `a slow turn, ${Math.round(end - start)} ms: ${each.join(", ")}`;
}

/**
 * The poll interval in seconds: RISA_MESSAGES_WATCH_SEC (a number above 0, fractions
 * allowed), else WATCH_SEC.
 */
export function watchSec(env: Env = process.env): number {
  const n = Number(env.RISA_MESSAGES_WATCH_SEC);
  return env.RISA_MESSAGES_WATCH_SEC && n > 0 ? n : WATCH_SEC;
}

// ---- the watcher on the hub (pure) ----------------------------------------------

export type HubWatchState = { lastPickup?: number; fetched?: boolean; failures?: number; retryAt?: number };

/** The wait after N failures in a row, in ms: EVERY, doubled per failure past the first, up to the cap. */
const waitMs = (failures: number, every: number): number =>
  1000 * Math.min(every * 2 ** Math.max(0, failures - 1), Math.max(every, BACKOFF_MAX_SEC));

/**
 * One step of the watcher on the hub. NOTIFIED: the payloads (project names) notified since
 * the last step; LISTENING: "new" (the listen was (re)established since the last step),
 * "up" (held) or "down" (no connection); NOW in ms; PROJECT this watcher's store name;
 * EVERY the poll interval in seconds (the first wait after a failed connect).
 * Picks up (and drains) on a notification naming PROJECT, a new listen, or PICKUP_SEC since
 * the last pickup (and at the start). The head check (a fetch of the store) is due at the
 * start, on a new listen, on MOVED (a notification naming this watcher's store) and, after a fetch that failed (the
 * state's `fetched` set false), with the next pickup. Down, it asks for a connect when no wait is pending, each one counted a
 * failure until a "new" resets them, the wait doubling up to BACKOFF_MAX_SEC. WAIT is the ms
 * until the next thing is due.
 */
export function hubWatchStep(
  state: HubWatchState,
  {
    notified = [],
    listening,
    now,
    project,
    every = WATCH_SEC,
    moved = false,
  }: {
    notified?: string[] | string | null;
    listening: "new" | "up" | "down";
    now: number;
    project: string;
    every?: number;
    moved?: boolean;
  },
): {
  pickup: boolean;
  head: boolean;
  connect: boolean;
  wait: number;
  state: HubWatchState;
  line: string | null;
} {
  const s = { ...state };
  let line: string | null = null;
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
  const head = moved || listening === "new" || s.fetched === undefined || (s.fetched === false && pick);
  if (head) s.fetched = true;
  const due = [(s.lastPickup as number) + PICKUP_SEC * 1000];
  if (listening === "down" && s.retryAt !== undefined) due.push(s.retryAt);
  return { pickup: pick, head, connect, wait: Math.max(0, Math.min(...due) - now), state: s, line };
}

// ---- the watcher ----------------------------------------------------------------

/**
 * The watcher for MAIN's project: returns once neither the dispatcher's lock names a live pid
 * nor a session recorded here is live (read every SESSIONS_SEC: SESSIONSSEC, for tests; TERM
 * exits the process). CONNECT (default: hub-db.ts connect) opens the hub
 * the watcher listens on, given the URL hubEnv resolves; HUB (default: hubCall with that
 * URL) is the hub call its pickup and drain make. Both are injectable so a test runs them
 * on one in-process database. AUTO records the inbox store beside the lock, as the dispatcher's
 * start does.
 */
export async function watch({
  main,
  facts,
  env = process.env,
  connect = connectHub,
  hub,
  auto = false,
  sessionsSec = SESSIONS_SEC,
}: {
  main: string;
  facts: PickupFacts;
  env?: Env;
  connect?: (url: string) => Promise<any>;
  hub?: HubCall;
  auto?: boolean;
  sessionsSec?: number;
}): Promise<void> {
  if (env.RISA_MESSAGES_WATCH === "off") return;
  const loops = join(main, ".loops");
  mkdirSync(loops, { recursive: true });
  const logFile = join(loops, ".messages-watch.log");
  const log = (line: string) => {
    try {
      appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`);
    } catch {
      // fallback: the log is best effort
    }
  };
  const lock = watchLockOf(main);
  if (!takeWatchLock(lock)) return;
  process.on("exit", () => releaseWatchLock(lock));
  process.on("SIGTERM", () => {
    log(`stopped (TERM), pid ${process.pid}`);
    process.exit(0);
  });
  const every = watchSec(env);
  const procEnv = env as NodeJS.ProcessEnv;
  const call = hub ?? defaultHub(procEnv);
  /** When the live sessions were last read with the dispatcher gone (-Infinity: read at the next turn). */
  let sessionsAt = -Infinity;
  /** Whether to stay up: the dispatcher's lock is live, or (read at most every SESSIONSSEC) a session is. */
  const stayUp = (): boolean => {
    if (facts.dispatcherLive(main)) {
      sessionsAt = -Infinity;
      return true;
    }
    const now = Date.now();
    if (now - sessionsAt < sessionsSec * 1000) return true;
    sessionsAt = now;
    // None by an answer that may be a while old: asked anew before the watcher ends on it.
    if (facts.liveSessions(main, now).size || facts.liveNow?.(main).any()) return true;
    log(
      `the dispatcher's lock is gone or names a dead pid, and no session here is live: stopping, pid ${process.pid}`,
    );
    return false;
  };
  const { config } = loadConfig({ path: configIn(main) ?? join(main, CONFIG_NAME), env });
  const where = inboxStore(config);
  const backoff: Backoff = new Map();
  if (!where) {
    // No inbox store: no pickup and no hub to listen on, only the sweep of what is filed here.
    if (auto) recordWatchedInbox({ loops }, null);
    log(`${config.name} has no inbox store: sweeping this checkout's mailboxes only, pid ${process.pid}`);
    while (stayUp()) {
      await facts.sweep({ main, env, out: log, hub: call, backoff });
      await new Promise((resolve) => setTimeout(resolve, every * 1000));
    }
    return;
  }
  const project = storeName(config);
  const store = storeFor(where.repo, { env });
  const storeId = storeIdOf(where.repo);
  if (auto) recordWatchedInbox({ loops }, inboxKey(where));
  /** Whether the last read of where the mail goes failed, so its line is said once an outage. */
  let whereFailed = false;
  let sharedFailed = false;
  /** Whether the project shares the main backlog chat; null: not known now, whatever the last read said (it may have changed). */
  const sharedNow = (): boolean | null => {
    try {
      const shared = facts.shared(main, env);
      sharedFailed = false;
      return shared;
    } catch (e) {
      if (!sharedFailed)
        log(
          `whether ${project} shares the main backlog chat can't be read (${e instanceof Error ? e.message : String(e)}): leaving its backlog's mail on the hub`,
        );
      sharedFailed = true;
      return null;
    }
  };
  /** Which rows are this machine's now; unread: only its live sessions', but for a lead's, and nothing dropped. */
  const whereNow = (): Where => {
    const shared = sharedNow();
    try {
      const w = facts.where(store, project, env);
      whereFailed = false;
      return whereIn(main, facts, { ...w, shared });
    } catch (e) {
      if (!whereFailed)
        log(
          `the lead and the claims can't be read (${e instanceof Error ? e.message : String(e)}): taking this machine's live topics' mail only`,
        );
      whereFailed = true;
      // Which lead is open wasn't read either, so a lead's row stays on the hub (RISA-5969). Nor who sits where.
      return whereIn(main, facts, {
        ...{ lead: false, holderOf: () => null, shared, leadOpen: () => null },
        seat: () => null,
      });
    }
  };
  log(`watching ${project}'s messages in ${where.repo} every ${every}s, pid ${process.pid}`);

  // The listening connection, on the hub.
  type Listener = { db: any; stop: (() => any) | null };
  let listener: Listener | null = null;
  type Listening = "new" | "up" | "down";
  let listening = "down" as Listening;
  let notified: string[] = [];
  let moved = false;
  let why = "";
  let wake: (() => void) | null = null;
  const nudge = () => {
    const w = wake;
    wake = null;
    w?.();
  };
  /** Sleep MS, or until a notification or a new listen nudges. */
  const rest = (ms: number) =>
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
    const l: Listener | null = listener;
    listener = null;
    listening = "down";
    if (!l) return;
    try {
      await l.stop?.();
    } catch {
      // fallback: already gone
    }
    try {
      await l.db.end();
    } catch {
      // fallback: already gone
    }
  };
  const open = async () => {
    const l: Listener = { db: null, stop: null };
    const stops: (() => any)[] = [];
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
          (payload: unknown) => {
            notified.push(String(payload));
            nudge();
          },
          onListen,
        ),
      );
      stops.push(
        await l.db.listen(
          "store",
          (payload: unknown) => {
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

  let hubState: HubWatchState = {};
  /** Whether MAIN's mailboxes are the hub's now; a marker that can't be read is said, and read as moved. */
  const onHub = () => {
    try {
      return movedBox(mailboxDir(main)) !== null;
    } catch (e) {
      log(`the mailbox's marker can't be read: ${e instanceof Error ? e.message : String(e)}`);
      return true;
    }
  };
  try {
    for (;;) {
      if (!stayUp()) return;
      const seen = {
        notified: notified.splice(0),
        listening,
        now: Date.now(),
        project,
        every,
        moved,
      };
      moved = false;
      if (listening === "new") listening = "up";
      const start = performance.now();
      const steps: [string, number][] = [];
      const did = (name: string) => void steps.push([name, performance.now()]);
      const step = hubWatchStep(hubState, seen);
      hubState = step.state;
      if (step.line) log(why ? `${step.line}: ${why}` : step.line);
      if (step.pickup) {
        try {
          await pickup({
            main,
            project,
            out: log,
            env,
            hub: call,
            liveSessions: facts.liveSessions,
            liveNow: facts.liveNow,
            tellUnsure: facts.tellUnsure,
            where: whereNow,
          });
        } catch (e) {
          log(`the pickup from the hub failed: ${e instanceof Error ? e.message : String(e)}`);
        }
        did("pickup");
        try {
          await drain({ hub: call, log, env: procEnv });
          await tellSetAside(outboxDir(procEnv), env, facts);
        } catch (e) {
          log(`the outbox's drain failed: ${e instanceof Error ? e.message : String(e)}`);
        }
        did("drain");
      }
      // The inbox sweep after each pickup, and on files at every turn (a moved checkout's lists
      // are hub calls: its mail comes by a pickup).
      if (step.pickup || !onHub()) {
        await facts.sweep({ main, env, out: log, hub: call, backoff });
        did("sweep");
      }
      // Last, as it takes a second and the mail above needs none of it (RISA-5302).
      if (step.head) {
        let failed: string | null = null;
        try {
          if (!store.renew()) failed = "the fetch failed";
        } catch (e) {
          failed = e instanceof Error ? e.message : String(e);
        }
        if (failed !== null) {
          log(`the store couldn't be fetched, tried again at the next pickup: ${failed}`);
          hubState.fetched = false;
        }
        did("store");
      }
      const slow = slowTurn(start, steps);
      if (slow) log(slow);
      if (step.connect && !listener) {
        await open();
        if (listener) continue;
      }
      // The listen's callbacks set LISTENING while the step awaits.
      if (!notified.length && !moved && (listening as Listening) !== "new")
        await rest(Math.min(step.wait, every * 1000));
    }
  } finally {
    await close();
  }
}
