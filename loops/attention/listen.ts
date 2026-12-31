// Waiting on the asks channel (fleet-state-3 slice 5, RISA-1330): the one call the three
// waiting loops (`ask --wait`, `asks --watch`, `tend --watch`) sleep on when an asks folder is
// on the hub, and the first two loops themselves.
//
// - asksWaiter({ project, env, connect }): PROJECT one or a list, asked anew for each notification; one connection to the hub (connect and listen,
//   the store's hub-db.ts) listening on the `asks` channel, whose payload is the project an ask
//   was created, changed or archived in (hub-asks.ts). next(ms) resolves "notified" once a
//   notification names PROJECT, "listening" each time a listen starts (the first, and every
//   reconnect: a change may have been missed), else "timeout" after MS; one waiting for the
//   next call is kept, so nothing between two calls is lost. A connect or listen that fails
//   is retried with the message pickup watcher's backoff (doubling, up to BACKOFF_MAX_SEC);
//   meanwhile next only ever gives "timeout", and never throws. close() ends the connection,
//   any retry, and a pending next ("timeout").
// - waitAsk(dir, id, opts) and watchAsks(dir, opts): `ask --wait` and `asks --watch`
//   (whose command passes its own fail, print, headless, label, waitLine and live). Each pass
//   looks at the store's form (asks-store.ts storeFor): on files it sleeps the
//   RISA_ASK_POLL poll as before; on the hub it sleeps on next(SAFETY_SEC), or the poll
//   while a deadline (the --timeout, a default, a relay turning overdue, a held question's
//   window) is within a minute, so each is still met on time. The waiter opens on the first
//   hub pass and closes on every way out. A read the hub can't answer (HubDown) is nothing
//   new: the loop goes on waiting. Both return the exit code (0, or 76 for the asker's own
//   push); fail ends them (75 at the timeout).
// - A wait on a queued id (q<n>, asks-queue.ts, fleet-state-3-2): each look drains the queue
//   first; while the ask is still queued it is neither due nor overdue (the user can't see
//   it) and the loop sleeps the poll. Once filed it prints "<q id> is filed as <a id>" once
//   and waits on the hub id; an unanswered question with no push field (an attended asker's)
//   prints the push and --wait lines for the hub id and returns 76.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connect as connectHub, HubDown } from "../store/hub-db.ts";
import { hubEnv } from "../store/live-backend.ts";
import { HUB_VAR } from "../config/machine.ts";
import { span } from "../shared/span.ts";
import { awaitingAsks, getAsk, settleAsk } from "./asks.ts";
import { AskError, isDue } from "./ask-record.ts";
import { clock } from "./ask-text.ts";
import { askNamed, asksProjectOf, drainQueue, storeFor } from "./asks-store.ts";
import { ALL_THERE, askerPushDue, heldFor, relayOverdue } from "./reach.ts";
import { markAskerPush } from "./reach-marks.ts";
import { pushLine } from "./reach-text.ts";
import type { Ask } from "./ask-record.ts";
import type { Live, Windows } from "./reach.ts";

/** The safety-net wake, in seconds, of a loop waiting on the hub. */
export const SAFETY_SEC = 60;
/** The longest wait between reconnects, in seconds (messaging/watcher.ts's BACKOFF_MAX_SEC). */
export const BACKOFF_MAX_SEC = 60;
/** The first wait after a failed connect, in ms; doubled per failure in a row. */
const RETRY_MS = 2000;
/** A deadline within this many ms makes a hub loop poll. */
const SOON_MS = 60_000;
const TIMED_OUT = 75;
const PUSH_YOURSELF = 76;

/** Nobody there to hold a question. */
const NOBODY: Live = { goBetween: false, tender: false, coordinator: false };

type Env = Record<string, string | undefined>;
type Waiter = {
  next: (ms: number) => Promise<"notified" | "listening" | "timeout">;
  close: () => Promise<void>;
};
type Store = (dir: string) => { form: string };

