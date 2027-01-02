// The outbox (fleet-state-2, RISA-1329): messages this machine sent through the hub, kept
// until the receiver has taken them. With `messages` on the hub (loops/store/live-backend.ts),
// a store-routed send puts its record here and drains; so does the watcher (slice 5).
//
//   ~/.risa/outbox/<id>.json   one message record { id, from, to, text, sentAt } per file,
//                              `syncedAt` added (never sent) once the hub accepted it
//
// put(record, { dir }) writes one file per message id (a temp file renamed into place); putAgain leaves one sent again the lead it was for.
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
// (hub-ops.ts messages.taken), so it may have been delivered (RISA-2479). An entry carries the `launch` that wrote it,
// unsigned; one the hub says was replaced in its seat since is set aside in `replaced/`, unsent, and told of in a
// notice (tellReplaced). With no entries it calls
// nothing. The sync goes through viaHub (the claims'
// degraded mode: its state file is the folder above the outbox, ~/.risa), which inserts
// those the hub lacks (a lost hub's too), and removes the entries the hub says are taken.
// It returns { sent: true } (with `hub: "back"` when this drain found the hub back after
// down), or { sent: false, down: true } when the hub can't serve (a promise of it when the
// hub call returns one).
//
// The id is the one messages.ts newStoreId gives: the file's name, the hub row's key
// and the mailbox's storeId. Imports no package.
import { createHash } from "node:crypto";
import {
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG_NAME, ConfigError, configIn, loadConfig, storeNameOf } from "../config/config.ts";
import { cacheDir, defaultHub, defaultLog, hubEnv, viaHub } from "../store/live-backend.ts";
import { HUB_VAR, MachineConfigError, loadMachineConfig } from "../config/machine.ts";
import { machineKey, signEnvelope } from "./envelope.ts";
import {
  MessageError,
  createMessage,
  dropNotice,
  listMessages,
  localRecord,
  mailboxDir,
  markDone,
  movedBox,
  sessionMailbox,
} from "./messages.ts";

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

/** This machine's outbox folder. */
export const outboxDir = (env: NodeJS.ProcessEnv = process.env): string => join(cacheDir(env), OUTBOX);

/** An id's file name: the id itself for any id newStoreId gives. */
const fileOf = (id: string): string => `${encodeURIComponent(id)}${SUFFIX}`;

