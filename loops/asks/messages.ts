// Messages between projects' backlog sessions: the message shape and the local
// mailbox. This module only reads and writes what it is handed: the command line
// and the pickup gather and act.
//
// A message: { id, from: { project, machine, session }, to, text, sentAt }.
// On the hub it travels as a signed envelope with a store id (the sender's machine,
// the time and a random suffix). On the home
// machine it lands in the mailbox: one JSON file per message in the main
// checkout's `.loops/.messages/` (machine local, untracked), ids m1, m2, …
// created exclusively as the notice board creates its files (link(2) of a fully
// written temp file; the high-water folder, so an id is never reused after its
// file is pruned). Each mailbox file keeps `storeId` (null for a local send),
// `deliveredAt` and `doneAt`; done files are pruned 5 days after `doneAt`. A hub-borne one
// (direct-messaging) also keeps `hubId` and `verified`, and `readSent` once its done mark is
// on the hub as read (unsentReads, markReadSent: the pickup pushes them). A watch
// (message.ts waitForMessages) also stamps `shownTo`, the sessions (record name and
// start) it has printed the message to: a later session is shown an undone one again.
// Each stamp counts up `shown` and is a claim (stampListed, RISA-2424): of readers that
// listed a message at one stamp, only one stamps and prints it.
//
// A console message (RISA-1215: `message --console`) also keeps `via: "console"` and
// `console: { id, to, sentAt, sig }`, the signed fields as the console sent them. It is
// the user's word only when `verifyConsole` holds under the key file `console.key` in
// RISA_CONSOLE_DIR (else ~/.risa/console/); otherwise it reads as a peer's message
// marked an unverified console claim. Nothing is dropped.
//
// A console message to a recorded session other than `backlog` and `coordinator`
// (console-direct) waits in that session's own mailbox,
// `<main>/.loops/.messages-to/<session>/` (sessionMailbox); `coordinator`'s is the project
// mailbox, the one it reads (RISA-2383),
// the same file format; it and its queued copy also keep `session`, the record's name.
//
// The backlog session's own folder (RISA-1761), `<main>/.loops/.messages-to/backlog/`
// (backlogMailbox, and `sessionMailbox(main, "backlog")`), is apart from the project
// mailbox: a `message --to backlog` files there, and while a backlog session is live, a send to the own project from
// the live coordinator (message.ts send) and a wait's wake the backlog session declared
// (dispatch/job-watch.ts tell) file there. Only the backlog session reads it, first,
// never yielding it to the coordinator, and stamps each message done as it is delivered.
//
// A report message (isReport: its text opens `Report (<kind>) from `, as report.ts
// reportMessage writes it) is left to the tender (agent-roles-tender) while both a
// coordinator and a tender are live and it is under REPORT_MIN minutes old (leftToTender):
// the mailbox's listing and `messages --wait` (message.ts) leave it out, marking it
// neither delivered nor done; past the window it is the coordinator's. Its age is from
// `sentAt`, the time createMessage stamps or, for a report from another machine, the
// sender's clock: one picked up late may so be the coordinator's at once. One owner at a
// time: while leftToTender holds the report is the tender's, after it the coordinator's.
//
// Any message left undone past UNDONE_MIN minutes (staleUndone, RISA_UNDONE_MIN) while a
// coordinator is live is one the coordinator isn't reading: the tender nudges it once
// per message (sessions/tend.ts).
//
// A moved checkout (direct-messaging-3): its project mailbox holds the marker ON_HUB, and
// its mailboxes are the hub's (store/hub-mailbox.ts mailbox.*), each still named by its
// folder path (movedBox). listMessages, markDelivered, markShown and markDone go there with
// the records, returns and refusals of the files; a hub that can't serve is HubDown, never an
// empty list. createMessage is refused there: a message for a mailbox of this machine goes
// through the hub (message.ts deliverLocal), as localRecord builds it. The note NOTE beside the marker says who has
// mail (readNote, writeNote; the pickup alone writes it): a hint that spares a reader on a
// timer its hub call (mayHold), never an answer about a message. The session hook keeps a cursor
// beside it, `.seen/<session>.json` (mailDue, dealtWith), and asks the hub only for mail past it;
// the pickup removes one not written for SEEN_KEEP_MS (sweepSeen).
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { raiseSeq, readSeq } from "./notices.ts";
import { headOf } from "../shared/is-main.mjs";
import { HubDown } from "../store/hub-db.ts";
import { hubCall } from "../store/hub.ts";
import { defaultHub, hubEnv, inQuietPeriod, unserved, viaHub } from "../store/live-backend.ts";

/** The longest text a message may carry, and the most the outbox may hold. */
export const MAX_TEXT = 2000;
export const MAX_QUEUED = 200;
/** How long a done message's file is kept. */
export const DONE_KEEP_MS = 5 * 24 * 60 * 60_000;

const ID_FILE = /^m(\d+)\.json$/;

export class MessageError extends Error {}

const errCode = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code;

/** The console key: the 32 bytes of its key file. */
type ConsoleKey = ReturnType<typeof Buffer.from>;

/** A session by its record's name and start. */
export type Who = { session: string; started: string };

/** The hub mailbox a moved checkout's folder names (movedBox). */
export type MovedBox = {
  project: string;
  machine: string;
  box: string;
  root: string;
  at?: string;
  floors: boolean;
};

/** The note of who has mail in a moved checkout (readNote). */
export type Note = {
  v: 1;
  at: string;
  boxes: Record<string, { open: number; last: number; unshown: number[] }>;
};

/** A message as createMessage takes it (localRecord too). */
export type NewMessage = {
  from: { project: string; machine: string; session?: string | null };
  to: string;
  text: string;
  sentAt?: string;
  storeId?: string | null;
  via?: string;
  console?: { id: string; to: string; sentAt: string; sig: string };
  session?: string | null;
  inReplyTo?: string | null;
  hubId?: string | number | null;
  verified?: boolean;
  now?: number;
};

