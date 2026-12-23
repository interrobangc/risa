#!/usr/bin/env node
// message | messages: sending a message to a project's backlog (another's, or this
// project's own: RISA-1139, so its inbox session reaches its backlog session), and
// this project's mailbox (the shape and both stores' codecs are messages.ts's).
//
//   message <project> "<text>" [--session <s>] [--to <name>]
//                                                 send one; prints where it went; --to
//                                                 addresses backlog, coordinator or a
//                                                 session (send's); orchestrator:<topic>
//                                                 or a bare registry topic is prd-<topic>,
//                                                 an unknown name refused (resolveTo); a
//                                                 live headless slice sitting idle is sent
//                                                 to, and stderr says nothing reads it until
//                                                 it is woken (RISA-3762)
//   message --reply <id> [--box project|own] "<text>"
//                                                 answer one message of the caller's mailbox
//                                                 (done ones too): to its sender's address,
//                                                 linked by `inReplyTo`; it is marked done
//                                                 only once the reply is sent or queued; an
//                                                 id in both the project mailbox and the
//                                                 session's own folder needs --box
//   message --thread <id>                         the whole conversation holding a mailbox id or
//                                                 a hub id, oldest first, from the hub
//   message --sent [--json]                       the caller's sent messages and their state
//                                                 (messages on the hub only); one queued for
//                                                 a project here whose pickup watcher isn't
//                                                 running says so (RISA-2567)
//   message --console                             file one signed console message, the
//                                                 JSON object { id, to, text, sentAt, sig }
//                                                 on stdin, for the session TO names
//   messages [--json]                             the undone messages, oldest first, but
//                                                 the reports left to the tender
//   messages --done <id>                          mark one done (a held report too)
//   messages --held [--json]                      the reports the tender holds (marking
//                                                 nothing); --json: id, from, sentAt,
//                                                 ageSec, holder, handOverAt each, [] for none
//   messages --move [--dry-run]                   this checkout's mailboxes to the hub, once
//                                                 (commands/message-move.ts, in a process of its own:
//                                                 no .ts module is imported here)
//   messages --wait                               block until an undelivered one is here
//                                                 (a held report is not), print them, mark
//                                                 them delivered, exit 0
//   messages --stop [--orphans]                   SIGTERM the caller session's own waits
//                                                 (--orphans: those whose session is gone), by
//                                                 their command line, never a pgrep match
//                                                 (commands/message-wait-stop.ts, in a process of its own)
//
// While no pickup watcher is live for the project (it runs only under the dispatcher: a
// drain stops it), `messages` and `messages --wait` run one pickup pass first (messaging's
// pickupPass, RISA-2567), and the wait another every PICKUP_SEC, so a message queued in the
// store or on the hub is filed and shows; a pass that can't reach the hub says so on stderr.
//
// prd.sh passes --main (the main checkout). Where a message goes, a reply and a console's message are
// messaging's (loops/messaging/), their facts loops/commands/message-facts.ts's. --wait
// watches the mailbox folder and reads it on each change and every 15 s; where the
// watch throws or errors, every second (RISA_MESSAGES_POLL_MS overrides either). Until
// the watch's first event, and for at most WATCH_SETTLE_MS after arming, it reads every
// WATCH_SETTLE_POLL_MS whatever the interval: mail filed while the watch is still starting
// fires no event (RISA-3741).
// While a coordinator is live (coordinator.ts coordinatorLiveIn) it is the project
// mailbox's one reader: `messages --wait` run as the main backlog session (RISA_SESSION_NAME
// `backlog`, its record of kind `backlog`, in RISA_SESSIONS_DIR, else the main checkout's
// .loops/.sessions) takes a project batch only while no coordinator is live, checked before
// each batch; else it keeps waiting on its own folder, marking the project's nothing, and
// never returns for the coordinator alone (RISA-2616: it used to exit at once, so mail to
// the backlog woke nothing). Every session kind keeps its wait from its start. The other side of that
// rule: `messages --wait` run as the coordinator (RISA_SESSION_NAME `coordinator`) takes a
// batch only while coordinatorLiveIn holds; else it keeps waiting, marking nothing, so the
// backlog session, the reader then, gets each message. Without it, a coordinator whose
// record didn't read live took one part of a split message and the backlog the other
// (RISA-1731).
//
// The backlog session's own folder (messages.ts backlogMailbox; RISA-1761): a send to
// the own project from the live coordinator (RISA_SESSION_NAME `coordinator`, its record
// live), or from a sender that belongs to the backlog session (RISA-2211: a job, side
// session included, whose record's owner is `backlog`, or a backlog task session), files there while the main backlog session is live (coordinator.ts
// backlogLiveIn), not in the project mailbox the coordinator reads; a report (isReport,
// `risa report`'s send) never does: the tender and the coordinator read it there. `messages --wait` run
// as the main backlog session reads that folder first, coordinator live or not: a message
// there is printed and stamped delivered and done at once. The main backlog session's
// listing reads both, the project mailbox's then its own folder's undone ones, and its
// `--done` marks the project mailbox's message of that id, else its own folder's (a peer's
// message filed there by a CLI send with no `--to`, RISA-2573, that no wait took yet).
//
// While a coordinator and a tender are both live (coordinatorLiveIn, and asks.ts
// tenderLive over the `tender` record, both from the records folder sessionsDirOf names), a
// report message under its window (report-hold.ts leftToTender; REPORT_MIN minutes,
// RISA_REPORT_MIN overrides it here) is the tender's (agent-roles-tender): the listing and
// its --json leave it out, marking nothing, and the plain listing ends with `<n> reports
// with the tender`; --wait leaves it undelivered and keeps waiting on it, taking it when
// its window ends (one timer, to the earliest end, closed with the watch) or when the
// tender or the coordinator is gone at a read. --done takes any undone message.
//
// The caller's mailbox (readerOf; direct-messaging): `messages`, `--wait` and `--done` read
// the mailbox the caller's session names (callerSession: RISA_SESSION_NAME, else RISA_SESSION,
// else the one live record of its checkout, so a hotfix's worktree reads its own; RISA-2624),
// and so does a send's `from.session`; a reply to an own-project message with no sending
// session is refused, never filed for the backlog: `backlog` the rules above (its own folder, then the
// project mailbox), `coordinator`, `tender` (the reports it files) or no name the project mailbox, any other name its own
// (messages.ts sessionMailbox), never the project's. A watch prints each undone message
// once per session: those not yet shown to it (messages.ts isShownTo, by the session's
// record name and `started`), stamping them shown (markShown); one shown and still undone
// is not printed again, so a re-armed watch waits, and a later session is shown it again.
// With no session record a watch takes the undelivered ones, as before. What a wait takes is
// what is addressed to it (RISA-2703, RISA-2699): its mailbox above (a role holder's, the
// project's; any other session's, its own folder), never a message it sent itself (sentBySelf:
// `from.session` its name, `from.project` the message's `to`), and a caller with no session (a
// hotfix callerSession can't place) never takes project mail (namelessTest, RISA-2728). A
// wait by a named session stops once that session has ended (waitedSessionLive: its
// record gone, ended, replaced or its pid gone, a headless one's pid by the daemon's row too,
// RISA-3321; or no record within RECORD_WAIT_MS of its start, as a session's
// first wait may begin before its record is written, RISA-3063, RISA-3321),
// printing a line and exiting WAIT_ENDED_EXIT, so an ended session's background wait never
// polls on nor takes mail (RISA-2744); a record
// it can't read or a ps call that fails keeps it waiting, with a stderr line (RISA-2788, RISA-2803),
// and so does a headless session's running pid the daemon lists no row for, up to HUSK_MS (RISA-4352).
// A wait whose shell is gone (orphanTest: its parent pid changed, as when a session's
// background task is stopped and its node child left running) stops the same way, taking
// nothing: else it took its live session's mail, stamped it shown and printed it where no
// one reads, and the session's next wait never woke on it, though `messages` listed it (RISA-3407).
// One started detached (`(risa messages --wait &)`, its parent pid 1 from the start) is such a
// wait too: it took the reply to a headless slice's question, and the slice's own wait, started
// after it, waited on (RISA-3743).
//
// A wait sent SIGTERM, SIGINT or SIGHUP says so in one stderr line and exits 143, 130 or 129
// (endOnSignal, RISA-3506), leaving what it hasn't printed unread for the next wait.
// In such a checkout (direct-messaging-3) `messages --wait` watches the marker's folder, where
// the pickup writes its note of who has mail (messages.ts readNote), makes no mailbox folder,
// and asks the hub for a mailbox only when there may be something new (mailCursor): at its
// start, when the note names mail there it hasn't dealt with, or when a report
// is no longer the tender's. It never lists the project's while another session is its reader.
// With the hub down it goes on, saying so once, and lists again at its next poll; the listing,
// `--held`, `--done` and `--reply` exit 1 saying mail can't be read.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, watch } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import "../config/config-or-exit.ts";
import { StoreError } from "../store/private-store-read.ts";
import { age } from "../shared/age.ts";
import { ConfigError, toolCmd } from "../config/config.ts";
import { askHub, hereHub, unserved } from "../store/live-backend.ts";
import { MachineConfigError } from "../config/machine.ts";
import {
  backlogMailbox,
  hubFailed,
  isShownTo,
  lineOf,
  messageId,
  parseConsole,
  listMessages,
  listMessagesHere,
  markDelivered,
  markDone,
  markDoneHere,
  markShown,
  MessageError,
  movedBox,
  nextPassSec,
  pickupPass,
  readConsoleKey,
  readNote,
  speakerOf,
} from "../messaging/door.ts";
import type { SentRow, Who } from "../messaging/door.ts";
import { cliTo, readerOf } from "../commands/message-facts.ts";
import { consoleTo, reply, sendResultHere, sentList, threadLines } from "../commands/message-send.ts";
import {
  heldLine,
  heldReports,
  heldRows,
  reportMinOf,
  reportWindowEnd,
  sessionsDirOf,
} from "./report-hold.ts";
import { pickupFacts } from "../commands/pickup-facts.ts";
import { processProbe } from "../shared/processes.ts";
import { type LiveOpts, liveState, readRecord, readRecordStrict } from "../sessions/sessions.ts";
import { callerSession } from "../sessions/caller-session.ts";
import { coordinatorLiveIn } from "../sessions/coordinator.ts";
import { isHeadless } from "../sessions/headless.ts";
import { waitCommand } from "../sessions/wait-words.ts";

