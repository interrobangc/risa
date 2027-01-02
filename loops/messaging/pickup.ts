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
// A session-addressed row (console-direct: `session` names a record other than `backlog`)
// goes to that session's own mailbox (messages.ts sessionMailbox), and only when that session
// lives on this machine (PickupFacts) or this machine's running claim holds its topic; otherwise
// it stays untaken for whichever machine runs the session. The project's lead drops one sent more
// than SESSION_KEEP_MS ago, with one line, with no copy. A `backlog` or `coordinator` row is taken
// where that session is live, filed in its own folder by sessionMailbox (RISA-2695), and waits on
// the hub while none is; a row with no session is the lead's. Every copy keeps `via`, `console`
// and `session`. The decision for each row, copy, leave or drop, is pure and deliver-here.ts's
// (entryStep): no machine is a project's home.
//
// Each row is checked first: an imported one (the cutover's copy
// from git) is taken unsigned; any other must verify (envelope.ts verifyEnvelope) under
// its sender machine's published key, the keys fetched once per pickup (`keys.get`). An
// unsigned or bad-signature row, or one whose machine has published no key KEY_WAIT_MS after
// sending (RISA-2435: a send queued before its key was published waits that long), is dropped
// with its reason (`messages.drop`) and a line, filed nowhere. A row with no key dated ahead of
// this machine's clock counts its wait from this machine's first sight of it, kept in the
// cache folder (FIRST_SEEN; RISA-2477: RISA-2454 dropped it at once). A row's `session`
// addresses it: `backlog` and `coordinator` are filed by sessionMailbox where one is live; any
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
// A row marked `keep` (a same-machine kind: a console message, a wait's wake-up, Risa's own
// notices) is for a mailbox of the machine that sent it: that machine files it whether or not
// its session is live or it leads; any other leaves it, the lead dropping it after 24 h.
//
// A moved checkout (direct-messaging-3; messages.ts movedBox) has its mailboxes on the hub: the
// rows to copy are filed there by one `mailbox.file`, which stamps them taken in the same
// transaction, and no file is written. Before that it sweeps the open message files there (the
// move's, mailbox-move.ts, or one an older process left) onto the hub (sweepFiles). After each pickup there the note is written from
// `mailbox.summary` (messages.ts writeNote; only here, so under the watcher's lock); with the
// hub down the old note's boxes get a new time, as this pickup is what retries. Its outbox
// drains with every pickup, a watcher's and a pass's, so what an outage queued waits
// for no later send.
//
// Ended sessions' mailbox folders go once empty (RISA-2726): the hub pickup's read marks sweep
// `.loops/.messages-to` (sweepMailboxes), and a session's end drops its own (dropEmptyMailbox);
// a folder holding a message, or a live session's, stays.
//
// The one-writer rule: only the holder of the watcher's lock (watch-lock.ts) picks up, as
// createMessage's storeId check is a scan before the create.
//
// A reader's pass (pickupPass, RISA-2567): with the dispatcher stopped (a drain) no watcher
// runs, so `risa messages` and its `--wait` run one pickup themselves while no
// watcher is live: the pass takes the watcher's lock for its pickup and lets it go after, so
// it and a watcher never pick up at once. It picks up as the watcher would (the rows that are
// this machine's by deliver-here.ts) and drains the outbox first in a moved checkout,
// never in another. A store it can't
// reach, or a hub that can't serve (the pickup's `hubDown`), is a line on stderr. Its hub calls
// try a failed connect again twice, 2 and 5 s later (store/hub-db.ts withRetry, RISA-3446), so one
// failed connect never marks the hub down for the machine; after a `hubDown` pass the wait's
// next pass comes PICKUP_DOWN_SEC later, not PICKUP_SEC (nextPassSec). After its pickup it tells
// each live session the mail it reads (PickupFacts.sweep).
import { mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { storeFor } from "../store/private-store-write.ts";
import { configIn, inboxStore, loadConfig } from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { withRetry } from "../store/hub-db.ts";
import type { RetryOpts } from "../store/hub-db.ts";
import { cacheDir, defaultHub, viaHub } from "../store/live-backend.ts";
import { verifyEnvelope } from "./envelope.ts";
import {
  MessageError,
  checkText,
  createMessage,
  dropNotice,
  localId,
  mailboxDir,
  markReadSent,
  movedBox,
  ownMailbox,
  readNote,
  sessionMailbox,
  setAside,
  stampHubId,
  undoneFiles,
  unsentReads,
  writeMarker,
  writeNote,
} from "./messages.ts";
import type { Backoff } from "./inbox-sweep.ts";
import {
  ALONE,
  SESSION_KEEP_MS,
  deliverSteps,
  forOtherLead,
  forReader,
  forSession,
  heldUnsure,
  isForLead,
  roleOf,
} from "./deliver-here.ts";
import type { Live, Where } from "./deliver-here.ts";
import { OTHER_LEAD, OUTBOX, drain, queueSigned, tellReplaced } from "./outbox.ts";
import { keepUnsure, unsureTold } from "./unsure-mail.ts";
import type { HeldMail } from "./unsure-mail.ts";
import { releaseWatchLock, takeWatchLock, watchLockOf, watcherLive } from "./watch-lock.ts";

type Env = Record<string, string | undefined>;
/** A hub call: an op and its args, its answer (or a promise of it). */
type HubCall = (op: string, args?: any) => any;
/** A hub call through viaHub: `{ down, result }`, or a promise of it. */
type Via = (op: string, args: any) => any;
type Out = (line: string) => void;

/** The names of the sessions live on this machine by MAIN's records, at NOW (default: now). */
export type LiveSessions = (main: string, now?: number) => Set<string>;

/**
 * Whether a session is live on this machine as asked now, and whether any is. A reader that looks on and on may answer
 * LiveSessions from a while ago: mail taken here on such an answer would be lost to a session that lives on another
 * machine since (RISA-6127).
 */
export type LiveNow = Live & { any: () => boolean };

/** What a pickup and the watcher need to know that isn't messaging's, handed in by who runs them. */
export type PickupFacts = {
  /**
   * Where PROJECT's mail goes, by STORE (deliver-here.ts Where): whether this machine leads it, and the
   * machine whose running claim holds a session's topic. Throws when the claims can't be read.
   */
  where: (
    store: ReturnType<typeof storeFor>,
    project: string,
    env: Env,
  ) => Omit<Where, "shared" | "leadHere">;
  /** Whether the project whose main checkout is MAIN shares the main backlog chat. Throws when it can't be told. */
  shared: (main: string, env: Env) => boolean;
  liveSessions: LiveSessions;
  /** Who is live, asked now: whom mail is taken for goes by it. Unset: by liveSessions. */
  liveNow?: (main: string) => LiveNow;
  /** The request of the lead whose record MAIN holds as SESSION (deliver-here.ts Where); unset: no session is a lead. */
  leadHere?: (main: string, session: string) => string | null | undefined;
  /** Tells the user of MAIN's project of mail long held here (unsure-mail.ts); whether it was told. Never throws. */
  tellUnsure?: (main: string, env: Env, held: HeldMail) => Promise<boolean>;
  /** Tells PROJECT's asks of messages never sent, their writer replaced (outbox.ts tellReplaced); whether it was. Never throws. */
  tellReplaced?: (project: string, env: Env, words: { text: string; key: string }) => Promise<boolean>;
  /** Whether MAIN's dispatcher runs. */
  dispatcherLive: (main: string) => boolean;
  /** Tells each live session of MAIN the mail it reads; how is not messaging's to know. Never throws. */
  sweep: (args: {
    main: string;
    env: Env;
    out: Out;
    hub: HubCall;
    stateDir?: string;
    backoff: Backoff;
  }) => Promise<unknown>;
};

/** READ, where the mail goes, with whose lead is up in MAIN: what a pass and the watcher both hand the pickup. */
export const whereIn = (
  main: string,
  facts: Pick<PickupFacts, "leadHere">,
  read: Omit<Where, "leadHere">,
): Where => ({ ...read, leadHere: (session) => facts.leadHere?.(main, session) });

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
export { SESSION_KEEP_MS, forSession };
/** On the hub: how long a row whose machine has published no key waits for it (RISA-2435). */
export const KEY_WAIT_MS = 24 * 60 * 60_000;
/** On the hub: the cache folder's file of when this machine first saw each untaken row dated ahead of its clock (RISA-2477). */
export const FIRST_SEEN = "pickup-first-seen.json";

/** A project's store name: its inbox file's stem, else its config's name. */
export const storeName = (config: Record<string, any>): string =>
  (inboxStore(config)?.file ?? `${config.name}.md`).replace(/\.md$/, "");

/**
 * One pickup of PROJECT's mail from the hub (pickupFromHub, its only route): no store is read
 * or written. A dry run reads and prints, writing neither side. FACTS says which sessions live on
 * this machine (asked only when a row names a session, or an empty session folder is found), NOW the time in ms, WHERE which rows are this machine's (deliver-here.ts; default: one machine alone); a function is asked once the hub has answered with rows to file, just before they are filed. HUB is the hub call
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
  liveSessions,
  liveNow,
  tellUnsure,
  now,
  where = ALONE,
}: {
  main: string;
  project: string;
  dryRun?: boolean;
  out?: Out;
  env?: Env;
  hub?: HubCall;
  stateDir?: string;
  liveSessions: LiveSessions;
  liveNow?: PickupFacts["liveNow"];
  tellUnsure?: PickupFacts["tellUnsure"];
  now?: number;
  where?: Where | (() => Where);
}): PickupResult | Promise<PickupResult> {
  return pickupFromHub({
    main,
    project,
    dryRun,
    out,
    env,
    hub,
    stateDir,
    liveSessions,
    liveNow,
    tellUnsure,
    now,
    where,
  });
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
  rows: any[],
  {
    main,
    env,
    liveSessions,
    liveNow,
    now = Date.now(),
    where,
    machine,
    moved,
    dryRun,
    out,
    verified,
  }: {
    main: string;
    env: Env;
    liveSessions: LiveSessions;
    liveNow?: PickupFacts["liveNow"];
    now?: number;
    where: Where;
    machine: string;
    moved: boolean;
    dryRun: boolean;
    out: Out;
    verified: Map<string, boolean>;
  },
) {
  // A shared project's backlog rows are its coordinator's, from here to their mailbox.
  const entries = rows.map((m) => forReader(m, where));
  // The backlog's rows too: they are taken where a backlog session is live.
  let listed: Set<string> | null = null;
  const here = liveNow?.(main) ?? {
    has: (name: string) => (listed ??= liveSessions(main, now)).has(name),
  };
  const steps = entryStep(entries, { live: here, now, where, machine });
  const unsure = heldUnsure(entries, steps, { live: here, now, where, machine });
  const delivered: object[] = [];
  const boxed: { id: string; box: string; verified: boolean; role: string | null }[] = [];
  const already: string[] = [];
  const copied: string[] = [];
  const dropped: string[] = [];
  const otherLead = new Set<string>();
  /** The dropped ones that were for a lead: none is for its sender's own mailbox, `keep` or not. */
  const ledIds = new Set<string>();
  entries.forEach((m, i) => {
    const who = `${m.from.project} on ${m.from.machine}`;
    const step = steps[i];
    if (step === "leave") return;
    if (step === "drop") {
      const why = forOtherLead(m, where) ? OTHER_LEAD : "no machine took it within 24 hours";
      out(
        `pickup: ${m.id} from ${who} for ${m.session ?? "the project"} ${dryRun ? "would be" : "is"} dropped: ${why}`,
      );
      if (!dryRun) dropped.push(m.id);
      if (why === OTHER_LEAD) otherLead.add(m.id);
      if (isForLead(m, where)) ledIds.add(m.id);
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
        const { role } = roleOf(m, where);
        boxed.push({ id: m.id, box: at.box, verified: verified.get(m.id) === true, role });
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
        lead: m.lead ?? null,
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
  return { delivered, already, copied, dropped, otherLead, ledIds, boxed, unsure };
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
function mailboxesOf(main: string, env: Env, liveSessions: LiveSessions): string[] {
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
 * (keepNote), whether or not the hub served.
 */
export function pickupFromHub({
  main,
  project,
  dryRun,
  out,
  env,
  hub,
  stateDir,
  liveSessions,
  liveNow,
  tellUnsure,
  now,
  where = ALONE,
}: {
  main: string;
  project: string;
  dryRun: boolean;
  out: Out;
  env: Env;
  hub?: HubCall;
  stateDir?: string;
  liveSessions: LiveSessions;
  liveNow?: PickupFacts["liveNow"];
  tellUnsure?: PickupFacts["tellUnsure"];
  now?: number;
  where?: Where | (() => Where);
}): PickupResult | Promise<PickupResult> {
  const call = hub ?? defaultHub(env as NodeJS.ProcessEnv);
  const dir = stateDir ?? cacheDir(env as NodeJS.ProcessEnv);
  const via: Via = (op, args) => viaHub(() => call(op, args), { log: out, dir, kind: "messages" });
  const moved = movedBox(mailboxDir(main));
  const pick = () =>
    pickRows({
      main,
      project,
      dryRun,
      out,
      env,
      call,
      dir,
      via,
      liveSessions,
      liveNow,
      tellUnsure,
      now,
      where,
      moved,
    });
  if (!moved || dryRun) return pick();
  return chain(
    sweepFiles({ main, via, out, liveSessions }),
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
  liveSessions,
  out = () => {},
}: {
  main: string;
  via: Via;
  liveSessions: LiveSessions;
  out?: Out;
}): SweepResult | Promise<SweepResult> {
  const at = movedBox(mailboxDir(main));
  if (!at) return { moved: [], left: [] };
  const boxes = mailboxesOf(main, {}, liveSessions).map((dir) => ({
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
  liveSessions,
  liveNow,
  tellUnsure,
  now,
  where,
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
  liveSessions: LiveSessions;
  liveNow?: PickupFacts["liveNow"];
  tellUnsure?: PickupFacts["tellUnsure"];
  now?: number;
  where: Where | (() => Where);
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
        liveSessions,
        liveNow,
        now,
        // Asked only when there is mail to place: a pass with none makes no call for the lead.
        where: !good.length ? ALONE : typeof where === "function" ? where() : where,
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
          if (s.otherLead.has(id)) return { m, reason: OTHER_LEAD };
          const why =
            m.keep === true && !s.ledIds.has(id)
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
          const elsewhere = new Set<string>(f.result.elsewhere ?? []);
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
            } else if (elsewhere.has(id)) {
              out(`pickup: ${id} from ${who} left untaken: another machine sits in its reader's seat now`);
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
            () => pushReads({ main, env, via, liveSessions, now: at }),
            () => tellHeld(s.unsure, { main, env, project, machine, dir, now: at, out, tellUnsure }),
            () => ({ ...result, removed: taken, dropped: droppedIds }),
          );
        },
      );
    });
  });
}

/** Says and, once it has lasted, tells the user of ROWS, mail held here for a session nobody can tell is up. Never throws. */
function tellHeld(
  rows: any[],
  {
    main,
    env,
    dir,
    project,
    machine,
    now,
    out,
    tellUnsure,
  }: {
    main: string;
    env: Env;
    dir: string;
    project: string;
    machine: string;
    now: number;
    out: Out;
    tellUnsure?: PickupFacts["tellUnsure"];
  },
): void | Promise<void> {
  const failed = (e: unknown) =>
    out(
      `pickup: the mail held for a session that can't be told live couldn't be told of: ${e instanceof Error ? e.message : String(e)}`,
    );
  try {
    const due = keepUnsure(rows, { dir, project, machine, now, out });
    if (!due.length || !tellUnsure) return;
    // A promise only when there is something to tell: a pickup over a hub in this process stays one call.
    return (async () => {
      for (const held of due)
        if (await tellUnsure(main, env, held)) unsureTold(held.session, { dir, project, out });
    })().catch(failed);
  } catch (e) {
    failed(e);
  }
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

/** The messages set aside in the outbox DIR told of by FACTS, when it can. */
export const tellSetAside = async (
  dir: string,
  env: Env,
  { tellReplaced: tell }: Pick<PickupFacts, "tellReplaced">,
): Promise<void> => {
  if (tell) await tellReplaced(dir, (project, words) => tell(project, env, words));
};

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
  liveSessions,
  now = Date.now(),
}: {
  main: string;
  env: Env;
  via: Via;
  liveSessions: LiveSessions;
  now?: number;
}): string[] | Promise<string[]> {
  const boxes = mailboxesOf(main, env, liveSessions).map((box) => ({
    box,
    ids: unsentReads(box, now) as string[],
  }));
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
 * The pickup's decision for each of ENTRIES (the hub's rows), in order: "copy" (into its mailbox, then stamped
 * taken), "leave" (untaken) or "drop" (dropped on the hub, uncopied). The rule is deliver-here.ts's
 * (deliverSteps): LIVE this machine's live session names, WHERE whether it leads and who holds a topic.
 */
