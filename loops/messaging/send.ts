// A send (PAGE.md): its address resolved from the facts handed in (SendFacts), the message signed into
// this machine's outbox, and the outbox drained to the hub. The hub down, it stays queued there. A
// drop into a mailbox of this machine (deliverLocal) is a file, or the same signed row where the
// mailboxes are on the hub.
import { dirname } from "node:path";
import { toolCmd } from "../config/config.ts";
import { hereHub } from "../store/live-backend.ts";
import { seatLaunchOf } from "../store/seat-launch.ts";
import {
  EndedSliceError,
  checkTo,
  notLiveWarning,
  orchestratorIn,
  openLeadOf,
  resolveTo,
} from "./address.ts";
import type { AddressFacts, Naming } from "./address.ts";
import { STANDING } from "./deliver-here.ts";
import { machineKey, signEnvelope } from "./envelope.ts";
import {
  MAX_QUEUED,
  MessageError,
  checkText,
  createMessage,
  isText,
  localId,
  localRecord,
  movedBox,
  sessionMailbox,
} from "./messages.ts";
import type { NewMessage } from "./messages.ts";
import { drain, entries, outboxDir, publishKey, putAgain, toldAside } from "./outbox.ts";
import type { DrainResult } from "./outbox.ts";
import { routeFor, storeNameFor } from "./route.ts";
import type { RouteFacts } from "./route.ts";

export type Env = Record<string, string | undefined>;
export type HubCall = (op: string, args?: any) => any;
/** The hub call, logger, outbox folder, state folder and clock a drain takes. */
export type HubOpts = {
  hub?: HubCall;
  log?: (line: string) => void;
  outbox?: string;
  stateDir?: string;
  now?: number;
};
/** A send's; QUEUED is called once the message is in the outbox, a promise of it awaited before the drain (RISA-2455). */
type SendOpts = HubOpts & { queued?: () => void | Promise<void> };

/** What a send is told of the world, each function called only once it is needed. */
export type SendFacts = Naming & {
  /** What the route is decided over, from the last copy fetched. */
  routes: () => RouteFacts;
  /** The same after a fetch, called only when the first copy refuses the project (RISA-2598). */
  refetched: () => RouteFacts;
  /** What an address is resolved from in PROJECT, whose main checkout on this machine is MAIN. */
  address: (main: string, project: string) => AddressFacts;
  /**
   * The session up here, live or handing over, that NAME of PROJECT, whose main checkout on this machine is MAIN,
   * may go by now: a researcher asked for anew was a `backlog-<name>` before researchers had names of their own
   * (RISA-5749); else null.
   */
  renamed: (main: string, project: string, name: string) => string | null;
  /** The session a send of TEXT to this own project goes to when it names none; null: the project's mailbox. */
  defaultTo: (text: string) => string | null;
  /**
   * The request of the open lead NAME of PROJECT, which a message to it carries; null: that lead is closed, one opened
   * after AT, the time of the message a reply answers, being another; undefined: NAME is no lead's. Throws when that
   * can't be read.
   */
  leadRequest: (project: string, name: string, at: string | null) => string | null | undefined;
  /**
   * The project whose backlog session is this own project's too, for a message SESSION sends; null: it has its own, or
   * SESSION's mail to it may go by the coordinator. Its own old chat, while that closes, isn't written to either: it may
   * end before it reads. Asked of a send to `backlog`, which in such a project goes to its coordinator: the
   * coordinator's own would come back to it unseen, and a lead's would never reach the user.
   */
  chatOf: (session: string) => string | null;
  /**
   * Who reads a row for SESSION (null: none named) of PROJECT, for the send's line: the machine whose claim
   * holds its topic, else the project's lead. Never throws. HERE: the
   * send's hub call when it runs in this process (sendResultHere), so naming the reader starts no child
   * (RISA-4461); the answer may then be a promise. A standing session listed live anywhere is said (`up`).
   */
  reader: (project: string, session: string | null, here?: HubCall) => Reader | Promise<Reader>;
};

/** Who leads a project: null: nobody yet; UNREAD: why that can't be told, in one line. */
export type Leader = { lead: string | null; unread?: string };

/** Who reads a sent row: the holder of its topic or of its role's seat, else the project's lead. UP: the standing session it is for is listed live on some machine. */
export type Reader = ({ holder: string } | Leader) & { up?: boolean };