/** The exit code of a `messages --wait` that stops because the session it waits for has ended (RISA-2744). */
export const WAIT_ENDED_EXIT = 3;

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

/**
 * How long, in ms from its start, a named wait with no session record goes on for one to appear
 * (waitedSessionLive; RISA_WAIT_RECORD_SEC overrides, in seconds): a session's first wait may
 * begin before its record is written (RISA-3063, RISA-3321). Time, not passes: every mailbox
 * change runs a pass, so a busy mailbox spent a pass count in seconds (RISA-3073).
 */
export const RECORD_WAIT_MS = 300_000;

/**
 * How long a wait goes on for a session read as dead while the process it last read still runs
 * (RISA_WAIT_HUSK_SEC overrides, in seconds): the shared reader takes a headless session's
 * running pid with no row in Claude Code's daemon for a husk (RISA-3458), but the daemon's rows
 * flap: on 2026-12-17 at 18:35Z the coordinator's wait stopped as "ended" while the session ran,
 * read live again a minute later (RISA-4352). Five minutes: the outage the card rides out.
 */
export const HUSK_MS = 300_000;

type Env = Record<string, string | undefined>;
/** The plain `--sent` listing. */
export function formatSent(rows: SentRow[], hubDown: boolean, now: number = Date.now()): string {
  const lines = rows.map(
    (s) =>
      `${s.id}  to ${s.to}${s.session ? `/${s.session}` : ""}  ${s.state}${s.dropReason ? ` (${s.dropReason})` : ""}${s.note ? ` (${s.note})` : ""}${s.shownAt ? `, shown ${age(s.shownAt, now)} ago` : ""}  ${age(s.sentAt, now)} ago${s.inReplyTo ? `  (reply to ${s.inReplyTo})` : ""}  ${s.text}`,
  );
  if (!lines.length) lines.push("no sent messages");
  if (hubDown) lines.push("the hub is down: only this machine's outbox is listed (queued)");
  return lines.join("\n");
}