export const entryStep = deliverSteps;

// ---- a reader's pass -----------------------------------------------------------

/** The passes' back-off, kept across this process's passes (a reader's `--wait` runs many). */
const passBackoff: Backoff = new Map();
/** The main checkouts whose failed pass this process has said, each until a pass goes through (RISA-4183). */
const saidFailed = new Set<string>();

/**
 * One pickup pass for MAIN's project, run by a reader while no watcher is live (RISA-2567):
 * null, running none, when a watcher (or another pass) holds the watcher's lock, the project
 * has no config or no inbox store, or RISA_MESSAGES_WATCH is off. FACTS: PickupFacts. It holds the lock for the pickup, reads
 * where its mail goes (PickupFacts.where: the lead and the claims' holders), and picks up into the main
 * checkout's mailboxes as the watcher does (never RISA_MESSAGES_DIR's), a moved checkout's
 * outbox drained first, so one pass sends what an outage queued and files it. Its lines go to ERR:
 * a hub that can't serve (`hubDown`) and a failure (a store it can't reach) each say so there,
 * returning the result, or null for a failure, once per outage: the process's later passes say
 * nothing of it until one goes through. HUB and STATEDIR as pickup's; each hub call is
 * tried again on a failed connect (RETRY: withRetry's options, for tests).
 */
