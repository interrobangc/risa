// The facts a message's address, a reply and a console's send are decided from (messaging's SendFacts
// and ConsoleFacts), gathered here: the sessions' records and heartbeats, the projects' checkouts,
// the fleet's claims and leads, the backlog's topics, the roles' names. Which mailbox a caller reads
// is here too.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { CONFIG_NAME, configIn, inboxStore, loadConfig, storeNameOf } from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { leadsNow, leadsUnready, repoPeers, seatsNow } from "../fleet/door.ts";
import {
  STANDING,
  readerOf as rowReaderOf,
  ownMailbox,
  sessionMailbox,
  topicInName,
} from "../messaging/door.ts";
import type {
  AddressFacts,
  Caller,
  ConsoleFacts,
  Held,
  Leader,
  Naming,
  Reader,
  RouteFacts,
  SendFacts,
  Who,
} from "../messaging/door.ts";
import { can } from "../providers/door.ts";
import { nameOf, readName, topicOfName } from "../roles/door.ts";
import {
  areaOf,
  CAPTAIN_SESSION,
  callerSession,
  coordinatorLiveIn,
  holdersWatch,
  readRecord,
  restartLine,
  idleDownTopics,
  roleUp,
  rotatingNow,
  sessionFacts,
  sessionsDirFor,
  sessionsDirOf,
  sliceIdle,
  leadOf as areaLeadOf,
} from "../sessions/door.ts";
import type { HoldersWatch, SessionRecord } from "../sessions/door.ts";
import { isSessionName } from "../shared/session-name.ts";
import { projectEnv } from "./report-once.ts";
import { sharedOf } from "./shared-facts.ts";
import { hubConfigured } from "../store/live-backend.ts";
import { StoreError } from "../store/private-store-read.ts";
import { findStoreRepo, storeFor, storeProjects } from "../store/private-store-write.ts";
import { isReport, reportMinOf, reportWindowEnd } from "../attention/door.ts";
import { presentIn, sessionsOnHub } from "./main-chat-live.ts";
import { heldHere, leadsOpen } from "./pickup-facts.ts";

// What only a send or a wait asks for loads on its call: a listing of the mail (`messages`, `messages
// --held`) is mostly the time its modules take to load (RISA-5323).
const require = createRequire(import.meta.url);
const backlog = (): typeof import("../../backlog/door.ts") => require("../../backlog/door.ts");
const jobs = (): typeof import("../jobs/door.ts") => require("../jobs/door.ts");
const scheduling = (): typeof import("../scheduling/door.ts") => require("../scheduling/door.ts");

type Config = Record<string, any>;
type Env = Record<string, string | undefined>;
type Store = ReturnType<typeof storeFor>;
type ClaimOpts = {
  env: Env;
  hub?: (op: string, args?: any) => any;
  log?: (line: string) => void;
  now: number;
};
/** This checkout: its config and store name, the machine, and the store its project uses (null: none), looked for once asked. */
type Here = { config: Config; self: string; machine: string; store: () => Store | null };

/** The roles' names for a topic's sessions. */
const naming: Naming = {
  topicOf: topicOfName,
  orchestratorOf: (topic) => nameOf("prd", topic),
};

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
  sessionFacts(sessionsDirOf(main)).seats.some((s) => s.kind === "backlog");

/**
 * The store's part of a send's facts (the fetch first when FETCH): the store's project names
 * (null: no store).
 */
function storeFacts(store: Store | null, fetch: boolean): Pick<RouteFacts, "storeProjects"> {
  if (!store) return { storeProjects: null };
  return { storeProjects: [...new Set(store.files({ fetch }).map(stem))] };
}

/** This checkout as ENV's config names it. */
function hereOf(env: Env): Here {
  const { config } = loadConfig({ env });
  let store: Store | null | undefined;
  const find = () => {
    const repo = storeRepoFor(config, env);
    return repo ? storeFor(repo, { env }) : null;
  };
  return {
    config,
    self: storeNameOf(config),
    machine: machineName(env),
    store: () => (store === undefined ? (store = find()) : store),
  };
}

