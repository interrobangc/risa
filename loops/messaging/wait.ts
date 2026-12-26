// `messages --wait`: blocks until a mailbox holds mail for its caller, prints it and stamps it shown.
// A notice of an old message's drop ends no wait by itself (isOldDrop).
//
// Whose mail it is, whether the caller's session is live, what is held from it and how a pickup runs are
// handed in (WaitFacts). A wait ends once it printed any ("taken"), once its session has ended or its
// shell is gone (both WAIT_ENDED_EXIT, taking nothing: an ended session's wait polled on for days and
// could take mail, RISA-2744, RISA-3407), or by a signal, with its last words (RISA-3506).
import { setImmediate } from "node:timers/promises";
import { mkdirSync, watch } from "node:fs";
import { unserved } from "../store/live-backend.ts";
import { formatMessages } from "./message-text.ts";
import { noneUnsure } from "./wait-end.ts";
import type { Unsure } from "./wait-end.ts";
import {
  MessageError,
  hubFailed,
  isOldDrop,
  isShownTo,
  lineOf,
  listMessages,
  markDelivered,
  markDone,
  markShown,
  movedBox,
  readConsoleKey,
  readNote,
  sentBySelf,
} from "./messages.ts";
import type { Who } from "./messages.ts";

/** --wait's poll, in ms, when the mailbox folder can't be watched. */
export const POLL_MS = 1000;
/** --wait's fallback read, in ms, while the mailbox folder is watched. */
export const WATCH_POLL_MS = 15_000;
/**
 * How long, in ms after arming, --wait's watch may still be starting: on macOS fs.watch reports
 * only a moment after it returns, and a file written in that gap fires no event (RISA-3741).
 */
export const WATCH_SETTLE_MS = 2000;
/** --wait's poll, in ms, in the settle window (WATCH_SETTLE_MS) before the watch's first event. */
export const WATCH_SETTLE_POLL_MS = 250;

/** A listing parted: what the caller is SHOWN, what is HELD from it, and UNTIL when the first of that is (null: none). */
export type Held = { shown: any[]; held: any[]; until: number | null };
const NOTHING_HELD: Held = { shown: [], held: [], until: null };

/** What a wait is handed; all but `dir` and `held` may be left out. */
export type WaitFacts = {
  /** The caller's mailbox. */
  dir: string;
  /** Which of a list is held from the caller at a time. */
  held: (list: any[], now: number) => Held;
  /** Whether the caller reads DIR now, asked before each batch; none: always. */
  reads?: (() => boolean) | null;
  /** The backlog session's own folder (backlogMailbox), read first on each pass whatever `reads` says. */
  own?: string | null;
  /** The session mail is stamped shown to; null: it takes what was never delivered. */
  who?: Who | null;
  /** The caller's session name: its own sends (sentBySelf) are left for their addressee (RISA-2699). */
  self?: string | null;
  /**
   * Whether the caller's session is live. With no `who`, its `who()` keys the pass once it names the
   * session (RISA-3185: a headless session's first wait, begun before its record, took `deliveredAt`
   * by any reader as its own, and never woke on that mail).
   */
  live?: ((() => boolean) & { who?: () => Who | null }) | null;
  /** Whether the wait's shell is gone (orphanTest). */
  orphaned?: (() => boolean) | null;
  /** The caller's pickup: runs one and answers the seconds to the next; `passIn`: the seconds to the first here. */
  pass?: (() => Promise<number>) | null;
  passIn?: number;
  /** What a stamp on the hub may have taken unsaid, shared with the caller for a signal's exit (lastWords). */
  unsures?: Unsure;
  env?: Record<string, string | undefined>;
};

/** A folder watch (fs.watch's). */
type Watcher = { close(): void; on(event: "error", listener: () => void): unknown };

/** What a wait noted of a mailbox: the last number and those never shown. */
type Noted = { last: number; unshown: number[] };

/**
 * What a wait has dealt with in the mailbox DIR, so that in a moved checkout (messages.ts
 * movedBox) it asks the hub only when there may be mail to take. `due()` is what the note says
 * now, to record once the mailbox is listed and nothing in it is left to take (`dealt`), or
 * null: nothing new, neither a number past the last nor one never shown that it didn't name
 * then (mail moved in from a file keeps its old, lower number). It is read before the list:
 * what the note has is on the hub already, and mail filed after it is in the next. A mailbox of
 * files, and one with no note to go by, is due always. `again()` forgets it: the next pass lists.
 */
function mailCursor(dir: string) {
  let seen: Noted | null = null;
  return {
    due(): Noted | null {
      const at = movedBox(dir);
      const note = at && readNote(dir);
      if (!at || !note) return { last: Infinity, unshown: [] };
      const { last, unshown } = note.boxes[at.box] ?? { last: 0, unshown: [] };
      const had = seen;
      if (had && last <= had.last && unshown.every((n) => had.unshown.includes(n))) return null;
      return { last, unshown };
    },
    dealt(noted: Noted) {
      seen = Number.isFinite(noted.last) ? noted : null;
    },
    again() {
      seen = null;
    },
  };
}

