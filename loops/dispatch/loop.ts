// The dispatcher's loop (cut from state.ts): a tick, then a sleep a new message ends early; what it does
// about a hub that is down; and the hook its end runs.
import { listMessages, movedBox, ownMailbox, readNote } from "../messaging/door.ts";
import { closeDue, endsWaiting } from "../sessions/door.ts";
import { firstLine } from "../shared/first-line.ts";
import { staleCode } from "./code-stamp.ts";

/**
 * The dispatcher's loop: STEP (one tick), then a sleep of EVERY seconds, until
 * stopped. Before each tick but the first, CURRENT (the tool's own code
 * hash) is compared with STARTED: changed, it returns { stale: true } without
 * ticking, so the caller re-execs between ticks. --once ticks once. With WOKEN the
 * sleep runs in steps of at most a second and ends early once WOKEN() is true (a new
 * message in the mailbox); without it the sleep is one call.
 */
export async function runLoop({
  every,
  once = false,
  step,
  started,
  current,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  woken,
  onError,
}: {
  every: number;
  once?: boolean;
  step: () => unknown;
  started: string | null;
  current: () => string | null;
  sleep?: (ms: number) => Promise<unknown>;
  woken?: () => boolean;
  /** A step threw E: the extra ms to wait on top of EVERY and go on, or null to rethrow. */
  onError?: (e: unknown) => number | null;
}) {
  for (let n = 0; ; n++) {
    if (n > 0) {
      const now = current();
      if (staleCode(started, now)) return { stale: true, from: started, to: now };
    }
    let extra = 0;
    try {
      await step();
    } catch (e) {
      const wait = onError ? onError(e) : null;
      if (wait === null || once) throw e;
      extra = wait;
    }
    if (once) return { stale: false };
    if (extra) await sleep(extra);
    if (!woken) {
      await sleep(every * 1000);
      continue;
    }
    for (let left = every * 1000; left > 0; left -= 1000) {
      await sleep(Math.min(1000, left));
      if (left > 1000 && woken()) break;
    }
  }
}

/** Whether E is the hub down or too old (hub-db.ts HubDown, HubOld; by name across the bridge). */
export const hubOut = (e: unknown) => {
  const name = (e as any)?.name;
  return name === "HubDown" || name === "HubOld";
};

/**
 * The loop's onError for a down hub: a hub error (hubOut) says one line per outage through SAY
 * and gives the backoff, 5 s doubling to 60 s; any other error gives null. CLEAR, after a step
 * that ended cleanly, resets both.
 */
export function hubOutage(say: (line: string) => void) {
  let backoff = 0;
  let told = false;
  return {
    onError(e: unknown) {
      if (!hubOut(e)) return null;
      if (!told) {
        say(`dispatch: the hub went down (${firstLine(e)}); the dispatcher waits and goes on`);
        told = true;
      }
      backoff = backoff ? Math.min(backoff * 2, 60) : 5;
      return backoff * 1000;
    },
    clear() {
      backoff = 0;
      told = false;
    },
  };
}

/**
 * Whether the mailbox holds a message the last tick didn't see: any id in UNDELIVERED
 * not in SEEN.
 */
export function newMail(seen: Iterable<string>, undelivered: Iterable<string>) {
  const known = new Set(seen);
  for (const id of undelivered) if (!known.has(id)) return true;
  return false;
}

/** What was last said of a mailbox that can't be read; null once one could. */
let mailTold: string | null = null;

/**
 * The ids of the undelivered messages in MAIN's own mailbox (messages.ts ownMailbox),
 * oldest first; null when it can't be read. In a moved checkout they are the pickup's note's
 * (messages.ts readNote; none yet: null), never a hub call. Each tick lists them (its `mail`), and the
 * loop's sleep wakes on one the tick didn't see.
 */
export function undeliveredIds(main: string, env = process.env) {
  try {
    const dir = ownMailbox(main, env);
    const at = movedBox(dir);
    const note = at && readNote(dir);
    const ids = at
      ? note && (note.boxes[at.box]?.unshown ?? []).map((n) => `m${n}`)
      : listMessages(dir)
          .filter((m) => !m.deliveredAt)
          .map((m) => String(m.id));
    mailTold = null;
    return ids;
  } catch (e) {
    // Once per failure: the loop's sleep reads it every second.
    const told = `state: the mailbox unreadable: ${(e as Error).message}`;
    if (told !== mailTold) console.error(told);
    mailTold = told;
    return null;
  }
}

/**
 * What ends the sleep between ticks early (runLoop's `woken`) in P's project: a message the last tick didn't see, or
 * a session the last tick left running until its turn is over (sessions' closeRun) that may be ended now, its turn
 * over during that tick too. A tick says when it begins and, with the ids it saw, that it is done: one that failed
 * leaves no session to wake for.
 */
export function sleepWake({ main, sessions }: { main: string; sessions: string }, env = process.env) {
  let seen: string[] = [];
  let waiting: string[] = [];
  let began = 0;
  return {
    ticking() {
      waiting = [];
      began = Date.now();
    },
    ticked(mail: string[]) {
      seen = mail;
      waiting = endsWaiting(sessions, began);
    },
    woken: () =>
      newMail(seen, undeliveredIds(main, env) ?? []) || waiting.some((name) => closeDue(sessions, name)),
  };
}

/** The end hook a running dispatcher sets (RISA-1037): main's own rejection reaches it too. */
let onEnd: ((why: string) => void) | null = null;

/** Sets the end hook (main, once its stop mark is ready). */
export const setOnEnd = (fn: ((why: string) => void) | null) => {
  onEnd = fn;
};

/** The end hook main set, or null before it did. */
export const endHook = () => onEnd;
