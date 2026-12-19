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
//                                                 (mailbox-move.ts, in a process of its own:
//                                                 no .ts module is imported here)
//   messages --wait                               block until an undelivered one is here
//                                                 (a held report is not), print them, mark
//                                                 them delivered, exit 0
//   messages --stop [--orphans]                   SIGTERM the caller session's own waits
//                                                 (--orphans: those whose session is gone), by
//                                                 their command line, never a pgrep match
//                                                 (wait-stop.ts, in a process of its own)
//
// While no pickup watcher is live for the project (it runs only under the dispatcher: a
// drain stops it), `messages` and `messages --wait` run one pickup pass first (message-pickup.ts
// pickupPass, RISA-2567), and the wait another every PICKUP_SEC, so a message queued in the
// store or on the hub is filed and shows; a pass that can't reach the hub says so on stderr.
//
// prd.sh passes --main (the main checkout). The route is routeFor's, a pure decision
// over the facts the send gathers: this machine's name, the homes file (fetched, unless
// the last fetched copy sends it to the hub: sendFacts, RISA-2598), the machine config's peers (peers.ts's with a checkout here, each by its store name, with
// whether its main checkout has a backlog session record), this checkout's own (its
// main, whether it has a backlog session record) and the store's project names. A
// local send writes the peer's main checkout's mailbox, never RISA_MESSAGES_DIR (which
// names this project's own only, and so is where a local send to itself goes: the
// mailbox its backlog session's hook and `messages --wait` read, never an inbox
// session's);
// a store send appends to `<project>.messages.json` through the store module. With
// `messages` on the hub (live-backend.ts) every send to a project that reads the hub (one
// with a checkout here, this project included, when its own config's `inbox` is a live
// store, read from a fetch unless the last copies already say so; one routed through the
// store with no checkout here), and every console
// message queued for another machine is a signed envelope (envelope.ts, the machine key
// published to the hub once first) put in the outbox and drained to the hub (outbox.ts;
// queued, exit 0, while the hub can't serve). --wait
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
// report message under its window (messages.ts leftToTender; REPORT_MIN minutes,
// RISA_REPORT_MIN overrides it here) is the tender's (agent-roles-tender): the listing and
// its --json leave it out, marking nothing, and the plain listing ends with `<n> reports
// with the tender`; --wait leaves it undelivered and keeps waiting on it, taking it when
// its window ends (one timer, to the earliest end, closed with the watch) or when the
// tender or the coordinator is gone at a read. --done takes any undone message.
//
// --console's `to` is a session's record name (sessions.ts isSessionName; console-direct),
// resolved by consoleTarget over the main checkout's records: `backlog` files in the
// backlog session's own folder (messages.ts backlogMailbox), which only it reads, and
// `coordinator` in this project's mailbox, the one the coordinator reads (and the backlog
// session while no coordinator is live) (RISA-2383: they were swapped and lost), both only when the
// project's home is this machine or none: with it on another they are sent over the hub to that
// home, and refused when the homes can't be read (roleHome, RISA-4454); a live record here, in that session's own
// (messages.ts sessionMailbox); an ended one is refused, naming it, unless the fleet
// claims show another machine running its topic; `slice-<topic>-<n>` with no record while
// `prd-<topic>` is live here is refused, naming `prd-<topic>` (a subagent slice has no
// mailbox); a name with no record here whose name gives a topic (`prd-x`, `plan-x`,
// `slice-x-n`) is refused, naming the topic, unless the fleet claims show another machine
// running it (RISA-2389); any other name with no record here (and such a claimed one) is
// queued to this project, by the store or the hub's outbox as a store send is, carrying
// `session`, `via` and `console`, for whichever machine runs the session to pick up (no
// store: refused). A name with no topic (`hotfix-…`, `tender`, `inbox`) is queued unasked:
// the home's drop notice tells the console when no machine picks it up.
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
// A CLI `--to` naming a headless slice whose record here isn't live (ended, or its pid gone),
// its topic claimed by no other machine, is refused naming `<tool> slice <topic> <n> --restart`;
// the message is kept in its own mailbox, which the restarted session reads (RISA-3016).
//
// A message for a mailbox of this machine (a console message, one kept for an ended slice)
// goes by deliverLocal: a file, or in a checkout whose mailboxes are on the hub (messages.ts
// movedBox) a signed row through the outbox, as any send.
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
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, watch } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../shared/is-main.mjs";
import { StoreError } from "../../backlog/inbox-store-read.ts";
import { findStoreRepo, storeFor, storeProjects } from "../../backlog/inbox-store-write.ts";
import { backlogText } from "../../backlog/backlog-home.ts";
import { parseRegistry } from "../../backlog/registry.ts";
import { age, tenderLive } from "./asks.ts";
import {
  CONFIG_NAME,
  ConfigError,
  checkoutRoot,
  configIn,
  inboxStore,
  loadConfig,
  toolCmd,
} from "../config/config.ts";
import { HOMES_FILE, INBOX_HOME, homesOf, machineName } from "../fleet/home.ts";
import { ClaimsError, claimsNow, stale } from "../fleet/fleet-claims.ts";
import { machineKey, signEnvelope } from "./envelope.ts";
import { askHub, defaultHub, defaultLog, hereHub, unserved, viaHub } from "../store/live-backend.ts";
import { MachineConfigError } from "../config/machine.ts";
import {
  MAX_TEXT,
  checkText,
  isText,
  MessageError,
  MAX_QUEUED,
  REPORT_MIN,
  RISA_SENDER,
  backlogMailbox,
  createMessage,
  hubFailed,
  listMessages,
  listMessagesHere,
  localId,
  localRecord,
  movedBox,
  isShownTo,
  markDelivered,
  markDone,
  markDoneHere,
  markShown,
  newStoreId,
  isReport,
  leftToTender,
  ownMailbox,
  readConsoleKey,
  readNote,
  reportWindowEnd,
  sessionMailbox,
  speakerOf,
} from "./messages.ts";
import type { NewMessage, Who } from "./messages.ts";
import { nextPassSec, pickupPass, watcherLive } from "./message-pickup.ts";
import { drain, entries, outboxDir, publishKey, put } from "./outbox.ts";
import type { DrainResult } from "./outbox.ts";
import { repoPeers, storeNameOf } from "../fleet/peers.ts";
import {
  SESSION_NAME_RULE,
  liveState,
  recordLive,
  isSessionName,
  processProbe,
  readRecord,
  readRecordStrict,
  readRecords,
  passProbe,
} from "../sessions/sessions.ts";
import { backlogLiveIn, coordinatorLiveIn } from "../sessions/coordinator.ts";
import { daemonPid, isHeadless, restartLine } from "../sessions/headless.ts";
import { heartbeatDirOf, readHeartbeats } from "../sessions/heartbeat.ts";

type Config = Record<string, any>;
type Store = ReturnType<typeof storeFor>;
type HubCall = (op: string, args?: any) => any;
/** The hub call, logger, outbox folder, state folder and clock a send's drain takes. */
type HubSendOpts = {
  hub?: HubCall;
  log?: (line: string) => void;
  outbox?: string;
  stateDir?: string;
  now?: number;
  queued?: () => void | Promise<void>;
};
type ClaimOpts = { env: Env; hub?: HubCall; log?: (line: string) => void; now: number };
/** send's arguments. */
export type SendArgs = HubSendOpts & {
  main: string;
  project: string;
  text: string;
  session?: string | null;
  to?: string | null;
  inReplyTo?: string | null;
  resolve?: boolean;
  env?: Env;
};
/** A message for the outbox (sendViaHub's). */
type OutMessage = {
  id: string;
  from: { project: string; machine: string; session?: string | null };
  to: string;
  text: string;
  sentAt: string;
} & Record<string, any>;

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

/**
 * A machine config peer by its store name (and its config's name), with whether its config has `inbox` and
 * whether its main checkout has a backlog session record (live or ended).
 */
export type RoutePeer = { name: string; configName?: string; main: string; inbox: boolean; backlog: boolean };
/** This checkout: its main, and whether that has a backlog session record (live or ended). */
export type RouteOwn = { main: string; backlog: boolean };
export type Route =
  { kind: "local"; main: string } | { kind: "store"; home: string | null } | { kind: "refused"; why: string };
type Env = Record<string, string | undefined>;
type Homes = Record<string, { machine: string }>;
/** The facts routeFor decides over. */
export type RouteFacts = {
  self: string;
  machine: string;
  homes: Homes;
  peers: RoutePeer[];
  own: RouteOwn;
  storeProjects: string[] | null;
};

