// The outbox (fleet-state-2, RISA-1329): messages this machine sent through the hub, kept
// until the receiver has taken them. With `messages` on the hub (loops/store/live-backend.mjs),
// a store-routed send puts its record here and drains; so does the watcher (slice 5).
//
//   ~/.risa/outbox/<id>.json   one message record { id, from, to, text, sentAt } per file,
//                              `syncedAt` added (never sent) once the hub accepted it
//
// put(record, { dir }) writes one file per message id (a temp file renamed into place).
// entries({ dir }) reads them, oldest sent first. drain({ dir, hub, log, now, env }) first
// sends the entries sent within KEEP_MS in one `messages.sync` through viaHub, stamping
// `syncedAt` on each the hub answers it accepted (its row may later be taken and deleted),
// and naming the unstamped ones sent over KEEP_MS ago as `check`: the hub inserts none of them
// and says which it holds. A stale entry stamped synced, or one the hub holds, leaves the
// outbox quietly (it was sent; its row's state is the sender's view). Any other is removed
// with one log line and a drop notice filed in the sender's mailbox when its project has a
// checkout here (one whose mailboxes are on the hub: queued here, signed, for the next drain),
// else a line saying it can't (direct-messaging slice 9): with the hub down,
// as dropped unsent (EXPIRY.dropped); with the hub's answer in hand, as unconfirmed
// (EXPIRY.unconfirmed): a row taken after a lost sync ack is deleted after 7 days
// (hub-ops.mjs messages.taken), so it may have been delivered (RISA-2479). With no entries it calls
// nothing. The sync goes through viaHub (the claims'
// degraded mode: its state file is the folder above the outbox, ~/.risa), which inserts
// those the hub lacks (a lost hub's too), and removes the entries the hub says are taken.
// It returns { sent: true } (with `hub: "back"` when this drain found the hub back after
// down), or { sent: false, down: true } when the hub can't serve (a promise of it when the
// hub call returns one).
//
// The id is the one loops/asks/messages.mjs newStoreId gives: the file's name, the hub row's key
// and the mailbox's storeId. Imports no package.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG_NAME, ConfigError, configIn, loadConfig, storeNameOf } from "../config/config.mjs";
import { cacheDir, defaultHub, defaultLog, hubEnv, viaHub } from "../store/live-backend.mjs";
import { HUB_VAR, MachineConfigError, loadMachineConfig } from "../config/machine.mjs";
import { machineKey, signEnvelope } from "./envelope.mjs";
import {
  MessageError,
  createMessage,
  dropNotice,
  localRecord,
  mailboxDir,
  movedBox,
  sessionMailbox,
} from "./messages.mjs";

/** The outbox's folder name, under the cache folder. */
export const OUTBOX = "outbox";
/** An entry not sent within this long is dropped, unsent. */
export const KEEP_MS = 7 * 24 * 60 * 60_000;

const SUFFIX = ".json";

/** The notice reasons of a stale unstamped entry: the hub down (dropped), or not held by an answering hub (unconfirmed). */
export const EXPIRY = Object.freeze({
  dropped: "the hub didn't take it within 7 days, so this machine's outbox dropped it, unsent",
  unconfirmed:
    "the hub didn't confirm taking it within 7 days and no longer holds it, so this machine's outbox removed it, unconfirmed: it may have been delivered",
});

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

/** The marker beside the machine key: what the hub was last seen to hold. @param {string} path */
const publishedMarker = (path) => `${path}.published`;

/** The errors of a folder this run may not write: the published marker is skipped on them. */
const UNWRITABLE = new Set(["EACCES", "EPERM", "EROFS"]);

/**
 * How long a publish vouches for the hub still holding the key, in ms: a hub rebuilt at the
 * same URL, or a `risa db keys --replace`, is seen by the first signed send past it (well under
 * the pickup's KEY_WAIT_MS, so a row sent before that republish still waits for its key).
 */
export const PUBLISH_CHECK_MS = 60 * 60_000;

/** TEXT's fingerprint: the first 16 hex of its SHA-256 (the hub URL carries its password). @param {string} text */
const fingerprint = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/**
 * What a publish vouches for (RISA-2434): the hub (its URL's fingerprint), the machine's name and the key's
 * fingerprint, so a changed hub, a renamed machine or a new key republishes.
 * @param {{ publicKey: string }} key @param {string} machine @param {Record<string, string | undefined>} env
 */
