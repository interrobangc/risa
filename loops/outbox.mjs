// The outbox (fleet-state-2, RISA-1329): messages this machine sent through the hub, kept
// until the receiver has taken them. With `messages` on the hub (loops/live-backend.mjs),
// a store-routed send puts its record here and drains; so does the watcher (slice 5).
//
//   ~/.risa/outbox/<id>.json   one message record { id, from, to, text, sentAt } per file
//
// put(record, { dir }) writes one file per message id (a temp file renamed into place).
// entries({ dir }) reads them, oldest sent first. drain({ dir, hub, log, now, env }) first
// removes, unsent, the entries sent over KEEP_MS ago (one log line each); with none left it
// calls nothing; else it sends the rest in one `messages.sync` through viaHub (the claims'
// degraded mode: its state file is the folder above the outbox, ~/.risa), which inserts
// those the hub lacks (a lost hub's too), and removes the entries the hub says are taken.
// It returns { sent: true }, or { sent: false, down: true } when the hub can't serve.
//
// The id is the one loops/messages.mjs newStoreId gives: the file's name, the hub row's key
// and the mailbox's storeId. Imports no package.
import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { cacheDir, defaultHub, defaultLog, viaHub } from "./live-backend.mjs";

/** The outbox's folder name, under the cache folder. */
export const OUTBOX = "outbox";
/** An entry not sent within this long is dropped, unsent. */
export const KEEP_MS = 7 * 24 * 60 * 60_000;

const SUFFIX = ".json";

/** This machine's outbox folder. @param {NodeJS.ProcessEnv} [env] */
export const outboxDir = (env = process.env) => join(cacheDir(env), OUTBOX);

/** An id's file name: the id itself for any id newStoreId gives. @param {string} id */
const fileOf = (id) => `${encodeURIComponent(id)}${SUFFIX}`;

const gone = (/** @type {string} */ file) => {
  try {
    unlinkSync(file);
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT") throw e;
  }
};

/**
 * Keep RECORD in the outbox, replacing an entry with its id.
 * @param {{ id: string, to: string, sentAt: string } & Record<string, any>} record
 * @param {{ dir?: string }} [opts]
 */
export function put(record, { dir = outboxDir() } = {}) {
  if (typeof record?.id !== "string" || !record.id) throw new Error("outbox: a record needs its id");
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
  try {
    renameSync(tmp, join(dir, fileOf(record.id)));
  } catch (e) {
    gone(tmp);
    throw e;
  }
}

/**
 * The outbox's records, oldest sent first; a file that isn't one (half written, not JSON)
 * is skipped.
 * @param {{ dir?: string }} [opts]
 * @returns {any[]}
 */
export function entries({ dir = outboxDir() } = {}) {
  let names;
  try {
    names = readdirSync(dir);
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return [];
    throw e;
  }
  const list = [];
  for (const name of names) {
    if (name.startsWith(".") || !name.endsWith(SUFFIX)) continue;
    try {
      const r = JSON.parse(readFileSync(join(dir, name), "utf8"));
      if (r && typeof r.id === "string" && fileOf(r.id) === name) list.push(r);
    } catch {
      // Not an entry.
    }
  }
  const at = (/** @type {any} */ r) => Date.parse(r.sentAt) || 0;
  return list.sort((a, b) => at(a) - at(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Remove ID's entry. @param {string} dir @param {string} id */
const remove = (dir, id) => gone(join(dir, fileOf(id)));

/**
 * Send the outbox to the hub: stale entries dropped first, the rest in one messages.sync,
 * the taken ones removed.
 * @param {{ dir?: string, stateDir?: string, hub?: (op: string, args?: any) => any,
 *   log?: (line: string) => void, now?: number, env?: NodeJS.ProcessEnv }} [opts]
 *   STATEDIR: viaHub's state folder (default: the outbox's parent, ~/.risa)
 * @returns {{ sent: true } | { sent: false, down: true }}
 */
export function drain({ dir, stateDir, hub, log = defaultLog, now = Date.now(), env = process.env } = {}) {
  const box = dir ?? outboxDir(env);
  const live = [];
  for (const r of entries({ dir: box })) {
    const sent = Date.parse(r.sentAt);
    if (Number.isNaN(sent) || now - sent > KEEP_MS) {
      remove(box, r.id);
      log(
        `fleet: message ${r.id} to ${r.to} was not sent within 7 days of ${r.sentAt}: dropped from the outbox, unsent`,
      );
    } else live.push(r);
  }
  if (!live.length) return { sent: true };
  const call = hub ?? defaultHub(env);
  const r = viaHub(() => call("messages.sync", { entries: live }), {
    log,
    dir: stateDir ?? dirname(box),
    now,
    kind: "messages",
  });
  if (r.down) return { sent: false, down: true };
  for (const id of r.result?.taken ?? []) remove(box, id);
  return { sent: true };
}