/**
 * Where a message to PROJECT goes. Local (that peer's own mailbox) only when the
 * peer's backlog runs on this machine: its home is here, or, with no homes entry and
 * no `inbox`, its main checkout has a backlog session record (RISA-1126: a checkout
 * here whose backlog runs elsewhere never reads its mailbox). A home here with no
 * checkout of it in the machine config goes through the store, so the home's
 * dispatcher picks it up once the checkout is configured; so does a peer whose home
 * is elsewhere, though it has a checkout here. Otherwise the store, when it knows the
 * project (an inbox file, a homes entry, or a peer here); else refused, saying why.
 * `storeProjects` null: there is no store. PROJECT this one's own (RISA-1139): local
 * (its own main) when its backlog runs here (its home is here, or with no homes entry
 * its main has a backlog session record), else the store, else refused. PROJECT: the target's store name.
 */
export function routeFor(
  project: string,
  { self, machine, homes, peers, own, storeProjects }: RouteFacts,
): Route {
  if (project === self) return ownRoute(project, { machine, homes, own, storeProjects });
  const peer = peers.find((p) => p.name === project) ?? null;
  const home = project === INBOX_HOME ? null : (homes[project]?.machine ?? null);
  const backlogHere = home === machine || (!home && !!peer && !peer.inbox && peer.backlog);
  if (peer && backlogHere) return { kind: "local", main: peer.main };
  const known = !!home || (storeProjects ?? []).includes(project) || !!peer;
  if (known && storeProjects !== null) return { kind: "store", home };
  if (peer && !peer.inbox)
    return {
      kind: "refused",
      why: `${project}'s backlog doesn't run on this machine and there is no inbox store: a project needs an \`inbox\` key (\`${toolCmd.backlog} inbox to-repo <git url>\`)`,
    };
  if (known)
    return {
      kind: "refused",
      why: `${project} is reached through the inbox store, and there is none: a project needs an \`inbox\` key (\`${toolCmd.backlog} inbox to-repo <git url>\`)`,
    };
  const names = [...new Set([...peers.map((p) => p.name), ...(storeProjects ?? [])])].filter(
    (n) => n !== self,
  );
  return {
    kind: "refused",
    why:
      `no project ${project} on this machine or in the inbox store` +
      (names.length ? ` (known: ${names.sort().join(", ")})` : "") +
      (storeProjects === null
        ? `; there is no inbox store: a project needs an \`inbox\` key (\`${toolCmd.backlog} inbox to-repo <git url>\`)`
        : ""),
  };
}

/** A send to this project's own backlog: routeFor's own case. */
function ownRoute(
  project: string,
  { machine, homes, own, storeProjects }: Pick<RouteFacts, "machine" | "homes" | "own" | "storeProjects">,
): Route {
  const home = homes[project]?.machine ?? null;
  if (home === machine || (!home && own.backlog)) return { kind: "local", main: own.main };
  if (storeProjects !== null) return { kind: "store", home };
  return {
    kind: "refused",
    why: `${project}'s backlog ${home ? `runs on ${home}` : "has no session on this machine"} and there is no inbox store: a project needs an \`inbox\` key (\`${toolCmd.backlog} inbox to-repo <git url>\`)`,
  };
}

// ---- gathering ---------------------------------------------------------------

const stem = (file: string) => file.replace(/\.md$/, "");

/**
 * The store this project uses: its own config's `inbox` repo, else the machine's
 * (findStoreRepo's; two differing: the machine config's first), else null.
 */
function storeRepoFor(config: Config, env: Env): string | null {
  const own = inboxStore(config);
  if (own) return own.repo;
  try {
    return findStoreRepo({ env });
  } catch (e) {
    if (!(e instanceof StoreError)) throw e;
    return storeProjects({ env })[0]?.repo ?? null;
  }
}

/** Whether MAIN's records' folder has a backlog session record, live or ended. */
const hasBacklog = (main: string) =>
  readRecords(join(main, ".loops", ".sessions")).some(({ record }) => record?.kind === "backlog");

/**
 * The store's part of a send's facts, from one view of it (inbox-store-read.ts view: three git
 * calls, the fetch first when FETCH): the homes and the store's project names (null: no store).
 */
function storeFacts(
  store: Store | null,
  fetch: boolean,
): { homes: Homes; storeProjects: string[] | null; fetched: boolean } {
  if (!store) return { homes: {}, storeProjects: null, fetched: fetch };
  const { texts, files } = store.view([HOMES_FILE], { fetch });
  const homes = homesOf(texts[HOMES_FILE]);
  const names = [...new Set([...files.map(stem), ...Object.keys(homes).filter((n) => n !== INBOX_HOME)])];
  return { homes, storeProjects: names, fetched: fetch };
}

/**
 * The facts a send routes on, and the store (null: none). FETCH false reads the store's last
 * fetched copy (no network); `fetched` says which, and `refetched` gives the facts again from
 * a fetch. A send reads the last copy first and fetches only when that copy refuses its
 * project (sendFacts; RISA-2598: the fetch was half a send's time).
 */
export function gather(main: string, env: Env, { fetch = true }: { fetch?: boolean } = {}) {
  const { config } = loadConfig({ env });
  const self = storeNameOf(config);
  const machine = machineName(env);
  const repo = storeRepoFor(config, env);
  const store = repo ? storeFor(repo, { env }) : null;
  const peers = repoPeers(main, env).map((p) => ({
    name: p.name,
    configName: p.configName,
    main: p.main,
    inbox: p.store,
    backlog: hasBacklog(p.main),
  }));
  const own = { main, backlog: hasBacklog(main) };
  return {
    self,
    config,
    configName: config.name,
    machine,
    peers,
    own,
    store,
    ...storeFacts(store, fetch),
  };
}

/** The facts a send routes on (gather's). */
export type Facts = ReturnType<typeof gather>;

/** FACTS again, their store part from a fetch (gather's). */
const refetched = (facts: Facts): Facts =>
  facts.fetched ? facts : { ...facts, ...storeFacts(facts.store, true) };

/** The names `--to` refuses: projects, never a session (the console is reached by its own route). */
const NOT_SESSIONS = new Set(["console", "risa"]);

/**
 * Checks `--to`'s TO: backlog, coordinator or a session's record name; `console` and
 * `risa` refused. Throws a MessageError naming why.
 */
export function checkTo(to: string) {
  if (NOT_SESSIONS.has(to))
    throw new MessageError(
      `not sent: --to names a session (backlog, coordinator or a session's name), and ${to} is a project's name`,
    );
  if (!isSessionName(to))
    throw new MessageError(`not sent: --to must be a session's name (${SESSION_NAME_RULE})`);
}

/** The `--to` prefix that names a topic's orchestrator: `orchestrator:<topic>` is `prd-<topic>`. */
const ORCHESTRATOR = "orchestrator:";

/** The `--to` forms a refusal names. */
const TO_FORMS = "backlog, coordinator, a live session's name, orchestrator:<topic> or a registry topic";

/**
 * The session a CLI `--to` TO names (RISA-2662, RISA-2667): `orchestrator:<topic>` is
 * `prd-<topic>`; backlog and coordinator stay; a live record's name stays; a bare registry
 * topic (TOPICS) is its orchestrator, `prd-<topic>`; a `prd-`/`plan-` name of a registry
 * topic stays (its mailbox is read once it starts); a name ELSEWHERE holds live on another
 * machine of the project stays (RISA-2727). Anything else is refused (a MessageError naming
 * the forms), never filed where no session reads; a registry or fleet claims that can't be
 * read are named as such, never "no live session" or "no topic". Pure over LIVE (live record
 * names here), TOPICS (a thunk: the registry is read only when asked; it throws when it
 * can't be) and ELSEWHERE (asked last; it throws when the claims can't be read).
 * ENDED (RISA-3016) gives a name's restart command when it is a headless slice whose record
 * here has ended (not live): a name not live elsewhere either is refused by an EndedSliceError
 * naming that command, never the "no live session" line.
 */