/** A drop notice (dropNotice): the record a sender's mailbox gets for a message dropped unread. */
export type DropNotice = {
  id: string;
  from: { project: string; machine: string; session: string };
  to: string;
  session?: string;
  inReplyTo: string;
  text: string;
  sentAt: string;
};

/** A store id: the sender's machine, the time and a random suffix. */
export const newStoreId = (machine: string, now: number = Date.now()): string =>
  `${machine}-${now}-${Math.random().toString(36).slice(2, 8).padEnd(6, "0")}`;

export const isText = (v: unknown): v is string => typeof v === "string";
/** Refuses (a MessageError) a text that is empty or over MAX_TEXT. */
export const checkText = (text: unknown): void => {
  if (!isText(text) || !text.trim()) throw new MessageError("a message needs its text");
  if (text.length > MAX_TEXT)
    throw new MessageError(`a message is at most ${MAX_TEXT} characters (this one has ${text.length})`);
};

// ---- console messages ----

/** The console key's folder: RISA_CONSOLE_DIR, else ~/.risa/console. */
export const consoleDir = (env: NodeJS.ProcessEnv = process.env): string =>
  env.RISA_CONSOLE_DIR || join(homedir(), ".risa", "console");

const HEX_KEY = /^[0-9a-f]{64}$/i;

/**
 * The console key: the 32 bytes the key file's 64 hex characters decode to, or null
 * (no file, or not a key: nothing verifies).
 */
export function readConsoleKey(env: NodeJS.ProcessEnv = process.env): ConsoleKey | null {
  let text: string;
  try {
    text = readFileSync(join(consoleDir(env), "console.key"), "utf8").trim();
  } catch {
    return null;
  }
  return HEX_KEY.test(text) ? Buffer.from(text, "hex") : null;
}

/** The hex HMAC-SHA256 a console signs a message with. */
export const consoleSig = (
  key: ConsoleKey,
  { id, to, text, sentAt }: { id: string; to: string; text: string; sentAt: string },
): string =>
  createHmac("sha256", key)
    .update(Buffer.from(JSON.stringify([id, to, text, sentAt]), "utf8"))
    .digest("hex");

/**
 * Whether a mailbox message's console signature holds under KEY: the HMAC-SHA256
 * over `JSON.stringify([console.id, console.to, text, console.sentAt])`, compared
 * timing-safe with `console.sig`. Pure. MESSAGE: a mailbox record, any shape.
 */
export function verifyConsole(message: any, key: ConsoleKey | null): boolean {
  const c = message?.console;
  if (!key || !c || typeof c !== "object") return false;
  if (![c.id, c.to, c.sentAt, message.text].every(isText)) return false;
  if (!isText(c.sig) || !/^[0-9a-f]{64}$/.test(c.sig)) return false;
  const want = Buffer.from(
    consoleSig(key, { id: c.id, to: c.to, text: message.text, sentAt: c.sentAt }),
    "hex",
  );
  return timingSafeEqual(want, Buffer.from(c.sig, "hex"));
}

/**
 * Who a mailbox message speaks for: "user" (a console message that verifies),
 * "claim" (`via: "console"` that doesn't) or "peer".
 */
export const speakerOf = (message: any, key: ConsoleKey | null): "user" | "claim" | "peer" =>
  message?.via === "console" ? (verifyConsole(message, key) ? "user" : "claim") : "peer";

// ---- the mailbox ----

/** A project's mailbox folder, from its main checkout. */
export const mailboxDir = (main: string): string => join(main, ".loops", ".messages");

/**
 * This project's own mailbox: RISA_MESSAGES_DIR when set, else its main
 * checkout's. Never use it for a peer's mailbox (that is always mailboxDir).
 */
export const ownMailbox = (main: string, env: NodeJS.ProcessEnv = process.env): string =>
  env.RISA_MESSAGES_DIR || mailboxDir(main);

const SESSION_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * A recorded session's own mailbox (console-direct): `backlog`'s its own folder
 * (backlogMailbox), `coordinator`'s the project's own (ownMailbox; the coordinator reads no
 * other, RISA-2383), any other name's `<main>/.loops/.messages-to/<name>/`. The one place a
 * session's mailbox path is built. Throws a MessageError on a name that isn't a
 * session name (the records' rule).
 */
export function sessionMailbox(main: string, name: string, env: NodeJS.ProcessEnv = process.env): string {
  if (name === "backlog") return backlogMailbox(main);
  if (name === "coordinator") return ownMailbox(main, env);
  if (!SESSION_NAME.test(String(name ?? ""))) throw new MessageError(`not a session name: ${name}`);
  return join(main, ".loops", ".messages-to", name);
}

/**
 * The backlog session's own folder: `<main>/.loops/.messages-to/backlog/`, apart from the
 * project mailbox (ownMailbox); `sessionMailbox(main, "backlog")` names it too.
 */
export function backlogMailbox(main: string): string {
  return join(main, ".loops", ".messages-to", "backlog");
}

// ---- a moved checkout's mailboxes: the hub's (direct-messaging-3) ----

/**
 * The marker file in a moved checkout's project mailbox: `{ v: 1, project, machine, at, floors? }`,
 * FLOORS once each mailbox's highest number is on the hub (message-pickup.ts sweepFiles).
 */
export const ON_HUB = ".on-hub";

/**
 * The hub mailbox the folder DIR names, or null for a checkout not moved: the folder holding
 * the marker is box "" (the project's), `<loops>/.messages-to/<name>` is box NAME, its marker
 * the one in `<loops>/.messages`. ROOT is the marker's folder. A marker that can't be read is
 * thrown, never taken for a checkout on files.
 */
export function movedBox(dir: string): MovedBox | null {
  const to = dirname(dir);
  const own = basename(to) === ".messages-to";
  const root = own ? join(dirname(to), ".messages") : dir;
  const file = join(root, ON_HUB);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if (errCode(e) === "ENOENT") return null;
    throw e;
  }
  const bad = `${file} must hold { "v": 1, "project", "machine" }`;
  let marker: any;
  try {
    marker = JSON.parse(text);
  } catch (e) {
    throw new Error(bad, { cause: e });
  }
  if (marker?.v !== 1 || !marker.project || !marker.machine) throw new Error(bad);
  const { project, machine, at } = marker;
  return { project, machine, box: own ? basename(dir) : "", root, at, floors: marker.floors === true };
}