/**
 * The listing's lines: a console message that verifies under KEY from the user, one
 * that doesn't marked an unverified claim.
 */
export function formatMessages(
  list: any[],
  now: number = Date.now(),
  key: Parameters<typeof speakerOf>[1] = null,
): string {
  if (!list.length) return "no messages";
  return list
    .map((m: any) => {
      const who = speakerOf(m, key);
      const from =
        who === "user"
          ? "from the user (console)"
          : `${m.from.project}@${m.from.machine}${who === "claim" ? " (unverified console claim)" : ""}`;
      return `${m.id}  ${from}  ${age(m.sentAt, now)} ago  ${m.text}`;
    })
    .join("\n");
}

// ---- CLI ---------------------------------------------------------------------

const fail = (msg: string, code = 1): never => {
  console.error(`${toolCmd.prd}: ${msg}`);
  return process.exit(code) as never;
};

function parse(
  argv: string[],
  valued: string[],
  flags: string[] = [],
): { opts: Record<string, string | boolean>; rest: string[] } {
  const opts: Record<string, string | boolean> = {};
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const name = a.startsWith("--") ? a.slice(2) : null;
    if (name && valued.includes(name)) {
      const v = argv[++i];
      if (v == null) fail(`--${name} needs a value`);
      opts[name] = v;
    } else if (name && flags.includes(name)) opts[name] = true;
    else if (name) fail(`unknown option ${a}`);
    else rest.push(a);
  }
  return { opts, rest };
}

/**
 * Whether M is SELF's own send to its own project (`from.session` SELF, `from.project` its
 * `to`): never SELF's wait's to take, or its addressee's wait may never wake (RISA-2699). Pure.
 * SELF: the caller's session name.
 */
export const sentBySelf = (m: any, self: string | null | undefined): boolean =>
  !!self && m?.from?.session === self && m?.from?.project === m?.to;

/**
 * Whether the caller is the main backlog session: RISA_SESSION_NAME `backlog` and its
 * record of kind `backlog`. WAITING: a wait, which may begin before that record is written
 * (RECORD_WAIT_MS), so none yet counts too: else it would never read the session's own folder.
 */