export function resolveTo(
  to: string,
  {
    live,
    topics,
    elsewhere = () => false,
    ended = () => null,
  }: {
    live: Set<string>;
    topics: () => Set<string>;
    elsewhere?: (name: string) => boolean;
    ended?: (name: string) => string | null;
  },
): string {
  const name = to.startsWith(ORCHESTRATOR) ? `prd-${to.slice(ORCHESTRATOR.length)}` : to;
  if (name === "backlog" || name === "coordinator" || live.has(name)) return name;
  let registered: Set<string> = new Set();
  let unread: unknown = null;
  try {
    registered = topics();
  } catch (e) {
    unread = e;
  }
  if (to === name && registered.has(name)) return `prd-${name}`;
  const topic = /^(?:prd|plan)-(.+)$/.exec(name)?.[1];
  if (topic && registered.has(topic)) return name;
  let noClaims: unknown = null;
  try {
    if (elsewhere(name)) return name;
  } catch (e) {
    noClaims = e;
  }
  const restart = ended(name);
  if (restart) throw new EndedSliceError(name, restart);
  const why = (e: unknown) => (e instanceof Error ? e.message : String(e));
  if (noClaims)
    throw new MessageError(
      `not sent: no live session here is named ${to}, and the fleet claims can't be read to look for one on another machine: ${why(noClaims)}`,
    );
  if (unread)
    throw new MessageError(
      `not sent: no live session is named ${to}, and the registry can't be read to look for a topic: ${why(unread)}`,
    );
  throw new MessageError(
    `not sent: no live session or registry topic is named ${to}; --to takes ${TO_FORMS}`,
  );
}

/**
 * resolveTo's refusal of a headless slice whose session has ended (RISA-3016): its name
 * (SESSION) and its RESTART command. send files the message in its mailbox first, read once it restarts.
 */
export class EndedSliceError extends MessageError {
  session: string;
  restart: string;
  constructor(name: string, restart: string) {
    super(`${name} has ended: restart it with ${restart}`);
    this.session = name;
    this.restart = restart;
  }
}

/**
 * The live record names in the sessions folder of the project whose main checkout is MAIN
 * (OWN: this project's, so RISA_SESSIONS_DIR counts), its registry topics (cost/cost.ts
 * registryTopics' way, by its own config; a read error thrown, for resolveTo to name), and
 * ENDED: a headless slice record's restart command (`<tool> slice <topic> <n> --restart`)
 * while that record isn't live (its `ended` set or its pid gone: the watch's reading), else null.
 * IDLE (RISA-3762): a live headless slice record's idle start (sliceIdle) and its restart
 * command, else null; null too for one that takes posted mail (an `inboxSocket`, or a Codex
 * record: a live one is its driver's, offload-last-hop-4).
 */
export function addressFacts(main: string, own: boolean, env: Env) {
  const sessions = (own && env.RISA_SESSIONS_DIR) || join(main, ".loops", ".sessions");
  const now = Date.now();
  const read = readRecords(sessions);
  const probe = passProbe(read, now);
  const records = read.map(({ name, record }) => ({
    name,
    record,
    live: recordLive(record, { now, probe }),
  }));
  const live = new Set(records.filter((r) => r.live).map(({ name }) => name));
  const headlessSlice = (name: string, live: boolean) => {
    const r = records.find((x) => x.name === name && x.live === live);
    const m = /^slice-(.+)-(\d+)$/.exec(name);
    return r && isHeadless(r.record) && m
      ? { record: r.record, restart: restartLine(r.record.topic || m[1], m[2]) }
      : null;
  };
  const ended = (name: string) => headlessSlice(name, false)?.restart ?? null;
  const idle = (name: string) => {
    const s = headlessSlice(name, true);
    // Mail reaches it unread, idle or not (offload-last-hop-4): posted into its recorded inbox
    // socket by the sweep, or steered into a live Codex driver.
    const reached = s && (s.record.inboxSocket || s.record.cli === "codex");
    const quiet = s && !reached && sliceIdle(sessions, name, s.record);
    return quiet ? { since: quiet.since, restart: s.restart } : null;
  };
  const topics = () => {
    const { config } = loadConfig({ path: configIn(main) ?? join(main, CONFIG_NAME), env });
    const text = backlogText(config, main, { env });
    const reg = text === null ? null : parseRegistry(text);
    return new Set<string>(reg?.format === "new" ? reg.rows.map((r: { topic: string }) => r.topic) : []);
  };
  return { live, topics, ended, idle };
}

/**
 * Whether the live session NAME (its RECORD in SESSIONS) sits idle (RISA-3762): its own
 * heartbeat record (heartbeat.ts, under its record's pid) reads `idle` by activity.ts
 * activityOf's rule (read here, as no .ts module is imported here) with no call (a Bash
 * command, an ask), no background command (a `messages --wait` among them) and no subagent in
 * flight: its idle start, SINCE (`stoppedAt`, else `firstAt`). No heartbeat, an unreadable one
 * or one under another pid: null, never guessed idle.
 */
export function sliceIdle(sessions: string, name: string, record: any): { since: string } | null {
  const pid = Number(record?.pid);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const beat = readHeartbeats(heartbeatDirOf(sessions), (s, p) => s === name && Number(p) === pid).find(
    (r) => !r.agent,
  );
  if (!beat) return null;
  const some = (map: unknown) =>
    !!map && typeof map === "object" && Object.values(map).some((v) => v && typeof v === "object");
  if (some(beat.running) || some(beat.background) || some(beat.subagents) || beat.waitingAt) return null;
  const busy = Date.parse(beat.busyAt);
  if (!Number.isNaN(busy) && (beat.stoppedAt == null || busy > Date.parse(beat.stoppedAt))) return null;
  const since = beat.stoppedAt ?? beat.firstAt;
  return typeof since === "string" && since ? { since } : null;
}

/**
 * Whether the fleet claims (the store's or the hub's: claimsNow) show a machine other than
 * FACTS.machine running TOPIC of PROJECT, its claim not stale: the one reader of "another
 * machine runs this topic" for `--to` (liveElsewhere) and the console's route (consoleTo).
 * No store: false. Claims that can't be read throw (ClaimsError): each caller names it.
 */
function claimedElsewhere(
  topic: string,
  project: string,
  facts: { store: any; machine: string },
  { env, hub, log, now }: ClaimOpts,
): boolean {
  if (!facts.store) return false;
  const { claims } = claimsNow({ store: facts.store, env, machine: facts.machine, hub, log });
  return claims.some(
    (c: any) =>
      c.project === project &&
      c.topic === topic &&
      c.machine !== facts.machine &&
      c.state === "running" &&
      !stale(c, now),
  );
}

/**
 * Whether the session NAME is live on another machine of PROJECT (RISA-2727): its topic
 * (topicOf: `prd-x`, `plan-x`, `slice-x-2`) claimed there (claimedElsewhere), so the pickup
 * files its mail. A name with no topic is never found: a hotfix's claim is `fixes-urgent`'s,
 * not its own name's, so a `hotfix-<name>` live only on another machine can't be told here
 * without session presence on the hub. Claims that can't be read throw.
 */
function liveElsewhere(
  name: string,
  project: string,
  facts: { store: any; machine: string },
  opts: ClaimOpts,
) {
  const topic = topicOf(name, null);
  return !!topic && claimedElsewhere(topic, project, facts, opts);
}

/**
 * Whether a send to the own project goes to the backlog session's own folder: the main
 * backlog session is live and the sender is the live coordinator (RISA_SESSION_NAME
 * `coordinator`, its record live) or belongs to the backlog session (backlogOwned), all
 * in MAIN's records (RISA_SESSIONS_DIR, else its own).
 */
function toBacklog(main: string, env: Env): boolean {
  const sessions = env.RISA_SESSIONS_DIR || join(main, ".loops", ".sessions");
  if (env.RISA_SESSION_NAME === "coordinator") return coordinatorLiveIn(sessions) && backlogLiveIn(sessions);
  return backlogOwned(sessions, env) && backlogLiveIn(sessions);
}

/**
 * Whether the sender belongs to the backlog session (RISA-2211): it runs in a job
 * (RISA_JOB_ID, its record in RISA_JOBS_DIR) whose owner is `backlog` (dispatch/job.ts
 * callerOwner: a side session the backlog session started, or one of its jobs), or it is
 * a backlog task session (its record in SESSIONS of kind backlog with role task, the
 * session a `session request task` opens).
 */
function backlogOwned(sessions: string, env: Env): boolean {
  if (env.RISA_JOB_ID && env.RISA_JOBS_DIR) {
    try {
      const job = JSON.parse(
        readFileSync(join(resolve(env.RISA_JOBS_DIR), `${env.RISA_JOB_ID}.json`), "utf8"),
      );
      if (job?.owner === "backlog") return true;
    } catch {
      /* no readable record: not the backlog's */
    }
  }
  const name = env.RISA_SESSION_NAME;
  if (!name || name === "backlog" || !isSessionName(name)) return false;
  const record = readRecord(sessions, name);
  return record?.kind === "backlog" && record?.role === "task";
}

