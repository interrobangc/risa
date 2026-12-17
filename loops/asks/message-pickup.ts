// The message pickup: a machine moves a project's messages from the hub (fleet-state-2,
// RISA-1329; direct-messaging-2: the hub is their only route, RISA-2397) into its local
// mailboxes (messages.ts). It reads the project's untaken rows (`messages.untaken`; the
// project's store name: its inbox file's stem), creates a mailbox file for each, then stamps
// the ids it copied (`messages.taken`), so none is lost or delivered twice: a mailbox file
// keeps its row's id (`storeId`), and a create with an id already there writes nothing (a
// crash after the copy delivers it once and the next pickup still stamps it). A hub that
// can't serve (viaHub, the claims' degraded mode) picks up nothing. No git queue is read,
// written or committed.
//
// The watcher (`watch`, this module's CLI) runs the pickup apart from the dispatcher's tick:
// it holds one listening connection (loops/store/hub-db.ts listen on `messages`) and, as
// hubWatchStep says, picks up and drains the outbox (loops/asks/outbox.ts) when a notification
// names its project, each time the listen is (re)established, and every PICKUP_SEC. It
// listens on `store` too, and fetches the store (keeping the marker fresh) at its start, on
// each new listen, on a notification naming its store (`store.moved`, sent by any machine's
// store write: backlog/inbox-store-read.ts storeIdOf), and every HEAD_SEC unless the marker lists
// all of QUIET_KINDS (fleet-state-2-2, RISA-1344): then nothing it reads from the store needs
// a timed fetch. A connect that fails waits longer each time, up to BACKOFF_MAX_SEC.
//
// A session-addressed row (console-direct: `session` names a record other than `backlog`)
// goes to that session's own mailbox (messages.ts sessionMailbox), and only when this
// machine's records hold that session live; otherwise it stays untaken for whichever machine
// runs the session. The home drops one sent more than SESSION_KEEP_MS ago, with one line,
// with no copy. A `backlog` row is always the home's, filed in the backlog session's own
// folder by sessionMailbox (RISA-2695). Every copy keeps `via`, `console` and `session`.
// The decision for each row, copy, leave or drop, is pure (entryStep); with `home` false
// (a machine that isn't the project's home) only a live session's rows are copied and
// none is dropped.
//
// Each row is checked first: an imported one (the cutover's copy
// from git) is taken unsigned; any other must verify (loops/asks/envelope.ts verifyEnvelope) under
// its sender machine's published key, the keys fetched once per pickup (`keys.get`). An
// unsigned or bad-signature row, or one whose machine has published no key KEY_WAIT_MS after
// sending (RISA-2435: a send queued before its key was published waits that long), is dropped
// with its reason (`messages.drop`) and a line, filed nowhere. A row with no key dated ahead of
// this machine's clock counts its wait from this machine's first sight of it, kept in the
// cache folder (FIRST_SEEN; RISA-2477: RISA-2454 dropped it at once). A row's `session`
// addresses it: `backlog` and `coordinator` are always the home's, filed by sessionMailbox; any
// other name as above. The filed message keeps `hubId`, `from`, `inReplyTo` and `verified`. After each pickup
// the done marks of hub-borne mail in this checkout's mailboxes not yet sent (unsentReads) go up
// as `messages.read`, each then stamped `readSent`.
//
// Every row the hub's pickup drops (a bad check above, or entryStep's 24 h drop of a name no
// machine took: both by `messages.drop`, with its reason) makes a drop notice to its sender
// (messages.ts dropNotice, direct-messaging slice 9): signed into the outbox (outbox.ts
// queueSigned) before its drop is made, so a failure between them loses no notice
// (RISA-2474), then the outbox drained after the taken stamp. A repeat keeps the notice's id
// (`<id>-dropped`), which the hub keeps once; a dropped notice only logs.
//
// Every machine with the project's inbox runs the watcher (the dispatcher starts it): the
// home's as above, any other's with `--away` (awayTake): it picks up only entries for this
// machine's live sessions, never a backlog-addressed one, drops none (stale ones are the
// home's) and never drains the outbox (but a moved checkout's, below).
//
//   node message-pickup.ts watch --main <main> [--away]
//   node message-pickup.ts pass --main <main>             one pickupPass (below)
//
// A row marked `keep` (a same-machine kind: a console message, a wait's wake-up, Risa's own
// notices) is for a mailbox of the machine that sent it: that machine files it whether or not
// its session is live or it is the home; any other leaves it, the home dropping it after 24 h.
//
// A moved checkout (direct-messaging-3; messages.ts movedBox) has its mailboxes on the hub: the
// rows to copy are filed there by one `mailbox.file`, which stamps them taken in the same
// transaction, and no file is written. Before that it sweeps the open message files there (the
// move's, mailbox-move.ts, or one an older process left) onto the hub (sweepFiles). After each pickup there the note is written from
// `mailbox.summary` (messages.ts writeNote; only here, so under the watcher's lock); with the
// hub down the old note's boxes get a new time, as this pickup is what retries. Its outbox
// drains with every pickup, the away watcher's and a pass's too, so what an outage queued waits
// for no later send.
//
// Ended sessions' mailbox folders go once empty (RISA-2726): the hub pickup's read marks sweep
// `.loops/.messages-to` (sweepMailboxes), and end-session.sh drops the ended one's
// (`drop-mailbox --main <main> <name>`, dropEmptyMailbox); a folder holding a message, or a live
// session's, stays.
//
// Its lock is `.loops/.messages-watch.lock` (its pid, taken exclusively: a live
// holder makes it exit 0), its log `.loops/.messages-watch.log`. It exits when the
// dispatcher's lock (`.loops/.dispatch.lock`, read again each poll) is missing,
// unreadable or names a dead pid, or on TERM; RISA_MESSAGES_WATCH=off makes it exit
// at once. The pickup's one-writer rule (createMessage's storeId check is a scan
// before the create) holds because only the lock's holder picks up.
//
// A reader's pass (pickupPass, RISA-2567): with the dispatcher stopped (a drain) no watcher
// runs, so `risa messages` and its `--wait` (message.ts) run one pickup themselves while no
// watcher is live: the pass takes the watcher's lock for its pickup and lets it go after, so
// it and a watcher never pick up at once. It picks up as the watcher's mode would (home when
// the homes file names this machine, else away) and drains the outbox first in a moved checkout,
// never in another. A store it can't
// reach, or a hub that can't serve (the pickup's `hubDown`), is a line on stderr. Its hub calls
// try a failed connect again twice, 2 and 5 s later (store/hub-db.ts withRetry, RISA-3446), so one
// failed connect never marks the hub down for the machine; after a `hubDown` pass the wait's
// next pass comes PICKUP_DOWN_SEC later, not PICKUP_SEC (nextPassSec).
import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { storeIdOf } from "../../backlog/inbox-store-read.ts";
import { storeFor } from "../../backlog/inbox-store-write.ts";
import { CONFIG_NAME, configIn, inboxStore, loadConfig } from "../config/config.ts";
import { verifyEnvelope } from "./envelope.ts";
import { homeOf, machineName } from "../fleet/home.ts";
import { connect as connectHub, withRetry } from "../store/hub-db.ts";
import type { RetryOpts } from "../store/hub-db.ts";
import { isMain } from "../shared/is-main.mjs";
import { MARKER_FILE, cacheDir, defaultHub, hubEnv, parseMarker, viaHub } from "../store/live-backend.ts";
import { HUB_VAR } from "../config/machine.ts";
import {
  MessageError,
  checkText,
  createMessage,
  dropNotice,
  localId,
  mailboxDir,
  markDelivered,
  releaseDelivered,
  markReadSent,
  markShown,
  movedBox,
  ownMailbox,
  readNote,
  sessionMailbox,
  setAside,
  stampHubId,
  sweepSeen,
  undoneFiles,
  unsentReads,
  writeMarker,
  writeNote,
} from "./messages.ts";
import { OUTBOX, drain, queueSigned } from "./outbox.ts";
import { readRecords, recordLive, passProbe } from "../sessions/sessions.ts";
import { inboxText, postToInbox } from "../sessions/inbox-post.ts";
import type { PostResult } from "../sessions/inbox-post.ts";