function isMainBacklog(main: string, env: NodeJS.ProcessEnv, waiting = false): boolean {
  if (env.RISA_SESSION_NAME !== "backlog") return false;
  const record = readRecord(sessionsDirOf(main, env), "backlog");
  return record ? record.kind === "backlog" : waiting;
}

/**
 * The caller's reader test: for the coordinator, a check of whether it is the mailbox's
 * reader now (its record live: coordinatorLiveIn, the hook's rule); for any other caller
 * null (it reads always; messages() gives the main backlog session its own).
 */
export function readerTest(main: string, env: NodeJS.ProcessEnv): (() => boolean) | null {
  if (env.RISA_SESSION_NAME !== "coordinator") return null;
  const sessions = sessionsDirOf(main, env);
  return () => coordinatorLiveIn(sessions);
}

/**
 * The reader test of a wait by a caller with no session (NAME empty: callerSession found
 * none, as for a hotfix it couldn't place; RISA-2703, RISA-2728): the project mailbox is the
 * role holders' (the backlog session, the coordinator, the tender), so it never takes a batch
 * there, whoever is live; else null.
 */
export function namelessTest(name: string): (() => boolean) | null {
  if (name) return null;
  return () => false;
}

/** waitedSessionLive's check: whether the session is live, and the session it fixed (`who()`). */
export type LiveCheck = (() => boolean) & { who: () => Who | null };

/**
 * The live test of the session a wait is for (RISA-2744): null without WHO (no session
 * name); else a check, run on each pass, that WHO's record in MAIN's records folder is still
 * the one it started as and live by the reading `risa status` uses (sessions.ts isLive: not
 * ended, its pid running since its start). The record is keyed on WHO's name: with no
 * `started`, the record's own as first read (at the wait's start, else the first pass whose
 * read succeeds), so a caller with no `started` still stops with its session (RISA-2788);
 * with no record at that read the wait goes on for one to appear (a session's first wait may
 * begin before its record is written: RISA-3063, RISA-3321), up to RECORD_WAIT_MS from its start
 * (by NOW; DEPS.recordMs; RISA_WAIT_RECORD_SEC in ENV), and adopts it unless its launchId is
 * another launch's than ENV's RISA_SESSION_ID (a later session of the name, RISA-2824), which
 * ends the wait, as the bound passed does. Only a record missing, ended,
 * replaced or whose pid ps confirms gone ends it, except a headless record's: Claude Code's
 * daemon resumes its sessions under new pids (a daemon restart), so with its pid gone the
 * daemon's row for it (its adapter's `state`) is asked, and a running pid there keeps the
 * wait going, that pid then probed on each pass (its start fixed) and the daemon asked again
 * once it goes (RISA-3321), all by the shared reader (sessions.ts liveState, RISA-3329). A record that can't be read, or a ps or daemon call that fails
 * (processProbe's `unknown`), keeps the wait going and says so on stderr once per distinct
 * cause (RISA-2803). A headless session read dead while the process it last read still runs (the
 * reader's husk: no daemon row) keeps the wait going too, saying so once, until it has read so
 * for HUSK_MS (DEPS.huskMs; RISA_WAIT_HUSK_SEC in ENV): the daemon's rows flap (RISA-4352).
 * Reads the pid only for a record not marked ended; never acts on any process.
 * The check's `who()` is the session it fixed, `{ session, started }`, once its record is read
 * with a `started` (else null): a wait whose caller had no record at its start keys its shown
 * stamps on it then, never on any reader's `deliveredAt` (RISA-3185).
 */