/**
 * Sends TEXT to PROJECT; returns the one line saying where it went. Throws a
 * MessageError when refused. PROJECT may be this project's or a machine-config peer's config
 * name: it is sent as that project's store name (RISA-1815, RISA-2429; storeNameFor). TO (`--to`; checkTo) addresses a session in it, kept as the
 * record's `session` for the pickup. RESOLVE (the CLI's `--to`) reads TO by resolveTo first on a local route
 * (`orchestrator:<topic>` on any). With no TO, the project's mailbox as before. Every send is a
 * signed envelope through the outbox (loops/asks/outbox.ts): put, then drained; the hub down, it
 * stays queued there. HUB, LOG, OUTBOX (the folder), STATEDIR and NOW
 * inject the drain's hub call, logger, folders and clock, as the claims' wrappers do.
 * QUEUED is called once the message is in the outbox, and a promise of it awaited before the
 * drain (reply's, RISA-2455).
 */
export function send(args: SendArgs): string {
  return sendResult(args).line;
}

/**
 * send's work, its LINE beside where it went: ROUTE `outbox` (a signed envelope for the hub),
 * HOME, the recipient's home machine (null with none yet), and QUEUED, true when it waits in
 * the outbox for a hub that can't serve (RISA-2879). WARNING (RISA-3762): a RESOLVE'd TO that is
 * a live headless slice sitting idle (addressFacts' idle) is sent to as any, and named here:
 * nothing reads its mailbox until it is woken; else null.
 */
export function sendResult(args: SendArgs): SendResult {
  return settled(sendWork(args), "sendResult");
}

/**
 * sendResult with its hub calls in this process (hereHub, RISA-4461), the CLI's send: no
 * hub-ops Node starts for the message's hub write. HUB, when given, is used instead.
 */
export async function sendResultHere(args: SendArgs): Promise<SendResult> {
  return sendWork(args, args.hub ?? hereHub(args.env ?? process.env));
}

/** What sendResult returns. */
export type SendResult = {
  line: string;
  route: "outbox";
  home: string | null;
  queued: boolean;
  warning: string | null;
};

/** Whether V is a promise (a hub call run in this process answers one). */
const isThen = <T>(v: T | Promise<T>): v is Promise<T> => typeof (v as any)?.then === "function";

/** V, which a synchronous hub's call makes no promise; WHO names the caller if it is one. */
function settled<T>(v: T | Promise<T>, who: string): T {
  if (isThen(v)) throw new Error(`${who}: a hub call returned a promise; use the async send`);
  return v;
}

/**
 * send's work. SENDHUB, when given, makes the envelope's hub calls (the key, the drain) in
 * place of HUB, and with a hub that answers promises the result is one; the claims a
 * resolved `--to` reads keep HUB's synchronous calls.
 */
function sendWork(
  {
    main,
    project: named,
    text,
    session = null,
    to = null,
    inReplyTo = null,
    resolve = false,
    env = process.env,
    ...hubOpts
  }: SendArgs,
  sendHub?: HubCall,
): SendResult | Promise<SendResult> {
  if (resolve && to?.startsWith(ORCHESTRATOR)) to = `prd-${to.slice(ORCHESTRATOR.length)}`;
  if (to != null) checkTo(to);
  const { facts, project, route } = sendFacts(main, named, env);
  if (route.kind === "refused") throw new MessageError(`not sent: ${route.why}`);
  const from = { project: facts.self, machine: facts.machine, session };
  let warning: string | null = null;
  if (resolve && to != null && route.kind === "local") {
    const address = addressFacts(route.main, project === facts.self, env);
    try {
      to = resolveTo(to, {
        ...address,
        elsewhere: (name: string) =>
          liveElsewhere(name, project, facts, {
            env,
            hub: hubOpts.hub,
            log: hubOpts.log,
            now: hubOpts.now ?? Date.now(),
          }),
      });
    } catch (e) {
      // A headless slice that has ended (RISA-3016): its mailbox is read once it restarts, so
      // the message is kept there, and the send is refused naming the restart.
      if (!(e instanceof EndedSliceError)) throw e;
      const dir = sessionMailbox(route.main, e.session, env);
      const m = deliverLocal(
        dir,
        { from, to: project, text, session: e.session, inReplyTo },
        { ...hubOpts, env },
      );
      const kept = m!.queued
        ? "waits in this machine's outbox (the hub isn't answering) for its mailbox"
        : "is kept in its mailbox";
      throw new MessageError(
        `not delivered: ${e.session}'s session has ended; ${m!.id} ${kept}, read once it restarts: ${e.restart}`,
      );
    }
    const quiet = address.idle(to);
    if (quiet)
      warning = `${to} is idle since ${quiet.since}: nothing reads its mailbox until it is woken. SendMessage to it, or ${quiet.restart}`;
  }
  // Every send is a signed envelope through the outbox. The pickup files it by its `session`
  // (a coordinator's or a backlog-owned sender's note to its own project: `backlog`).
  const now = hubOpts.now ?? Date.now();
  const addressed =
    to ?? (project === facts.self && !isReport(text) && toBacklog(main, env) ? "backlog" : null);
  const message = {
    id: newStoreId(facts.machine, now),
    from,
    to: project,
    text,
    sentAt: new Date(now).toISOString(),
    ...(addressed != null ? { session: addressed } : {}),
    ...(inReplyTo ? { inReplyTo } : {}),
  };
  const home = route.kind === "store" ? route.home : (facts.homes[project]?.machine ?? null);
  const sent = sendViaHub(message, home, { ...hubOpts, ...(sendHub ? { hub: sendHub } : {}), now, env });
  const result = ({ line, queued }: Sent): SendResult => ({ line, route: "outbox", home, queued, warning });
  return isThen(sent) ? sent.then(result) : result(sent);
}

/**
 * A send's facts to the project NAMED (its config name read as its store name) and its route,
 * from the store's last fetched copy: the homes only name the home in the line printed, and
 * the hub carries it by project and session, whichever machine picks it up. A route the copy
 * refuses (a project it doesn't know yet, or no copy yet) is judged again from a fetch
 * (RISA-2598).
 */
function sendFacts(main: string, named: string, env: Env) {
  const decide = (facts: Facts) => {
    const project = storeNameFor(named, facts);
    return { facts, project, route: routeFor(project, facts) };
  };
  const cached = decide(gather(main, env, { fetch: false }));
  return cached.route.kind === "refused" ? decide(refetched(cached.facts)) : cached;
}

/**
 * The store name NAMED reaches (RISA-2429): a store name as itself; this project's or a
 * machine-config peer's config name as that project's store name, so a send by either name
 * lands in one place.
 */
export function storeNameFor(
  named: string,
  {
    self,
    configName,
    peers,
  }: { self: string; configName: string; peers: { name: string; configName?: string }[] },
): string {
  if (named === self || peers.some((p) => p.name === named)) return named;
  if (named === configName) return self;
  return peers.find((p) => p.configName === named)?.name ?? named;
}

/** A send's LINE, and QUEUED when it waits in the outbox. */
type Sent = { line: string; queued: boolean };

/**
 * A send: MESSAGE checked (checkSend), signed by this machine's key (envelope.ts; the key
 * published first, once), into the outbox, then the outbox drained: its LINE, and QUEUED when
 * the hub couldn't serve and it waits in the outbox. A hub whose calls answer promises
 * (hereHub) makes the result one.
 */
function sendViaHub(
  message: OutMessage,
  home: string | null,
  { outbox, queued: onQueued, ...opts }: HubSendOpts & { now: number; env: Env },
): Sent | Promise<Sent> {
  const dir = outbox ?? outboxDir(opts.env);
  checkSend(message, entries({ dir }).filter((e: { to?: string }) => e.to === message.to).length);
  const key = machineKey(opts.env);
  const published = publishKey(key, message.from.machine, { ...opts, dir: opts.stateDir ?? dirname(dir) });
  const rest = (): Sent | Promise<Sent> => {
    put(signEnvelope(message, key.privateKey), { dir });
    const drained = () => drainLine(message.to, home, { dir, ...opts });
    const noted = onQueued?.();
    return noted ? noted.then(drained) : drained();
  };
  return isThen(published) ? published.then(rest) : rest();
}

/**
 * Delivers MESSAGE (createMessage's) to DIR, a mailbox of this machine: in a checkout not moved
 * a file, createMessage's answer returned (null for one already there); in a moved one a signed
 * row through the outbox (messages.ts localRecord, sendViaHub), its hub ID returned and whether
 * it is QUEUED there for a hub that can't serve. The same message again is the same row.
 */