/**
 * What a send from MAIN is routed by, from the store's last fetched copy (no network): a send fetches
 * only when that copy refuses its project (RISA-2598: the fetch was half a send's time).
 */
const routesOf = (here: Here, main: string, env: Env): RouteFacts => ({
  self: here.self,
  configName: here.config.name,
  machine: here.machine,
  peers: repoPeers(main, env).map((p) => ({
    name: p.name,
    configName: p.configName,
    main: p.main,
    inbox: p.store,
    backlog: hasBacklog(p.main),
  })),
  own: { main, backlog: hasBacklog(main) },
  ...storeFacts(here.store(), false),
});

/**
 * The machine whose running claim on the hub (claimsNow) holds TOPIC of PROJECT, or null:
 * the one reader of "which machine runs this topic" for an address (sendFacts), the console's route
 * (consoleFacts) and a send's line. A stale claim still names its holder: a running claim is never taken
 * over, so its mail is that machine's. No store: null. LIVE: it throws while the hub can't be reached, where
 * else it answers by this machine's own claims as they were.
 */
export function holderOf(
  topic: string,
  project: string,
  { store: find, machine }: Pick<Here, "store" | "machine">,
  { env, hub, log, live }: Omit<ClaimOpts, "now"> & { live?: boolean },
): string | null {
  const store = find();
  if (!store) return null;
  const { claims } = scheduling().claimsNow({ store, env, machine, hub, log, live });
  const claim = claims.find((c: any) => c.project === project && c.topic === topic && c.state === "running");
  return claim?.machine ?? null;
}

/**
 * The request of PROJECT's open lead NAME; null: none is open, or only one opened after AT (null: any will do);
 * undefined: NAME is no lead's. Throws when the leads can't be read.
 */
function openRequest(
  project: string,
  name: string,
  at: string | null,
  { env, hub, log }: Omit<ClaimOpts, "now">,
): string | null | undefined {
  const area = areaOf(name);
  if (area === null) return undefined;
  const lead = areaLeadOf(project, area, { env: env as NodeJS.ProcessEnv, hub, log });
  const later = lead && at !== null && Date.parse(lead.openedAt) > Date.parse(at);
  return !lead || later ? null : lead.request;
}

/** Whether a machine other than this one holds TOPIC of PROJECT (holderOf). */
const heldElsewhere = (topic: string, project: string, here: Here, opts: ClaimOpts): boolean => {
  const holder = holderOf(topic, project, here, opts);
  return holder !== null && holder !== here.machine;
};