/** A waiter on the `asks` channel for PROJECT, or for each project of the list it gives now. */
export function asksWaiter({
  project,
  env = process.env,
  connect = connectHub,
  retryMs = RETRY_MS,
}: {
  project: string | (() => readonly string[]);
  env?: Env;
  connect?: (url: string, opts?: any) => Promise<any>;
  retryMs?: number;
}): Waiter {
  let closed = false;
  let db: any = null;
  let stop: (() => any) | null = null;
  let listening = false;
  let notified = false;
  let failures = 0;
  let retry: NodeJS.Timeout | null = null;
  let wake: (() => void) | null = null;
  const nudge = () => {
    const w = wake;
    wake = null;
    w?.();
  };
  const end = async (d: any, s: (() => any) | null) => {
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
    let d: any = null;
    try {
      d = await connect(String(hubEnv(env as NodeJS.ProcessEnv)[HUB_VAR] ?? ""), { env });
      if (closed) return void (await end(d, null));
      const s = await d.listen(
        "asks",
        (payload: unknown) => {
          const named = String(payload);
          if (typeof project === "string" ? named !== project : !project().includes(named)) return;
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
  const taken = (): "notified" | "listening" | null => {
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
 */
function sleeper(
  dir: string,
  {
    env,
    poll,
    waiter,
    store,
    others = () => [],
  }: { env: Env; poll: number; waiter?: Waiter; store: Store; others?: () => string[] },
) {
  let w: Waiter | null = null;
  return {
    /** Sleep up to MS (the poll at most on files; SAFETY_SEC at most on the hub, the poll when SOON). */
    async sleep(ms: number, soon: boolean) {
      if (store(dir).form !== "hub") {
        if (w) await this.close();
        await new Promise((r) => setTimeout(r, Math.max(0, Math.min(poll, ms))));
        return;
      }
      if (!w) {
        const own = waiter ? "" : asksProjectOf(dir, env);
        w = waiter ?? asksWaiter({ project: () => [own, ...others()], env });
      }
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
const orDown = (run: () => any, miss: any) => {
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
 */
export async function waitAsk(
  dir: string,
  id: string,
  {
    timeout = null,
    fail,
    print = console.log,
    headless: isHeadless,
    label,
    waitLine,
    windows = {},
    env = process.env,
    poll = (Number(env.RISA_ASK_POLL) || 2) * 1000,
    waiter,
    store = (d: string) => storeFor(d, { env }),
    now = Date.now,
  }: {
    timeout?: string | number | null;
    fail: (msg: string, code?: number) => never;
    print?: (line: string) => void;
    headless: (dir: string, session: string | null) => boolean;
    label: (session: string | null) => string;
    /** The command that waits on for the asker of an ask. */
    waitLine: (ask: Ask) => string;
    windows?: Windows;
    poll?: number;
    env?: Env;
    waiter?: Waiter;
    store?: Store;
    now?: () => number;
  },
): Promise<number> {
  const limit = timeout == null ? Infinity : Number(timeout);
  if (!(limit >= 0)) fail("--timeout takes a number of seconds");
  const end = now() + limit * 1000;
  /** Whether the asker's record is headless (read once, on the first overdue look). */
  let headless: boolean | null = null;
  const nap = sleeper(dir, { env, poll, waiter, store });
  try {
    for (;;) {
      // A queued id (q<n>): file what waits here first (a down hub is no error).
      if (QUEUED_ID.test(id)) drainQueue(dir, { env });
      let a: any = orDown(() => getAsk(dir, id), DOWN);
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
            print(pushLine(a, label(a.session)));
            print(`Then start your wait again: ${waitLine(a)}`);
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
          else if (a.settled && !a.onOrder)
            print(
              `(settled: a triager answered it at ${clock(a.answeredAt)}, not the user; the user sees it under "decided for you")`,
            );
          else if (a.onOrder)
            print(
              `(answered on the user's order ${a.onOrder} at ${clock(a.answeredAt)}, not by the user; they see it under "decided for you")`,
            );
          return 0;
        }
        if (a.doneAt) fail(`${id} was dismissed without an answer`);
        if (askerPushDue(a, now(), windows) && !(headless ??= isHeadless(dir, a.session))) {
          let mine: any = null;
          try {
            mine = orDown(() => markAskerPush(dir, id, { now: now(), ...windows }), DOWN);
          } catch (e) {
            if (!(e instanceof AskError)) throw e; // busy: the next poll looks again
          }
          if (mine?.pushed) {
            print(pushLine(mine.ask, label(mine.ask.session)));
            print(`Then start your wait again: ${waitLine(mine.ask)}`);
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
        (a !== DOWN && (isDue(a, ahead) || (headless !== true && askerPushDue(a, ahead, windows))));
      await nap.sleep(end - t, soon);
    }
  } finally {
    await nap.close();
  }
}

/** Where a watch that exits 0 leaves the ids it had seen, for the next watch (RISA-1787). */
const seenFile = (dir: string) => join(dir, ".watch-seen.json");

/** The ids the last watch to exit 0 had seen; null with no file, or a corrupt or unreadable one. */
function lastSeen(dir: string): Set<string> | null {
  try {
    const ids = JSON.parse(readFileSync(seenFile(dir), "utf8"))?.ids;
    if (!Array.isArray(ids) || !ids.every((x) => typeof x === "string")) return null;
    return new Set(ids);
  } catch {
    // fallback: no record, or an unreadable one, is a watch as before (seed and wait)
    return null;
  }
}

/** Record IDS as the ones this watch had seen, atomically (a temp file renamed over it). */
function recordSeen(dir: string, ids: Iterable<string>) {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
  writeFileSync(tmp, JSON.stringify({ ids: [...new Set(ids)] }) + "\n");
  renameSync(tmp, seenFile(dir));
}

/** The awaiting, unrelayed asks of the projects SHARED names, asked anew once SAFETY_SEC have passed. */
function sharedReader({
  shared,
  warn,
  now,
}: {
  shared: () => string[];
  warn: (line: string) => void;
  now: () => number;
}) {
  let projects: string[] = [];
  let listedAt = -Infinity;
  /** The projects read at least once; "" is the watch's own. */
  const wasRead = new Set<string>();
  const told = new Set<string>();
  /** Whether another project's was read in the last read. */
  let answered = false;
  /** RUN's result, or MISS when it fails: said once a watch. */
  const tried = <T>(what: string, run: () => T, miss: T): T => {
    try {
      return run();
    } catch (e) {
      if (!told.has(what)) warn(`${what} can't be read now: ${e instanceof Error ? e.message : String(e)}`);
      told.add(what);
      return miss;
    }
  };
  return {
    projects: () => projects,
    /** The watch's own asks by RUN. With others to bring, a read that fails stops none of theirs, but for a hub that is down for theirs too. */
    own(run: () => Ask[]): Ask[] {
      const ran = () => {
        const asks = run();
        wasRead.add("");
        return asks;
      };
      if (!projects.length) return ran();
      try {
        return ran();
      } catch (e) {
        if (e instanceof HubDown && !answered) throw e;
        return tried(
          "this project's own questions",
          () => {
            throw e;
          },
          [],
        );
      }
    },
    read(): Ask[] {
      const at = now();
      if (at - listedAt >= SAFETY_SEC * 1000) {
        projects = tried("the projects that share this chat", shared, projects);
        listedAt = at;
      }
      answered = false;
      return projects.flatMap((project) =>
        tried(
          `${project}'s questions`,
          () => {
            const asks = awaitingAsks({ project }).filter((a) => !a.relayedAt);
            wasRead.add(project);
            answered = true;
            return asks.map((a) => ({ ...a, id: askNamed({ project }, a.id) }));
          },
          [],
        ),
      );
    },
    /** Those of IDS that are of a project this watch never read. */
    unread: (ids: Iterable<string>) =>
      [...ids].filter((id) => !wasRead.has(id.slice(0, Math.max(0, id.indexOf("/"))))),
  };
}

/**
 * `asks --watch`: wait until an awaiting, unrelayed question appears that wasn't there at the
 * start (a held one counts once it no longer is), or one there turns overdue; print their ids
 * and return 0. The start is the first read the hub answers. A watch that returns 0 records the
 * ids it had seen (`.watch-seen.json` in DIR); the next watch's start counts any question there
 * not in that record (filed in the gap between the two) as woken at once (RISA-1787). No record,
 * or a corrupt one: it waits, its own start recorded at once. A watch that ends any other way
 * records nothing more.
 *
 * SHARED: the projects whose questions this watch brings too (agent-roles-2), asked again on each safety pass; an id
 * of theirs is `<project>/<id>` in what is printed and recorded. What waits in one read for the first time and isn't in the
 * record is told at once, so one that joins is heard of. One that can't be read stops nothing: it is said on
 * stderr, and what the record had of it stays.
 */
export async function watchAsks(
  dir: string,
  {
    print = console.log,
    live,
    windows = {},
    env = process.env,
    poll = (Number(env.RISA_ASK_POLL) || 2) * 1000,
    waiter,
    store = (d: string) => storeFor(d, { env }),
    now = Date.now,
    shared = () => [],
    warn = console.error,
  }: {
    print?: (line: string) => void;
    live: (dir: string) => Live;
    shared?: () => string[];
    warn?: (line: string) => void;
    windows?: Windows;
    poll?: number;
    env?: Env;
    waiter?: Waiter;
    store?: Store;
    now?: () => number;
  },
): Promise<number> {
  // Another project's holders are taken as there (reach.ts ALL_THERE): its records aren't read here.
  const held = (a: any, facts: any, at: number) =>
    heldFor(a, a.id.includes("/") ? { live: ALL_THERE } : facts, at, windows);
  const others = sharedReader({ shared, warn, now });
  // The asks awaiting an answer, unrelayed, and who is live (asked only when one is for someone).
  const read = () => {
    const theirs = others.read();
    const own = others.own(() => awaitingAsks(dir).filter((a) => !a.relayedAt));
    return { asks: [...own, ...theirs], facts: { live: own.some((a) => a.for) ? live(dir) : NOBODY } };
  };
  const due = (a: any, at: number) => relayOverdue(a, at, windows);
  let seen: Set<string> | null = null;
  let overdue = new Set<string>();
  let last: { asks: any[]; facts: any } | null = null;
  const before = lastSeen(dir);
  const done = (ids: string[]) => {
    print(ids.join(" "));
    recordSeen(dir, [...(seen ?? []), ...ids, ...others.unread(before ?? [])]);
    return 0;
  };
  const nap = sleeper(dir, { env, poll, waiter, store, others: others.projects });
  try {
    // The start; the ids filed since the last watch exited (none with no record of it).
    const first = (t0: number): string[] => {
      const r = orDown(read, null);
      if (!r) return [];
      const start = r.asks.filter((a: any) => !held(a, r.facts, t0));
      seen = new Set(start.map((a: any) => a.id));
      overdue = new Set(start.filter((a: any) => due(a, t0)).map((a: any) => a.id));
      last = r;
      // With no record yet this start is it, so a question filed after this watch is stopped (the
      // one wait stops it for any other result, sessions/wait-any.ts) is the next watch's to tell.
      if (!before) recordSeen(dir, seen);
      return before ? start.map((a: any) => a.id).filter((id: string) => !before.has(id)) : [];
    };
    const gap = first(now());
    if (gap.length) return done(gap);
    for (;;) {
      const t = now();
      const ahead = t + SOON_MS;
      const soon =
        last !== null &&
        (last as { asks: any[]; facts: any }).asks.some(
          (a) =>
            (held(a, last?.facts, t) && !held(a, last?.facts, ahead)) ||
            (!overdue.has(a.id) && due(a, ahead)),
        );
      await nap.sleep(Infinity, soon);
      const at = now();
      if (!seen) {
        const missed = first(at);
        if (missed.length) return done(missed);
        continue;
      }
      const r = orDown(read, null);
      if (!r) continue;
      last = r;
      const s = seen as Set<string>;
      // One of a project first read since the start, told by an earlier watch, isn't new: here or to the next watch.
      for (const { id } of r.asks) if (before?.has(id)) s.add(id);
      const woke = r.asks
        .filter((a: any) => !held(a, r.facts, at))
        .filter((a: any) => !s.has(a.id) || (!overdue.has(a.id) && due(a, at)));
      if (woke.length) return done(woke.map((a: any) => a.id));
    }
  } finally {
    await nap.close();
  }
}