type Env = Record<string, string | undefined>;
/** A hub call: an op and its args, its answer (or a promise of it). */
type HubCall = (op: string, args?: any) => any;
/** A hub call through viaHub: `{ down, result }`, or a promise of it. */
type Via = (op: string, args: any) => any;
type Out = (line: string) => void;

/** Seconds the watcher rests at most between its steps, and its first wait after a failed connect. */
export const WATCH_SEC = 2;
/** The longest wait after failed connects, in seconds. */
export const BACKOFF_MAX_SEC = 60;
/** On the hub: seconds between pickups with no notification. */
export const PICKUP_SEC = 60;
/** On the hub: seconds to a reader's next pass after one the hub couldn't serve (RISA-3446). */
export const PICKUP_DOWN_SEC = 15;

/**
 * Seconds to a reader's next pass after one that answered RESULT: PICKUP_DOWN_SEC after a
 * `hubDown` pass, else PICKUP_SEC.
 */
export const nextPassSec = (result: { hubDown?: boolean } | null | undefined) =>
  result?.hubDown ? PICKUP_DOWN_SEC : PICKUP_SEC;
/** On the hub: seconds between fetches of the store (its head check). */
export const HEAD_SEC = 30;
/** On the hub: with all of these in the marker, the store is fetched only when it moved. */
export const QUIET_KINDS = ["claims", "digests", "machines", "answers"];
/** How long the home keeps a session-addressed entry no machine has taken. */
export const SESSION_KEEP_MS = 24 * 60 * 60_000;
/** On the hub: how long a row whose machine has published no key waits for it (RISA-2435). */
export const KEY_WAIT_MS = 24 * 60 * 60_000;
/** On the hub: the cache folder's file of when this machine first saw each untaken row dated ahead of its clock (RISA-2477). */
export const FIRST_SEEN = "pickup-first-seen.json";
/** The sessions every project has: their mail is always the home's to file. */
const ALWAYS = new Set(["backlog", "coordinator"]);

/**
 * The poll interval in seconds: RISA_MESSAGES_WATCH_SEC (a number above 0, fractions
 * allowed), else WATCH_SEC.
 */
export function watchSec(env: Env = process.env): number {
  const n = Number(env.RISA_MESSAGES_WATCH_SEC);
  return env.RISA_MESSAGES_WATCH_SEC && n > 0 ? n : WATCH_SEC;
}

/** A project's store name: its inbox file's stem, else its config's name. */
export const storeName = (config: Record<string, any>): string =>
  (inboxStore(config)?.file ?? `${config.name}.md`).replace(/\.md$/, "");

/**
 * One pickup of PROJECT's mail from the hub (pickupFromHub, its only route): no store is read
 * or written. A dry run reads and prints, writing neither side. LIVE is the names of the
 * sessions live on this machine (default: liveSessions, read only when a row names a session),
 * NOW the time in ms, HOME whether this is the project's home (entryStep). HUB is the hub call
 * (default: hubCall with this machine's hub URL), STATEDIR viaHub's state folder (default
 * ~/.risa). A hub call that returns a promise makes the result one.
 */
export function pickup({
  main,
  project,
  dryRun = false,
  out = (l) => console.log(l),
  env = process.env,
  hub,
  stateDir,
  live,
  now,
  home = true,
}: {
  main: string;
  project: string;
  dryRun?: boolean;
  out?: Out;
  env?: Env;
  hub?: HubCall;
  stateDir?: string;
  live?: Set<string>;
  now?: number;
  home?: boolean;
}): PickupResult | Promise<PickupResult> {
  return pickupFromHub({ main, project, dryRun, out, env, hub, stateDir, live, now, home });
}

/**
 * `removed`: the ids stamped taken, copied; `dropped`: those the hub dropped uncopied;
 * `hubDown`: the hub couldn't serve, so nothing was picked up (or, in a moved checkout, filed);
 * `commit`: always null.
 */
export type PickupResult = {
  delivered: object[];
  already: string[];
  removed: string[];
  dropped: string[];
  commit: string | null;
  hubDown?: boolean;
};

/** Whether M is addressed to a recorded session other than the backlog. */
export const forSession = (m: any): boolean =>
  typeof m?.session === "string" && m.session !== "" && m.session !== "backlog";

/**
 * The names of the sessions MAIN's records hold live on this machine (a record whose pid
 * runs, started when the record says).
 */
export function liveSessions(main: string, now: number = Date.now()): Set<string> {
  const records = readRecords(join(main, ".loops", ".sessions"));
  const probe = passProbe(records, now);
  return new Set(
    records
      .filter(({ record }: { record: any }) => recordLive(record, { now, probe }))
      .map(({ name }: { name: string }) => name),
  );
}

/** The time limit of the post step's stamps on a moved checkout's mailboxes. */
const POST_HUB_MS = 10_000;

/** The sessions whose mail the pickup never posts: theirs reaches them by today's paths. */
const NOT_POSTED = new Set(["backlog", "coordinator"]);

/**
 * The pickup's post step (offload-last-hop-3): RESULT's delivered entries for a session live on
 * this machine whose record names an `inboxSocket`, posted into that socket, so an idle Claude
 * session starts a turn on them. Per session: claim them (markDelivered, so the hook, `--wait`
 * and another poster never show one twice), post the claimed ones' note (inboxText) by POST,
 * then mark them shown to that session (its record's name and `started`). A failed post (or a
 * failure after the claim) is one OUT line, the claim released (releaseDelivered) so the hook
 * and `--wait` deliver them. A record with no
 * socket, an ended or dead one, and `backlog` and `coordinator` are left to today's paths.
 * HUB and STATEDIR reach a moved checkout's mailboxes. Never throws.
 */