/** E in one line, as the reason a lead isn't known. */
const unreadBy = (e: unknown): Leader => ({
  lead: null,
  unread: (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").trim(),
});

/** Whether leases are in use: the project has a store, and this machine a hub. Throws when the store can't be told. */
const leased = ({ store }: Pick<Here, "store">, { env, hub }: Pick<ClaimOpts, "env" | "hub">): boolean =>
  !!store() && Boolean(hub || hubConfigured(env as NodeJS.ProcessEnv));

/** Who leads PROJECT (fleet's lease): nobody with no store or no hub, where no lease is in use. Never throws. */
function leadFor(project: string, here: Here, { env, hub, log }: Omit<ClaimOpts, "now">): Leader {
  try {
    if (!leased(here, { env, hub })) return { lead: null };
    return { lead: leadsNow({ store: here.store(), env, hub, log })[project]?.machine ?? null };
  } catch (e) {
    // fallback: the send goes on, its line saying the lead isn't known
    return unreadBy(e);
  }
}

type SeatSeen = { role: string; machine: string | null; lapsed: boolean };
/**
 * The machine whose seat, of SEATS, takes the mail for SESSION (null: nobody is named), as deliver-here.ts has it: its
 * role's, or for nobody the first of the coordinator's and the backlog chat's that beats; null: none says. Pure.
 */
function seatedOn(seats: readonly SeatSeen[], session: string | null): string | null {
  const at = (role: string) => seats.find((s) => s.role === role && s.machine !== null);
  if (session !== null) return at(session)?.machine ?? null;
  return ["coordinator", "backlog"].map(at).find((s) => s && !s.lapsed)?.machine ?? null;
}

/** Whether mail for SESSION (null: nobody is named) goes by a seat. */
const bySeat = (session: string | null): boolean =>
  session === null || session === "tender" || STANDING.has(session);

/** Who reads the mail of PROJECT for SESSION, one that goes by a seat: whoever sits there, else the lead. Never throws. */
function seatReader(
  project: string,
  session: string | null,
  here: Here,
  given: Omit<ClaimOpts, "now">,
): Reader {
  try {
    if (!leased(here, given)) return { lead: null };
    const r = seatsNow(project, given);
    if ("unknown" in r && !r.none) return unreadBy(r.unknown);
    const holder = "seats" in r ? seatedOn(r.seats, session) : null;
    if (holder) return { holder };
  } catch (e) {
    // fallback: the send goes on, its line saying the reader isn't known
    return unreadBy(e);
  }
  return leadFor(project, here, given);
}

/**
 * What an address in the project whose main checkout is MAIN (OWN: this project's, so
 * RISA_SESSIONS_DIR counts) is resolved from: the names of its live records, its registry topics (as
 * commands/cost-facts.ts registryTopics reads them, by its own config; a read error thrown), and
 * ENDED: a headless slice record's restart command (`<tool> slice <topic> <n> --restart`)
 * while that record isn't live (its `ended` set or its pid gone: the watch's reading), else null.
 * IDLE (RISA-3762): a live headless slice record's idle start (sliceIdle) and its restart
 * command, else null; null too for one that takes posted mail (an `inboxSocket`, or a Codex
 * record: a live one is its driver's, offload-last-hop-4).
 */
export function addressFacts(
  main: string,
  own: boolean,
  env: Env,
): Omit<AddressFacts, "elsewhere" | "openLead"> {
  const sessions = own ? sessionsDirFor(main, env) : sessionsDirOf(main);
  const facts = sessionFacts(sessions);
  const live = new Set(facts.seats.filter((s) => s.live).map((s) => s.name));
  const headlessSlice = (name: string, live: boolean) => {
    const seat = facts.seats.find((x) => x.name === name && x.live === live);
    const record = facts.recordOf(name);
    const slice = readName(name);
    return record && seat?.headless && slice?.kind === "slice"
      ? { record, restart: restartLine(seat.topic || (slice.topic ?? ""), slice.n ?? "") }
      : null;
  };
  const ended = (name: string) => headlessSlice(name, false)?.restart ?? null;
  const idle = (name: string) => {
    const s = headlessSlice(name, true);
    // Mail reaches it unread, idle or not (offload-last-hop-4): posted into its recorded inbox
    // socket by the sweep, or steered into a live session.
    const reached = s && (s.record.inboxSocket || can(s.record, "liveInput"));
    const quiet = s && !reached && sliceIdle(sessions, name, s.record);
    return quiet ? { since: quiet.since, restart: s.restart } : null;
  };
  const topics = () => {
    const { config } = loadConfig({ path: configIn(main) ?? join(main, CONFIG_NAME), env });
    return new Set<string>(
      backlog()
        .readBacklog(config, main, { env })
        .topics()
        .map((r) => r.topic),
    );
  };
  return { live, topics, ended, idle };
}

/**
 * Whether a send to the own project goes to the backlog session's own folder: the main
 * backlog session is live, on any machine, and the sender is the live coordinator (RISA_SESSION_NAME
 * `coordinator`, its record live) or belongs to the backlog session (backlogOwned), all
 * in MAIN's records (RISA_SESSIONS_DIR, else its own).
 */
function toBacklog(main: string, env: Env): boolean {
  const sessions = sessionsDirFor(main, env);
  const mine =
    env.RISA_SESSION_NAME === "coordinator" ? coordinatorLiveIn(sessions) : backlogOwned(sessions, env);
  return mine && roleUp(CAPTAIN_SESSION, main, { dir: sessions, env });
}

/**
 * Whether the sender belongs to the backlog session (RISA-2211): it runs in a job
 * (RISA_JOB_ID, its record in RISA_JOBS_DIR) whose owner is `backlog` (shared/checkout.ts
 * callerOwner: a side session the backlog session started, or one of its jobs), or it is
 * a backlog task session (its record in SESSIONS of kind backlog with role task, the
 * session a `session request task` opens).
 */
function backlogOwned(sessions: string, env: Env): boolean {
  if (env.RISA_JOB_ID && env.RISA_JOBS_DIR) {
    if (jobs().readRecord({ env, cwd: process.cwd() }, env.RISA_JOB_ID)?.owner === "backlog") return true;
  }
  const name = env.RISA_SESSION_NAME;
  if (!name || name === "backlog" || !isSessionName(name)) return false;
  const record = readRecord(sessions, name);
  return record?.kind === "backlog" && record?.role === "task";
}

/** Whether the session NAMED is among those LISTED live; a name or a list that can't be read knows of none. */
function isPresent(named: () => string, listed: () => { session: string }[]): boolean {
  try {
    const name = named();
    return listed().some((s) => s.session === name);
  } catch {
    // fallback: the send's line says it waits for one, as where none is known
    return false;
  }
}

/**
 * A send's reader asked of CALL, the send's own hub call in this process (no child: RISA-4461): TOPIC's holder
 * by the claims, else for mail that goes by a SEAT whoever sits there, else PROJECT's lead by the leases, with whether the session STANDING names is up (null: the row is for no such one). A failure is the lead not known, and why.
 */
async function readerHere(
  project: string,
  topic: string | null,
  standing: (() => string) | null,
  seat: { of: () => string | null } | null,
  here: () => Here,
  call: (op: string, args?: any) => any,
  given: Pick<ClaimOpts, "env" | "hub">,
): Promise<Reader> {
  try {
    if (!leased(here(), given)) return { lead: null };
    if (topic) {
      const { claims = [] } = (await call("claims.list", null)) ?? {};
      const holder = claims.find(
        (c: any) => c.project === project && c.topic === topic && c.state === "running",
      )?.machine;
      if (holder) return { holder };
    }
    const seated = seat ? await call("seats.list", { project }) : null;
    // A hub from before the seats, or one no seat says it for: the lead.
    const sitter = seat && seated?.ready === true ? seatedOn(seated.seats, seat.of()) : null;
    const leadNow = async () => {
      const listed = await call("leads.list", { project });
      const unready = leadsUnready(listed);
      if (unready !== null) throw new Error(unready);
      return { lead: (listed.leads[0]?.machine ?? null) as string | null };
    };
    const who: Reader = sitter ? { holder: sitter } : await leadNow();
    if (!standing) return who;
    // Its own failure leaves the reader known.
    const present = await (async () => call("facts.list", { kind: "presence" }))().catch(() => null);
    return { ...who, up: isPresent(standing, () => presentIn(project, present)) };
  } catch (e) {
    // fallback: the send goes on, its line saying the reader isn't known
    return unreadBy(e);
  }
}

/** The facts a send, a reply and the sent list from MAIN take, each read once it is needed; HUB, LOG and NOW are the claims'. */
export function sendFacts(
  main: string,
  { env = process.env, now = Date.now(), hub, log }: Partial<ClaimOpts> = {},
): SendFacts {
  let known: Here | null = null;
  const here = () => (known ??= hereOf(env));
  let copy: RouteFacts | null = null;
  const routes = () => (copy ??= routesOf(here(), main, env));
  /** The standing session that reads a row for SESSION of PROJECT: a shared project's coordinator reads its backlog's, by the checkout here if there is one. */
  const takenBy = (project: string, session: string): string => {
    const own = project === here().self;
    const there = own ? main : routes().peers.find((p) => p.name === project)?.main;
    // Another project is asked under its own folders, never this session's.
    const its = () => (own || there === undefined ? env : projectEnv(there, env as NodeJS.ProcessEnv));
    const shared = session === "backlog" && there !== undefined && sharedOf(there, its()).on;
    return rowReaderOf({ session }, { shared }) ?? session;
  };
  return {
    ...naming,
    routes,
    refetched: () => ({ ...routes(), ...storeFacts(here().store(), true) }),
    address: (there, project) => {
      // Asked of the hub once for an address and its warning. A hotfix's claim is `fixes-urgent`'s, not its own
      // name's, so a name with no topic is looked for among the sessions the machines list there (RISA-6036).
      let away: Set<string> | null = null;
      const listedAway = () =>
        (away ??= new Set(
          (leased(here(), { env, hub }) ? sessionsOnHub(project, { env: env as NodeJS.ProcessEnv, hub }) : [])
            .filter(({ machine }) => machine !== here().machine)
            .map(({ session }) => session),
        ));
      return {
        ...addressFacts(there, project === here().self, env),
        elsewhere: (name) => {
          const topic = topicInName(name, naming);
          return topic
            ? heldElsewhere(topic, project, here(), { env, hub, log, now })
            : listedAway().has(name);
        },
        openLead: (name) => leadsOpen(project, env, { hub, log })(name) !== false,
      };
    },
    renamed: (there, project, name) => {
      const own = topicOfName(name, "backlog");
      if (!own || name !== nameOf("backlog", own)) return null;
      const now = nameOf("researcher", own);
      const dir = project === here().self ? sessionsDirFor(there, env) : sessionsDirOf(there);
      const { seats, recordOf } = sessionFacts(dir, { names: [name, now] });
      // One handing over has ended for a moment, and its fresh session reads its mail.
      const up = (n: string) =>
        seats.some((s) => s.name === n && s.live) || rotatingNow(dir, n, recordOf(n) as SessionRecord | null);
      if (up(name) || !up(now)) return null;
      // Its record says whose the old name was: a plain extra backlog session's was never this researcher. The
      // tidy drops an ended one's within the hour.
      const was = recordOf(name);
      return !was || was.role === "researcher" ? now : null;
    },
    defaultTo: (text) => (!isReport(text) && toBacklog(main, env) ? "backlog" : null),
    leadRequest: (project, name, at) => openRequest(project, name, at, { env, hub, log }),
    chatOf: (session) => {
      if (session !== "coordinator" && areaOf(session) === null) return null;
      const shared = sharedOf(main, env);
      return shared.on ? shared.main : null;
    },
    reader: (project, session, inProcess) => {
      const topic = session ? (topicOfName(session, "prd") ?? topicOfName(session, "plan")) : null;
      const asks = session !== null && STANDING.has(session) ? () => takenBy(project, session) : null;
      const seat = bySeat(session) ? { of: () => (asks ? asks() : session) } : null;
      if (inProcess) return readerHere(project, topic, asks, seat, here, inProcess, { env, hub });
      try {
        const asked = topic && leased(here(), { env, hub });
        const holder = asked ? holderOf(topic, project, here(), { env, hub, log, live: true }) : null;
        if (holder) return { holder };
      } catch (e) {
        // fallback: no holder is known, so who reads it isn't, whoever leads
        return unreadBy(e);
      }
      const given = { env, hub, log };
      const leader = seat ? seatReader(project, seat.of(), here(), given) : leadFor(project, here(), given);
      // With no lease in use there is no hub to ask, and an unread reader says so itself.
      if (!asks || "unread" in leader || !leased(here(), { env, hub })) return leader;
      const listed = () => sessionsOnHub(project, { env: env as NodeJS.ProcessEnv, hub });
      return { ...leader, up: isPresent(asks, listed) };
    },
  };
}

/** The facts a console's send in MAIN takes; HUB, LOG and NOW are the claims'. */
export function consoleFacts(
  main: string,
  { env = process.env, now = Date.now(), hub, log }: Partial<ClaimOpts> = {},
): ConsoleFacts {
  let known: Here | null = null;
  const here = () => (known ??= hereOf(env));
  return {
    ...naming,
    main,
    self: () => ({ project: here().self, machine: here().machine }),
    record: (name) => {
      const dir = sessionsDirOf(main);
      const [seat] = sessionFacts(dir, { now, names: [name] }).seats;
      if (!seat) return undefined;
      const idle = !seat.live && idleDownTopics(dir, dirname(dir), undefined, [name]).length > 0;
      return { topic: seat.topic || null, live: seat.live, idle };
    },
    claimed: (topic) => heldElsewhere(topic, here().self, here(), { env, hub, log, now }),
    reader: (name) => seatReader(here().self, name, here(), { env, hub, log }),
    leadRequest: (name) => openRequest(here().self, name, null, { env, hub, log }),
  };
}

/**
 * The CLI's `--to` for a send to PROJECT: the given one, else `backlog` for another
 * project's message that isn't a report (RISA-2573: its project mailbox is the coordinator's,
 * and the backlog session reads it only while none is live), else none. a send with none given by a program (ship
 * notices, the dispatcher's, report --risa) keeps its own default.
 */
export function cliTo(project: string, text: string, given: unknown): string | null {
  if (given != null) return String(given);
  if (isReport(text)) return null;
  const { config } = loadConfig({ env: process.env });
  return project === storeNameOf(config) || project === config.name ? null : "backlog";
}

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
  const started = name ? readRecord(sessionsDirFor(main, env), name)?.started : null;
  return { dir, name, who: name && started ? { session: name, started } : null };
}