const publishedFor = (key, machine, env) => ({
  hub: fingerprint(hubEnv(/** @type {NodeJS.ProcessEnv} */ (env))[HUB_VAR] ?? ""),
  machine,
  key: fingerprint(key.publicKey),
});

/**
 * Whether MARKER's text vouches for WANT at NOW: the same hub, machine and key, published
 * under PUBLISH_CHECK_MS ago. An unreadable or old-form marker (the bare key) vouches for nothing.
 * @param {string | null} text @param {ReturnType<typeof publishedFor>} want @param {number} now
 */
function vouches(text, want, now) {
  let held;
  try {
    held = JSON.parse(text ?? "");
  } catch {
    // fallback: no marker, or the old form (the bare key): it vouches for nothing, so the key is published
    return false;
  }
  return (
    held?.hub === want.hub &&
    held?.machine === want.machine &&
    held?.key === want.key &&
    typeof held?.at === "number" &&
    now - held.at >= 0 &&
    now - held.at < PUBLISH_CHECK_MS
  );
}

/**
 * Publishes KEY's public key for MACHINE to the hub (keys.publish) unless the marker file
 * beside the key vouches the hub holds it (vouches: the same hub, machine and key, checked
 * within PUBLISH_CHECK_MS; RISA-2434: a marker of the key alone went stale on a hub rebuild,
 * a hub URL change, a machine rename or a key replaced on the hub, and sends were signed under
 * a key the hub didn't hold). The hub down: not marked, so a later send publishes it. A
 * different key already on the hub: a MessageError naming it (replacing takes the user's word).
 * A hub call that returns a promise (the pickup's) makes the result one.
 * @param {{ publicKey: string, path: string }} key @param {string} machine
 * @param {{ hub?: (op: string, args?: any) => any, log?: (line: string) => void,
 *   dir: string, now: number, env: Record<string, string | undefined> }} opts
 * @returns {void | Promise<void>}
 */
export function publishKey(key, machine, { hub, log = defaultLog, dir, now, env }) {
  const marker = publishedMarker(key.path);
  let held = null;
  try {
    held = readFileSync(marker, "utf8");
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ENOENT") throw e;
  }
  const want = publishedFor(key, machine, env);
  if (vouches(held, want, now)) return;
  const call = hub ?? defaultHub(env);
  const refused = (/** @type {unknown} */ e) =>
    new MessageError(`not sent: the hub refused this machine's key: ${e instanceof Error ? e.message : e}`, {
      cause: e,
    });
  // The marker is a cache: a run that can't write beside the key (a Codex job's sandbox writes
  // only the outbox, RISA-3759) skips it, and a later send publishes again.
  const mark = (/** @type {{ down: boolean }} */ r) => {
    if (r.down) return;
    try {
      writeFileSync(marker, `${JSON.stringify({ ...want, at: now })}\n`, { mode: 0o600 });
    } catch (e) {
      if (!UNWRITABLE.has(/** @type {NodeJS.ErrnoException} */ (e).code ?? "")) throw e;
    }
  };
  let r;
  try {
    r = viaHub(() => call("keys.publish", { machine, publicKey: key.publicKey }), {
      log,
      dir,
      now,
      kind: "messages",
    });
  } catch (e) {
    throw refused(e);
  }
  if (typeof (/** @type {any} */ (r)?.then) === "function")
    return Promise.resolve(r).then(mark, (e) => {
      throw refused(e);
    });
  mark(r);
}

/**
 * Signs RECORDS by this machine's key (envelope.mjs; the key published first, once) and puts
 * each in the outbox, undrained: a drop notice from the pickup (message-pickup.mjs). Every
 * record is from this machine (`from.machine`). Returns the outbox folder, or a promise of it
 * when the hub call returns one. A refused key throws (or rejects with) a MessageError.
 * @param {any[]} records
 * @param {{ hub?: (op: string, args?: any) => any, log?: (line: string) => void,
 *   outbox?: string, stateDir?: string, now?: number, env?: Record<string, string | undefined> }} opts
 * @returns {string | Promise<string>}
 */