export function waitedSessionLive(
  main: string,
  env: NodeJS.ProcessEnv,
  who: { session: string; started?: string | null } | null,
  deps: {
    read?: typeof readRecordStrict;
    probe?: typeof processProbe;
    warn?: (line: string) => void;
    now?: () => number;
    daemon?: LiveOpts["daemon"];
    huskMs?: number;
    recordMs?: number;
  } = {},
): LiveCheck | null {
  if (!who?.session) return null;
  /** ENV's KEY, in seconds, as ms; FALLBACK when unset or no such number. */
  const msOf = (key: string, fallback: number): number => {
    const sec = Number(env[key] || NaN);
    return Number.isFinite(sec) && sec >= 0 ? sec * 1000 : fallback;
  };
  const {
    read = readRecordStrict,
    probe = processProbe,
    warn = (l: string) => console.error(l),
    now: clock = Date.now,
    daemon,
    huskMs = msOf("RISA_WAIT_HUSK_SEC", HUSK_MS),
    recordMs = msOf("RISA_WAIT_RECORD_SEC", RECORD_WAIT_MS),
  } = deps;
  let moved: { pid: number; startedMs: number } | null = null;
  /** When the session was first read dead while its last pid still ran; null while it reads live. */
  let huskSince: number | null = null;
  const sessions = sessionsDirOf(main, env);
  const launchId = env.RISA_SESSION_ID || "";
  const said = new Set<string>();
  const note = (cause: string) => {
    if (said.has(cause)) return;
    said.add(cause);
    warn(`messages: can't tell whether session ${who.session} is live (${cause}): its wait goes on`);
  };
  /** null: the read failed */
  const readIt = (): { record: any } | null => {
    try {
      return { record: read(sessions, who.session) };
    } catch (e) {
      note(`its record can't be read: ${(e as Error)?.message ?? e}`);
      return null;
    }
  };
  // The record the wait is for, by its `started` (null: a record with none), fixed by the first
  // read that finds one. None yet: one may still be written, so the wait goes on until the
  // deadline, then adopts what appears, unless another launch wrote it (RISA-2824).
  let started: string | null | undefined = who.started || undefined;
  let none = false;
  let pending = false;
  const deadline = clock() + recordMs;
  /** Fixes `started` from GOT where it isn't yet; returns the record now read, or null. */
  const fix = (got: { record: any } | null): any => {
    if (!got) return null;
    if (started !== undefined) return got.record;
    if (got.record) {
      const other = launchId && got.record.launchId && got.record.launchId !== launchId;
      if (pending && other) none = true;
      else started = got.record.started ?? null;
      return got.record;
    }
    pending = true;
    if (clock() >= deadline) none = true;
    return null;
  };
  if (started === undefined) fix(readIt());
  const check: LiveCheck = Object.assign(() => step(), {
    // The session the wait is for, once its record is fixed with a `started` (RISA-3185).
    who: () => (typeof started === "string" ? { session: who.session, started } : null),
  });
  const step = (): boolean => {
    if (none) return false;
    const got = readIt();
    if (!got) return true;
    const record = fix(got);
    if (none) return false;
    // No record yet, and the deadline not passed.
    if (started === undefined) return true;
    if (!record) return false;
    if (record.ended || !record.pid || (record.started ?? null) !== started) return false;
    // The shared reader (sessions.ts liveState, RISA-3329): a headless session the daemon
    // resumed runs on under a new pid (RISA-3321), read from then on by that pid and start.
    const read = moved
      ? { ...record, pid: moved.pid, started: new Date(moved.startedMs).toISOString() }
      : record;
    const s = liveState(read, { now: Date.now(), startless: !moved, probe, daemon });
    if (s.state === "unknown") {
      note(s.cause);
      return true;
    }
    if (s.state === "dead") {
      // A headless session whose process still runs: the daemon's row may only have flapped (HUSK_MS).
      if (!isHeadless(record) || probe(read.pid, Date.now()).state !== "running") return false;
      huskSince ??= clock();
      if (clock() - huskSince >= huskMs) return false;
      note(`Claude Code lists no session for its running pid ${read.pid}`);
      return true;
    }
    huskSince = null;
    moved = s.pid !== record.pid ? { pid: s.pid, startedMs: s.startedMs } : null;
    return true;
  };
  return check;
}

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
 * The messages, by id, a stamp on the hub may have taken without saying so (stampToPrint), per
 * mailbox of a wait.
 */
export type Unsure = { box: Map<string, any>; own: Map<string, any> };
const noneUnsure = (): Unsure => ({ box: new Map(), own: new Map() });

/** The signals that end a wait, with their usual exit codes (RISA-3506). */
const WAIT_SIGNALS = { SIGTERM: 143, SIGINT: 130, SIGHUP: 129 } as const;

/**
 * What a wait ended by SIGNAL says (RISA-3506): LINE, for stderr, and MAIL, for stdout, null
 * with none: the UNSURES' messages, whose stamp a hub call cut short (the signal reaching its
 * child too) may have made, so no later wait may print them. Any other is unstamped.
 */
export function lastWords(
  signal: string,
  session: string,
  unsures: Unsure,
  now: number = Date.now(),
): { line: string; mail: string | null } {
  const maybe = [...unsures.own.values(), ...unsures.box.values()];
  return {
    line: `messages: this wait was ended by ${signal} at ${new Date(now).toISOString()} (pid ${process.pid}, parent pid ${process.ppid}, session ${session || "none"}): start it again (${waitCommand("messages --wait")})`,
    mail: maybe.length ? formatMessages(maybe, now, readConsoleKey()) : null,
  };
}

/**
 * From here on a signal of WAIT_SIGNALS ends this process with lastWords and its usual code,
 * the line kept in SESSION's log beside its record too, when it has one. Node runs the handler
 * between turns and a batch is stamped and printed in one, so none is cut between the two.
 * SESSIONS: its records' folder.
 */
function endOnSignal(session: string, sessions: string, unsures: Unsure) {
  for (const [signal, code] of Object.entries(WAIT_SIGNALS))
    process.once(signal, () => {
      const { line, mail } = lastWords(signal, session, unsures);
      if (mail) console.log(mail);
      console.error(line);
      const log = join(sessions, `${session}.log`);
      try {
        if (session && existsSync(log)) appendFileSync(log, `${line}\n`);
      } catch (e) {
        console.error(`messages: that line isn't in ${log}: ${lineOf(e)}`);
      }
      process.exit(code);
    });
}