export async function postDelivered({
  main,
  result,
  env = process.env,
  out = (l) => console.log(l),
  post = postToInbox,
  hub,
  stateDir,
  now = Date.now(),
}: {
  main: string;
  result: Pick<PickupResult, "delivered">;
  env?: Env;
  out?: Out;
  post?: (socket: string, text: string) => Promise<PostResult>;
  hub?: HubCall;
  stateDir?: string;
  now?: number;
}): Promise<void> {
  const bySession = new Map<string, any[]>();
  for (const m of result.delivered as any[]) {
    if (!forSession(m) || NOT_POSTED.has(m.session)) continue;
    bySession.set(m.session, [...(bySession.get(m.session) ?? []), m]);
  }
  if (!bySession.size) return;
  let records: { name: string; record: any }[];
  try {
    records = readRecords(join(main, ".loops", ".sessions"));
  } catch (e) {
    out(
      `pickup: the session records can't be read for the inbox post: ${e instanceof Error ? e.message : String(e)}`,
    );
    return;
  }
  const probe = passProbe(records, now);
  const penv = env as NodeJS.ProcessEnv;
  // A time limit takes the call straight to the hub: a hub call that answers by a promise
  // (the pickup's own) is awaited, not read through viaHub's state as a plain answer.
  const hubOpts = { hub, stateDir, timeoutMs: POST_HUB_MS };
  for (const [session, entries] of bySession) {
    const record = records.find((r) => r.name === session)?.record;
    if (!record?.inboxSocket || record.ended || !record.started) continue;
    let dir = "";
    let claimed: any[] = [];
    try {
      if (!recordLive(record, { now, probe })) continue;
      dir = sessionMailbox(main, session, penv);
      claimed = await markDelivered(dir, entries, now, hubOpts);
      if (!claimed.length) continue;
      const r = await post(record.inboxSocket, inboxText(claimed, penv, now));
      if (!r.ok) throw new Error((r as { reason: string }).reason);
      await markShown(dir, claimed, { session, started: record.started }, now, hubOpts);
    } catch (e) {
      out(`pickup: ${session}'s inbox: ${e instanceof Error ? e.message : String(e)}`);
      // The claim released, so the hook, `--wait` or a later pickup delivers them (a moved
      // mailbox's stay claimed: releaseDelivered releases on files only).
      try {
        if (claimed.length) releaseDelivered(dir, claimed, now);
      } catch (e2) {
        out(`pickup: ${session}'s claim can't be released: ${e2 instanceof Error ? e2.message : String(e2)}`);
      }
    }
  }
}

/**
 * Acts on entryStep's decisions for ENTRIES (the hub's rows, checked): creates the mailbox file
 * of each one copied (one with a `session` by sessionMailbox, `backlog` in its own folder; else
 * the project's), keeping `via`, `console` and `session`, and `hubId`, `inReplyTo` and
 * `verified` (VERIFIED maps each row's id to whether its signature checked); names each dropped
 * one in a line. A row the mailbox refuses is named and stays untaken. With MOVED (the checkout's
 * mailboxes are on the hub) a copied entry of a moved mailbox writes nothing: `boxed` gives its
 * box, for mailbox.file.
 */
function sortEntries(
  entries: any[],
  {
    main,
    env,
    live,
    now = Date.now(),
    home,
    machine,
    moved,
    dryRun,
    out,
    verified,
  }: {
    main: string;
    env: Env;
    live?: Set<string>;
    now?: number;
    home: boolean;
    machine: string;
    moved: boolean;
    dryRun: boolean;
    out: Out;
    verified: Map<string, boolean>;
  },
) {
  const here = live ?? (entries.some(forSession) ? liveSessions(main, now) : new Set<string>());
  const steps = entryStep(entries, { live: here, now, home, machine });
  const delivered: object[] = [];
  const boxed: { id: string; box: string; verified: boolean }[] = [];
  const already: string[] = [];
  const copied: string[] = [];
  const dropped: string[] = [];
  entries.forEach((m, i) => {
    const who = `${m.from.project} on ${m.from.machine}`;
    const step = steps[i];
    if (step === "leave") return;
    if (step === "drop") {
      out(
        `pickup: ${m.id} from ${who} for ${m.session ?? "the project"} ${dryRun ? "would be" : "is"} dropped: no machine took it within 24 hours`,
      );
      if (!dryRun) dropped.push(m.id);
      return;
    }
    if (dryRun) {
      out(`pickup: would deliver ${m.id} from ${who}`);
      return;
    }
    let record;
    try {
      // Every session-addressed row, `backlog` included, by sessionMailbox (RISA-2695;
      // ownMailbox is the coordinator's).
      const dir = m.session ? sessionMailbox(main, m.session, env) : ownMailbox(main, env);
      const at = moved ? movedBox(dir) : null;
      if (at) {
        checkText(m.text);
        boxed.push({ id: m.id, box: at.box, verified: verified.get(m.id) === true });
        return;
      }
      record = createMessage(dir, {
        from: m.from,
        to: m.to,
        text: m.text,
        sentAt: m.sentAt,
        storeId: m.id,
        via: m.via,
        console: m.console,
        session: m.session,
        hubId: m.id,
        inReplyTo: m.inReplyTo ?? null,
        verified: verified.get(m.id) === true,
      });
    } catch (e) {
      if (!(e instanceof MessageError)) throw e;
      out(`pickup: ${m.id} from ${who} left untaken on the hub: ${e.message}`);
      return;
    }
    copied.push(m.id);
    if (record) {
      delivered.push(record);
      out(`pickup: ${m.id} from ${who} is ${record.id}`);
    } else {
      already.push(m.id);
      out(`pickup: ${m.id} from ${who} was in the mailbox already`);
    }
  });
  return { delivered, already, copied, dropped, boxed };
}

/** F applied to V, or to what V resolves to. */
const after = <T, U>(v: T | Promise<T>, f: (t: T) => U): U | Promise<U> =>
  typeof (v as any)?.then === "function" ? Promise.resolve(v).then(f) : f(v as T);

/**
 * F's answer as { r }, or what it threw or rejected with as { e }; a promise when F gives one.
 */
const attempt = (f: () => any): any => {
  try {
    const v = f();
    return typeof v?.then === "function"
      ? Promise.resolve(v).then(
          (r) => ({ r }),
          (e) => ({ e }),
        )
      : { r: v };
  } catch (e) {
    return { e };
  }
};

/** Whether R is a message record the mailbox can take. */
const isRecord = (r: any): boolean =>
  typeof r?.id === "string" &&
  !!r.id &&
  typeof r.from?.project === "string" &&
  typeof r.from?.machine === "string";

/** V through each of FS in turn (after: a promise makes the rest wait for it). */
const chain = (v: any, ...fs: ((x: any) => any)[]): any => fs.reduce((acc, f) => after(acc, f), v);

/**
 * The check of hub ROWS before any is filed: "ok" (an imported one, IMPORTED holding its id,
 * or one whose `sig` verifies under its machine's key in KEYS), "wait" (its machine has
 * published no key and it is under KEY_WAIT_MS old at NOW: RISA-2435), else the reason it is
 * dropped. Its age runs from its `sentAt`, or from FIRSTSEEN's time for its id (this
 * machine's first sight) when that is earlier, and from NOW for one dated ahead with none: a
 * sender's fast clock never drops it early (RISA-2477). Pure.
 */