/** The caller of a reply or a thread (messaging's Caller), by its session (callerSession). */
export function callerOf(main: string, env: NodeJS.ProcessEnv): Caller {
  const { dir, name } = readerOf(main, env);
  return { dir, folder: isSessionName(name) ? sessionMailbox(main, name, env) : null };
}

/**
 * Whether the caller is the main backlog session: RISA_SESSION_NAME `backlog` and its
 * record of kind `backlog`. WAITING: a wait, which may begin before that record is written
 * (waited-session.ts RECORD_WAIT_MS), so none yet counts too: else it would never read the session's own folder.
 */
export function isMainBacklog(main: string, env: NodeJS.ProcessEnv, waiting = false): boolean {
  if (env.RISA_SESSION_NAME !== "backlog") return false;
  const record = readRecord(sessionsDirFor(main, env), "backlog");
  return record ? record.kind === "backlog" : waiting;
}

/**
 * The caller's reader test: for the coordinator, a check of whether it is the mailbox's
 * reader now (its record live by HOLDERS, the wait's: the hook's rule); for any other caller
 * null (it reads always; messages() gives the main backlog session its own).
 */
export function readerTest(
  main: string,
  env: NodeJS.ProcessEnv,
  holders: HoldersWatch = holdersWatch(),
): (() => boolean) | null {
  if (env.RISA_SESSION_NAME !== "coordinator") return null;
  const sessions = sessionsDirFor(main, env);
  return () => holders.coordinator(sessions);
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

/**
 * What of a list is held from the caller, in MAIN's checkout: the reports left to the tender
 * (pickup-facts.ts heldHere), until the first one's window ends.
 */
export function heldOf(
  main: string,
  env: NodeJS.ProcessEnv,
  holders: HoldersWatch = holdersWatch(),
): (list: any[], now: number) => Held {
  const min = reportMinOf(env);
  return (list, now) => {
    const { shown, held } = heldHere(list, main, env, now, holders);
    return { shown, held, until: held.length ? Math.min(...held.map((m) => reportWindowEnd(m, min))) : null };
  };
}