export function deliverLocal(
  dir: string,
  message: NewMessage,
  { env = process.env, ...hubOpts }: HubSendOpts & { env?: Env } = {},
): { id: string; queued?: boolean } | null {
  if (!movedBox(dir)) return createMessage(dir, message);
  const now = message.now ?? hubOpts.now ?? Date.now();
  const record = localRecord(dir, { ...message, now });
  const { queued } = settled(sendViaHub(record, null, { ...hubOpts, now, env }), "deliverLocal");
  return { id: record.id, queued };
}

/**
 * Refuses (a MessageError) MESSAGE for the outbox when its text is empty or over MAX_TEXT, it
 * lacks a message's shape, or QUEUED (the outbox's entries for its project) is MAX_QUEUED already.
 */
function checkSend(message: any, queued: number) {
  checkText(message?.text);
  const from = message.from;
  const shaped =
    isText(message.id) &&
    !!message.id &&
    !!from &&
    typeof from === "object" &&
    isText(from.project) &&
    isText(from.machine) &&
    (from.session == null || isText(from.session)) &&
    (message.session == null || isText(message.session)) &&
    isText(message.to) &&
    isText(message.sentAt);
  if (!shaped) throw new MessageError("not a message: it needs id, from, to, text and sentAt");
  if (queued >= MAX_QUEUED)
    throw new MessageError(
      `the outbox for ${message.to} already holds ${queued} messages (at most ${MAX_QUEUED}); the hub hasn't taken them`,
    );
}

/**
 * Drains the outbox DIR (a sync hub call drains synchronously) and says where a message to
 * TO went: sent, or QUEUED while the hub is down. Any other drain failure throws.
 */
function drainLine(
  to: string,
  home: string | null,
  opts: { dir: string } & Record<string, any>,
): Sent | Promise<Sent> {
  const where = `(home: ${home ?? "no home yet"})`;
  const lineOf = (r: DrainResult): Sent =>
    r.sent
      ? { line: `sent to ${to} over the hub ${where}`, queued: false }
      : {
          line: `queued to ${to} in this machine's outbox: the hub isn't answering, and it is sent when it does ${where}`,
          queued: true,
        };
  const r = drain(opts);
  return isThen(r) ? r.then(lineOf) : lineOf(r);
}

// ---- replies and the sender's view (direct-messaging slice 8) ---------------------------

export { RISA_SENDER };

/** A message id: a bare decimal N is `m<N>` (the number `messages` prints), else ID as it is (RISA-3603). */
export const messageId = (id: string | number) => (/^\d+$/.test(String(id)) ? `m${id}` : String(id));

/**
 * The message ID in the caller's mailbox (readerOf's, done ones too) and, where it differs,
 * the caller's own folder (sessionMailbox of RISA_SESSION_NAME: the backlog session's, the
 * tender's, where a reply to its sends is filed), with the folder it is in. Ids are numbered
 * per folder, so an ID in both is refused, naming both, never guessed.
 * BOX (`project` or `own`) reads that folder alone (RISA-2457).
 * Rejects with a MessageError when none or both.
 */
export async function findForReply(
  main: string,
  id: string,
  env: Env,
  box: string | null = null,
): Promise<{ dir: string; message: any }> {
  id = messageId(id);
  if (box != null && !BOXES.includes(box))
    throw new MessageError(`not sent: --box takes ${BOXES.join(" or ")}, not ${box}`);
  const { dir } = readerOf(main, env as NodeJS.ProcessEnv);
  const name = callerSession(main, env) || "";
  const own = isSessionName(name) ? sessionMailbox(main, name, env) : null;
  const split = !!own && resolve(own) !== resolve(dir);
  if (box === "own" && !split)
    throw new MessageError(
      `not sent: this session has no own folder apart from the project mailbox; reply without --box`,
    );
  const dirs = box === "own" ? [own as string] : box === "project" || !split ? [dir] : [dir, own as string];
  const found: { dir: string; message: any }[] = [];
  for (const d of dirs) {
    const message = (await listMessagesHere(d, { done: true })).find((m: any) => m.id === id);
    if (message) found.push({ dir: d, message });
  }
  if (found.length > 1) {
    const said = (m: any) =>
      `from ${m.from?.project ?? "?"}${m.from?.session ? `/${m.from.session}` : ""}: "${String(m.text ?? "").slice(0, 60)}"`;
    throw new MessageError(
      `not sent: ${id} names a message in both the project mailbox (${found[0].dir}, ${said(found[0].message)}) and this session's own folder (${found[1].dir}, ${said(found[1].message)}); name the one with \`${toolCmd.prd} message --reply ${id} --box project|own "<text>"\``,
    );
  }
  if (!found.length)
    throw new MessageError(
      `not sent: no message ${id} in ${box === "own" ? "this session's own folder" : box === "project" ? "the project mailbox" : "this session's mailbox"}`,
    );
  return found[0];
}

/** The folders `--reply --box` names: the project mailbox, or the session's own folder. */
const BOXES = ["project", "own"];

/**
 * Answers the message ID of the caller's mailbox (findForReply) with TEXT; returns the line
 * saying where the reply went. A peer's message: sent to its `from` (its project, its
 * session as the address when that is a session's name, else the project's mailbox) by
 * send, `inReplyTo` the sender's id for it (its store id, else its mailbox id). A console
 * message: a signed row to project `console` with `session` its sender's, `inReplyTo` the
 * console's id, through the outbox. A notice from
 * Risa (`from.session` RISA_SENDER) is refused. The original is marked done only after the
 * send returns (queued in the outbox counts: it is sent when the hub answers); a refused
 * send throws and leaves it undone. A mailbox on the hub that goes down after the send leaves
 * it undone too, and the error says the reply went. Once the reply is in the outbox the original is done,
 * and a drain failing after that throws, saying so; the same reply again drains the queued
 * one rather than sending a second (RISA-2455). BOX (`project` or `own`) names the folder
 * findForReply reads (RISA-2457). SESSION is the replier's, as send's. Its hub calls, the
 * mailbox's and the send's, run in this process (RISA-4482), the send's by HUB when given.
 */
export async function reply({
  main,
  id,
  text,
  box = null,
  session = null,
  env = process.env,
  ...hubOpts
}: Omit<HubSendOpts, "queued"> & {
  main: string;
  id: string;
  text: string;
  box?: string | null;
  session?: string | null;
  env?: Env;
}): Promise<string> {
  id = messageId(id);
  const { dir, message: m } = await findForReply(main, id, env, box);
  if (m.from?.session === RISA_SENDER)
    throw new MessageError(`not sent: ${id} is a notice from Risa itself, and it takes no reply`);
  let marked = false;
  const done = async () => {
    if (marked) return;
    if (!(await listMessagesHere(dir, { done: true })).find((x: any) => x.id === m.id)?.doneAt)
      await markDoneHere(dir, m.id, hubOpts.now);
    marked = true;
  };
  const notMarked = (went: Went) =>
    new MessageError(
      `${went}, but the hub is down and ${id} isn't marked done: don't reply again, run \`${toolCmd.prd} messages --done ${id}\` once it is back`,
    );
  // Once the reply is in the outbox it is durable: the original is done then, and a drain
  // that fails past that point is said, naming the queued reply a retry sends (RISA-2455).
  let queuedReply = false;
  const queued = async () => {
    queuedReply = true;
    await done();
  };
  const outbox = hubOpts.outbox ?? outboxDir(env as NodeJS.ProcessEnv);
  const hub = hubOpts.hub ?? hereHub(env as NodeJS.ProcessEnv);
  const linked = m.via === "console" ? (m.console?.id ?? m.storeId ?? m.id) : (m.storeId ?? m.id);
  // A retry of a reply whose drain failed: the one queued for this original with this text,
  // not yet taken by the hub, is drained, never a second one sent.
  const waiting = entries({ dir: outbox }).find(
    (e: any) => e.inReplyTo === linked && e.text === text && !e.syncedAt,
  );
  // A retry's drainLine answer is its whole object, printed as such (reported, never fixed here).
  let line: Went;
  try {
    if (waiting) {
      await queued();
      line = await drainLine(waiting.to, null, { dir: outbox, ...hubOpts, hub, env });
    } else
      line = await sendReply(main, id, m, text, session, linked, { ...hubOpts, hub, outbox, env, queued });
  } catch (e) {
    if (!queuedReply) throw e;
    if (!marked && unserved(e)) throw notMarked(`the reply to ${id} is queued in this machine's outbox`);
    throw new MessageError(
      `the reply to ${id} is queued in this machine's outbox and ${id} is done, but the outbox's drain failed: ${e instanceof Error ? e.message : String(e)}; the reply is sent at the next drain, or by this same reply again`,
    );
  }
  try {
    await done();
  } catch (e) {
    if (!unserved(e)) throw e;
    throw notMarked(line);
  }
  return `${line}; ${id} done`;
}