export function checkRows(
  rows: any[],
  {
    imported,
    keys,
    now,
    firstSeen = {},
  }: { imported: Set<string>; keys: Record<string, string>; now: number; firstSeen?: Record<string, number> },
): string[] {
  return rows.map((m) => {
    if (imported.has(m.id)) return "ok";
    if (typeof m.sig !== "string" || !m.sig) return "unsigned: the row carries no signature";
    const key = keys[m.from.machine];
    if (!key) {
      const age = now - Math.min(Date.parse(m.sentAt ?? ""), firstSeen[m.id] ?? now);
      return age < KEY_WAIT_MS ? "wait" : `unknown key: machine ${m.from.machine} has published no key`;
    }
    return verifyEnvelope(m, key)
      ? "ok"
      : `bad signature: it doesn't verify under machine ${m.from.machine}'s published key`;
  });
}

/** The folder of MAIN's session mailboxes (`.loops/.messages-to`). */
const sessionFolders = (main: string): string => join(main, ".loops", ".messages-to");

/**
 * Removes session NAME's own mailbox folder under MAIN's `.loops/.messages-to` (messages.ts
 * sessionMailbox) when it is empty (RISA-2726: ended sessions' folders piled up, and the
 * console reads each one); a folder holding anything stays, and so does the coordinator's (the
 * project mailbox). The caller says NAME's session has ended. Returns whether it removed one.
 */
export function dropEmptyMailbox(main: string, name: string): boolean {
  let dir: string;
  try {
    dir = sessionMailbox(main, name, {});
  } catch (e) {
    if (e instanceof MessageError) return false;
    throw e;
  }
  if (dirname(dir) !== sessionFolders(main)) return false;
  try {
    rmdirSync(dir);
    return true;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTEMPTY" || code === "EEXIST" || code === "ENOTDIR") return false;
    throw e;
  }
}

/**
 * The session folders under MAIN's `.loops/.messages-to`, after the sweep: each empty one whose
 * session isn't live (LIVE, asked only when an empty folder is found: it reads the records'
 * processes) is removed (dropEmptyMailbox) and left out; one holding a message, or a live
 * session's, stays.
 */