const gone = (file: string): void => {
  try {
    unlinkSync(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
};

/** A hub call: an op and its arguments, its answer (or a promise of it). */
type Hub = (op: string, args?: any) => any;

/** What viaHub answers: the hub down, or its result. */
type HubAnswer = { down: boolean; result?: any; change?: string };

type Entry = { id: string; to: string; sentAt: string } & Record<string, any>;

/** RECORD written beside the outbox's entries, then given to PLACE to put at its name; no temp file is left. */
function written(record: Entry, dir: string, place: (tmp: string, file: string) => void): void {
  if (typeof record?.id !== "string" || !record.id) throw new Error("outbox: a record needs its id");
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
  try {
    place(tmp, join(dir, fileOf(record.id)));
  } catch (e) {
    gone(tmp);
    throw e;
  }
}

/** Keep RECORD in the outbox, replacing an entry with its id. */
export const put = (record: Entry, { dir = outboxDir() }: { dir?: string } = {}): void =>
  written(record, dir, renameSync);

/** The entry in FILE; null: none is there, or what is there is no entry. Throws when it can't be read. */
function entryIn(file: string): Record<string, any> | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  try {
    const r = JSON.parse(text);
    return typeof r?.id === "string" ? r : null;
  } catch {
    // fallback: a torn file is never sent, so it gives way
    return null;
  }
}

/**
 * Keep RECORD, a message that may be sent again, in the outbox: it replaces the entry with its id that waits there, but
 * stays for the lead that one was for. By now another may be open under the same session name (RISA-5970).
 */
export function putAgain(record: Entry, { dir = outboxDir() }: { dir?: string } = {}): void {
  written(record, dir, (tmp, file) => {
    try {
      linkSync(tmp, file);
      return gone(tmp);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const waiting = entryIn(file);
    if (waiting && waiting.lead !== record.lead)
      // Unsigned, so the record's signature still holds.
      writeFileSync(tmp, `${JSON.stringify({ ...record, lead: waiting.lead }, null, 2)}\n`);
    renameSync(tmp, file);
  });
}

/**
 * The outbox's records, oldest sent first; a file that isn't one (half written, not JSON)
 * is skipped. A record is any JSON object with a string id.
 */
export function entries({ dir = outboxDir() }: { dir?: string } = {}): any[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  const list: any[] = [];
  for (const name of names) {
    if (name.startsWith(".") || !name.endsWith(SUFFIX)) continue;
    try {
      const r = JSON.parse(readFileSync(join(dir, name), "utf8"));
      if (r && typeof r.id === "string" && fileOf(r.id) === name) list.push(r);
    } catch {
      // fallback: not an entry
    }
  }
  const at = (r: any): number => Date.parse(r.sentAt) || 0;
  return list.sort((a, b) => at(a) - at(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The marker beside the machine key: what the hub was last seen to hold. */
const publishedMarker = (path: string): string => `${path}.published`;

/** The errors of a folder this run may not write: the published marker is skipped on them. */
const UNWRITABLE = new Set(["EACCES", "EPERM", "EROFS"]);

/**
 * How long a publish vouches for the hub still holding the key, in ms: a hub rebuilt at the
 * same URL, or a `risa db keys --replace`, is seen by the first signed send past it (well under
 * the pickup's KEY_WAIT_MS, so a row sent before that republish still waits for its key).
 */
export const PUBLISH_CHECK_MS = 60 * 60_000;

/** TEXT's fingerprint: the first 16 hex of its SHA-256 (the hub URL carries its password). */
const fingerprint = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

/**
 * What a publish vouches for (RISA-2434): the hub (its URL's fingerprint), the machine's name and the key's
 * fingerprint, so a changed hub, a renamed machine or a new key republishes.
 */
const publishedFor = (
  key: { publicKey: string },
  machine: string,
  env: Record<string, string | undefined>,
): { hub: string; machine: string; key: string } => ({
  hub: fingerprint(hubEnv(env as NodeJS.ProcessEnv)[HUB_VAR] ?? ""),
  machine,
  key: fingerprint(key.publicKey),
});

/**
 * Whether MARKER's text vouches for WANT at NOW: the same hub, machine and key, published
 * under PUBLISH_CHECK_MS ago. An unreadable or old-form marker (the bare key) vouches for nothing.
 */
function vouches(text: string | null, want: ReturnType<typeof publishedFor>, now: number): boolean {
  let held: any;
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
 */
export function publishKey(
  key: { publicKey: string; path: string },
  machine: string,
  {
    hub,
    log = defaultLog,
    dir,
    now,
    env,
  }: {
    hub?: Hub;
    log?: (line: string) => void;
    dir: string;
    now: number;
    env: Record<string, string | undefined>;
  },
): void | Promise<void> {
  const marker = publishedMarker(key.path);
  let held: string | null = null;
  try {
    held = readFileSync(marker, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const want = publishedFor(key, machine, env);
  if (vouches(held, want, now)) return;
  const call = hub ?? defaultHub(env as NodeJS.ProcessEnv);
  const refused = (e: unknown): MessageError =>
    new MessageError(`not sent: the hub refused this machine's key: ${e instanceof Error ? e.message : e}`, {
      cause: e,
    });
  // The marker is a cache: a run that can't write beside the key (a Codex job's sandbox writes
  // only the outbox, RISA-3759) skips it, and a later send publishes again.
  const mark = (r: { down: boolean }): void => {
    if (r.down) return;
    try {
      writeFileSync(marker, `${JSON.stringify({ ...want, at: now })}\n`, { mode: 0o600 });
    } catch (e) {
      if (!UNWRITABLE.has((e as NodeJS.ErrnoException).code ?? "")) throw e;
    }
  };
  let r: HubAnswer | Promise<HubAnswer>;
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
  if (typeof (r as any)?.then === "function")
    return Promise.resolve(r).then(mark, (e: unknown) => {
      throw refused(e);
    });
  mark(r as HubAnswer);
}

/**
 * Signs RECORDS by this machine's key (envelope.ts; the key published first, once) and puts
 * each in the outbox, undrained: a drop notice from the pickup (message-pickup.ts). Every
 * record is from this machine (`from.machine`). Returns the outbox folder, or a promise of it
 * when the hub call returns one. A refused key throws (or rejects with) a MessageError.
 */
export function queueSigned(
  records: any[],
  {
    outbox,
    stateDir,
    now = Date.now(),
    env = process.env,
    ...opts
  }: {
    hub?: Hub;
    log?: (line: string) => void;
    outbox?: string;
    stateDir?: string;
    now?: number;
    env?: Record<string, string | undefined>;
  },
): string | Promise<string> {
  const dir = outbox ?? outboxDir(env as NodeJS.ProcessEnv);
  if (!records.length) return dir;
  const key = machineKey(env as NodeJS.ProcessEnv);
  const putAll = (): string => {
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

/** Why a message for a closed lead is dropped once another lead of the area is open. */
export const OTHER_LEAD = "the lead it was for is closed, and another of the area is open";

/**
 * Marks done each undone message in DIR, a lead's own mailbox of PROJECT on MACHINE, that was for another lead than
 * REQUEST's. The sender of one no session was shown gets a drop notice, queued first; one that can't be queued is a line.
 */
export function clearOtherLeads(
  dir: string,
  request: string,
  { project, machine, env = process.env }: { project: string; machine: string; env?: NodeJS.ProcessEnv },
): void {
  const others = listMessages(dir).filter((m) => m.lead && m.lead !== request);
  const notices = others
    .filter((m) => !m.deliveredAt)
    .map((m) => dropNotice({ ...m, id: m.hubId ?? m.storeId ?? m.id }, OTHER_LEAD, { project, machine }))
    .filter(Boolean);
  try {
    queueSigned(notices, { env });
  } catch (e) {
    if (!(e instanceof MessageError)) throw e;
    process.stderr.write(`messages: ${notices.length} drop notices not sent: ${e.message}\n`);
  }
  for (const m of others) markDone(dir, m.id);
}

/** Remove ID's entry. */
const remove = (dir: string, id: string): void => gone(join(dir, fileOf(id)));

/**
 * The main checkout of the project whose store name is PROJECT on this machine: the machine
 * config's repo whose config names it (the checkouts the peers list gives,
 * the asking repo's own included), else null. A repo whose config won't load is passed over.
 */
export function checkoutHere(project: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const machine = loadMachineConfig({ env });
  for (const repo of machine?.repos ?? []) {
    try {
      const { config } = loadConfig({
        path: configIn(repo.path) ?? join(repo.path, CONFIG_NAME),
        env,
        peer: true,
      });
      if (storeNameOf(config) === project) return repo.path;
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
    }
  }
  return null;
}

/**
 * The notice for outbox record R expired for REASON (an EXPIRY value; messages.ts dropNotice), filed in its
 * sender's mailbox here: the sender project's checkout (CHECKOUTOF), its session's own folder
 * (sessionMailbox; none, or `coordinator`: the project mailbox). No checkout here, a session
 * name the mailbox refuses or a record naming no sender: one LOG line saying no notice is
 * filed. A dropped notice makes none (dropNotice logs). In a moved checkout (movedBox) it is put
 * in the outbox OUTBOX, signed, this machine's key published first (queueSigned: RISA-3525, a hub
 * lacking the key dropped the notice), and the next drain sends it: this runs inside a drain, before R
 * is removed, so draining here would expire R again without end.
 */
function fileExpiryNotice(
  r: any,
  reason: string,
  {
    outbox,
    stateDir,
    hub,
    log,
    now,
    env,
    checkoutOf,
  }: {
    outbox: string;
    stateDir: string;
    hub: Hub;
    log: (line: string) => void;
    now: number;
    env: NodeJS.ProcessEnv;
    checkoutOf: (project: string, env: NodeJS.ProcessEnv) => string | null;
  },
): void | Promise<void> {
  if (typeof r.from?.project !== "string" || typeof r.from?.machine !== "string") {
    log(`fleet: no notice for message ${r.id}: its record names no sender`);
    return;
  }
  const notice = dropNotice(r, reason, { project: r.from.project, machine: r.from.machine, now, log });
  if (!notice) return;
  let main: string | null;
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
  const failed = (e: unknown): void => {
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
 * STATEDIR: viaHub's state folder (default: the outbox's parent, ~/.risa); CHECKOUTOF: a
 * project's checkout here (default checkoutHere).
 */
export function drain({
  dir,
  stateDir,
  hub,
  log = defaultLog,
  now = Date.now(),
  env = process.env,
  checkoutOf = checkoutHere,
}: {
  dir?: string;
  stateDir?: string;
  hub?: Hub;
  log?: (line: string) => void;
  now?: number;
  env?: NodeJS.ProcessEnv;
  checkoutOf?: (project: string, env: NodeJS.ProcessEnv) => string | null;
} = {}): DrainResult | Promise<DrainResult> {
  const box = dir ?? outboxDir(env);
  const live: any[] = [];
  const stale: any[] = [];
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
  const expire = (held: Set<string>, answered: boolean): Promise<void> | void => {
    const drop = (r: any): void => {
      log(
        answered
          ? `fleet: message ${r.id} to ${r.to} was not sent within 7 days of ${r.sentAt} as far as this machine knows, and the hub doesn't hold it: removed from the outbox, unconfirmed (it may have been delivered)`
          : `fleet: message ${r.id} to ${r.to} was not sent within 7 days of ${r.sentAt}: dropped from the outbox, unsent`,
      );
      remove(box, r.id);
    };
    const one = (r: any): Promise<void> | void => {
      if (r.syncedAt || held.has(r.id)) return remove(box, r.id);
      const reason = answered ? EXPIRY.unconfirmed : EXPIRY.dropped;
      const opts = { outbox: box, stateDir: state, hub: call, log, now, env, checkoutOf };
      const filed = fileExpiryNotice(r, reason, opts);
      return filed ? filed.then(() => drop(r)) : drop(r);
    };
    // one's void is undefined: a chain starts at the first notice that returns a promise.
    let last: Promise<void> | undefined;
    for (const r of stale) last = last ? last.then(() => one(r)) : (one(r) as Promise<void> | undefined);
    return last;
  };
  const r: HubAnswer | Promise<HubAnswer> = viaHub(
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
  const done = (r: HubAnswer): DrainResult | Promise<DrainResult> => {
    const expired = expire(new Set(r.down ? [] : (r.result?.held ?? [])), !r.down);
    return expired ? expired.then(() => settle(r)) : settle(r);
  };
  const settle = (r: HubAnswer): DrainResult => {
    if (r.down) return { sent: false, down: true };
    const taken = new Set<string>(r.result?.taken ?? []);
    const accepted = new Set<string>(r.result?.accepted ?? []);
    // Stamped one by one (put's atomic rename): only those the hub says it accepted.
    for (const e of live)
      if (accepted.has(e.id) && !taken.has(e.id) && !e.syncedAt)
        put({ ...e, syncedAt: new Date(now).toISOString() }, { dir: box });
    for (const id of taken) remove(box, id);
    const replaced: Replaced[] = r.result?.replaced ?? [];
    for (const { id, why } of replaced) {
      const entry = live.find((e) => e.id === id);
      if (entry) setAside(box, entry, why);
    }
    return {
      sent: true,
      ...(r.change === "back" ? { hub: "back" as const } : {}),
      ...(replaced.length ? { replaced } : {}),
    };
  };
  return typeof (r as any)?.then === "function" ? Promise.resolve(r).then(done) : done(r as HubAnswer);
}

/** A message whose writer was replaced in its seat before the hub had it. */
export type Replaced = { id: string; why: string };
/** What a drain returns; REPLACED: the entries it set aside unsent. */
export type DrainResult = { sent: true; hub?: "back"; replaced?: Replaced[] } | { sent: false; down: true };

/** Where the entries of a replaced writer go, in the outbox's folder: never sent, and kept until they are told of. */
const ASIDE = "replaced";
/** The most of them one notice quotes. */
const TOLD_MAX = 5;

/** ENTRY, whose writer was replaced (WHY), taken out of the outbox DIR; one the hub had before goes quietly. */
function setAside(dir: string, entry: any, why: string): void {
  if (!entry.syncedAt) put({ ...entry, why }, { dir: join(dir, ASIDE) });
  remove(dir, entry.id);
}

/** Message ID set aside in DIR, whose writer was told itself: it needs no other word. */
export const toldAside = (dir: string, id: string): void => remove(join(dir, ASIDE), id);

/**
 * The messages set aside in DIR told of in one notice a sender's project, through TELL (whether it was filed), then
 * removed; one that wasn't filed is told of at a later drain.
 */
export async function tellReplaced(
  dir: string,
  tell: (project: string, words: { text: string; key: string }) => Promise<boolean>,
): Promise<void> {
  const aside = join(dir, ASIDE);
  const all = entries({ dir: aside });
  for (const project of new Set<string>(all.map((r) => String(r.from?.project ?? r.to)))) {
    const its = all.filter((r) => String(r.from?.project ?? r.to) === project);
    const lines = its.slice(0, TOLD_MAX).map((r) => {
      const text = String(r.text ?? "");
      const said = text.length > 200 ? `${text.slice(0, 199)}…` : text;
      return `- ${r.id} to ${r.to}${r.session ? ` (${r.session})` : ""}: ${said}`;
    });
    const text = [
      `${its.length} message${its.length === 1 ? " was" : "s were"} written while the hub was down by a session since replaced, and not sent: ${its[0].why}`,
      ...lines,
      ...(its.length > TOLD_MAX ? [`- and ${its.length - TOLD_MAX} more`] : []),
    ].join("\n");
    if (await tell(project, { text, key: `replaced-mail-${its[0].id}` }))
      for (const r of its) remove(aside, r.id);
  }
}