export function queueSigned(records, { outbox, stateDir, now = Date.now(), env = process.env, ...opts }) {
  const dir = outbox ?? outboxDir(/** @type {NodeJS.ProcessEnv} */ (env));
  if (!records.length) return dir;
  const key = machineKey(/** @type {NodeJS.ProcessEnv} */ (env));
  const putAll = () => {
    for (const r of records) put(signEnvelope(r, key.privateKey), { dir });
    return dir;
  };
  const published = publishKey(key, records[0].from.machine, {
    ...opts,
    dir: stateDir ?? dirname(dir),
    now,
    env,
  });
  return published ? published.then(putAll) : putAll();
}

/** Remove ID's entry. @param {string} dir @param {string} id */
const remove = (dir, id) => gone(join(dir, fileOf(id)));

/**
 * The main checkout of the project whose store name is PROJECT on this machine: the machine
 * config's repo whose config names it (the checkouts the peers list gives, loops/fleet/peers.mjs,
 * the asking repo's own included), else null. A repo whose config won't load is passed over.
 * @param {string} project @param {NodeJS.ProcessEnv} [env]
 * @returns {string | null}
 */
export function checkoutHere(project, env = process.env) {
  const machine = loadMachineConfig({ env });
  for (const repo of machine?.repos ?? []) {
    try {
      const { config } = loadConfig({ path: configIn(repo.path) ?? join(repo.path, CONFIG_NAME), env });
      if (storeNameOf(config) === project) return repo.path;
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
    }
  }
  return null;
}

/**
 * The notice for outbox record R expired for REASON (an EXPIRY value; messages.mjs dropNotice), filed in its
 * sender's mailbox here: the sender project's checkout (CHECKOUTOF), its session's own folder
 * (sessionMailbox; none, or `coordinator`: the project mailbox). No checkout here, a session
 * name the mailbox refuses or a record naming no sender: one LOG line saying no notice is
 * filed. A dropped notice makes none (dropNotice logs). In a moved checkout (movedBox) it is put
 * in the outbox OUTBOX, signed, this machine's key published first (queueSigned: RISA-3525, a hub
 * lacking the key dropped the notice), and the next drain sends it: this runs inside a drain, before R
 * is removed, so draining here would expire R again without end.
 * @param {any} r @param {string} reason @param {{ outbox: string, stateDir: string, hub: (op: string, args?: any) => any,
 *   log: (line: string) => void, now: number, env: NodeJS.ProcessEnv,
 *   checkoutOf: (project: string, env: NodeJS.ProcessEnv) => string | null }} opts
 * @returns {void | Promise<void>}
 */
function fileExpiryNotice(r, reason, { outbox, stateDir, hub, log, now, env, checkoutOf }) {
  if (typeof r.from?.project !== "string" || typeof r.from?.machine !== "string") {
    log(`fleet: no notice for message ${r.id}: its record names no sender`);
    return;
  }
  const notice = dropNotice(r, reason, { project: r.from.project, machine: r.from.machine, now, log });
  if (!notice) return;
  let main;
  try {
    main = checkoutOf(notice.to, env);
  } catch (e) {
    if (!(e instanceof MachineConfigError)) throw e;
    log(`fleet: no notice for message ${r.id}: the machine config doesn't load (${e.problems.join("; ")})`);
    return;
  }
  if (!main) {
    log(`fleet: no notice for message ${r.id}: ${notice.to} has no checkout on this machine`);
    return;
  }
  const failed = (/** @type {unknown} */ e) => {
    if (!(e instanceof MessageError)) throw e;
    log(`fleet: no notice for message ${r.id}: ${e.message}`);
  };
  try {
    // An empty env: `coordinator`'s folder is that project's mailbox, never RISA_MESSAGES_DIR.
    const box = notice.session ? sessionMailbox(main, notice.session, {}) : mailboxDir(main);
    const message = {
      from: notice.from,
      to: notice.to,
      text: notice.text,
      sentAt: notice.sentAt,
      storeId: notice.id,
      session: notice.session ?? null,
      inReplyTo: notice.inReplyTo,
      now,
    };
    if (!movedBox(box)) {
      createMessage(box, message);
      return;
    }
    const queued = queueSigned([localRecord(box, message)], { hub, log, outbox, stateDir, now, env });
    if (typeof queued !== "string") return queued.then(() => {}, failed);
  } catch (e) {
    failed(e);
  }
}