/** What reply() says went: send's line, or a retry's drainLine answer. */
type Went = string | { line: string; queued: boolean };

/**
 * Sends reply() TEXT to the message M (ID in its mailbox), linked as LINKED; returns send's
 * line. QUEUED (in OPTS) is called once the reply is in the outbox.
 */
async function sendReply(
  main: string,
  id: string,
  m: any,
  text: string,
  session: string | null,
  linked: string,
  { env, ...hubOpts }: HubSendOpts & { env: Env },
): Promise<string> {
  if (m.via === "console") {
    const facts = gather(main, env, { fetch: false });
    const now = hubOpts.now ?? Date.now();
    const answer = {
      id: newStoreId(facts.machine, now),
      from: { project: facts.self, machine: facts.machine, session },
      to: "console",
      text,
      sentAt: new Date(now).toISOString(),
      session: m.from?.session || "console",
      inReplyTo: linked,
    };
    return (await sendViaHub(answer, null, { ...hubOpts, now, env })).line;
  }
  const project = m.from?.project;
  if (typeof project !== "string" || !project)
    throw new MessageError(`not sent: ${id} names no sending project to reply to`);
  // One of the own project's with no sending session: send would file it as a note to the
  // own project (the backlog's folder, from the coordinator: toBacklog), never to its sender
  // (RISA-2624).
  if (!m.from?.session && project === gather(main, env, { fetch: false }).self)
    throw new MessageError(
      `not sent: ${id} names no sending session; answer it with \`${toolCmd.prd} message ${project} --to <session> "<text>"\``,
    );
  const addressed = m.from?.session;
  const to =
    typeof addressed === "string" && isSessionName(addressed) && !NOT_SESSIONS.has(addressed)
      ? addressed
      : null;
  const sent = await sendResultHere({
    main,
    project,
    text,
    session,
    to,
    inReplyTo: linked,
    env,
    ...hubOpts,
  });
  return sent.line;
}

/** A sent message's row: `shownAt`, when a session was first shown it (a mailbox on the hub only), else null. */
export type SentRow = {
  id: string;
  to: string;
  session: string | null;
  inReplyTo: string | null;
  text: string;
  sentAt: string;
  state: "queued" | "delivered" | "read" | "dropped";
  dropReason: string | null;
  note: string | null;
  shownAt: string | null;
};

/**
 * Why a message queued on the hub for PROJECT isn't picked up, when that can be told here: its
 * home is this machine, or has none, its main checkout is on this machine (this project, or a
 * peer's) and no pickup watcher is live in it (RISA-2567). Else null: a project whose home is
 * another machine waits for that machine's watcher, which this one can't see (RISA-2595).
 */
export function unpickedNote(
  project: string,
  facts: Pick<Facts, "homes" | "machine" | "self" | "peers">,
  main: string,
  live: (main: string) => boolean = watcherLive,
): string | null {
  const home = facts.homes[project]?.machine;
  if (home && home !== facts.machine) return null;
  const there = project === facts.self ? main : facts.peers.find((p) => p.name === project)?.main;
  if (!there || live(there)) return null;
  return `not picked up: ${project}'s pickup watcher isn't running (its dispatcher is stopped)`;
}

/**
 * The caller's sent messages (this project's, from SESSION only when given), oldest first:
 * the hub's rows (messages.sent) by their state, then the outbox's entries the hub doesn't
 * hold, queued. A hub row still queued for a project whose watcher isn't running here carries
 * its `note` (unpickedNote). With the hub down: the outbox's alone, `hubDown` true. The hub is
 * asked in this process (hereHub, RISA-4482) unless HUB is given.
 */
export async function sentList({
  main,
  session = null,
  env = process.env,
  hub,
  log = defaultLog,
  outbox,
  stateDir,
  now,
}: Omit<HubSendOpts, "queued"> & { main: string; session?: string | null; env?: Env }): Promise<{
  rows: SentRow[];
  hubDown: boolean;
}> {
  const facts = gather(main, env, { fetch: false });
  const dir = outbox ?? outboxDir(env);
  const call = hub ?? hereHub(env);
  const r: { down: boolean; result?: any } = await viaHub(
    () => call("messages.sent", { project: facts.self, ...(session ? { session } : {}) }),
    {
      log,
      dir: stateDir ?? dirname(dir),
      now: now ?? Date.now(),
      kind: "messages",
    },
  );
  const row = (
    record: any,
    state: SentRow["state"],
    dropReason: string | null = null,
    note: string | null = null,
    shownAt: string | null = null,
  ): SentRow => ({
    id: record.id,
    to: record.to,
    session: record.session ?? null,
    inReplyTo: record.inReplyTo ?? null,
    text: record.text,
    sentAt: record.sentAt,
    state,
    dropReason,
    note,
    shownAt,
  });
  const held = r.down
    ? []
    : (r.result?.rows ?? []).map((h: any) =>
        row(
          h.record,
          h.state,
          h.dropReason ?? null,
          h.state === "queued" ? unpickedNote(h.record.to, facts, main) : null,
          h.shownAt ?? null,
        ),
      );
  const onHub = new Set(held.map((h: SentRow) => h.id));
  const queued = entries({ dir })
    .filter((e: any) => e.from?.project === facts.self && (!session || e.from?.session === session))
    .filter((e: any) => !onHub.has(e.id))
    .map((e: any) => row(e, "queued"));
  return { rows: [...held, ...queued], hubDown: !!r.down };
}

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

const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
/** The longest console id taken. */
export const MAX_CONSOLE_ID = 200;

/**
 * A console message's signed fields from stdin's text, its shape checked (it is not
 * verified: the reader does that); throws a one-line MessageError.
 */
export function parseConsole(raw: string): {
  id: string;
  to: string;
  text: string;
  sentAt: string;
  sig: string;
} {
  let m: any;
  try {
    m = JSON.parse(raw);
  } catch {
    throw new MessageError("not filed: --console reads one JSON object on stdin, and this is not JSON");
  }
  if (!m || typeof m !== "object" || Array.isArray(m))
    throw new MessageError("not filed: --console reads one JSON object { id, to, text, sentAt, sig }");
  const { id, to, text, sentAt, sig } = m;
  if (typeof id !== "string" || !id || id.length > MAX_CONSOLE_ID)
    throw new MessageError(`not filed: id must be a string of 1 to ${MAX_CONSOLE_ID} characters`);
  if (!isSessionName(to))
    throw new MessageError(`not filed: to must be a session's name (${SESSION_NAME_RULE})`);
  if (typeof text !== "string" || !text.trim()) throw new MessageError("not filed: a message needs its text");
  if (text.length > MAX_TEXT)
    throw new MessageError(
      `not filed: a message is at most ${MAX_TEXT} characters (this one has ${text.length})`,
    );
  if (typeof sentAt !== "string" || !ISO_8601.test(sentAt) || Number.isNaN(Date.parse(sentAt)))
    throw new MessageError("not filed: sentAt must be an ISO 8601 time");
  if (typeof sig !== "string" || !/^[0-9a-f]{64}$/.test(sig))
    throw new MessageError("not filed: sig must be 64 lowercase hex characters");
  return { id, to, text, sentAt, sig };
}

/**
 * Files a console message (stdin's RAW) in DIR, a mailbox of this project's (its own, or
 * with SESSION that session's); returns the one line saying so. A console id already
 * there files nothing. In a moved checkout it is sent to the hub instead (deliverLocal, which
 * takes HUBOPTS), the line saying so. Throws a MessageError for a bad shape.
 */
export function fileConsole(
  dir: string,
  raw: string,
  {
    project,
    machine,
    now,
    session = null,
  }: { project: string; machine: string; now?: number; session?: string | null },
  hubOpts?: Parameters<typeof deliverLocal>[2],
): string {
  const signed = parseConsole(raw);
  const m = deliverLocal(
    dir,
    {
      from: { project, machine, session: "console" },
      to: project,
      text: signed.text,
      via: "console",
      console: signed,
      session,
      now,
    },
    hubOpts,
  );
  if (m?.queued)
    return `queued console message ${signed.id} in this machine's outbox (the hub isn't answering)`;
  if (m?.queued === false) return `sent console message ${signed.id} to the hub`;
  return m
    ? `filed console message ${signed.id} as ${m.id}`
    : `console message ${signed.id} is already in the mailbox: nothing filed`;
}