export function sweepMailboxes(main: string, live: () => Set<string>): string[] {
  const to = sessionFolders(main);
  let names: string[] = [];
  try {
    names = readdirSync(to, { withFileTypes: true })
      .filter((d: { isDirectory: () => boolean }) => d.isDirectory())
      .map((d: { name: string }) => d.name);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  let held: Set<string> | null = null;
  return names.filter((n) => {
    if (readdirSync(join(to, n)).length) return true;
    held ??= live();
    return held.has(n) || !dropEmptyMailbox(main, n);
  });
}

/**
 * The mailboxes of MAIN that hold hub-borne mail: the project's, and each session folder the
 * sweep keeps (sweepMailboxes).
 */
function mailboxesOf(main: string, env: Env): string[] {
  const names = sweepMailboxes(main, () => liveSessions(main));
  return [ownMailbox(main, env as NodeJS.ProcessEnv), ...names.map((n) => join(sessionFolders(main), n))];
}

/**
 * The pickup on the hub: PROJECT's untaken rows (messages.untaken) checked (checkRows, the
 * senders' keys fetched once by keys.get), each one dropped with its reason by messages.drop
 * (filed nowhere) and each one waiting for its key left untaken; the rest into the mailboxes by
 * sortEntries (an id the mailbox holds is not created again; a refused one, or one
 * entryStep leaves, stays untaken; one entryStep drops is dropped by messages.drop too, with
 * its reason; each drop's notice queued first, queueNotices), then one messages.taken with the
 * ids copied; then the notices drained (drainOutbox), then the read marks (pushReads). Every call goes through viaHub: a hub
 * that can't serve picks up nothing (the empty result), and a taken call that can't leaves the
 * rows untaken, so the next pickup finds them in the mailbox and stamps them then. `removed` is
 * the ids stamped taken, `dropped` those the hub dropped (the check's and entryStep's);
 * `commit` is always null.
 *
 * In a moved checkout one mailbox.file files the rows sortEntries would have copied and stamps
 * them taken; messages.taken still runs, with no ids, for its prune; then the note is written
 * (keepNote), whether or not the hub served, and old cursor files go (messages.ts sweepSeen).
 */
export function pickupFromHub({
  main,
  project,
  dryRun,
  out,
  env,
  hub,
  stateDir,
  live,
  now,
  home = true,
}: {
  main: string;
  project: string;
  dryRun: boolean;
  out: Out;
  env: Env;
  hub?: HubCall;
  stateDir?: string;
  live?: Set<string>;
  now?: number;
  home?: boolean;
}): PickupResult | Promise<PickupResult> {
  const call = hub ?? defaultHub(env as NodeJS.ProcessEnv);
  const dir = stateDir ?? cacheDir(env as NodeJS.ProcessEnv);
  const via: Via = (op, args) => viaHub(() => call(op, args), { log: out, dir, kind: "messages" });
  const moved = movedBox(mailboxDir(main));
  const pick = () => pickRows({ main, project, dryRun, out, env, call, dir, via, live, now, home, moved });
  if (!moved || dryRun) return pick();
  try {
    sweepSeen(moved.root, now);
  } catch (e) {
    out(`pickup: old cursors of ${project} weren't removed: ${e instanceof Error ? e.message : String(e)}`);
  }
  return chain(
    sweepFiles({ main, via, out }),
    // Not swept, the floors may not be up: a row filed now could take an old message's number.
    (s: SweepResult) => (s.down ? { ...NONE, hubDown: true } : pick()),
    (r: PickupResult) => after(keepNote(moved, via, now), () => r),
  );
}

/** A pickup that took nothing. */
const NONE: PickupResult = { delivered: [], already: [], removed: [], dropped: [], commit: null };

/** The files sweepFiles has said it leaves, each once a process: every pickup finds them again. */
const saidLeft = new Set<string>();

export type SweepResult = {
  moved: { box: string; id: string }[];
  left: { box: string; id: string; why: string }[];
  down?: true;
};

/**
 * The open message files of the moved checkout MAIN (mailboxesOf) put on the hub by one
 * `mailbox.move`, each then renamed `m<N>.json.moved`; done files stay. The first time, each
 * mailbox's highest number goes up with them as its floor, so no old `m<N>` is given again, and the
 * marker then says so. A file's hub id is its `hubId`, else localId over its `storeId` or its
 * console message's id (as localRecord's, so one told just before the move and tried again after it
 * is one row), else over its box, number and time; written into the file as its `hubId` before the
 * first call, so it stays the file's. A crash before the renames repeats harmlessly.
 * Run only under the watcher's lock. MOVED names the files renamed, LEFT those that stay, each with
 * why: the hub holds its id under another project (RISA-3496), it holds no message, or Postgres
 * refuses its text (half an emoji, RISA-3546): that fails the one call, so then the floors go up
 * alone and each file is sent by itself. A call that fails with no file in it is the hub's fault,
 * and thrown. DOWN: the hub can't serve, the files not in MOVED untouched. VIA as keepNote's.
 */
export function sweepFiles({
  main,
  via,
  out = () => {},
}: {
  main: string;
  via: Via;
  out?: Out;
}): SweepResult | Promise<SweepResult> {
  const at = movedBox(mailboxDir(main));
  if (!at) return { moved: [], left: [] };
  const boxes = mailboxesOf(main, {}).map((dir) => ({
    dir,
    box: movedBox(dir)?.box ?? "",
    ...undoneFiles(dir),
  }));
  const left: SweepResult["left"] = [];
  const leave = (dir: string, file: SweepResult["left"][number]) => {
    left.push(file);
    const key = join(dir, file.id);
    if (!saidLeft.has(key)) out(`pickup: ${key} is not moved to the hub: ${file.why}`);
    saidLeft.add(key);
  };
  for (const { dir, box, bad } of boxes)
    for (const id of bad) leave(dir, { box, id, why: "it holds no message" });
  const ids = new Set<string>();
  const files = boxes.flatMap(({ dir, box, open }) =>
    open.map((record: any) => {
      const own = record.storeId || record.console?.id;
      let id = record.hubId != null ? String(record.hubId) : own && localId(at, own);
      // One id in two mailboxes is two messages: the second goes up under its own place's.
      if (!id || ids.has(id)) id = localId(at, `${box}-${record.id}-${record.sentAt}`);
      ids.add(id);
      return { dir, entry: { id, box, record } };
    }),
  );
  // Each id written into its file before any is sent: a later sweep, the hub down or a crash
  // between, sees only some files and must not give one another's id (RISA-3554).
  for (const { dir, entry } of files)
    if (entry.record.hubId == null) stampHubId(dir, entry.record.id, entry.id);
  if (!files.length && at.floors) return { moved: [], left };
  const floors = Object.fromEntries(boxes.filter((b) => b.last > 0).map((b) => [b.box, b.last]));
  const { project, machine } = at;
  /** FILES' messages sent, with UP the floors too. */
  const send = (some: typeof files, up: boolean) =>
    via("mailbox.move", { project, machine, entries: some.map((f) => f.entry), ...(up ? { floors } : {}) });
  const moved: SweepResult["moved"] = [];
  /** SOME renamed, or left when the hub's answer to them (R) says so. */
  const settle = (some: typeof files, r: any) => {
    const untaken = new Set(r.result.untaken);
    for (const { dir, entry } of some) {
      const { id: hubId, box, record } = entry;
      if (untaken.has(hubId)) {
        const why = `the hub holds its id (${hubId}) under another project`;
        leave(dir, { box, id: record.id, why });
        continue;
      }
      setAside(dir, record.id);
      moved.push({ box, id: record.id });
    }
  };
  const floorsUp = () => {
    if (!at.floors) writeMarker(at.root, { ...at, floors: true });
  };
  const done = (down: boolean): SweepResult => {
    if (moved.length) out(`pickup: moved ${moved.length} open message files to the hub`);
    return { moved, left, ...(down ? { down: true as const } : {}) };
  };
  /** FILES one at a time, after the call with all of them failed, the hub serving. */
  const oneByOne = () => {
    let down = false;
    const refused: { file: (typeof files)[number]; error: string }[] = [];
    return chain(
      undefined,
      ...files.map((file) => () => {
        if (down) return undefined;
        return after(
          attempt(() => send([file], false)),
          ({ r, e }: { r?: any; e?: unknown }) => {
            if (e) refused.push({ file, error: e instanceof Error ? e.message : String(e) });
            else if (r.down) down = true;
            else settle([file], r);
          },
        );
      }),
      () => {
        const alike =
          files.length > 1 &&
          refused.length === files.length &&
          new Set(refused.map((x) => x.error)).size === 1;
        const say = alike ? "the hub refused every file alike, maybe its own fault" : "the hub refused it";
        for (const { file, error } of refused)
          leave(file.dir, { box: file.entry.box, id: file.entry.record.id, why: `${say}: ${error}` });
        return done(down);
      },
    );
  };
  return after(
    attempt(() => send(files, !at.floors)),
    ({ r, e }: { r?: any; e?: unknown }) => {
      if (e && !files.length) throw e;
      if (!e) {
        if (r.down) return done(true);
        floorsUp();
        settle(files, r);
        return done(false);
      }
      // The floors alone: up before any file's number is settled, and what fails here too is the
      // hub's fault, thrown as it is, never a file's.
      return after(send([], true), (f: any) => {
        if (f.down) return done(true);
        floorsUp();
        return oneByOne();
      });
    },
  );
}

/**
 * The note of the moved checkout AT, after a pickup (messages.ts writeNote): mailbox.summary's
 * boxes; with a hub that can't serve the old note's under a new time, so no hook starts a pickup
 * this one's caller already retries. With no old note then, none: it would say nobody has mail.
 */
export const keepNote = (
  { project, machine, root }: { project: string; machine: string; root: string },
  via: Via,
  now?: number,
) =>
  after(via("mailbox.summary", { project, machine }), (r: any) => {
    const boxes = r.down ? readNote(root)?.boxes : r.result;
    if (boxes) writeNote(root, boxes, now ?? Date.now());
  });

/**
 * pickupFromHub's pickup, but the note. CALL is the hub call, VIA it through viaHub, DIR the
 * shared hub state's folder, MOVED the checkout's project mailbox on the hub (movedBox) or null.
 */
function pickRows({
  main,
  project,
  dryRun,
  out,
  env,
  call,
  dir,
  via,
  live,
  now,
  home,
  moved,
}: {
  main: string;
  project: string;
  dryRun: boolean;
  out: Out;
  env: Env;
  call: HubCall;
  dir: string;
  via: Via;
  live?: Set<string>;
  now?: number;
  home: boolean;
  moved: ReturnType<typeof movedBox>;
}): PickupResult | Promise<PickupResult> {
  const at = now ?? Date.now();
  const machine = machineName(env as NodeJS.ProcessEnv);
  return after(via("messages.untaken", { project }), (r: any) => {
    if (r.down) return { ...NONE, hubDown: true };
    const rows: any[] = Array.isArray(r.result?.records) ? r.result.records : [];
    const imported = new Set<string>(Array.isArray(r.result?.imported) ? r.result.imported : []);
    const records = rows.filter((m: any) => {
      if (isRecord(m)) return true;
      out(`pickup: a row on the hub for ${project} is not a message, left untaken: ${JSON.stringify(m)}`);
      return false;
    });
    const machines = [
      ...new Set(records.filter((m) => !imported.has(m.id)).map((m) => String(m.from.machine))),
    ];
    const keyed = machines.length ? via("keys.get", { machines }) : { down: false, result: { keys: {} } };
    return after(keyed, (k: any) => {
      if (k.down) return { ...NONE, hubDown: true };
      const firstSeen = firstSight(records, { imported, dir, now: at, dryRun, out });
      const checks = checkRows(records, { imported, keys: k.result?.keys ?? {}, now: at, firstSeen });
      const verified = new Map<string, boolean>();
      const good: any[] = [];
      const refused: { id: string; reason: string }[] = [];
      records.forEach((m, i) => {
        const who = `${m.from.project} on ${m.from.machine}`;
        if (checks[i] === "wait") {
          out(`pickup: ${m.id} from ${who} left untaken: its machine's key isn't published yet`);
        } else if (checks[i] === "ok") {
          verified.set(m.id, !imported.has(m.id));
          good.push(m);
        } else {
          out(`pickup: ${m.id} from ${who} ${dryRun ? "would be" : "is"} dropped: ${checks[i]}`);
          refused.push({ id: m.id, reason: checks[i] });
        }
      });
      const s = sortEntries(good, {
        main,
        env,
        live,
        now,
        home,
        machine,
        moved: !!moved,
        dryRun,
        out,
        verified,
      });
      const result: PickupResult = { ...NONE, delivered: s.delivered, already: s.already };
      if (dryRun) return result;
      const byId = new Map<string, any>(good.map((m) => [m.id, m]));
      /** Each drop: the row and its reason, the check's first, then entryStep's. */
      const dropping = [
        ...refused.map(({ id, reason }) => ({ m: records.find((x) => x.id === id), reason })),
        ...s.dropped.map((id) => {
          const m = byId.get(id);
          const why =
            m.keep === true
              ? `it was for ${m.from.machine}'s own mailbox`
              : `${m.session} is unknown or has ended`;
          return { m, reason: `no machine took it within 24 hours: ${why}` };
        }),
      ];
      const droppedIds: string[] = [];
      // Each notice queued before any drop is made (RISA-2474): a failure between them loses
      // none, and a repeat queues it again under its own id, which the hub keeps once.
      const notices = dropping
        .map(({ m, reason }) => dropNotice(m, reason, { project, machine, now: at, log: out }))
        .filter(Boolean);
      const drops = dropping.map(
        ({ m, reason }) =>
          () =>
            after(via("messages.drop", { id: m.id, reason }), (d: any) => {
              if (!d.down) droppedIds.push(m.id);
            }),
      );
      const gone = s.copied;
      let filed: string[] = [];
      /** The rows for mailboxes on the hub, filed and stamped taken there. */
      const file = () => {
        if (!moved || !s.boxed.length) return undefined;
        const { project: owner, machine: on } = moved;
        return after(via("mailbox.file", { project: owner, machine: on, entries: s.boxed }), (f: any) => {
          if (f.down) {
            result.hubDown = true;
            return;
          }
          const nums = new Map<string, unknown>(f.result.filed.map((x: any) => [x.id, x.num]));
          filed = [...nums.keys()];
          for (const { id, box, verified: checked } of s.boxed) {
            const { from, to, text, sentAt, session } = byId.get(id);
            const who = `${from.project} on ${from.machine}`;
            if (nums.has(id)) {
              const num = `m${nums.get(id)}`;
              result.delivered.push({
                id: num,
                hubId: id,
                box,
                from,
                to,
                text,
                sentAt,
                verified: checked,
                ...(session ? { session } : {}),
              });
              out(`pickup: ${id} from ${who} is ${num}${box ? ` of ${box}` : ""}`);
            } else {
              result.already.push(id);
              out(`pickup: ${id} from ${who} was filed, read or dropped already`);
            }
          }
        });
      };
      return chain(
        queueNotices(notices, { env, call, out, stateDir: dir, now: at }),
        ...drops,
        file,
        () => (gone.length || moved ? via("messages.taken", { ids: gone }) : { down: true }),
        (t: any) => {
          const taken = [...filed, ...(t.down ? [] : gone)];
          return chain(
            notices.length ? drainOutbox({ env, call, out, stateDir: dir, now: at }) : undefined,
            () => pushReads({ main, env, via, now: at }),
            () => ({ ...result, removed: taken, dropped: droppedIds }),
          );
        },
      );
    });
  });
}

/**
 * The times this machine first saw each of ROWS (none IMPORTED) it first saw dated ahead of its
 * clock: DIR's FIRST_SEEN's, or NOW for one dated ahead of NOW and not held; the file rewritten
 * (but on a DRYRUN) with just those when they differ, so an id no longer untaken leaves it
 * (RISA-2477). A missing file is none; an unparsable one is none too, said on OUT.
 */
function firstSight(
  rows: any[],
  {
    imported,
    dir,
    now,
    dryRun,
    out,
  }: { imported: Set<string>; dir: string; now: number; dryRun: boolean; out: Out },
): Record<string, number> {
  const file = join(dir, FIRST_SEEN);
  let held: Record<string, number> = {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) held = parsed;
  } catch (e) {
    if (e instanceof SyntaxError) out(`pickup: ${file} is not JSON, its first sights reset: ${e.message}`);
    else if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const seen: Record<string, number> = {};
  for (const m of rows) {
    if (imported.has(m.id)) continue;
    if (typeof held[m.id] === "number") seen[m.id] = held[m.id];
    else if (Date.parse(m.sentAt ?? "") > now) seen[m.id] = now;
  }
  if (dryRun || JSON.stringify(seen) === JSON.stringify(held)) return seen;
  mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.new`;
  writeFileSync(tmp, `${JSON.stringify(seen)}\n`);
  renameSync(tmp, file);
  return seen;
}

/**
 * NOTICES (the pickup's drop notices) signed into this machine's outbox (outbox.ts
 * queueSigned; its folder `outbox` under STATEDIR), undrained. One that can't be queued (a
 * refused key) is a line, never a failed pickup: its drop stands.
 */
function queueNotices(
  notices: any[],
  { env, call, out, stateDir, now }: { env: Env; call: HubCall; out: Out; stateDir: string; now: number },
) {
  if (!notices.length) return undefined;
  const failed = (e: unknown) => {
    if (!(e instanceof MessageError)) throw e;
    out(`pickup: ${notices.length} drop notices not sent: ${e.message}`);
    return null;
  };
  try {
    const queued = queueSigned(notices, {
      hub: call,
      log: out,
      outbox: join(stateDir, OUTBOX),
      stateDir,
      now,
      env,
    });
    return typeof (queued as any)?.then === "function" ? Promise.resolve(queued).catch(failed) : queued;
  } catch (e) {
    return failed(e);
  }
}

/**
 * The outbox under STATEDIR drained by CALL: the drop notices queueNotices put there, and in a
 * moved checkout whatever an outage left.
 */
const drainOutbox = ({
  env,
  call,
  out,
  stateDir,
  now,
}: {
  env: Env;
  call: HubCall;
  out: Out;
  stateDir: string;
  now: number;
}) =>
  drain({
    dir: join(stateDir, OUTBOX),
    stateDir,
    hub: call,
    log: out,
    now,
    env: env as NodeJS.ProcessEnv,
  });

/**
 * The read marks of MAIN's hub-borne mail done here and not yet sent (unsentReads, in every
 * mailbox of this checkout), sent as one messages.read through VIA, then stamped `readSent`
 * (markReadSent); a hub that can't serve leaves them for the next pickup. Returns the hub ids
 * sent.
 */
export function pushReads({
  main,
  env,
  via,
  now = Date.now(),
}: {
  main: string;
  env: Env;
  via: Via;
  now?: number;
}): string[] | Promise<string[]> {
  const boxes = mailboxesOf(main, env).map((box) => ({ box, ids: unsentReads(box, now) as string[] }));
  const ids = boxes.flatMap((b) => b.ids);
  if (!ids.length) return [];
  return after(via("messages.read", { ids }), (r: any) => {
    if (r.down) return [];
    for (const b of boxes) if (b.ids.length) markReadSent(b.box, b.ids, now);
    return ids;
  });
}

// ---- the pickup's decisions (pure) --------------------------------------------

/**
 * The pickup's decision for each of ENTRIES (the hub's rows), in order: "copy" (into its
 * mailbox, then stamped taken), "leave" (untaken) or "drop" (dropped on the hub, uncopied). An entry for a session (forSession) is copied when LIVE (this machine's
 * live session names) holds its session; else the home drops it once sent more than
 * SESSION_KEEP_MS before NOW, and leaves it before that. Any other entry (no session, or
 * `backlog` or `coordinator`: always present) is the home's: it copies it, any other machine
 * (HOME false) leaves it. But an entry marked `keep` is for a mailbox of its sender's machine:
 * copied when that is MACHINE (this one), live or not, home or not; else left, and dropped by
 * the home past SESSION_KEEP_MS, the project's and `backlog`'s too.
 */
export function entryStep(
  entries: any[],
  { live, now, home = true, machine }: { live: Set<string>; now: number; home?: boolean; machine?: string },
): ("copy" | "leave" | "drop")[] {
  return entries.map((m) => {
    if (m.keep === true) {
      if (m.from.machine === machine) return "copy";
    } else {
      if (!forSession(m) || ALWAYS.has(m.session)) return home ? "copy" : "leave";
      if (live.has(m.session)) return "copy";
    }
    const sent = Date.parse(m.sentAt ?? "");
    return home && !Number.isNaN(sent) && now - sent > SESSION_KEEP_MS ? "drop" : "leave";
  });
}

/**
 * The away watcher's take of ENTRIES (a machine that isn't the project's home): only those
 * for a session live here (LIVE), and those MACHINE (this one) sent itself to keep (entryStep); a
 * backlog-addressed entry and a stale one are not its own.
 */
export function awayTake(
  entries: any[],
  { live, now, machine }: { live: Set<string>; now: number; machine?: string },
): any[] {
  const steps = entryStep(entries, { live, now, home: false, machine });
  return entries.filter((_, i) => steps[i] === "copy");
}

// ---- the watcher on the hub (pure) ----------------------------------------------

export type HubWatchState = { lastPickup?: number; lastHead?: number; failures?: number; retryAt?: number };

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
 * start, on a new listen, on MOVED (a notification naming this watcher's store) and, unless
 * QUIET (the marker lists every QUIET_KINDS kind), HEAD_SEC after the last. Down, it asks for a connect when no wait is pending, each one counted a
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
    quiet = false,
  }: {
    notified?: string[] | string | null;
    listening: "new" | "up" | "down";
    now: number;
    project: string;
    every?: number;
    moved?: boolean;
    quiet?: boolean;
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
  const head =
    moved ||
    listening === "new" ||
    s.lastHead === undefined ||
    (!quiet && now - s.lastHead >= HEAD_SEC * 1000);
  if (head) s.lastHead = now;
  const due = [(s.lastPickup as number) + PICKUP_SEC * 1000];
  if (!quiet) due.push((s.lastHead as number) + HEAD_SEC * 1000);
  if (listening === "down" && s.retryAt !== undefined) due.push(s.retryAt);
  return { pickup: pick, head, connect, wait: Math.max(0, Math.min(...due) - now), state: s, line };
}

// ---- the watcher ----------------------------------------------------------------

/**
 * The kinds the store's last fetched marker lists (no fetch); none when it can't be read,
 * as liveBackend reads it.
 */
const markerKinds = (store: {
  read: (file: string, opts?: { fetch?: boolean }) => string | null;
}): string[] => {
  try {
    return parseMarker(store.read(MARKER_FILE, { fetch: false })).kinds;
  } catch {
    return [];
  }
};

/** Whether a pid is a live process. */
const alive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** The live pid a lock file names, or null (missing, unreadable, dead). */
export function liveHolder(file: string): number | null {
  try {
    const pid = Number(readFileSync(file, "utf8").trim());
    return alive(pid) ? pid : null;
  } catch {
    return null;
  }
}

/**
 * Takes LOCK for this process: true, or false when a live process holds it. A dead
 * holder's lock is taken over under a guard directory (`<lock>.takeover`, made
 * atomically), re-read under it, so of two takers exactly one wins.
 */
export function takeWatchLock(lock: string): boolean {
  const mine = `${process.pid}\n`;
  for (let tries = 0; tries < 50; tries++) {
    try {
      writeFileSync(lock, mine, { flag: "wx" });
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const holder = liveHolder(lock);
    if (holder && holder !== process.pid) return false;
    if (holder === process.pid) return true;
    const guard = `${lock}.takeover`;
    try {
      mkdirSync(guard);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try {
        if (Date.now() - statSync(guard).mtimeMs > 10_000) rmdirSync(guard);
      } catch {
        /* its taker just finished */
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      continue;
    }
    try {
      if (liveHolder(lock)) continue;
      try {
        unlinkSync(lock);
      } catch {
        /* already gone */
      }
    } finally {
      try {
        rmdirSync(guard);
      } catch {
        /* gone */
      }
    }
  }
  return false;
}

export const releaseWatchLock = (lock: string): void => {
  try {
    if (Number(readFileSync(lock, "utf8").trim()) === process.pid) unlinkSync(lock);
  } catch {
    /* gone */
  }
};

/** MAIN's pickup watcher's lock file: its pid while it runs. */
export const watchLockOf = (main: string): string => join(main, ".loops", ".messages-watch.lock");

/** Whether MAIN's pickup watcher is live (its lock names a live pid). */
export const watcherLive = (main: string): boolean => liveHolder(watchLockOf(main)) !== null;

/**
 * One pickup pass for MAIN's project, run by a reader while no watcher is live (RISA-2567):
 * null, running none, when a watcher (or another pass) holds the watcher's lock, the project
 * has no config or no inbox store, or RISA_MESSAGES_WATCH is off. It holds the lock for the pickup, reads
 * the home (this machine's: the home's pickup; else away's), and picks up into the main
 * checkout's mailboxes as the watcher does (never RISA_MESSAGES_DIR's), a moved checkout's
 * outbox drained first, so one pass sends what an outage queued and files it. Its lines go to ERR:
 * a hub that can't serve (`hubDown`) and a failure (a store it can't reach) each say so there,
 * returning the result, or null for a failure. HUB and STATEDIR as pickup's; each hub call is
 * tried again on a failed connect (RETRY: withRetry's options, for tests).
 */
export async function pickupPass({
  main,
  env = process.env,
  hub,
  stateDir,
  err = (l) => void process.stderr.write(`${l}\n`),
  retry,
}: {
  main: string;
  env?: Env;
  hub?: HubCall;
  stateDir?: string;
  err?: Out;
  retry?: RetryOpts;
}): Promise<PickupResult | null> {
  if (env.RISA_MESSAGES_WATCH === "off" || watcherLive(main)) return null;
  const { RISA_MESSAGES_DIR: _own, ...penv } = env;
  let config;
  try {
    const path = configIn(main);
    // No project config: no inbox store, so nothing to pick up.
    if (!path) return null;
    ({ config } = loadConfig({ path, env: penv }));
  } catch (e) {
    err(`messages: no pickup pass: the config can't be read (${e instanceof Error ? e.message : String(e)})`);
    return null;
  }
  const where = inboxStore(config);
  if (!where) return null;
  const lock = watchLockOf(main);
  mkdirSync(join(main, ".loops"), { recursive: true });
  if (!takeWatchLock(lock)) return null;
  const project = storeName(config);
  try {
    const store = storeFor(where.repo, { env: penv });
    const home = homeOf(store, project) === machineName(penv as NodeJS.ProcessEnv);
    const call = withRetry(hub ?? defaultHub(penv as NodeJS.ProcessEnv), {
      delays: [2, 5],
      budgetMs: 15_000,
      what: "messages: the hub",
      log: err,
      ...retry,
    });
    if (movedBox(mailboxDir(main)))
      try {
        const dir = stateDir ?? cacheDir(penv as NodeJS.ProcessEnv);
        await drainOutbox({ env: penv, call, out: err, stateDir: dir, now: Date.now() });
      } catch (e) {
        err(`messages: the outbox's drain failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    const r = await pickup({ main, project, out: err, env: penv, hub: call, stateDir, home });
    if (r.delivered.length)
      await postDelivered({ main, result: r, env: penv, out: err, hub: call, stateDir });
    if (r.hubDown)
      err(
        `messages: the pickup pass couldn't reach the hub: ${project}'s queued messages wait there until it answers`,
      );
    return r;
  } catch (e) {
    err(
      `messages: the pickup pass for ${project} failed (${e instanceof Error ? e.message : String(e)}): its queued messages wait on the hub`,
    );
    return null;
  } finally {
    releaseWatchLock(lock);
  }
}

/**
 * The watcher for MAIN's project: returns when the dispatcher's lock goes or names a
 * dead pid (TERM exits the process). CONNECT (default: hub-db.ts connect) opens the hub
 * the watcher listens on, given the URL hubEnv resolves; HUB (default: hubCall with that
 * URL) is the hub call its pickup and drain make. Both are injectable so a test runs them
 * on one in-process database. AWAY (a machine that isn't the project's home): its pickups
 * take only this machine's live sessions' entries (awayTake) and it drains the outbox only in a
 * moved checkout.
 */
export async function watch({
  main,
  env = process.env,
  connect = connectHub,
  hub,
  away = false,
}: {
  main: string;
  env?: Env;
  connect?: (url: string) => Promise<any>;
  hub?: HubCall;
  away?: boolean;
}): Promise<void> {
  if (env.RISA_MESSAGES_WATCH === "off") return;
  const loops = join(main, ".loops");
  mkdirSync(loops, { recursive: true });
  const logFile = join(loops, ".messages-watch.log");
  const log = (line: string) => {
    try {
      appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`);
    } catch {
      /* the log is best effort */
    }
  };
  const lock = watchLockOf(main);
  if (!takeWatchLock(lock)) return;
  process.on("exit", () => releaseWatchLock(lock));
  process.on("SIGTERM", () => {
    log(`stopped (TERM), pid ${process.pid}`);
    process.exit(0);
  });
  const dispatchLock = join(loops, ".dispatch.lock");
  const { config } = loadConfig({ path: configIn(main) ?? join(main, CONFIG_NAME), env });
  const where = inboxStore(config);
  if (!where) {
    log(`${config.name} has no inbox store: nothing to watch`);
    return;
  }
  const project = storeName(config);
  const store = storeFor(where.repo, { env });
  const storeId = storeIdOf(where.repo);
  const every = watchSec(env);
  const procEnv = env as NodeJS.ProcessEnv;
  const call = hub ?? defaultHub(procEnv);
  const home = !away;
  log(
    `watching ${project}'s messages in ${where.repo} every ${every}s${away ? ", away: this machine's sessions only" : ""}, pid ${process.pid}`,
  );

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
      /* already gone */
    }
    try {
      await l.db.end();
    } catch {
      /* already gone */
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
  try {
    for (;;) {
      if (!liveHolder(dispatchLock)) {
        log(`the dispatcher's lock is gone or names a dead pid: stopping, pid ${process.pid}`);
        return;
      }
      const kinds = markerKinds(store);
      const quiet = QUIET_KINDS.every((k) => kinds.includes(k));
      const facts = {
        notified: notified.splice(0),
        listening,
        now: Date.now(),
        project,
        every,
        moved,
        quiet,
      };
      moved = false;
      if (listening === "new") listening = "up";
      const step = hubWatchStep(hubState, facts);
      hubState = step.state;
      if (step.line) log(why ? `${step.line}: ${why}` : step.line);
      if (step.head) {
        try {
          store.read(MARKER_FILE);
        } catch {
          /* an unreachable store: the marker stays as last fetched */
        }
      }
      if (step.pickup) {
        try {
          const r = await pickup({ main, project, out: log, env, hub: call, home });
          if (r.delivered.length) await postDelivered({ main, result: r, env, out: log, hub: call });
        } catch (e) {
          log(`the pickup from the hub failed: ${e instanceof Error ? e.message : String(e)}`);
        }
        try {
          if (home || movedBox(mailboxDir(main))) await drain({ hub: call, log, env: procEnv });
        } catch (e) {
          log(`the outbox's drain failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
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

if (isMain(import.meta.url)) {
  const [verb, ...rest] = process.argv.slice(2);
  // A session's end (end-session.sh): its mailbox folder goes when empty.
  //   node message-pickup.ts drop-mailbox --main <main> <name>
  if (verb === "drop-mailbox") {
    const [flag, at, name, ...more] = rest;
    if (flag !== "--main" || !at || !name || more.length) {
      console.error("usage: message-pickup.mjs drop-mailbox --main <main> <name>");
      process.exit(2);
    }
    dropEmptyMailbox(at, name);
    process.exit(0);
  }
  // One pickup for a reader that can't wait for it (the session hook starts it detached).
  if (verb === "pass") {
    const [flag, at, ...more] = rest;
    if (flag !== "--main" || !at || more.length) {
      console.error("usage: message-pickup.mjs pass --main <main>");
      process.exit(2);
    }
    await pickupPass({ main: at });
    process.exit(0);
  }
  const away = rest.includes("--away");
  const args = rest.filter((a: string) => a !== "--away");
  const at = args.indexOf("--main");
  const main = at >= 0 ? args[at + 1] : undefined;
  if (verb !== "watch" || !main || args.length !== 2) {
    console.error("usage: message-pickup.mjs watch --main <main> [--away]");
    process.exit(2);
  }
  await watch({ main, away });
  process.exit(0);
}