/**
 * Stamps WAITING by STAMP and returns those to print. UNSURE (ids) holds those of a stamp the
 * hub failed in, which may have been made though its answer was lost: one that SEEN then
 * finds stamped is printed all the same, since no wait would print it later. So after such an
 * outage two waits of one session may both print it, rather than neither.
 * The records are kept with their ids, for a wait ended by a signal meanwhile (lastWords).
 */
function stampToPrint(
  waiting: any[],
  unsure: Map<string, any>,
  seen: (m: any) => boolean,
  stamp: (fresh: any[]) => any[],
): any[] {
  const lost = waiting.filter(seen);
  const fresh = waiting.filter((m: any) => !seen(m));
  for (const m of fresh) unsure.set(m.id, m);
  const stamped = fresh.length ? stamp(fresh) : [];
  unsure.clear();
  return [...lost, ...stamped];
}

/**
 * A signal that came by now is handled before this resolves: node hears one only as its event loop polls,
 * and the first setImmediate may run with no poll before it. Between two takes, each hub calls that hold
 * the loop: a TERM'd wait then ends within one take, what it stamped printed, whatever its stopper allows for one.
 */
async function signalsHeard(): Promise<void> {
  await setImmediate();
  await setImmediate();
}

/**
 * Blocks until `dir` holds an undone message not yet shown to `who` (isShownTo) and not held, then prints
 * them and stamps them shown (markShown); while `reads` says false it takes none and keeps waiting
 * (another reader's). Reads on each change in the folder (one watch, closed on return) and
 * every WATCH_POLL_MS; a watch that throws or errors leaves the read every POLL_MS.
 * RISA_MESSAGES_POLL_MS sets the interval either way, but until the watch's first event, for at
 * most WATCH_SETTLE_MS after arming, the read is every WATCH_SETTLE_POLL_MS (RISA-3741: mail filed
 * while the watch is still starting fires no event). While only held messages wait, the timer is set to
 * the first one's end, so it takes each then. `own` is watched too: its undelivered messages are printed
 * and stamped delivered and done.
 *
 * In a moved checkout (messages.ts movedBox) it watches the marker's folder in place of the
 * mailboxes', making none, and lists a mailbox only when due (mailCursor), or once a message
 * held no longer is; never `dir` while `reads` says false. When a hub call fails,
 * the hub down or any other way (hubFailed), it goes on, saying so on stderr once until the
 * hub answers.
 *
 * `orphaned` and `live` are asked on each pass, before any take.
 */