/** READER in a send's line. */
export const readerWords = (r: Reader): string =>
  "holder" in r
    ? `holder: ${r.holder}`
    : `lead: ${r.lead ?? (r.unread === undefined ? "none yet" : `not known: ${r.unread}`)}`;

/** Who reads a message, in words for its line: once it is on the hub, and while it waits in the outbox. */
type Where = { sent: string; queued: string };

/** WHERE for a row for SESSION: on the hub, a standing session's waits for a machine where one is live, said unless READER knows of one. */
const whereRead = (session: string | null, reader: Reader): Where => {
  const queued = readerWords(reader);
  if (session === null || !STANDING.has(session) || ("up" in reader && reader.up))
    return { sent: queued, queued };
  return { sent: `it waits there until a machine where the ${session} session is live takes it`, queued };
};

export type SendArgs = SendOpts & {
  /** The project's store name, or its config's name (RISA-1815, RISA-2429). */
  project: string;
  text: string;
  /** The sender's session. */
  session?: string | null;
  /** The address in PROJECT. */
  to?: string | null;
  inReplyTo?: string | null;
  /** When the message a reply answers was sent. */
  askedAt?: string | null;
  /** The machine TO wrote from, for a reply; null: not known. This machine's records say nothing of another's session. */
  toMachine?: string | null;
  /** TO is resolved, and refused when nothing answers to it; else only its form is checked. */
  resolve?: boolean;
  /** The sender's own id for it: sent again under it, it is the same message (localId). */
  storeId?: string | null;
  /** STOREID is the same on whichever machine sends it, as one a next lead sends again: its row's id names no machine. */
  anyMachine?: boolean;
  env?: Env;
};

/**
 * Where a send went: the LINE saying so, READER (the machine that reads it: its topic's holder, else the project's lead),
 * QUEUED, true when it waits in the outbox for a hub that can't serve (RISA-2879), and a WARNING when
 * the session it names sits idle and mail doesn't wake it (RISA-3762), else null.
 */
export type SendResult = {
  line: string;
  route: "outbox";
  reader: Reader;
  queued: boolean;
  warning: string | null;
};

/** A message for the outbox. */
type OutMessage = {
  id: string;
  from: { project: string; machine: string; session?: string | null };
  to: string;
  text: string;
  sentAt: string;
} & Record<string, any>;

/** Whether V is a promise (a hub call run in this process answers one). */
const isThen = <T>(v: T | Promise<T>): v is Promise<T> => typeof (v as any)?.then === "function";

/** V, which a synchronous hub's call makes no promise; WHO names the caller if it is one. */
export function settled<T>(v: T | Promise<T>, who: string): T {
  if (isThen(v)) throw new Error(`${who}: a hub call returned a promise; use the async send`);
  return v;
}

/** Sends one message, its hub calls children of this process. Throws a MessageError when refused. */
export const sendResult = (args: SendArgs, facts: SendFacts): SendResult =>
  settled(sendWork(args, facts), "sendResult");

/** sendResult's line alone. */
export const send = (args: SendArgs, facts: SendFacts): string => sendResult(args, facts).line;

/** sendResult with its hub calls in this process (RISA-4461), unless HUB is given. */
export const sendResultHere = async (args: SendArgs, facts: SendFacts): Promise<SendResult> =>
  sendWork(args, facts, args.hub ?? hereHub(args.env ?? process.env), true);