export async function pickupPass({
  main,
  facts,
  env = process.env,
  hub,
  stateDir,
  err = (l) => void process.stderr.write(`${l}\n`),
  retry,
}: {
  main: string;
  facts: PickupFacts;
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
  const failed: Out = (line) => {
    if (!saidFailed.has(main)) err(line);
    saidFailed.add(main);
  };
  try {
    const store = storeFor(where.repo, { env: penv });
    const mine = () =>
      whereIn(main, facts, { ...facts.where(store, project, penv), shared: facts.shared(main, penv) });
    const call = withRetry(hub ?? defaultHub(penv as NodeJS.ProcessEnv), {
      delays: [2, 5],
      budgetMs: 15_000,
      what: "messages: the hub",
      log: (line) => void (saidFailed.has(main) || err(line)),
      ...retry,
    });
    if (movedBox(mailboxDir(main)))
      try {
        const dir = stateDir ?? cacheDir(penv as NodeJS.ProcessEnv);
        await drainOutbox({ env: penv, call, out: err, stateDir: dir, now: Date.now() });
        await tellSetAside(join(dir, OUTBOX), penv, facts);
      } catch (e) {
        err(`messages: the outbox's drain failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    const { liveSessions } = facts;
    const r = await pickup({
      main,
      project,
      out: err,
      env: penv,
      hub: call,
      stateDir,
      liveSessions,
      liveNow: facts.liveNow,
      tellUnsure: facts.tellUnsure,
      where: mine,
    });
    await facts.sweep({ main, env: penv, out: err, hub: call, stateDir, backoff: passBackoff });
    if (!r.hubDown) saidFailed.delete(main);
    else
      failed(
        `messages: the pickup pass couldn't reach the hub: ${project}'s queued messages wait there until it answers`,
      );
    return r;
  } catch (e) {
    failed(
      `messages: the pickup pass for ${project} failed (${e instanceof Error ? e.message : String(e)}): its queued messages wait on the hub`,
    );
    return null;
  } finally {
    releaseWatchLock(lock);
  }
}