/**
 * Write the marker whole in ROOT, a checkout's project mailbox (mailboxDir): from then on its
 * mailboxes are the hub's. The move's (mailbox-move.ts), and sweepFiles' once the floors are up.
 */
export function writeMarker(
  root: string,
  {
    project,
    machine,
    at,
    floors = false,
  }: { project: string; machine: string; at?: string; floors?: boolean },
): void {
  mkdirSync(root, { recursive: true });
  writeWhole(root, ON_HUB, { v: 1, project, machine, at, ...(floors ? { floors } : {}) });
}

/**
 * How a call on a moved mailbox reaches the hub: HUB in place of the machine's own, a time
 * limit for the call, and the folder of the shared hub state (live-backend.ts cacheDir).
 */
export type HubOpts = {
  hub?: (op: string, args?: any, opts?: { timeoutMs: number }) => any;
  timeoutMs?: number;
  stateDir?: string;
};

/** The errors of hub calls on a mailbox that failed with the hub serving (hubFailed). */
const failedCalls: WeakSet<Error> = new WeakSet();

/**
 * Whether E is a failed hub call on a moved mailbox: the hub couldn't serve (HubDown), or the
 * call failed some other way (a dropped connection, a query's error); never a MessageError,
 * a refusal, nor a fault of this process.
 */
export const hubFailed = (e: unknown): boolean => unserved(e) || (e instanceof Error && failedCalls.has(e));

/**
 * Operation OP on the hub mailbox AT; HubDown when the hub can't serve. Through viaHub, or
 * with TIMEOUTMS straight to the hub in that limit: no call in a quiet period viaHub
 * recorded, and none recorded, as claims and sends share that state and one slow hook must
 * not stop them.
 */
function onMailbox(
  { project, machine, box }: { project: string; machine: string; box: string },
  op: string,
  args: object,
  { hub, timeoutMs, stateDir }: HubOpts = {},
): any {
  const full = { project, machine, box, ...args };
  let failure: any = null;
  const call = () => {
    try {
      if (timeoutMs == null) return (hub ?? defaultHub())(op, full);
      return hub ? hub(op, full, { timeoutMs }) : hubCall(op, full, { env: hubEnv(process.env), timeoutMs });
    } catch (e) {
      if (unserved(e)) failure = e;
      else if (e instanceof Error) failedCalls.add(e);
      throw e;
    }
  };
  if (timeoutMs == null) {
    const r: { down: boolean; result?: any } = viaHub(call, { kind: "messages", dir: stateDir });
    if (!r.down) return r.result;
  } else if (!inQuietPeriod({ dir: stateDir })) {
    try {
      return call();
    } catch (e) {
      if (!failure) throw e;
    }
  }
  if (failure?.name === "HubDown") throw failure;
  throw new HubDown(failure?.message ?? "the hub didn't answer a moment ago: not asked again yet", {
    cause: failure,
  });
}

/** The number of a message id as a hub row keeps it (an int), else null. */
const numOf = (id: unknown): number | null => {
  const n = Number(/^m([1-9]\d*)$/.exec(String(id ?? ""))?.[1]);
  return n <= 0x7fffffff ? n : null;
};

/** stampListed on the hub mailbox AT: its WHO rule (null: not yet shown at all) is the operation's. */
function stampOnHub(
  at: MovedBox,
  listed: (string | any)[],
  who: Who | null,
  now: number,
  opts: HubOpts | undefined,
): any[] {
  const entries = hubEntries(listed);
  if (!entries.length) return [];
  return onMailbox(at, "mailbox.shown", { entries, who, now: new Date(now).toISOString() }, opts);
}

/** LISTED as a hub stamp's entries: each number with the stamp count its record shows (a bare id: any). */
function hubEntries(listed: (string | any)[]): { num: number | null; gen: number | null }[] {
  const gens = new Map<number | null, number | null>(
    listed.map((x): [number | null, number | null] =>
      typeof x === "string" ? [numOf(x), null] : [numOf(x?.id), stampGen(x)],
    ),
  );
  gens.delete(null);
  return [...gens].map(([num, gen]) => ({ num, gen }));
}

/** The longest local id: an outbox file's name, and a drop notice's after it, fit in 255 bytes. */
const LOCAL_ID_MAX = 200;

/**
 * The hub id of a message for a mailbox of PROJECT on MACHINE, from its caller's own ID, so the
 * same message delivered again is the same row: it names an outbox file, so a character outside
 * `[A-Za-z0-9._-]` is `-`. One changed so, or cut to LOCAL_ID_MAX, ends in a short hash of ID, so
 * two ids never become one row (RISA-3526). With no id, a new store id.
 */
export function localId(
  { project, machine }: { project: string; machine: string },
  id?: string | null,
  now: number = Date.now(),
): string {
  if (!id) return newStoreId(machine, now);
  const safe = (s: string): string => s.replace(/[^A-Za-z0-9._-]/g, "-");
  const full = safe(`${project}-${machine}-${id}`);
  if (safe(id) === id && full.length <= LOCAL_ID_MAX) return full;
  const hash = createHash("sha256").update(id).digest("hex").slice(0, 12);
  return `${full.slice(0, LOCAL_ID_MAX - hash.length - 1)}-${hash}`;
}

/**
 * The hub record, unsigned, of MESSAGE (createMessage's) for DIR, a mailbox of a moved checkout:
 * `to` its project, `session` its box (none for the project's), and `keep`, so this machine's
 * pickup files it whether or not the session is live. A console message's id is made from the
 * console's, any other's from its `storeId` (localId), which is kept too (a wait is known by it).
 */