/** The send. SENDHUB makes its hub calls in place of HUB; with one that answers promises the result is one. */
function sendWork(
  {
    project: named,
    text,
    session = null,
    to = null,
    inReplyTo = null,
    askedAt = null,
    toMachine = null,
    resolve = false,
    storeId = null,
    anyMachine = false,
    env = process.env,
    ...hubOpts
  }: SendArgs,
  facts: SendFacts,
  sendHub: HubCall | undefined = hubOpts.hub,
  inProcess = false,
): SendResult | Promise<SendResult> {
  if (resolve && to != null) to = orchestratorIn(to, facts);
  if (to != null) checkTo(to);
  const { routes, project, route } = routeOf(named, facts);
  if (route.kind === "refused") throw new MessageError(`not sent: ${route.why}`);
  const from = { project: routes.self, machine: routes.machine, session };
  // A reply too, which resolves nothing: kept for a name nobody reads any more it would be dropped unread. Never
  // sent on by itself, as the row would reach any machine's session of the new name.
  const recorded = route.kind === "local" && (toMachine === null || toMachine === routes.machine);
  const goesBy = to != null && recorded ? facts.renamed(route.main, project, to) : null;
  // A topic of that name is what a bare address means (resolveTo); topics that can't be read leave the refusal.
  // Read once, for the refusal below and for resolveTo.
  let there: AddressFacts | null = null;
  const addressIn = (main: string): AddressFacts => {
    if (there) return there;
    const read = facts.address(main, project);
    let known: ReadonlySet<string> | null = null;
    return (there = { ...read, topics: () => (known ??= read.topics()) });
  };
  if (goesBy && route.kind === "local") {
    const named = resolve ? topicNamed(to!, addressIn(route.main)) : { is: false };
    if (!named.is)
      throw new MessageError(
        `not sent: no session ${to} is up here${named.unread ? `, and whether a topic is called that can't be read (${named.unread})` : ""}. If it was the researcher now called ${goesBy}, which is up, write to that: \`${toolCmd.prd} message ${project} --to ${goesBy} "<text>"\`. If it was an extra backlog session, it has ended and nothing reads its mail`,
      );
  }
  let warning: string | null = null;
  if (resolve && to != null && route.kind === "local") {
    const address = addressIn(route.main);
    try {
      to = resolveTo(to, address, facts);
    } catch (e) {
      if (!(e instanceof EndedSliceError)) throw e;
      const dir = sessionMailbox(route.main, e.session, env);
      const message = { from, to: project, text, session: e.session, inReplyTo };
      throw keptFor(e, deliverLocal(dir, message, { ...hubOpts, env }));
    }
    const quiet = address.idle(to);
    warning = notLiveWarning(to, address, facts);
    if (quiet)
      warning = `${to} is idle since ${quiet.since}: nothing reads its mailbox until it is woken. SendMessage to it, or ${quiet.restart}`;
  }
  // A closed lead's mail would wait for a later lead of the area, so it is refused; an open one's names that lead, as it
  // may be closed before it reads it. A reply, or a name in a project with no checkout here, is asked of here alone.
  const lead = to == null ? undefined : openLeadOf(to, (name) => facts.leadRequest(project, name, askedAt));
  const now = hubOpts.now ?? Date.now();
  const addressed = to ?? (project === routes.self ? facts.defaultTo(text) : null);
  if (session && addressed === "backlog" && project === routes.self) {
    const chat = facts.chatOf(session);
    if (chat)
      throw new MessageError(
        `not sent: ${project} shares ${chat}'s backlog session: write to it with \`${toolCmd.prd} message ${chat} --to backlog "<text>"\``,
      );
  }
  const message = {
    id: localId({ project: routes.self, machine: anyMachine ? "any" : routes.machine }, storeId, now),
    from,
    to: project,
    text,
    sentAt: new Date(now).toISOString(),
    ...(addressed != null ? { session: addressed } : {}),
    ...(inReplyTo ? { inReplyTo } : {}),
    // Not signed, as `keep` isn't: a machine on an earlier release checks the signature of the fields it knows.
    ...(lead ? { lead } : {}),
  };
  /** A reply goes to the name as it is, so whether that is live is asked once it went (RISA-6328): it holds up no send. */
  const unheard = (): string | null => {
    if (!inReplyTo || resolve || to == null || route.kind !== "local") return null;
    try {
      return notLiveWarning(to, addressIn(route.main), facts);
    } catch (e) {
      // fallback: the reply is sent all the same, and says what isn't known
      return `whether ${to} is live can't be read: ${e instanceof Error ? e.message : String(e)}`;
    }
  };
  const go = (reader: Reader): SendResult | Promise<SendResult> => {
    const sent = sendViaHub(message, whereRead(addressed, reader), { ...hubOpts, hub: sendHub, now, env });
    const result = ({ line, queued }: Sent): SendResult => ({
      line: `${line}; id ${message.id}`,
      route: "outbox",
      reader,
      queued,
      // One that waits for the hub says so itself, and who is up elsewhere can't be told.
      warning: warning ?? (queued ? null : unheard()),
    });
    return isThen(sent) ? sent.then(result) : result(sent);
  };
  const reader = facts.reader(project, addressed, inProcess ? sendHub : undefined);
  return isThen(reader) ? reader.then(go) : go(reader);
}