export async function waitForMessages({
  dir,
  held,
  reads = null,
  own = null,
  who = null,
  self = null,
  live = null,
  orphaned = null,
  pass = null,
  passIn = 0,
  unsures = noneUnsure(),
  env = process.env,
}: WaitFacts): Promise<"taken" | "ended" | "orphaned"> {
  const set = Number(env.RISA_MESSAGES_POLL_MS) || 0;
  let wake: (() => void) | null = null;
  let watcher: Watcher | null = null;
  let ownWatcher: Watcher | null = null;
  /** The end of the settle window (WATCH_SETTLE_MS), 0 once a watch event came. */
  let settleUntil = 0;
  /** A watch event: the watch is live, so the settle window ends. */
  const event = () => {
    settleUntil = 0;
    wake?.();
  };
  const unwatch = () => {
    watcher?.close();
    watcher = null;
    ownWatcher?.close();
    ownWatcher = null;
  };
  try {
    /** The folder to watch for the mailbox D: its own, or where a moved checkout's note is. */
    const folderOf = (d: string) => {
      const root = movedBox(d)?.root;
      if (!root) mkdirSync(d, { recursive: true });
      return root ?? d;
    };
    const folder = folderOf(dir);
    const ownFolder = own && folderOf(own);
    // A change during a read wakes the wait after it: the event comes on a later turn.
    watcher = watch(folder, event) as Watcher;
    watcher.on("error", () => {
      unwatch();
      wake?.();
    });
    if (ownFolder && ownFolder !== folder) {
      ownWatcher = watch(ownFolder, event) as Watcher;
      ownWatcher.on("error", () => {
        unwatch();
        wake?.();
      });
    }
    settleUntil = Date.now() + WATCH_SETTLE_MS;
  } catch {
    unwatch();
  }
  let passAt = Date.now() + passIn * 1000;
  const mail = mailCursor(dir);
  const ownMail = own ? mailCursor(own) : null;
  const { box: unsure, own: ownUnsure } = unsures;
  /** What was held at the last list, and when the first of it no longer is. */
  let kept: Held = NOTHING_HELD;
  let keyed: string | null = null;
  /** A failed hub call was said, and no pass that asked the hub has gone through whole since. */
  let saidFailed = false;
  /** Whether this pass has listed a mailbox. */
  let asked: boolean;
  /** Takes what is here: "taken" once it printed any, "again" to look again at once, else null. */
  const take = (): "taken" | "again" | null => {
    const ownDue = ownMail?.due() ?? null;
    if (own && ownMail && ownDue !== null) {
      if (takeOwn(own, Date.now(), ownUnsure)) return "taken";
      ownMail.dealt(ownDue);
      asked = true;
    }
    const me = who ?? live?.who?.() ?? null;
    // Another key sees other mail: what was dealt with without it is looked at again.
    if ((me?.started ?? null) !== keyed) mail.again();
    keyed = me?.started ?? null;
    if (movedBox(dir) && reads && !reads()) {
      mail.again();
      kept = NOTHING_HELD;
      return null;
    }
    const now = Date.now();
    // Listed for a message held no longer, too.
    const due = mail.due();
    if (due === null && !held(kept.held, now).shown.length) return null;
    kept = held(
      listMessages(dir, { now }).filter(
        (m: any) => (!isShownTo(m, me) || unsure.has(m.id)) && !sentBySelf(m, self),
      ),
      now,
    );
    asked = true;
    const waiting = kept.shown;
    // Old drops alone end no wait: they are printed with the next mail that does (RISA-5136).
    if (waiting.length && !waiting.every(isOldDrop)) {
      // Left behind for another reader: not dealt with.
      if (reads && !reads()) {
        mail.again();
        return null;
      }
      // Stamped first: a message another reader took meanwhile is not printed twice.
      // The records as listed: one another reader stamped since is left (RISA-2424).
      const stamped = stampToPrint(
        waiting,
        unsure,
        (m: any) => isShownTo(m, me),
        (fresh: any[]) => markShown(dir, fresh, me),
      );
      if (stamped.length) {
        console.log(formatMessages(stamped, Date.now(), readConsoleKey()));
        return "taken";
      }
      mail.again();
      return "again";
    }
    if (due !== null) mail.dealt(due);
    return null;
  };
  try {
    for (;;) {
      if (pass && Date.now() >= passAt) {
        passAt = (await pass()) * 1000 + Date.now();
      }
      // Before the checks: nothing may come between them and the take, or it stamps mail for a session gone since.
      await signalsHeard();
      if (orphaned?.()) return "orphaned";
      if (live && !live()) return "ended";
      let took: "taken" | "again" | null = null;
      asked = false;
      try {
        took = take();
        if (asked) saidFailed = false;
      } catch (e) {
        if (!hubFailed(e)) throw e;
        mail.again();
        kept = NOTHING_HELD;
        if (!saidFailed)
          console.error(
            `messages: ${unserved(e) ? "the hub is down" : "a call to the hub failed"}, and this project's mail can't be read until it ${unserved(e) ? "is back" : "answers"}: this wait goes on (${lineOf(e)})`,
          );
        saidFailed = true;
      }
      if (took === "taken") return "taken";
      if (took === "again") continue;
      let poll = set || (watcher ? WATCH_POLL_MS : POLL_MS);
      // The watch may still be starting: read often until its first event (RISA-3741).
      if (watcher && Date.now() < settleUntil) poll = Math.min(poll, WATCH_SETTLE_POLL_MS);
      // A held message: wake as the first is held no longer (a few ms past, so it is over).
      if (kept.until !== null) poll = Math.min(poll, Math.max(0, kept.until - Date.now()) + 5);
      if (pass) poll = Math.min(poll, Math.max(0, passAt - Date.now()));
      await new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          wake = null;
          resolve(undefined);
        };
        const timer = setTimeout(done, poll);
        wake = done;
      });
    }
  } finally {
    unwatch();
  }
}

/**
 * Prints the backlog session's own folder's undelivered messages and stamps each delivered
 * and done (another reader may have taken one: only those this call stamped are printed);
 * returns whether it printed any. UNSURE is stampToPrint's, kept by a wait between its tries: a
 * message in it is printed even when done by now, as another reader marks done what it
 * finds stamped, printed or not. Old drops alone are left for the next mail (isOldDrop).
 */
export function takeOwn(
  own: string,
  now: number = Date.now(),
  unsure: Map<string, any> = new Map(),
): boolean {
  const waiting = listMessages(own, { now, done: unsure.size > 0 }).filter(
    (m: any) => unsure.has(m.id) || !(m.deliveredAt || m.doneAt),
  );
  if (waiting.every(isOldDrop)) return false;
  const stamped = stampToPrint(
    waiting,
    unsure,
    (m: any) => !!m.deliveredAt,
    (fresh: any[]) =>
      markDelivered(
        own,
        fresh.map((m: any) => m.id),
        now,
      ),
  );
  if (!stamped.length) return false;
  console.log(formatMessages(stamped, now, readConsoleKey()));
  for (const m of stamped) {
    try {
      markDone(own, m.id, now);
    } catch (e) {
      // A MessageError: another reader finished it.
      if (!(e instanceof MessageError)) console.error(`messages: ${m.id} isn't marked done: ${lineOf(e)}`);
    }
  }
  return true;
}