/**
 * Blocks until DIR holds an undone message not yet shown to WHO (isShownTo; WHO null: an
 * undelivered one), then prints them and stamps them shown (markShown);
 * with READS false before a batch, takes none and keeps waiting (another reader's). Reads on each change in the folder (one watch, closed on return) and
 * every WATCH_POLL_MS; a watch that throws or errors leaves the read every POLL_MS.
 * RISA_MESSAGES_POLL_MS sets the interval either way, but until the watch's first event, for at
 * most WATCH_SETTLE_MS after arming, the read is every WATCH_SETTLE_POLL_MS (RISA-3741: mail filed
 * while the watch is still starting fires no event). A report left to the tender
 * (heldReports, over MAIN's records) is not taken: while only such reports wait, the
 * wait's timer is set to the earliest window's end, so it takes each then. OWN, the
 * backlog session's own folder (backlogMailbox), is read first on each pass and watched
 * too: its undelivered messages are printed whatever READS says, and stamped
 * delivered and done.
 *
 * In a moved checkout (messages.ts movedBox) it watches the marker's folder in place of the
 * mailboxes', making none, and lists a mailbox only when due (mailCursor), or once a report it
 * left to the tender no longer is; never DIR while READS says false. When a hub call fails,
 * the hub down or any other way (hubFailed), it goes on, saying so on stderr once until the
 * hub answers.
 *
 * PASS: the reader's pickup pass (pickupPass), run again nextPassSec of the last pass's result
 * later: PICKUP_SEC, or PICKUP_DOWN_SEC after one the hub couldn't serve (RISA-3446); the
 * caller ran one just before the wait. SELF: the caller's session name: its own sends
 * (sentBySelf) are never taken, left for their addressee (RISA-2699). LIVE: whether the session
 * the wait is for is still live (waitedSessionLive), checked on each pass: once it isn't, the
 * wait returns "ended", taking nothing (RISA-2744: waits of sessions ended days ago kept
 * polling, and could take mail). With WHO null, its `who()` keys the pass once it names the
 * session (RISA-3185: a headless session's first wait, begun before its record, took
 * `deliveredAt` by any reader, an earlier session of its name or its hook, as its own, and
 * never woke on that mail). ORPHANED: whether the wait's shell is gone (orphanTest), checked
 * on each pass before any take: once it is, the wait returns "orphaned", taking nothing
 * (RISA-3407). UNSURES: what a stamp on the hub may have taken unsaid, shared with the caller
 * for a signal's exit (lastWords). FIRST: the result of the caller's pass before the wait.
 */
