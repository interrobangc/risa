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
// `deliveredAt` and `doneAt`; done files are pruned a day after `doneAt`.
import {
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { raiseSeq, readSeq } from "./notices.mjs";

/** The longest text a message may carry, and the most a store queue may hold. */
export const MAX_TEXT = 2000;
export const MAX_QUEUED = 200;
/** How long a done message's file is kept. */
export const DONE_KEEP_MS = 24 * 60 * 60_000;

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

// ---- the mailbox ----

/** A project's mailbox folder, from its main checkout. @param {string} main */
export const mailboxDir = (main) => join(main, ".loops", ".messages");

/**
 * This project's own mailbox: RISA_MESSAGES_DIR when set, else its main
 * checkout's. Never use it for a peer's mailbox (that is always mailboxDir).
 * @param {string} main @param {NodeJS.ProcessEnv} [env]
 */
export const ownMailbox = (main, env = process.env) => env.RISA_MESSAGES_DIR || mailboxDir(main);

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

/** Every message file in dir (done ones too), after deleting those done over a day ago. */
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
 * Put a message in the mailbox; returns the stored record, or null (writing
 * nothing) when a message with its storeId is already there.
 * @param {string} dir
 * @param {{ from: { project: string, machine: string, session?: string | null }, to: string, text: string, sentAt?: string, storeId?: string | null, now?: number }} message
 */
export function createMessage(dir, { from, to, text, sentAt, storeId = null, now }) {
  checkText(text);
  const at = now ?? Date.now();
  mkdirSync(dir, { recursive: true });
  const present = readAll(dir, at);
  if (storeId && present.some((m) => m.storeId === storeId)) return null;
  const base = {
    storeId: storeId || null,
    from: { project: from.project, machine: from.machine, session: from.session ?? null },
    to,
    text,
    sentAt: sentAt ?? new Date(at).toISOString(),
    deliveredAt: null,
    doneAt: null,
  };
  let n = Math.max(readSeq(dir), ...idNumbers(dir)) + 1;
  for (;;) {
    const record = { id: `m${n}`, ...base };
    const tmp = tmpName(dir);
    writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n");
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

/** The undone messages, oldest first; deletes the files done over a day ago. @param {string} dir @param {{ now?: number }} [opts] */
export function listMessages(dir, { now } = {}) {
  return readAll(dir, now ?? Date.now())
    .filter((m) => !m.doneAt)
    .sort((a, b) => Date.parse(a.sentAt) - Date.parse(b.sentAt) || idOf(a) - idOf(b));
}

/**
 * Stamp `deliveredAt` on the named messages not yet delivered; returns those
 * it stamped. @param {string} dir @param {string[]} ids @param {number} [now]
 */
export function markDelivered(dir, ids, now = Date.now()) {
  const want = new Set(ids);
  const stamped = [];
  for (const m of readAll(dir, now)) {
    if (!want.has(m.id) || m.deliveredAt) continue;
    const record = { ...m, deliveredAt: new Date(now).toISOString() };
    rewrite(dir, record);
    stamped.push(record);
  }
  return stamped;
}

/** Mark an undone message done; returns it. @param {string} dir @param {string} id @param {number} [now] */
export function markDone(dir, id, now = Date.now()) {
  const m = /^m\d+$/.test(String(id ?? "")) ? readAll(dir, now).find((x) => x.id === id && !x.doneAt) : null;
  if (!m) throw new MessageError(`no undone message ${id}`);
  const record = { ...m, doneAt: new Date(now).toISOString() };
  rewrite(dir, record);
  return record;
}