/**
 * Send the outbox to the hub: the fresh entries in one messages.sync, the taken ones
 * removed; the stale ones checked in it: those the hub holds removed, the rest each with its
 * notice (fileExpiryNotice): unconfirmed when the hub answered, dropped unsent when it is down. A hub call
 * that returns a promise (the pickup's) makes the result one.
 * @param {{ dir?: string, stateDir?: string, hub?: (op: string, args?: any) => any,
 *   log?: (line: string) => void, now?: number, env?: NodeJS.ProcessEnv,
 *   checkoutOf?: (project: string, env: NodeJS.ProcessEnv) => string | null }} [opts]
 *   STATEDIR: viaHub's state folder (default: the outbox's parent, ~/.risa); CHECKOUTOF: a
 *   project's checkout here (default checkoutHere)
 * @returns {DrainResult | Promise<DrainResult>}
 */
export function drain({
  dir,
  stateDir,
  hub,
  log = defaultLog,
  now = Date.now(),
  env = process.env,
  checkoutOf = checkoutHere,
} = {}) {
  const box = dir ?? outboxDir(env);
  const live = [];
  /** @type {any[]} */
  const stale = [];
  for (const r of entries({ dir: box })) {
    const sent = Date.parse(r.sentAt);
    if (Number.isNaN(sent) || now - sent > KEEP_MS) stale.push(r);
    else live.push(r);
  }
  if (!live.length && !stale.length) return { sent: true };
  // An entry stamped `syncedAt` reached the hub: its row may be taken and deleted since.
  const unstamped = stale.filter((s) => !s.syncedAt);
  const call = hub ?? defaultHub(env);
  const state = stateDir ?? dirname(box);
  /**
   * Remove the stale entries: quietly those stamped synced and those the hub holds (HELD);
   * the rest each with its notice: unconfirmed when the hub ANSWERED (it may have taken and
   * deleted the row), dropped unsent when it is down (HELD empty). A promise when a notice's
   * hub call returns one.
   */
  const expire = (/** @type {Set<string>} */ held, /** @type {boolean} */ answered) => {
    const drop = (/** @type {any} */ r) => {
      log(
        answered
          ? `fleet: message ${r.id} to ${r.to} was not sent within 7 days of ${r.sentAt} as far as this machine knows, and the hub doesn't hold it: removed from the outbox, unconfirmed (it may have been delivered)`
          : `fleet: message ${r.id} to ${r.to} was not sent within 7 days of ${r.sentAt}: dropped from the outbox, unsent`,
      );
      remove(box, r.id);
    };
    const one = (/** @type {any} */ r) => {
      if (r.syncedAt || held.has(r.id)) return remove(box, r.id);
      const reason = answered ? EXPIRY.unconfirmed : EXPIRY.dropped;
      const opts = { outbox: box, stateDir: state, hub: call, log, now, env, checkoutOf };
      const filed = fileExpiryNotice(r, reason, opts);
      return filed ? filed.then(() => drop(r)) : drop(r);
    };
    /** @type {Promise<void> | void} */
    let last;
    for (const r of stale) last = last ? last.then(() => one(r)) : one(r);
    return last;
  };
  const r = viaHub(
    () =>
      call("messages.sync", {
        entries: live.map(({ syncedAt: _synced, ...e }) => e),
        check: unstamped.map((s) => s.id),
        accepted: true,
      }),
    {
      log,
      dir: state,
      now,
      kind: "messages",
    },
  );
  const done = (/** @type {{ down: boolean, result?: any, change?: string }} */ r) => {
    const expired = expire(new Set(r.down ? [] : (r.result?.held ?? [])), !r.down);
    return expired ? expired.then(() => settle(r)) : settle(r);
  };
  const settle = (/** @type {{ down: boolean, result?: any, change?: string }} */ r) => {
    if (r.down) return /** @type {DrainResult} */ ({ sent: false, down: true });
    const taken = new Set(r.result?.taken ?? []);
    const accepted = new Set(r.result?.accepted ?? []);
    // Stamped one by one (put's atomic rename): only those the hub says it accepted.
    for (const e of live)
      if (accepted.has(e.id) && !taken.has(e.id) && !e.syncedAt)
        put({ ...e, syncedAt: new Date(now).toISOString() }, { dir: box });
    for (const id of taken) remove(box, id);
    return /** @type {DrainResult} */ (r.change === "back" ? { sent: true, hub: "back" } : { sent: true });
  };
  return typeof (/** @type {any} */ (r)?.then) === "function" ? Promise.resolve(r).then(done) : done(r);
}

/** @typedef {{ sent: true, hub?: "back" } | { sent: false, down: true }} DrainResult */