export function localRecord(
  dir: string,
  { from, text, sentAt, storeId, via, console: signed, inReplyTo, now }: NewMessage,
) {
  const at = movedBox(dir);
  if (!at) throw new MessageError(`${dir} is not on the hub: its messages are files (createMessage)`);
  const time = now ?? Date.now();
  return {
    id: localId(at, storeId || signed?.id, time),
    from: { project: from.project, machine: from.machine, session: from.session ?? null },
    to: at.project,
    text,
    sentAt: sentAt ?? new Date(time).toISOString(),
    keep: true,
    ...(at.box ? { session: at.box } : {}),
    ...(storeId ? { storeId } : {}),
    ...(via ? { via } : {}),
    ...(signed ? { console: { id: signed.id, to: signed.to, sentAt: signed.sentAt, sig: signed.sig } } : {}),
    ...(inReplyTo ? { inReplyTo } : {}),
  };
}

// ---- the note: who has mail, in a moved checkout ----

/** The note's file, beside the marker: `{ v: 1, at, boxes: { [box]: { open, last, unshown } } }`. */
export const NOTE = ".waiting.json";
/** How old a note may be and still be believed: past it, no pickup runs. */
export const NOTE_STALE_MS = 90_000;

/** The notes readNote has said it can't use, each until it reads well again. */
const badNotes: Set<string> = new Set();

/**
 * The note of the moved checkout whose mailbox folder DIR is, or null: not moved, none
 * written yet, or not a note, which is said on stderr once (RISA-3516). `at` is its time
 * (ISO); per box, the open messages' count, the last number given and the numbers never shown
 * (mailbox.summary).
 */
export function readNote(dir: string): Note | null {
  const at = movedBox(dir);
  if (!at) return null;
  const file = join(at.root, NOTE);
  let why = "it is not a v1 note";
  try {
    const note = JSON.parse(readFileSync(file, "utf8"));
    if (note?.v === 1 && note.boxes && typeof note.boxes === "object") {
      badNotes.delete(file);
      return note;
    }
  } catch (e) {
    // fallback: no note is no hint, and its reader asks the hub
    if (errCode(e) === "ENOENT") return null;
    if (!(e instanceof SyntaxError)) throw e;
    why = e.message;
  }
  if (!badNotes.has(file))
    process.stderr.write(
      `messages: ${file} can't be used (${why}): no hint of new mail until a pickup rewrites it\n`,
    );
  badNotes.add(file);
  return null;
}

/**
 * Write the note in ROOT (the marker's folder), whole by rename, from SUMMARY
 * (mailbox.summary's answer). The pickup's alone.
 */
export function writeNote(root: string, summary: Note["boxes"], now: number = Date.now()): void {
  writeWhole(root, NOTE, { v: 1, at: new Date(now).toISOString(), boxes: summary });
}

/** Whether NOTE is recent enough to be believed. */
const isFresh = (note: { at: string }, now: number): boolean =>
  Math.abs(now - Date.parse(note.at)) < NOTE_STALE_MS;

/**
 * Whether the mailbox DIR may hold an open message: false only in a moved checkout whose note
 * is fresh and names none open there. For a reader on a timer, before it lists.
 */
export function mayHold(dir: string, now: number = Date.now()): boolean {
  const at = movedBox(dir);
  const note = at && readNote(dir);
  if (!at || !note || !isFresh(note, now)) return true;
  return (note.boxes[at.box]?.open ?? 0) > 0;
}

// ---- what a session has dealt with, in a moved checkout: the hook's ----

/** The cursors' folder, beside the marker: one `<session>.json` each. */
const SEEN = ".seen";

/** How long a cursor file no one writes is kept (sweepSeen). */
export const SEEN_KEEP_MS = 14 * 24 * 60 * 60_000;

/** How often a hook may start a pickup for a checkout whose note is missing or stale. */
export const PASS_EVERY_MS = 60_000;

/** How often the hooks of a checkout say that the hub is down. */
export const SAY_DOWN_EVERY_MS = 60_000;

/**
 * A session's cursor: the session's start and, per box, the last number dealt with, when that
 * was recorded, and when to look again whatever the note says.
 */
type Seen = { started: string; boxes: Record<string, { last: number; at: string; again: string | null }> };

/** WHO's cursor beside the marker in ROOT, or null: none yet, or another start's. */
function readSeen(root: string, who: Who): Seen | null {
  try {
    const seen = JSON.parse(readFileSync(join(root, SEEN, `${who.session}.json`), "utf8"));
    return seen?.started === who.started && seen.boxes ? seen : null;
  } catch (e) {
    // fallback: with no usable cursor its mail is due, and dealing with it writes a new one
    if (errCode(e) === "ENOENT" || e instanceof SyntaxError) return null;
    throw e;
  }
}

/**
 * Remove the cursor files beside the marker in ROOT not written for SEEN_KEEP_MS: nothing else
 * ends one, and a session that still lives then only lists its mail once more.
 */
export function sweepSeen(root: string, now: number = Date.now()): void {
  const dir = join(root, SEEN);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    if (errCode(e) === "ENOENT") return;
    throw e;
  }
  for (const name of names) {
    const file = join(dir, name);
    const at: number | undefined = statSync(file, { throwIfNoEntry: false })?.mtimeMs;
    if (at !== undefined && now - at > SEEN_KEEP_MS) gone(file);
  }
}

/** The numbers NOTE lists as never shown in BOX. */
const unshownIn = (note: Note | null | undefined, box: string): number[] => note?.boxes[box]?.unshown ?? [];

/**
 * The highest number the note gives for the mailbox DIR of a moved checkout (0: no note, or none
 * there): the last one given in the project's, which each reader reads for itself; in any other,
 * read until shown once, the highest not yet shown, so mail its own wait took isn't new.
 */
export function notedLast(dir: string): number {
  const at = movedBox(dir);
  const note = at && readNote(dir);
  if (!at || !note) return 0;
  return at.box === "" ? (note.boxes[""]?.last ?? 0) : Math.max(0, ...unshownIn(note, at.box));
}

/**
 * Whether WHO must ask the hub for the mailbox DIR of a moved checkout: the note has a number
 * past the last one WHO dealt with (dealtWith), the time to look again has come, or nothing is
 * recorded for this start of WHO. A note written since the record that still names a message
 * never shown is due too, whatever its number: one moved in from a file keeps its old, lower
 * one. With WHO null (a session with no start), mayHold's rule.
 */