export async function waitForMessages(
  dir: string,
  env: NodeJS.ProcessEnv,
  main: string = "",
  reads: (() => boolean) | null = null,
  own: string | null = null,
  who: Who | null = null,
  pass: (() => Promise<any>) | null = null,
  self: string | null = null,
  live: ((() => boolean) & { who?: () => Who | null }) | null = null,
  orphaned: (() => boolean) | null = null,
  unsures: Unsure = noneUnsure(),
  first: { hubDown?: boolean } | null = null,
): Promise<"taken" | "ended" | "orphaned"> {
  const set = Number(env.RISA_MESSAGES_POLL_MS) || 0;
  const min = reportMinOf(env);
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
  let passAt = Date.now() + nextPassSec(first) * 1000;
  const mail = mailCursor(dir);
  const ownMail = own ? mailCursor(own) : null;
  const { box: unsure, own: ownUnsure } = unsures;
  /** The reports left to the tender at the last list. */
  let held: any[] = [];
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
      held = [];
      return null;
    }
    const now = Date.now();
    // Listed for a report the tender's no longer, too: its window ended, or its reader is gone.
    const due = mail.due();
    if (due === null && !heldReports(held, main, env, now).shown.length) return null;
    const listed = heldReports(
      listMessages(dir, { now }).filter(
        (m: any) => (!isShownTo(m, me) || unsure.has(m.id)) && !sentBySelf(m, self),
      ),
      main,
      env,
      now,
    );
    asked = true;
    const waiting = listed.shown;
    held = listed.held;
    if (waiting.length) {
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
        const done = await pass();
        passAt = Date.now() + nextPassSec(done) * 1000;
      }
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
        held = [];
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
      // A held report: wake at the earliest window's end (a few ms past, so it is over).
      if (held.length) {
        const end = Math.min(...held.map((m: any) => reportWindowEnd(m, min)));
        poll = Math.min(poll, Math.max(0, end - Date.now()) + 5);
      }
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
 * The orphan test of a wait (RISA-3407): whether this process's parent has changed since the
 * call, so the shell that ran it is gone (a session's background task stopped while its node
 * child ran on, reparented to init) and nothing reads what it prints. Always true when its
 * parent is already pid 1: it was started detached (`&` in a subshell), so no session wakes on
 * it (RISA-3743). Null with no parent pid to see (0: a container's exec). PPID reads the
 * parent's pid now (tests).
 */
export function orphanTest(ppid: () => number = () => process.ppid): (() => boolean) | null {
  const first = ppid();
  if (first < 1) return null;
  return () => first === 1 || ppid() !== first;
}

/**
 * Prints the backlog session's own folder's undelivered messages and stamps each delivered
 * and done (another reader may have taken one: only those this call stamped are printed);
 * returns whether it printed any. UNSURE is stampToPrint's, kept by a wait between its tries: a
 * message in it is printed even when done by now, as the session's hook marks done what it
 * finds stamped (context.ts mailFor), printed or not.
 */
export function takeOwn(
  own: string,
  now: number = Date.now(),
  unsure: Map<string, any> = new Map(),
): boolean {
  const waiting = listMessages(own, { now, done: unsure.size > 0 }).filter(
    (m: any) => unsure.has(m.id) || !(m.deliveredAt || m.doneAt),
  );
  if (!waiting.length) return false;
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

/** The command script NAME, run in a process of its own. */
const commandFile = (name: string) => join(dirname(fileURLToPath(import.meta.url)), "..", "commands", name);

async function messages(argv: string[], main: string) {
  const { opts, rest } = parse(
    argv,
    ["done", "main"],
    ["json", "wait", "held", "move", "dry-run", "stop", "orphans"],
  );
  if (rest.length) fail(`messages: unexpected ${rest.join(" ")}`);
  if (opts.stop || opts.orphans) {
    if (
      !opts.stop ||
      opts.done != null ||
      opts.json ||
      opts.wait ||
      opts.held ||
      opts.move ||
      opts["dry-run"]
    )
      fail(`usage: ${toolCmd.prd} messages --stop [--orphans] (not with --wait, --done, --held or --move)`);
    const script = commandFile("message-wait-stop.ts");
    const r = spawnSync(process.execPath, [script, ...(opts.orphans ? ["--orphans"] : [])], {
      stdio: "inherit",
    });
    if (r.error) throw r.error;
    process.exit(r.status ?? 1);
  }
  if (opts.move || opts["dry-run"]) {
    if (!opts.move || opts.done != null || opts.json || opts.wait || opts.held)
      fail(`usage: ${toolCmd.prd} messages --move [--dry-run]`);
    const script = commandFile("message-move.ts");
    const args = [script, "--main", main, ...(opts["dry-run"] ? ["--dry-run"] : [])];
    const r = spawnSync(process.execPath, args, { stdio: "inherit" });
    if (r.error) throw r.error;
    process.exit(r.status ?? 1);
  }
  if (opts.held && (opts.wait || opts.done != null))
    fail(`usage: ${toolCmd.prd} messages --held [--json] (not with --wait or --done)`);
  // A wait's passes are background ones: they keep the quiet period.
  if (!opts.wait) await askHub();
  const { dir, name, who } = readerOf(main, process.env);
  // The main backlog session's own folder (backlogMailbox) is its alone: read beside the project's.
  const own = isMainBacklog(main, process.env, !!opts.wait) ? backlogMailbox(main) : null;
  if (opts.done != null) {
    const id = messageId(String(opts.done));
    let m: any;
    try {
      m = await markDoneHere(dir, id);
    } catch (e) {
      if (!own || !(e instanceof MessageError)) throw e;
      m = await markDoneHere(own, id);
    }
    console.log(`${m.id} done`);
    return;
  }
  const unsures = noneUnsure();
  if (opts.wait) endOnSignal(name || "", sessionsDirOf(main, process.env), unsures);
  // No watcher live (its dispatcher stopped): this reader picks up itself (RISA-2567).
  // A one-shot read's hub calls run in this process (RISA-4482); a wait's stay children, so a
  // signal's exit (endOnSignal) never cuts a pass between its turns.
  const pass = () => pickupPass({ main, facts: pickupFacts, ...(opts.wait ? {} : { hub: hereHub() }) });
  // Its parent as it starts, before the pass, which can take seconds.
  const orphaned = opts.wait ? orphanTest() : null;
  const first = await pass();
  if (opts.wait) {
    // The main backlog session waits on its own folder always, on the project's only while
    // no coordinator is live (RISA-2616); the coordinator only while it is; a caller with no
    // session never (RISA-2703, RISA-2728). None takes its own sends (RISA-2699).
    const sessions = sessionsDirOf(main, process.env);
    const reads = own
      ? () => !coordinatorLiveIn(sessions)
      : (readerTest(main, process.env) ?? namelessTest(name));
    // On the hub the wait's own first pass reads it, riding out a hub that is down.
    if (own && !movedBox(own) && !orphaned?.() && takeOwn(own)) return;
    // A wait whose session has ended stops with a line and its own exit code (RISA-2744).
    // Keyed on the name: a caller with no record, or none with `started`, too (RISA-2788).
    const live = waitedSessionLive(main, process.env, name ? { session: name, started: who?.started } : null);
    const how = await waitForMessages(
      dir,
      process.env,
      main,
      reads,
      own,
      who,
      pass,
      name || null,
      live,
      orphaned,
      unsures,
      first,
    );
    if (how === "orphaned") {
      console.error(
        `messages: this wait's shell is gone, or it was started detached (\`&\`), so no session wakes on it: it stops, leaving the mail for the session's next wait; keep one \`${waitCommand("messages --wait")}\` as a background task of the session (run_in_background)`,
      );
      process.exit(WAIT_ENDED_EXIT);
    }
    if (how === "ended") {
      console.log(
        `messages: session ${name} has ended, or had no record when its wait began: its wait stops`,
      );
      process.exit(WAIT_ENDED_EXIT);
    }
    return;
  }
  const now = Date.now();
  const listed = [
    ...(await listMessagesHere(dir, { now })),
    ...(own ? await listMessagesHere(own, { now }) : []),
  ];
  const { shown, held } = heldReports(listed, main, process.env, now);
  if (opts.held) {
    if (opts.json) console.log(JSON.stringify(heldRows(held, reportMinOf(process.env), now), null, 2));
    else
      console.log(held.length ? formatMessages(held, now, readConsoleKey()) : "no reports with the tender");
    return;
  }
  if (opts.json) {
    console.log(JSON.stringify(shown, null, 2));
    return;
  }
  const lines = formatMessages(shown, now, readConsoleKey());
  console.log(held.length ? `${lines}\n${heldLine(held.length)}` : lines);
}

async function message(argv: string[], main: string) {
  const { opts, rest } = parse(
    argv,
    ["session", "to", "main", "reply", "box", "thread"],
    ["console", "sent", "json"],
  );
  // The sender's session: --session, else callerSession's (RISA_SESSION_NAME, the launchers'
  // and the reader's, else RISA_SESSION, else the live record of this checkout); a reply comes
  // back to it.
  const session = String(opts.session || callerSession(main, process.env) || "") || null;
  if (opts.thread != null) {
    if (rest.length) fail(`usage: ${toolCmd.prd} message --thread <id>`);
    console.log(await threadLines({ main, id: String(opts.thread) }));
    return;
  }
  if (opts.sent) {
    if (rest.length) fail(`usage: ${toolCmd.prd} message --sent [--json]`);
    const { rows, hubDown } = await sentList({ main, session });
    if (opts.json) {
      if (hubDown)
        console.error(`${toolCmd.prd}: the hub is down: only this machine's outbox is listed (queued)`);
      console.log(JSON.stringify(rows, null, 2));
    } else console.log(formatSent(rows, hubDown));
    return;
  }
  if (opts.reply != null) {
    if (rest.length !== 1)
      fail(`usage: ${toolCmd.prd} message --reply <id> [--box project|own] "<text>" (quote the text)`);
    const box = opts.box == null ? null : String(opts.box);
    await askHub();
    console.log(await reply({ main, id: String(opts.reply), text: rest[0], box, session }));
    return;
  }
  if (opts.console) {
    if (rest.length) fail(`usage: ${toolCmd.prd} message --console (the signed JSON object on stdin)`);
    // The shape first, so a bad one exits 1 before the config is read.
    const raw = readFileSync(0, "utf8");
    parseConsole(raw);
    console.log(consoleTo(main, raw));
    return;
  }
  if (rest.length !== 2)
    fail(`usage: ${toolCmd.prd} message <project> "<text>" [--to <session>] (quote the text)`);
  const [project, text] = rest;
  const { line, warning } = await sendResultHere({
    main,
    project,
    text,
    session,
    to: cliTo(project, text, opts.to),
    resolve: opts.to != null,
  });
  console.log(line);
  if (warning) console.error(warning);
}

if (isMain(import.meta.url)) {
  const [cmd, ...argv] = process.argv.slice(2);
  const i = argv.indexOf("--main");
  const main = i >= 0 ? argv[i + 1] : undefined;
  try {
    if (!main) fail(`message.mjs: --main <main checkout> is required (run this through ${toolCmd.prd})`);
    else if (cmd === "message") await message(argv, main);
    else if (cmd === "messages") await messages(argv, main);
    else fail(`message.mjs: unknown command ${cmd ?? ""} (message, messages)`);
  } catch (e) {
    if (
      e instanceof MessageError ||
      e instanceof StoreError ||
      e instanceof MachineConfigError ||
      e instanceof ConfigError
    )
      fail((e as Error).message.replace(/\n/g, "; "));
    // A mailbox on the hub (messages.ts movedBox): the one thing here that throws it.
    if (unserved(e))
      fail(`the hub is down: mail can't be read while it is (${(e as Error).message.replace(/\n/g, "; ")})`);
    throw e;
  }
}