export type ConsoleTarget =
  | { kind: "backlog" }
  | { kind: "coordinator" }
  | { kind: "session" }
  | { kind: "queue" }
  | { kind: "refused"; why: string };

/** A topic's name from a record's (its `topic`, else the name's: `prd-x`, `plan-x`, `slice-x-2`). */
const topicOf = (name: string, record: { topic?: string } | null): string | null =>
  record?.topic || (/^(?:prd|plan)-(.+)$/.exec(name)?.[1] ?? /^slice-(.+)-\d+$/.exec(name)?.[1] ?? null);

/**
 * Where a console message to the session TO goes. Pure over this machine's records
 * (RECORDS: each by name, with whether it is live) and CLAIMED (whether another machine
 * runs a topic, asked only for an ended record's or a recordless name's).
 */
export function consoleTarget(
  to: string,
  {
    records,
    claimed,
  }: {
    records: Map<string, { record: { topic?: string }; live: boolean }>;
    claimed: (topic: string) => boolean;
  },
): ConsoleTarget {
  if (to === "backlog") return { kind: "backlog" };
  if (to === "coordinator") return { kind: "coordinator" };
  const here = records.get(to);
  if (here?.live) return { kind: "session" };
  if (here) {
    const topic = topicOf(to, here.record);
    if (topic && claimed(topic)) return { kind: "queue" };
    return { kind: "refused", why: `${to} has ended on this machine, and no other machine runs it` };
  }
  const slice = /^slice-(.+)-\d+$/.exec(to);
  if (slice && records.get(`prd-${slice[1]}`)?.live)
    return {
      kind: "refused",
      why: `${to} has no record while prd-${slice[1]} runs here: it is prd-${slice[1]}'s subagent and can't be addressed; send it to prd-${slice[1]}`,
    };
  const topic = topicOf(to, null);
  if (topic && !claimed(topic))
    return {
      kind: "refused",
      why: `${to} has no record on this machine, and no other machine runs ${topic}`,
    };
  return { kind: "queue" };
}

/**
 * The other machine that is PROJECT's home, or null: this one (MACHINE), no home, or no inbox
 * store. The last fetched copy naming another machine is enough (the hub's row goes to whichever
 * machine is the home); any other answer is read again from a fetch, so a home that moved away is
 * seen before anything is filed here (offline: the last copy, as the pickup's homeOf). Homes that
 * can't be read throw a MessageError naming TO.
 */
function roleHome(
  to: string,
  { config, project, machine, env }: { config: Config; project: string; machine: string; env: Env },
): string | null {
  const where = inboxStore(config);
  if (!where) return null;
  try {
    const store = storeFor(where.repo, { env });
    // readMany, not read: a git failure there throws, where read would see no homes file.
    const other = (fetch: boolean) => {
      const { [HOMES_FILE]: text } = store.readMany([HOMES_FILE], { fetch, strict: true });
      const home = homesOf(text)[project]?.machine ?? null;
      return home === machine ? null : home;
    };
    return other(false) ?? other(true);
  } catch (e) {
    throw new MessageError(
      `not filed: ${project}'s home can't be read, so which machine runs its ${to} is unknown: ${lineOf(e)}`,
    );
  }
}

/**
 * Files or queues a console message (stdin's RAW) for the session its `to` names
 * (consoleTarget over MAIN's records; the backlog's and the coordinator's go to the project's
 * home, roleHome); returns the one line saying where it went. Throws a MessageError when refused.
 * The hub options are send's.
 */