export function mailDue(dir: string, who: Who | null, now: number = Date.now()): boolean {
  const at = movedBox(dir);
  if (!at || !who) return mayHold(dir, now);
  const seen = readSeen(at.root, who)?.boxes[at.box];
  if (!seen || (seen.again && now >= Date.parse(seen.again)) || notedLast(dir) > seen.last) return true;
  // A message left to the tender stays unshown until `again`.
  if (seen.again) return false;
  const note = readNote(dir);
  return !!note && Date.parse(note.at) > Date.parse(seen.at) && unshownIn(note, at.box).length > 0;
}

/**
 * Record that WHO has dealt with every message of the moved mailbox DIR up to LAST: each was
 * shown to it, or is another's until AGAIN (ms), when it looks again. LAST is the highest number
 * of a list, or of the note as it was before that list (notedLast), never of a later note: that
 * one may name mail the list didn't hold. Nothing for a WHO of null. Two calls of one session
 * may write over each other: the older record only makes mail due once more.
 */
export function dealtWith(
  dir: string,
  who: Who | null,
  { last, again = null }: { last: number; again?: number | null },
  now: number = Date.now(),
): void {
  const at = movedBox(dir);
  if (!at || !who) return;
  const record = {
    last,
    at: new Date(now).toISOString(),
    again: again === null ? null : new Date(again).toISOString(),
  };
  const boxes = { ...readSeen(at.root, who)?.boxes, [at.box]: record };
  mkdirSync(join(at.root, SEEN), { recursive: true });
  writeWhole(join(at.root, SEEN), `${who.session}.json`, { started: who.started, boxes });
}

/** How long after a hub call that failed a session asks again for what the note won't tell it of. */
export const ASK_AGAIN_MS = 60_000;

/**
 * Put WHO's time to look again at the moved mailbox DIR off by ASK_AGAIN_MS, once it has come: for
 * a list that failed, so a hub that can't answer isn't asked at every call for that alone. Mail
 * past the last number dealt with stays due.
 */
export function lookLater(dir: string, who: Who | null, now: number = Date.now()): void {
  const at = movedBox(dir);
  const seen = at && who && readSeen(at.root, who)?.boxes[at.box];
  if (!seen || !seen.again || now < Date.parse(seen.again)) return;
  dealtWith(dir, who, { last: seen.last, again: now + ASK_AGAIN_MS }, now);
}

/**
 * Whether the caller is the one to do, in a moved checkout, what its hooks do at most once every
 * EVERYMS between them all: the claim file NAME beside the marker in ROOT, by its time.
 */
const dueOnce = (root: string, name: string, now: number, everyMs: number): boolean =>
  takeClaim(root, join(root, name), now, everyMs);

/**
 * Whether the caller is to say that the hub is down, for the mailbox DIR: no other hook of its moved
 * checkout was told so in the last SAY_DOWN_EVERY_MS (the claim file `.said-down`).
 */
export function sayDownDue(dir: string, now: number = Date.now()): boolean {
  const at = movedBox(dir);
  return !at || dueOnce(at.root, ".said-down", now, SAY_DOWN_EVERY_MS);
}

/**
 * Whether the caller is to start a pickup for the moved checkout whose project mailbox is DIR:
 * its note is missing or stale (no watcher keeps it), and no other caller was told so in the last
 * PASS_EVERY_MS (the claim file `.pass`'s time).
 */
export function passDue(dir: string, now: number = Date.now()): boolean {
  const at = movedBox(dir);
  if (!at) return false;
  const note = readNote(dir);
  return !(note && isFresh(note, now)) && dueOnce(at.root, ".pass", now, PASS_EVERY_MS);
}

// ---- the files ----