/** Whether NAME is a topic of the project ADDRESS is of; UNREAD: why its topics can't be read. */
function topicNamed(
  name: string,
  { topics }: Pick<AddressFacts, "topics">,
): { is: boolean; unread?: string } {
  try {
    return { is: topics().has(name) };
  } catch (e) {
    // fallback: the send is refused, saying so, and names the session it may be for
    return { is: false, unread: e instanceof Error ? e.message : String(e) };
  }
}

/** The refusal of a send to an ended slice (RISA-3016), whose message, KEPT in its mailbox, it reads once it restarts. */
function keptFor(e: EndedSliceError, kept: ReturnType<typeof deliverLocal>): MessageError {
  const where = kept!.queued
    ? "waits in this machine's outbox (the hub isn't answering) for its mailbox"
    : "is kept in its mailbox";
  return new MessageError(
    `not delivered: ${e.session}'s session has ended; ${kept!.id} ${where}, read once it restarts: ${e.restart}`,
  );
}

/** The project NAMED by its store name, its route, and the facts that decided it: the last copy's, or, when that refuses it, a fetch's. */
function routeOf(named: string, facts: SendFacts) {
  const decide = (routes: RouteFacts) => {
    const project = storeNameFor(named, routes);
    return { routes, project, route: routeFor(project, routes) };
  };
  const cached = decide(facts.routes());
  return cached.route.kind === "refused" ? decide(facts.refetched()) : cached;
}

/** A send's LINE, and QUEUED when it waits in the outbox. */
export type Sent = { line: string; queued: boolean };

/**
 * A send: MESSAGE checked (checkSend), signed by this machine's key (envelope.ts; the key
 * published first, once), into the outbox, then the outbox drained: its LINE, and QUEUED when
 * the hub couldn't serve and it waits in the outbox. WHERE: who reads it, in words for the line (null:
 * not said). A hub whose calls answer promises (hereHub) makes the result one.
 */
export function sendViaHub(
  message: OutMessage,
  where: Where | null,
  { outbox, queued: onQueued, ...opts }: SendOpts & { now: number; env: Env },
): Sent | Promise<Sent> {
  const dir = outbox ?? outboxDir(opts.env);
  checkSend(message, entries({ dir }).filter((e: { to?: string }) => e.to === message.to).length);
  const key = machineKey(opts.env);
  const published = publishKey(key, message.from.machine, { ...opts, dir: opts.stateDir ?? dirname(dir) });
  const rest = (): Sent | Promise<Sent> => {
    // Beside the signed fields, as `lead` is: whoever sends the outbox, the message is judged by who wrote it.
    const launch = seatLaunchOf(opts.env);
    putAgain({ ...signEnvelope(message, key.privateKey), ...(launch ? { launch } : {}) }, { dir });
    const drained = () => drainLine(message.to, where, { dir, ...opts, id: message.id });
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
  { env = process.env, ...hubOpts }: SendOpts & { env?: Env } = {},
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
 * TO went: sent, or QUEUED while the hub is down. Any other drain failure throws, and so does message ID refused
 * because its writer was replaced.
 */
export function drainLine(
  to: string,
  where: Where | null,
  { id, ...opts }: { dir: string; id?: string } & Record<string, any>,
): Sent | Promise<Sent> {
  const said = (words?: string) => (words ? ` (${words})` : "");
  const lineOf = (r: DrainResult): Sent => {
    const lost = r.sent ? r.replaced?.find((m) => m.id === id) : undefined;
    if (lost) {
      toldAside(opts.dir as string, lost.id);
      throw new MessageError(`not sent: ${lost.why}`);
    }
    return r.sent
      ? { line: `sent to ${to} over the hub${said(where?.sent)}`, queued: false }
      : {
          line: `queued to ${to} in this machine's outbox: the hub isn't answering, and it is sent when it does${said(where?.queued)}`,
          queued: true,
        };
  };
  const r = drain(opts);
  return isThen(r) ? r.then(lineOf) : lineOf(r);
}