export function consoleTo(
  main: string,
  raw: string,
  { env = process.env, ...hubOpts }: Omit<HubSendOpts, "queued"> & { env?: Env } = {},
): string {
  const signed = parseConsole(raw);
  const sessions = join(main, ".loops", ".sessions");
  const now = hubOpts.now ?? Date.now();
  const read = readRecords(sessions);
  const probe = passProbe(read, now);
  const records = new Map(
    read.map(({ name, record }) => [name, { record, live: recordLive(record, { now, probe }) }]),
  );
  let facts: Facts | null = null;
  const factsNow = () => (facts ??= gather(main, env, { fetch: false }));
  const claimed = (topic: string) => {
    const f = factsNow();
    return claimedElsewhere(topic, f.self, f, { env, hub: hubOpts.hub, log: hubOpts.log, now });
  };
  let target: ConsoleTarget;
  try {
    target = consoleTarget(signed.to, { records, claimed });
  } catch (e) {
    if (!(e instanceof ClaimsError)) throw e;
    const why = records.has(signed.to) ? "has ended on this machine" : "has no record on this machine";
    throw new MessageError(
      `not filed: ${signed.to} ${why}, and the fleet claims can't be read to look for it on another: ${e.message}`,
    );
  }
  if (target.kind === "refused") throw new MessageError(`not filed: ${target.why}`);
  /** A hub send to PROJECT's session TO, under ID; HOME is only named in the line. */
  const overHub = (id: string, project: string, machine: string, home: string | null): string => {
    const message = {
      id,
      from: { project, machine, session: "console" },
      to: project,
      text: signed.text,
      sentAt: new Date(now).toISOString(),
      session: signed.to,
      via: "console",
      console: signed,
    };
    return settled(sendViaHub(message, home, { ...hubOpts, now, env }), "consoleTo").line;
  };
  if (target.kind !== "queue") {
    const { config } = loadConfig({ env });
    const self = { project: storeNameOf(config), machine: machineName(env), now: hubOpts.now };
    const file = (dir: string, session: { session?: string } = {}) =>
      `${fileConsole(dir, raw, { ...self, ...session }, { ...hubOpts, env })} for ${signed.to}`;
    if (target.kind === "session") return file(sessionMailbox(main, signed.to, env), { session: signed.to });
    const home = roleHome(signed.to, { ...self, config, env });
    if (home) {
      // The row's id is made from the console's, so the same message again is the same row.
      const line = overHub(localId(self, signed.id), self.project, self.machine, home);
      return `console message ${signed.id} for ${signed.to}, at the project's home: ${line}`;
    }
    return file(target.kind === "backlog" ? backlogMailbox(main) : ownMailbox(main, env));
  }
  // Its session runs on another machine, or nowhere yet: a hub send, filed by whichever
  // machine's pickup runs it.
  const f = factsNow();
  const line = overHub(newStoreId(f.machine, now), f.self, f.machine, f.homes[f.self]?.machine ?? null);
  return `queued console message ${signed.id} for ${signed.to}, for whichever machine runs it: ${line}`;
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

/** The records folder the mailbox's readers test: RISA_SESSIONS_DIR, else the main checkout's. */
const sessionsDirOf = (main: string, env: NodeJS.ProcessEnv): string =>
  env.RISA_SESSIONS_DIR || join(main, ".loops", ".sessions");

/** The sessions a checkout's records never stand for by their `dir` alone: the main checkout's own. */
const MAIN_SESSIONS = new Set(["backlog", "coordinator", "tender"]);

/** PATH resolved through links, or null when it doesn't exist. */
function real(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/**
 * The caller's session (RISA-2624): RISA_SESSION_NAME, else RISA_SESSION, else the one record
 * (MAIN's records folder, sessionsDirOf) whose pid is RISA_SESSION_PID, else the one live
 * record whose `dir` is CWD's checkout top, when
 * exactly one is and it isn't `backlog`, `coordinator` or `tender`; else null. A hotfix
 * session runs without RISA_SESSION_NAME (session.sh sets it only for kinds with hooks), so
 * its sends name it and its reads take its own folder by its worktree. RISA_NO_SESSION set
 * skips the checkout step alone: a process that is no session, e.g. a skeptic run's child,
 * never takes its checkout's session (RISA-3760).
 */
export function callerSession(main: string, env: Env, cwd: string = process.cwd()): string | null {
  const named = env.RISA_SESSION_NAME || env.RISA_SESSION || "";
  if (named) return named;
  const records = readRecords(sessionsDirOf(main, env as NodeJS.ProcessEnv));
  // A tab session's own pid (session.sh's RISA_SESSION_PID) names its record exactly, even
  // once its worktree is gone: a hotfix messages its landing after removing it (RISA-2624).
  const pid = Number(env.RISA_SESSION_PID);
  if (env.RISA_SESSION_PID && Number.isInteger(pid) && pid > 0) {
    const mine = records.filter(
      ({ name, record }) => Number(record?.pid) === pid && !MAIN_SESSIONS.has(name),
    );
    if (mine.length === 1) return mine[0].name;
  }
  if (env.RISA_NO_SESSION) return null;
  const withDir = records.filter((r) => typeof r.record?.dir === "string" && r.record.dir);
  if (!withDir.length) return null;
  // The folder walk, never a git child: a reply reads its session three times (RISA-4482).
  const top = checkoutRoot(cwd);
  const here = top && real(top);
  if (!here) return null;
  const now = Date.now();
  const matches = withDir.filter(({ record }) => {
    if (real(record!.dir as string) !== here) return false;
    return recordLive(record, { now });
  });
  if (matches.length !== 1 || MAIN_SESSIONS.has(matches[0].name)) return null;
  return matches[0].name;
}

/**
 * Whether a tender is live in the records folder DIR: asks.ts tenderLive over its
 * `tender` record alone (one process lookup); unreadable: none.
 */
function tenderLiveIn(dir: string, now: number = Date.now()): boolean {
  try {
    const record = readRecord(dir, "tender");
    if (!record) return false;
    return tenderLive({
      sessions: [{ name: "tender", kind: record.kind, live: recordLive(record, { now }) }],
    });
  } catch {
    return false;
  }
}

/** The report window, in minutes: RISA_REPORT_MIN (0 or more), else REPORT_MIN. */
export function reportMinOf(env: NodeJS.ProcessEnv): number {
  const v = env.RISA_REPORT_MIN;
  const n = v == null || v === "" ? NaN : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : REPORT_MIN;
}

/**
 * The messages LIST leaves to the tender now (messages.ts leftToTender) and those it
 * doesn't. The records are read only when LIST holds an undone report.
 */
export function heldReports(
  list: any[],
  main: string,
  env: NodeJS.ProcessEnv,
  now: number = Date.now(),
): { shown: any[]; held: any[] } {
  const min = reportMinOf(env);
  if (!list.some((m: any) => !m.doneAt && isReport(m.text))) return { shown: list, held: [] };
  const sessions = sessionsDirOf(main, env);
  const coordinator = coordinatorLiveIn(sessions, now);
  const live = { coordinator, tender: coordinator && tenderLiveIn(sessions, now) };
  const shown: any[] = [];
  const held: any[] = [];
  for (const m of list) (leftToTender(m, live, now, min) ? held : shown).push(m);
  return { shown, held };
}

/**
 * The console's rows for the HELD reports (heldReports' `held`, RISA-2903): each one's id,
 * sender (`from`), `sentAt`, age in seconds, holder (the tender) and hand-over time
 * (reportWindowEnd, ISO), when it becomes the coordinator's. Pure.
 */
export const heldRows = (held: any[], reportMin: number, now: number) =>
  held.map((m: any) => ({
    id: m.id,
    from: m.from,
    sentAt: m.sentAt,
    ageSec: Math.max(0, Math.floor((now - Date.parse(m.sentAt)) / 1000)),
    holder: "tender",
    handOverAt: new Date(reportWindowEnd(m, reportMin)).toISOString(),
  }));

/** The plain listing's closing line for N held reports. */
export const heldLine = (n: number): string => `${n} reports with the tender`;

/**
 * The sessions whose mail is the project mailbox's: the backlog session and the coordinator
 * read it, and the tender marks done there the reports it files (sessions/tend.ts).
 */
const PROJECT_READERS = new Set(["backlog", "coordinator", "tender"]);

/**
 * The caller's mailbox, from its session (callerSession): `dir` the one it reads and marks done in
 * (`backlog`, `coordinator`, `tender` or no name: the project mailbox; any other: its own,
 * sessionMailbox), `who` the session a watch stamps shown (its name and its record's
 * `started`; null with no name or no record).
 */
export function readerOf(
  main: string,
  env: NodeJS.ProcessEnv,
  cwd: string = process.cwd(),
): { dir: string; name: string; who: Who | null } {
  const name = callerSession(main, env, cwd) || "";
  const dir = !name || PROJECT_READERS.has(name) ? ownMailbox(main, env) : sessionMailbox(main, name, env);
  const started = name ? readRecord(sessionsDirOf(main, env), name)?.started : null;
  return { dir, name, who: name && started ? { session: name, started } : null };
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
 * daemon's row for it (headless.ts daemonPid) is asked, and a running pid there keeps the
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
    daemon?: typeof daemonPid;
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
    daemon = daemonPid,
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
    line: `messages: this wait was ended by ${signal} at ${new Date(now).toISOString()} (pid ${process.pid}, parent pid ${process.ppid}, session ${session || "none"}): start it again (${toolCmd.prd} messages --wait)`,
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

/** E's message on one line. */
const lineOf = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ");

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
    const script = join(dirname(fileURLToPath(import.meta.url)), "wait-stop.ts");
    const r = spawnSync(process.execPath, [script, ...(opts.orphans ? ["--orphans"] : [])], {
      stdio: "inherit",
    });
    if (r.error) throw r.error;
    process.exit(r.status ?? 1);
  }
  if (opts.move || opts["dry-run"]) {
    if (!opts.move || opts.done != null || opts.json || opts.wait || opts.held)
      fail(`usage: ${toolCmd.prd} messages --move [--dry-run]`);
    const script = join(dirname(fileURLToPath(import.meta.url)), "mailbox-move.ts");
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
  const pass = () => pickupPass({ main, ...(opts.wait ? {} : { hub: hereHub() }) });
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
        `messages: this wait's shell is gone, or it was started detached (\`&\`), so no session wakes on it: it stops, leaving the mail for the session's next wait; keep one \`${toolCmd.prd} messages --wait\` as a background task of the session (run_in_background)`,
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

/**
 * The CLI's `--to` for a send to PROJECT: the given one, else `backlog` for another
 * project's message that isn't a report (RISA-2573: its project mailbox is the coordinator's,
 * and the backlog session reads it only while none is live), else none. send()'s own default stays for programmatic
 * callers (ship notices, the dispatcher's, report --risa).
 */
function cliTo(project: string, text: string, given: unknown): string | null {
  if (given != null) return String(given);
  if (isReport(text)) return null;
  const { config } = loadConfig({ env: process.env });
  return project === storeNameOf(config) || project === config.name ? null : "backlog";
}

/**
 * The hub id a THREAD asks for: ID's `storeId` when ID names a message of the caller's
 * mailbox (project or own folder, done ones too), else ID itself (a hub id).
 */
function threadId(main: string, id: string, env: NodeJS.ProcessEnv): string {
  const { dir } = readerOf(main, env);
  const name = callerSession(main, env) || "";
  const own = isSessionName(name) ? sessionMailbox(main, name, env) : null;
  for (const d of [dir, ...(own && resolve(own) !== resolve(dir) ? [own] : [])]) {
    const m = listMessages(d, { done: true }).find((x: any) => x.id === id);
    if (m) return m.storeId ?? m.id;
  }
  return id;
}

/**
 * The conversation holding ID (a mailbox id or a hub id) from the hub (messages.thread), as
 * lines: `first message <id> is not on the hub` when its first is gone, then one per row,
 * oldest first (time, `<project>/<session>` on its machine, to, reply to, text). The hub
 * down, or no row for ID, rejects with a MessageError naming it.
 */
export async function threadLines({
  main,
  id,
  env = process.env,
  hub,
  log = defaultLog,
  stateDir,
  now,
}: {
  main: string;
  id: string;
  env?: Env;
  hub?: HubCall;
  log?: (line: string) => void;
  stateDir?: string;
  now?: number;
}): Promise<string> {
  const hubId = threadId(main, id, env as NodeJS.ProcessEnv);
  const call = hub ?? defaultHub(env);
  const r: { down: boolean; result?: any } = await viaHub(() => call("messages.thread", { id: hubId }), {
    log,
    dir: stateDir ?? dirname(outboxDir(env)),
    now: now ?? Date.now(),
    kind: "messages",
  });
  if (r.down)
    throw new MessageError(`the hub is down: a thread is read from the hub, and ${id} can't be read now`);
  const { rows, missing } = r.result;
  if (!rows.length) throw new MessageError(`no message ${hubId} on the hub`);
  const lines: string[] = missing ? [`first message ${missing} is not on the hub`] : [];
  for (const { record: m } of rows) {
    const from = `${m.from?.project ?? "?"}${m.from?.session ? `/${m.from.session}` : ""}${m.from?.machine ? ` on ${m.from.machine}` : ""}`;
    lines.push(
      `${m.sentAt}  ${from}  to ${m.to}${m.session ? `/${m.session}` : ""}${m.inReplyTo ? `  reply to ${m.inReplyTo}` : ""}  ${m.text}`,
    );
  }
  return lines.join("\n");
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