const tmpName = (dir: string): string =>
  join(dir, `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
const gone = (file: string): void => {
  try {
    unlinkSync(file);
  } catch (e) {
    if (errCode(e) !== "ENOENT") throw e;
  }
};

const idNumbers = (dir: string): number[] => {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    if (errCode(e) === "ENOENT") return [];
    throw e;
  }
  return names.flatMap((n) => {
    const m = ID_FILE.exec(n);
    return m ? [Number(m[1])] : [];
  });
};

/** Message file N of DIR, any shape (null: none, or not JSON). */
const readOne = (dir: string, n: number): any => {
  try {
    return JSON.parse(readFileSync(join(dir, `m${n}.json`), "utf8"));
  } catch (e) {
    if (errCode(e) === "ENOENT" || e instanceof SyntaxError) return null;
    throw e;
  }
};

/** What sweepFiles renames a message file it moved to: no reader takes the name for a message's. */
const MOVED = ".moved";

/**
 * The message files of the mailbox folder DIR not marked done, for the move to the hub, pruning
 * and changing nothing: LAST the highest number given there (done files' too), OPEN their records
 * by number, BAD the names of those that hold no message record (half written, or a field missing).
 */
export function undoneFiles(dir: string): { last: number; open: any[]; bad: string[] } {
  const nums = idNumbers(dir).sort((a, b) => a - b);
  const open: any[] = [];
  const bad: string[] = [];
  for (const n of nums) {
    const m = readOne(dir, n);
    if (m?.doneAt) continue;
    if (m?.from && [m.to, m.text].every((v) => isText(v) && v) && Date.parse(m.sentAt))
      open.push({ ...m, id: `m${n}` });
    else if (existsSync(join(dir, `m${n}.json`))) bad.push(`m${n}.json`);
  }
  return { last: Math.max(readSeq(dir), ...nums), open, bad };
}

/** Rename DIR's message file ID, now on the hub, to `<id>.json.moved`. */
export function setAside(dir: string, id: string): void {
  const file = join(dir, `${id}.json`);
  try {
    renameSync(file, file + MOVED);
  } catch (e) {
    // fallback: already renamed by another sweep
    if (errCode(e) !== "ENOENT") throw e;
  }
}

/**
 * Write HUBID into DIR's open message file ID as its `hubId`, unless it holds one: sweepFiles'
 * id for it then stays its own though the file it shared an id with has moved (RISA-3554).
 * A failure is thrown.
 */
export function stampHubId(dir: string, id: string, hubId: string): void {
  const name = `${id}.json`;
  const record = JSON.parse(readFileSync(join(dir, name), "utf8"));
  if (record.hubId != null) return;
  writeWhole(dir, name, { ...record, hubId });
}

const idOf = (m: { id: string }): number => Number(String(m.id).slice(1));

/** Every message file in dir (done ones too), after deleting those done over 5 days ago. */
function readAll(dir: string, now: number): any[] {
  const kept: any[] = [];
  for (const n of idNumbers(dir).sort((a, b) => a - b)) {
    const m = readOne(dir, n);
    if (!m) continue;
    if (m.doneAt && now - Date.parse(m.doneAt) > DONE_KEEP_MS) gone(join(dir, `m${n}.json`));
    else kept.push(m);
  }
  return kept;
}

/** Replace a message's file whole. */
const rewrite = (dir: string, record: { id: string }): void => writeWhole(dir, `${record.id}.json`, record);

/** Write VALUE as DIR's file NAME whole (a temp file renamed over it). */
function writeWhole(dir: string, name: string, value: unknown): void {
  const tmp = tmpName(dir);
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n");
  try {
    renameSync(tmp, join(dir, name));
  } catch (e) {
    gone(tmp);
    throw e;
  }
}

/**
 * Write a new message's temp file in DIR, making DIR again and writing once more when it has
 * gone (RISA-2800): the mailbox sweep (message-pickup.ts sweepMailboxes, or end-session's
 * dropEmptyMailbox) may remove an ended session's empty folder after createMessage's mkdir.
 * The retry is on the write side because both removers take a folder of any age, and an old
 * empty folder's mkdir changes nothing a sweep could read; once the temp file is in, the
 * folder isn't empty and no sweep takes it.
 */
function writeTmp(dir: string, tmp: string, body: string): void {
  try {
    writeFileSync(tmp, body);
  } catch (e) {
    if (errCode(e) !== "ENOENT") throw e;
    mkdirSync(dir, { recursive: true });
    writeFileSync(tmp, body);
  }
}

/**
 * Put a message in the mailbox; returns the stored record, or null (writing
 * nothing) when a message with its storeId, or its console id, is already there.
 * `via`, `console`, `session`, `inReplyTo`, `hubId` and `verified` are kept when given (a
 * console message, one for a session, a reply, a hub row's and whether its signature checked).
 * A moved mailbox (movedBox) is refused: its mail is delivered through the hub.
 */
export function createMessage(
  dir: string,
  {
    from,
    to,
    text,
    sentAt,
    storeId = null,
    via,
    console: signed,
    session,
    inReplyTo,
    hubId,
    verified,
    now,
  }: NewMessage,
) {
  checkText(text);
  if (movedBox(dir))
    throw new MessageError(`${dir} is on the hub: a message is put there with deliverLocal, never as a file`);
  const at = now ?? Date.now();
  mkdirSync(dir, { recursive: true });
  const present = readAll(dir, at);
  if (storeId && present.some((m) => m.storeId === storeId)) return null;
  if (signed && present.some((m) => m.console?.id === signed.id)) return null;
  const base = {
    storeId: storeId || null,
    from: { project: from.project, machine: from.machine, session: from.session ?? null },
    to,
    text,
    sentAt: sentAt ?? new Date(at).toISOString(),
    deliveredAt: null,
    doneAt: null,
    ...(via ? { via } : {}),
    ...(signed ? { console: { id: signed.id, to: signed.to, sentAt: signed.sentAt, sig: signed.sig } } : {}),
    ...(session ? { session } : {}),
    ...(inReplyTo ? { inReplyTo } : {}),
    ...(hubId != null ? { hubId } : {}),
    ...(typeof verified === "boolean" ? { verified } : {}),
  };
  let n = Math.max(readSeq(dir), ...idNumbers(dir)) + 1;
  for (;;) {
    const record = { id: `m${n}`, ...base };
    const tmp = tmpName(dir);
    writeTmp(dir, tmp, JSON.stringify(record, null, 2) + "\n");
    try {
      linkSync(tmp, join(dir, `${record.id}.json`));
    } catch (e) {
      if (errCode(e) !== "EEXIST") throw e;
      n++;
      continue;
    } finally {
      gone(tmp);
    }
    raiseSeq(dir, n);
    return record;
  }
}

/**
 * The undone messages, oldest first; deletes the files done over 5 days ago. With `done`,
 * the done ones still kept too (a wake's look across both backlog folders: job-watch.ts tell).
 */
export function listMessages(
  dir: string,
  { now, done = false }: { now?: number; done?: boolean } = {},
  hubOpts?: HubOpts,
): any[] {
  const moved = movedBox(dir);
  if (moved)
    return onMailbox(
      moved,
      "mailbox.list",
      { done, now: new Date(now ?? Date.now()).toISOString() },
      hubOpts,
    );
  return readAll(dir, now ?? Date.now())
    .filter((m) => done || !m.doneAt)
    .sort((a, b) => Date.parse(a.sentAt) - Date.parse(b.sentAt) || idOf(a) - idOf(b));
}

// ---- shown stamps: a claim per stamp (RISA-2424) ----
//
// A message's shown stamps (deliveredAt, shownTo) count up in `shown`, its stamp
// generation (a file without it: derived, stampGen). A stamp is a compare-and-set: it
// takes the claim file `.<id>.shown-<gen>` by exclusive create, re-reads the message
// under it, and writes only when the generation is still the one its caller listed;
// the claim goes once the new generation is written. So of two readers that listed
// a message at one generation, only one stamps (and prints) it: a stamp made between
// another reader's list and its stamp makes that stamp skip it. A claim left by a
// stamp that died before its write is taken over once CLAIM_STALE_MS old.

/** How old a stamp's claim must be before another stamp takes it over (its stamper died). */
export const CLAIM_STALE_MS = 30_000;

/** A message's stamp generation: `shown`, else as many stamps as its file shows. Pure. */
export const stampGen = (m: any): number =>
  Number.isInteger(m?.shown) ? m.shown : (m?.shownTo?.length ?? 0) || (m?.deliveredAt ? 1 : 0);

const claimFile = (dir: string, id: string, gen: number): string => join(dir, `.${id}.shown-${gen}`);

/** Take the claim FILE by exclusive create, one STALEMS old taken over; false: another holds it. */
function takeClaim(dir: string, file: string, now: number, staleMs: number = CLAIM_STALE_MS): boolean {
  for (let tries = 0; tries < 2; tries++) {
    try {
      writeFileSync(file, `${process.pid}\n`, { flag: "wx" });
      return true;
    } catch (e) {
      if (errCode(e) !== "EEXIST") throw e;
    }
    let age: number;
    try {
      age = now - statSync(file).mtimeMs;
    } catch (e) {
      if (errCode(e) === "ENOENT") continue;
      throw e;
    }
    if (age < staleMs) return false;
    // A stale claim: one taker renames it away (the rename moves it once), then retries.
    const away = tmpName(dir);
    try {
      renameSync(file, away);
    } catch (e) {
      if (errCode(e) !== "ENOENT") throw e;
    }
    gone(away);
  }
  return false;
}

/**
 * Stamp the named messages with CHANGE, each only at the generation its caller listed
 * (an entry that is a listed record: its stampGen; a bare id: the file's as read here)
 * and only where SKIP doesn't hold; returns the records it wrote.
 */
function stampListed(
  dir: string,
  listed: (string | any)[],
  now: number,
  skip: (m: any) => boolean,
  change: (m: any) => object,
): any[] {
  const want = new Map<string, number | null>(
    listed.map((x): [string, number | null] =>
      typeof x === "string" ? [x, null] : [String(x?.id), stampGen(x)],
    ),
  );
  const stamped: any[] = [];
  for (const m of readAll(dir, now)) {
    if (!want.has(m.id) || skip(m)) continue;
    const gen = want.get(m.id) ?? stampGen(m);
    if (stampGen(m) !== gen) continue;
    const claim = claimFile(dir, m.id, gen);
    if (!takeClaim(dir, claim, now)) continue;
    try {
      // Re-read under the claim: a stamp written since the read above wins.
      const fresh = readOne(dir, idOf(m));
      if (!fresh || stampGen(fresh) !== gen || skip(fresh)) continue;
      const record = { ...fresh, ...change(fresh), shown: gen + 1 };
      rewrite(dir, record);
      stamped.push(record);
    } finally {
      gone(claim);
    }
  }
  return stamped;
}

/**
 * Stamp `deliveredAt` on the named messages not yet delivered; returns those it stamped
 * (a claim per stamp: of two readers crossing, one stamps; stampListed). An entry may be
 * the record as its caller listed it: one stamped since is left.
 */
export function markDelivered(
  dir: string,
  ids: (string | any)[],
  now: number = Date.now(),
  hubOpts?: HubOpts,
): any[] {
  const moved = movedBox(dir);
  if (moved) return stampOnHub(moved, ids, null, now, hubOpts);
  return stampListed(
    dir,
    ids,
    now,
    (m) => !!m.deliveredAt,
    () => ({ deliveredAt: new Date(now).toISOString() }),
  );
}

/**
 * Release the claims markDelivered made on the named messages (an entry as markDelivered returned it):
 * `deliveredAt` cleared on those no reader has shown or stamped since, so the hook, a watch or a later look
 * delivers them; returns those it released. A moved mailbox's go through the hub (mailbox.release), by
 * HUBOPTS as markDelivered's.
 */
export function releaseDelivered(
  dir: string,
  ids: (string | any)[],
  now: number = Date.now(),
  hubOpts?: HubOpts,
): any[] {
  const moved = movedBox(dir);
  if (moved) {
    const entries = hubEntries(ids);
    return entries.length ? onMailbox(moved, "mailbox.release", { entries }, hubOpts) : [];
  }
  return stampListed(
    dir,
    ids,
    now,
    (m) => !m.deliveredAt || (m.shownTo?.length ?? 0) > 0,
    () => ({ deliveredAt: null }),
  );
}

/**
 * The hub ids of the done hub-borne messages in DIR whose read mark isn't sent yet (`hubId`
 * and `doneAt` set, `readSent` unset).
 */
export const unsentReads = (dir: string, now: number = Date.now()): string[] =>
  readAll(dir, now)
    .filter((m) => m.hubId != null && m.doneAt && !m.readSent)
    .map((m) => String(m.hubId));

/**
 * Stamp `readSent` on DIR's done messages whose hub id is in HUBIDS (their read mark is on the
 * hub); returns how many it stamped.
 */
export function markReadSent(dir: string, hubIds: string[], now: number = Date.now()): number {
  const want = new Set(hubIds);
  let n = 0;
  for (const m of readAll(dir, now)) {
    if (m.hubId == null || !want.has(String(m.hubId)) || !m.doneAt || m.readSent) continue;
    rewrite(dir, { ...m, readSent: new Date(now).toISOString() });
    n++;
  }
  return n;
}

/**
 * Whether message M has been shown to WHO, a session by its record's name and start
 * (`shownTo`, stamped by markShown: RISA-1942, a fresh session's watch sees older undone
 * mail); with WHO null (a caller with no session record), whether it was delivered at all.
 * Pure.
 */
export const isShownTo = (m: { deliveredAt?: string | null; shownTo?: Who[] }, who: Who | null): boolean =>
  who
    ? (m.shownTo ?? []).some((s) => s.session === who.session && s.started === who.started)
    : !!m.deliveredAt;

/**
 * Stamp the named messages shown to WHO (isShownTo): `shownTo` gains WHO, and `deliveredAt`
 * is set when not yet; returns those it stamped. A claim per stamp (stampListed, RISA-2424):
 * an entry that is the record as its caller listed it is stamped only if no reader stamped it
 * since, so two readers crossing never both print it; one delivered before the list (an older
 * session's) is still stamped (RISA-1942). WHO null: markDelivered's rule.
 */
export function markShown(
  dir: string,
  ids: (string | any)[],
  who: Who | null,
  now: number = Date.now(),
  hubOpts?: HubOpts,
): any[] {
  if (!who) return markDelivered(dir, ids, now, hubOpts);
  const moved = movedBox(dir);
  if (moved) return stampOnHub(moved, ids, who, now, hubOpts);
  return stampListed(
    dir,
    ids,
    now,
    (m) => isShownTo(m, who),
    (m) => ({
      deliveredAt: m.deliveredAt ?? new Date(now).toISOString(),
      shownTo: [...(m.shownTo ?? []), { session: who.session, started: who.started }],
    }),
  );
}

// ---- drop notices (direct-messaging slice 9) ----

/** The session a notice from Risa itself is sent from: never answered, and never noticed when dropped. */
export const RISA_SENDER = "risa";

/** The address MESSAGE was sent to: its project, and `--to <session>` when it names one. */
const addressOf = (message: any): string =>
  `${message.to}${message.session ? ` --to ${message.session}` : ""}`;

/**
 * The notice for MESSAGE dropped unread for REASON (US 6): a message from PROJECT on MACHINE,
 * `from.session` RISA_SENDER, to MESSAGE's sender (its `from` project, its session as the
 * address when it has one), `inReplyTo` MESSAGE's id, the text naming the address and the
 * reason. A console message's notice is a row to project `console` (as a reply is), linked to
 * the console's id. Its id is MESSAGE's with `-dropped`, so a notice made twice is one notice.
 * A dropped notice (`from.session` RISA_SENDER) makes none: one LOG line, and null.
 * MESSAGE: the dropped record, any shape.
 */
export function dropNotice(
  message: any,
  reason: string,
  {
    project,
    machine,
    now = Date.now(),
    log = (line: string) => void process.stderr.write(`${line}\n`),
  }: { project: string; machine: string; now?: number; log?: (line: string) => void },
): DropNotice | null {
  const address = addressOf(message);
  if (message?.from?.session === RISA_SENDER) {
    log(
      `messages: notice ${message.id} to ${address} was dropped unread (${reason}); a dropped notice makes no notice`,
    );
    return null;
  }
  const console = message.via === "console";
  const session = console ? message.from?.session || "console" : (message.from?.session ?? null);
  const text = `Your message ${message.id} to ${address}, sent ${message.sentAt}, was dropped unread: ${reason}`;
  return {
    id: `${message.id}-dropped`,
    from: { project, machine, session: RISA_SENDER },
    to: console ? "console" : message.from.project,
    ...(session ? { session } : {}),
    inReplyTo: console ? (message.console?.id ?? message.id) : message.id,
    text: text.length > MAX_TEXT ? `${headOf(text, MAX_TEXT - 1)}…` : text,
    sentAt: new Date(now).toISOString(),
  };
}

// ---- reports left to the tender ----

/** How long a report message is left to a live tender, in minutes (RISA_REPORT_MIN). */
export const REPORT_MIN = 30;

const REPORT_OPENING = /^Report \([^)\n]+\) from /;

/** Whether TEXT is a report message: it opens `Report (<kind>) from ` (report.ts reportMessage). Pure. */
export const isReport = (text: unknown): boolean => typeof text === "string" && REPORT_OPENING.test(text);

/**
 * When a report's window ends, in ms: its `sentAt` plus reportMin minutes. Pure.
 */
export const reportWindowEnd = (message: { sentAt: string }, reportMin: number = REPORT_MIN): number =>
  Date.parse(message.sentAt) + reportMin * 60_000;

/**
 * Whether a message is left to the tender: an undone report (isReport), a tender and a
 * coordinator both live, and under reportMin minutes since its `sentAt`. Pure.
 */
export const leftToTender = (
  message: { text: string; sentAt: string; doneAt?: string | null },
  { tender, coordinator }: { tender: boolean; coordinator: boolean },
  now: number = Date.now(),
  reportMin: number = REPORT_MIN,
): boolean =>
  !message.doneAt &&
  isReport(message.text) &&
  !!tender &&
  !!coordinator &&
  now < reportWindowEnd(message, reportMin);

// ---- messages left undone too long ----

/** How long a message may wait undone before the tender nudges a live coordinator, in minutes (RISA_UNDONE_MIN). */
export const UNDONE_MIN = 30;

/** The undone limit, in minutes: RISA_UNDONE_MIN (0 or more), else UNDONE_MIN. */
export function undoneMinOf(env: NodeJS.ProcessEnv = process.env): number {
  const v = env.RISA_UNDONE_MIN;
  const n = v == null || v === "" ? NaN : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : UNDONE_MIN;
}

/**
 * The undone messages older than min minutes since their `sentAt`, oldest first
 * (RISA-1493: a live coordinator not reading its mailbox). Pure.
 */
export const staleUndone = <M extends { id: string; sentAt: string; doneAt?: string | null }>(
  messages: M[],
  now: number = Date.now(),
  min: number = UNDONE_MIN,
): M[] =>
  messages
    .filter(
      (m) => !m.doneAt && Number.isFinite(Date.parse(m.sentAt)) && now - Date.parse(m.sentAt) > min * 60_000,
    )
    .sort((a, b) => Date.parse(a.sentAt) - Date.parse(b.sentAt) || idOf(a) - idOf(b));

/**
 * Mark an undone message done; returns it, or refuses (a MessageError) an id with none.
 */
export function markDone(dir: string, id: string, now: number = Date.now(), hubOpts?: HubOpts): any {
  const moved = movedBox(dir);
  if (moved) {
    const num = numOf(id);
    const at = new Date(now).toISOString();
    const r = num === null ? null : onMailbox(moved, "mailbox.done", { num, now: at }, hubOpts);
    if (!r?.record) throw new MessageError(`no undone message ${id}`);
    return r.record;
  }
  const m = /^m\d+$/.test(String(id ?? "")) ? readAll(dir, now).find((x) => x.id === id && !x.doneAt) : null;
  if (!m) throw new MessageError(`no undone message ${id}`);
  const record = { ...m, doneAt: new Date(now).toISOString() };
  rewrite(dir, record);
  return record;
}
