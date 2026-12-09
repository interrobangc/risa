// Messages between projects' backlog sessions: the message shape, the inbox
// store's queue codec and the local mailbox. This module only reads and writes
// what it is handed: the store's git goes through backlog/inbox-store.mjs, the
// command line and the pickup gather and act.
//
// A message: { id, from: { project, machine, session }, to, text, sentAt }.
// In the store it waits in `<project>.messages.json` (a JSON list), its id a
// store id (the sender's machine, the time and a random suffix). On the home
// machine it lands in the mailbox: one JSON file per message in the main
// checkout's `.loops/.messages/` (machine local, untracked), ids m1, m2, …
// created exclusively as the notice board creates its files (link(2) of a fully
// written temp file; the high-water folder, so an id is never reused after its
// file is pruned). Each mailbox file keeps `storeId` (null for a local send),
// `deliveredAt` and `doneAt`; done files are pruned 5 days after `doneAt`. A hub-borne one
// (direct-messaging) also keeps `hubId` and `verified`, and `readSent` once its done mark is
// on the hub as read (unsentReads, markReadSent: the pickup pushes them). A watch
// (message.mjs waitForMessages) also stamps `shownTo`, the sessions (record name and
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
// the live coordinator (message.mjs send) and a wait's wake the backlog session declared
// (dispatch/job-watch.ts tell) file there. Only the backlog session reads it, first,
// never yielding it to the coordinator, and stamps each message done as it is delivered.
//
// A report message (isReport: its text opens `Report (<kind>) from `, as report.mjs
// reportMessage writes it) is left to the tender (agent-roles-tender) while both a
// coordinator and a tender are live and it is under REPORT_MIN minutes old (leftToTender):
// the mailbox's listing and `messages --wait` (message.mjs) leave it out, marking it
// neither delivered nor done; past the window it is the coordinator's. Its age is from
// `sentAt`, the time createMessage stamps or, for a report from another machine, the
// sender's clock: one picked up late may so be the coordinator's at once. One owner at a
// time: while leftToTender holds the report is the tender's, after it the coordinator's.
//
// Any message left undone past UNDONE_MIN minutes (staleUndone, RISA_UNDONE_MIN) while a
// coordinator is live is one the coordinator isn't reading: the tender nudges it once
// per message (sessions/tend.ts).
import { createHmac, timingSafeEqual } from "node:crypto";
import {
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
import { join } from "node:path";
import { raiseSeq, readSeq } from "./notices.mjs";

/** The longest text a message may carry, and the most a store queue may hold. */
export const MAX_TEXT = 2000;
export const MAX_QUEUED = 200;
/** How long a done message's file is kept. */
export const DONE_KEEP_MS = 5 * 24 * 60 * 60_000;

const ID_FILE = /^m(\d+)\.json$/;

export class MessageError extends Error {}

/** The store file holding a project's queue. @param {string} project its store name */
export const storeFileFor = (project) => `${project}.messages.json`;

/** A store id: the sender's machine, the time and a random suffix. @param {string} machine @param {number} [now] */
export const newStoreId = (machine, now = Date.now()) =>
  `${machine}-${now}-${Math.random().toString(36).slice(2, 8).padEnd(6, "0")}`;

const isText = (v) => typeof v === "string";
const isMessage = (m) =>
  !!m &&
  typeof m === "object" &&
  !Array.isArray(m) &&
  isText(m.id) &&
  !!m.id &&
  !!m.from &&
  typeof m.from === "object" &&
  isText(m.from.project) &&
  isText(m.from.machine) &&
  (m.from.session == null || isText(m.from.session)) &&
  (m.session == null || isText(m.session)) &&
  isText(m.to) &&
  isText(m.text) &&
  isText(m.sentAt);

/**
 * The store queue in a file's text: null or empty is no messages; anything but
 * a JSON list of messages throws a MessageError naming the file.
 * @param {string | null | undefined} text @param {string} [file] the file's name, for the error
 * @returns {object[]}
 */
export function parseQueue(text, file = "the messages file") {
  if (text == null || !String(text).trim()) return [];
  let list;
  try {
    list = JSON.parse(text);
  } catch (e) {
    throw new MessageError(`${file} is not JSON: ${e.message}`);
  }
  if (!Array.isArray(list)) throw new MessageError(`${file} is not a JSON list of messages`);
  const bad = list.findIndex((m) => !isMessage(m));
  if (bad >= 0) throw new MessageError(`${file}: entry ${bad + 1} is not a message`);
  return list;
}

/** The queue as its file's text. @param {object[]} list */
export const renderQueue = (list) => JSON.stringify(list, null, 2) + "\n";

const checkText = (text) => {
  if (!isText(text) || !text.trim()) throw new MessageError("a message needs its text");
  if (text.length > MAX_TEXT)
    throw new MessageError(`a message is at most ${MAX_TEXT} characters (this one has ${text.length})`);
};

/**
 * The queue's text with one message appended; refused past MAX_QUEUED entries
 * or MAX_TEXT characters.
 * @param {string | null | undefined} text @param {object} message @param {string} [file]
 */
export function appendQueue(text, message, file) {
  const list = parseQueue(text, file);
  checkText(message?.text);
  if (!isMessage(message)) throw new MessageError("not a message: it needs id, from, to, text and sentAt");
  if (list.length >= MAX_QUEUED)
    throw new MessageError(
      `${file ?? "the queue"} already holds ${list.length} messages (at most ${MAX_QUEUED}); the home machine hasn't picked them up`,
    );
  return renderQueue([...list, message]);
}

/** The queue's text without the messages whose ids are named. @param {string | null | undefined} text @param {string[]} ids @param {string} [file] */
export function removeFromQueue(text, ids, file) {
  const drop = new Set(ids);
  return renderQueue(parseQueue(text, file).filter((m) => !drop.has(m.id)));
}

// ---- console messages ----

/** The console key's folder: RISA_CONSOLE_DIR, else ~/.risa/console. @param {NodeJS.ProcessEnv} [env] */
export const consoleDir = (env = process.env) => env.RISA_CONSOLE_DIR || join(homedir(), ".risa", "console");

const HEX_KEY = /^[0-9a-f]{64}$/i;

/**
 * The console key: the 32 bytes the key file's 64 hex characters decode to, or null
 * (no file, or not a key: nothing verifies). @param {NodeJS.ProcessEnv} [env]
 * @returns {Buffer | null}
 */
export function readConsoleKey(env = process.env) {
  let text;
  try {
    text = readFileSync(join(consoleDir(env), "console.key"), "utf8").trim();
  } catch {
    return null;
  }
  return HEX_KEY.test(text) ? Buffer.from(text, "hex") : null;
}

/** The hex HMAC-SHA256 a console signs a message with. @param {Buffer} key @param {{ id: string, to: string, text: string, sentAt: string }} fields */
export const consoleSig = (key, { id, to, text, sentAt }) =>
  createHmac("sha256", key)
    .update(Buffer.from(JSON.stringify([id, to, text, sentAt]), "utf8"))
    .digest("hex");

/**
 * Whether a mailbox message's console signature holds under KEY: the HMAC-SHA256
 * over `JSON.stringify([console.id, console.to, text, console.sentAt])`, compared
 * timing-safe with `console.sig`. Pure. @param {any} message @param {Buffer | null} key
 */
export function verifyConsole(message, key) {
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
 * "claim" (`via: "console"` that doesn't) or "peer". @param {any} message @param {Buffer | null} key
 * @returns {"user" | "claim" | "peer"}
 */
export const speakerOf = (message, key) =>
  message?.via === "console" ? (verifyConsole(message, key) ? "user" : "claim") : "peer";

// ---- the mailbox ----

/** A project's mailbox folder, from its main checkout. @param {string} main */
export const mailboxDir = (main) => join(main, ".loops", ".messages");

/**
 * This project's own mailbox: RISA_MESSAGES_DIR when set, else its main
 * checkout's. Never use it for a peer's mailbox (that is always mailboxDir).
 * @param {string} main @param {NodeJS.ProcessEnv} [env]
 */
export const ownMailbox = (main, env = process.env) => env.RISA_MESSAGES_DIR || mailboxDir(main);

const SESSION_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * A recorded session's own mailbox (console-direct): `backlog`'s its own folder
 * (backlogMailbox), `coordinator`'s the project's own (ownMailbox; the coordinator reads no
 * other, RISA-2383), any other name's `<main>/.loops/.messages-to/<name>/`. The one place a
 * session's mailbox path is built. Throws a MessageError on a name that isn't a
 * session name (the records' rule).
 * @param {string} main @param {string} name @param {NodeJS.ProcessEnv} [env]
 */
export function sessionMailbox(main, name, env = process.env) {
  if (name === "backlog") return backlogMailbox(main);
  if (name === "coordinator") return ownMailbox(main, env);
  if (!SESSION_NAME.test(String(name ?? ""))) throw new MessageError(`not a session name: ${name}`);
  return join(main, ".loops", ".messages-to", name);
}

/**
 * The backlog session's own folder: `<main>/.loops/.messages-to/backlog/`, apart from the
 * project mailbox (ownMailbox); `sessionMailbox(main, "backlog")` names it too.
 * @param {string} main
 */
export function backlogMailbox(main) {
  return join(main, ".loops", ".messages-to", "backlog");
}

const tmpName = (dir) => join(dir, `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
const gone = (file) => {
  try {
    unlinkSync(file);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
};

const idNumbers = (dir) => {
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

const readOne = (dir, n) => {
  try {
    return JSON.parse(readFileSync(join(dir, `m${n}.json`), "utf8"));
  } catch (e) {
    if (e.code === "ENOENT" || e instanceof SyntaxError) return null;
    throw e;
  }
};

const idOf = (m) => Number(String(m.id).slice(1));

/** Every message file in dir (done ones too), after deleting those done over 5 days ago. */
function readAll(dir, now) {
  const kept = [];
  for (const n of idNumbers(dir).sort((a, b) => a - b)) {
    const m = readOne(dir, n);
    if (!m) continue;
    if (m.doneAt && now - Date.parse(m.doneAt) > DONE_KEEP_MS) gone(join(dir, `m${n}.json`));
    else kept.push(m);
  }
  return kept;
}

/** Replace a message's file whole (a temp file renamed over it). */
function rewrite(dir, record) {
  const tmp = tmpName(dir);
  writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n");
  try {
    renameSync(tmp, join(dir, `${record.id}.json`));
  } catch (e) {
    gone(tmp);
    throw e;
  }
}

/**
 * Write a new message's temp file in DIR, making DIR again and writing once more when it has
 * gone (RISA-2800): the mailbox sweep (message-pickup.mjs sweepMailboxes, or end-session's
 * dropEmptyMailbox) may remove an ended session's empty folder after createMessage's mkdir.
 * The retry is on the write side because both removers take a folder of any age, and an old
 * empty folder's mkdir changes nothing a sweep could read; once the temp file is in, the
 * folder isn't empty and no sweep takes it.
 * @param {string} dir @param {string} tmp @param {string} body
 */
function writeTmp(dir, tmp, body) {
  try {
    writeFileSync(tmp, body);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    mkdirSync(dir, { recursive: true });
    writeFileSync(tmp, body);
  }
}

/**
 * Put a message in the mailbox; returns the stored record, or null (writing
 * nothing) when a message with its storeId, or its console id, is already there.
 * `via`, `console`, `session`, `inReplyTo`, `hubId` and `verified` are kept when given (a
 * console message, one for a session, a reply, a hub row's and whether its signature checked).
 * @param {string} dir
 * @param {{ from: { project: string, machine: string, session?: string | null }, to: string, text: string, sentAt?: string, storeId?: string | null, via?: string, console?: { id: string, to: string, sentAt: string, sig: string }, session?: string | null, inReplyTo?: string | null, hubId?: string | number | null, verified?: boolean, now?: number }} message
 */
export function createMessage(
  dir,
  { from, to, text, sentAt, storeId = null, via, console: signed, session, inReplyTo, hubId, verified, now },
) {
  checkText(text);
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
      if (e.code !== "EEXIST") throw e;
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
 * @param {string} dir @param {{ now?: number, done?: boolean }} [opts]
 */
export function listMessages(dir, { now, done = false } = {}) {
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

/** A message's stamp generation: `shown`, else as many stamps as its file shows. Pure. @param {any} m */
export const stampGen = (m) =>
  Number.isInteger(m?.shown) ? m.shown : (m?.shownTo?.length ?? 0) || (m?.deliveredAt ? 1 : 0);

const claimFile = (dir, id, gen) => join(dir, `.${id}.shown-${gen}`);

/** Take a stamp's claim by exclusive create; false: another stamp holds it. */
function takeClaim(dir, file, now) {
  for (let tries = 0; tries < 2; tries++) {
    try {
      writeFileSync(file, `${process.pid}\n`, { flag: "wx" });
      return true;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    let age;
    try {
      age = now - statSync(file).mtimeMs;
    } catch (e) {
      if (e.code === "ENOENT") continue;
      throw e;
    }
    if (age < CLAIM_STALE_MS) return false;
    // A stale claim: one taker renames it away (the rename moves it once), then retries.
    const away = tmpName(dir);
    try {
      renameSync(file, away);
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    gone(away);
  }
  return false;
}

/**
 * Stamp the named messages with CHANGE, each only at the generation its caller listed
 * (an entry that is a listed record: its stampGen; a bare id: the file's as read here)
 * and only where SKIP doesn't hold; returns the records it wrote.
 * @param {string} dir @param {(string | any)[]} listed @param {number} now
 * @param {(m: any) => boolean} skip @param {(m: any) => object} change
 */
function stampListed(dir, listed, now, skip, change) {
  /** @type {Map<string, number | null>} */
  const want = new Map(listed.map((x) => (typeof x === "string" ? [x, null] : [String(x?.id), stampGen(x)])));
  const stamped = [];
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
 * @param {string} dir @param {(string | any)[]} ids @param {number} [now]
 */
export function markDelivered(dir, ids, now = Date.now()) {
  return stampListed(
    dir,
    ids,
    now,
    (m) => !!m.deliveredAt,
    () => ({ deliveredAt: new Date(now).toISOString() }),
  );
}

/**
 * The hub ids of the done hub-borne messages in DIR whose read mark isn't sent yet (`hubId`
 * and `doneAt` set, `readSent` unset). @param {string} dir @param {number} [now]
 */
export const unsentReads = (dir, now = Date.now()) =>
  readAll(dir, now)
    .filter((m) => m.hubId != null && m.doneAt && !m.readSent)
    .map((m) => String(m.hubId));

/**
 * Stamp `readSent` on DIR's done messages whose hub id is in HUBIDS (their read mark is on the
 * hub); returns how many it stamped. @param {string} dir @param {string[]} hubIds @param {number} [now]
 */
export function markReadSent(dir, hubIds, now = Date.now()) {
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
 * Pure. @param {{ deliveredAt?: string | null, shownTo?: { session: string, started: string }[] }} m
 * @param {{ session: string, started: string } | null} who
 */
export const isShownTo = (m, who) =>
  who
    ? (m.shownTo ?? []).some((s) => s.session === who.session && s.started === who.started)
    : !!m.deliveredAt;

/**
 * Stamp the named messages shown to WHO (isShownTo): `shownTo` gains WHO, and `deliveredAt`
 * is set when not yet; returns those it stamped. A claim per stamp (stampListed, RISA-2424):
 * an entry that is the record as its caller listed it is stamped only if no reader stamped it
 * since, so two readers crossing never both print it; one delivered before the list (an older
 * session's) is still stamped (RISA-1942). WHO null: markDelivered's rule.
 * @param {string} dir @param {(string | any)[]} ids @param {{ session: string, started: string } | null} who
 * @param {number} [now]
 */
export function markShown(dir, ids, who, now = Date.now()) {
  if (!who) return markDelivered(dir, ids, now);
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

/** The address MESSAGE was sent to: its project, and `--to <session>` when it names one. @param {any} message */
const addressOf = (message) => `${message.to}${message.session ? ` --to ${message.session}` : ""}`;

/**
 * The notice for MESSAGE dropped unread for REASON (US 6): a message from PROJECT on MACHINE,
 * `from.session` RISA_SENDER, to MESSAGE's sender (its `from` project, its session as the
 * address when it has one), `inReplyTo` MESSAGE's id, the text naming the address and the
 * reason. A console message's notice is a row to project `console` (as a reply is), linked to
 * the console's id. Its id is MESSAGE's with `-dropped`, so a notice made twice is one notice.
 * A dropped notice (`from.session` RISA_SENDER) makes none: one LOG line, and null.
 * @param {any} message @param {string} reason
 * @param {{ project: string, machine: string, now?: number, log?: (line: string) => void }} by
 */
export function dropNotice(
  message,
  reason,
  { project, machine, now = Date.now(), log = (line) => void process.stderr.write(`${line}\n`) },
) {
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
    text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text,
    sentAt: new Date(now).toISOString(),
  };
}

// ---- reports left to the tender ----

/** How long a report message is left to a live tender, in minutes (RISA_REPORT_MIN). */
export const REPORT_MIN = 30;

const REPORT_OPENING = /^Report \([^)\n]+\) from /;

/** Whether TEXT is a report message: it opens `Report (<kind>) from ` (report.mjs reportMessage). Pure. @param {unknown} text */
export const isReport = (text) => typeof text === "string" && REPORT_OPENING.test(text);

/**
 * When a report's window ends, in ms: its `sentAt` plus reportMin minutes. Pure.
 * @param {{ sentAt: string }} message @param {number} [reportMin]
 */
export const reportWindowEnd = (message, reportMin = REPORT_MIN) =>
  Date.parse(message.sentAt) + reportMin * 60_000;

/**
 * Whether a message is left to the tender: an undone report (isReport), a tender and a
 * coordinator both live, and under reportMin minutes since its `sentAt`. Pure.
 * @param {{ text: string, sentAt: string, doneAt?: string | null }} message
 * @param {{ tender: boolean, coordinator: boolean }} live
 * @param {number} [now] @param {number} [reportMin]
 */
export const leftToTender = (message, { tender, coordinator }, now = Date.now(), reportMin = REPORT_MIN) =>
  !message.doneAt &&
  isReport(message.text) &&
  !!tender &&
  !!coordinator &&
  now < reportWindowEnd(message, reportMin);

// ---- messages left undone too long ----

/** How long a message may wait undone before the tender nudges a live coordinator, in minutes (RISA_UNDONE_MIN). */
export const UNDONE_MIN = 30;

/** The undone limit, in minutes: RISA_UNDONE_MIN (0 or more), else UNDONE_MIN. @param {NodeJS.ProcessEnv} [env] */
export function undoneMinOf(env = process.env) {
  const v = env.RISA_UNDONE_MIN;
  const n = v == null || v === "" ? NaN : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : UNDONE_MIN;
}

/**
 * The undone messages older than min minutes since their `sentAt`, oldest first
 * (RISA-1493: a live coordinator not reading its mailbox). Pure.
 * @template {{ id: string, sentAt: string, doneAt?: string | null }} M
 * @param {M[]} messages @param {number} [now] @param {number} [min]
 * @returns {M[]}
 */
export const staleUndone = (messages, now = Date.now(), min = UNDONE_MIN) =>
  messages
    .filter(
      (m) => !m.doneAt && Number.isFinite(Date.parse(m.sentAt)) && now - Date.parse(m.sentAt) > min * 60_000,
    )
    .sort((a, b) => Date.parse(a.sentAt) - Date.parse(b.sentAt) || idOf(a) - idOf(b));

/** Mark an undone message done; returns it. @param {string} dir @param {string} id @param {number} [now] */
export function markDone(dir, id, now = Date.now()) {
  const m = /^m\d+$/.test(String(id ?? "")) ? readAll(dir, now).find((x) => x.id === id && !x.doneAt) : null;
  if (!m) throw new MessageError(`no undone message ${id}`);
  const record = { ...m, doneAt: new Date(now).toISOString() };
  rewrite(dir, record);
  return record;
}
