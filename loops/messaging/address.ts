// The session an address names, a pure decision over facts handed in (PAGE.md): which sessions live
// here, the project's topics, what another machine runs, and how the roles name a topic's sessions.
import { SESSION_NAME_RULE, isSessionName } from "../shared/session-name.ts";
import { MessageError, UnreadError } from "./messages.ts";

/** The names `--to` refuses: projects, never a session (the console is reached by its own route). */
export const NOT_SESSIONS = new Set(["console", "risa"]);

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

/** The `--to` prefix that names a topic's orchestrator. */
const ORCHESTRATOR = "orchestrator:";

/** How the roles name a topic's sessions, handed in: the topic in NAME when it is one of KIND's, and a topic's orchestrator. */
export type Naming = {
  topicOf: (name: string, kind: "prd" | "plan" | "slice") => string | null;
  orchestratorOf: (topic: string) => string;
};

/** The `--to` forms a refusal names. */
const TO_FORMS = "backlog, coordinator, a live session's name, orchestrator:<topic> or a registry topic";

/** TO, with `orchestrator:<topic>` as that topic's orchestrator's name; one with no topic is refused. */
export function orchestratorIn(to: string, { orchestratorOf }: Pick<Naming, "orchestratorOf">): string {
  if (!to.startsWith(ORCHESTRATOR)) return to;
  const topic = to.slice(ORCHESTRATOR.length);
  if (!topic) throw new MessageError(`not sent: ${to} names no topic; --to takes ${TO_FORMS}`);
  return orchestratorOf(topic);
}

/** What an address in a project of this machine is resolved from, each function called only once it is needed. */
export type AddressFacts = {
  /** The names of the sessions live there. */
  live: ReadonlySet<string>;
  /** The project's topics; throws when they can't be read. */
  topics: () => ReadonlySet<string>;
  /** Whether another machine runs the session NAME; throws when that can't be read. */
  elsewhere: (name: string) => boolean;
  /**
   * Whether NAME is the session of an area's open lead (RISA-1427), which comes back on some machine however often it
   * stops; throws when that can't be read. False for a name that is no lead's, nothing read.
   */
  openLead: (name: string) => boolean;
  /** The command that restarts NAME, a slice's session that has ended there, else null. */
  ended: (name: string) => string | null;
  /** Since when NAME, a live session that mail doesn't wake, sits idle, and what restarts it; else null. */
  idle: (name: string) => { since: string; restart: string } | null;
};

/**
 * The session an address TO names (RISA-2662, RISA-2667): `orchestrator:<topic>` is that topic's
 * orchestrator; backlog, coordinator and a live session's name stay; a bare topic is its
 * orchestrator; an orchestrator's or a planner's name of a topic stays (its mailbox is read once it
 * starts), and so does a name live on another machine (RISA-2727) and an open lead's, up or not (RISA-1427). Anything else is refused (a
 * MessageError naming the forms), never filed where no session reads. Topics or claims that can't
 * be read are named as such, never "no live session" or "no topic". An ended slice's name not live
 * elsewhere is refused by an EndedSliceError naming its restart command (RISA-3016).
 */
export function resolveTo(
  to: string,
  { live, topics, elsewhere, openLead, ended }: Omit<AddressFacts, "idle">,
  naming: Naming,
): string {
  const name = orchestratorIn(to, naming);
  if (name === "backlog" || name === "coordinator" || live.has(name)) return name;
  if (leadRead(name, openLead)) return name;
  let registered: ReadonlySet<string> = new Set();
  let unread: unknown = null;
  try {
    registered = topics();
  } catch (e) {
    unread = e;
  }
  if (to === name && registered.has(name)) return naming.orchestratorOf(name);
  const topic = naming.topicOf(name, "prd") ?? naming.topicOf(name, "plan");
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
      `not sent: no live session here is named ${to}, and the hub can't be read to look for one on another machine: ${why(noClaims)}${
        unread ? `; nor the registry, to look for a topic: ${why(unread)}` : ""
      }; --to takes ${TO_FORMS}`,
    );
  if (unread)
    throw new MessageError(
      `not sent: no live session is named ${to}, and the registry can't be read to look for a topic: ${why(unread)}`,
    );
  throw new MessageError(
    `not sent: no live session or registry topic is named ${to}; --to takes ${TO_FORMS}`,
  );
}

/** What READ says of the lead NAME; a MessageError when it can't be read, never "no live session". */
function leadRead<T>(name: string, read: (name: string) => T): T {
  try {
    return read(name);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    throw new UnreadError(`not sent: whether ${name} is an open lead can't be read from the hub: ${why}`);
  }
}

/** The request of the open lead NAME, by REQUESTOF; undefined: NAME is no lead's. Refuses a send to one that is closed. */
export function openLeadOf(
  name: string,
  requestOf: (name: string) => string | null | undefined,
): string | undefined {
  const request = leadRead(name, requestOf);
  if (request === null) throw new MessageError(`not sent: ${name} is no open lead there`);
  return request;
}

/**
 * What a send to NAME, a topic's session resolveTo let through though it isn't live here, warns of
 * (RISA-3289): that nothing reads it until that session starts, and which of the topic's is live.
 * An open lead that is down is brought back by itself, and that is what is said of it.
 * Null for a live one, a role's, or one another machine runs; the claims unread: said as not live here.
 */
export function notLiveWarning(
  name: string,
  { live, elsewhere, openLead }: Pick<AddressFacts, "live" | "elsewhere" | "openLead">,
  naming: Pick<Naming, "topicOf">,
): string | null {
  if (name === "backlog" || name === "coordinator" || live.has(name)) return null;
  if (leadRead(name, openLead))
    return `${name} isn't up here: it reads this once it is back, or on the machine where it is up`;
  try {
    if (elsewhere(name)) return null;
  } catch {
    // fallback: the claims can't be read; the message is sent all the same, and the warning says "here"
  }
  const topic = topicInName(name, naming);
  const others = [...live].filter((n) => topic !== null && topicInName(n, naming) === topic);
  return `no session ${name} is live here: nothing reads this until it starts${
    others.length ? `; live on ${topic}: ${others.join(", ")}` : ""
  }`;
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

export type ConsoleTarget =
  | { kind: "backlog" }
  | { kind: "coordinator" }
  | { kind: "session" }
  | { kind: "queue" }
  | { kind: "refused"; why: string };

/** The topic the session NAME works on by its name, an orchestrator's, a planner's or a slice's; else null. */
export const topicInName = (name: string, { topicOf }: Pick<Naming, "topicOf">): string | null =>
  topicOf(name, "prd") ?? topicOf(name, "plan") ?? topicOf(name, "slice");

/**
 * A session of this machine as an address needs it: the topic its record names, whether it is live, and
 * whether it was ended idle with its topic down, which a message brings back (RISA-5336).
 */
export type SessionSeen = { topic: string | null; live: boolean; idle?: boolean };

/**
 * Where a console message to the session TO goes. Pure over this machine's sessions
 * (RECORDS, by name) and CLAIMED (whether another machine
 * runs a topic, asked only for an ended record's or a recordless name's). One ended idle here
 * is filed in its mailbox: the dispatcher brings its topic back on it.
 */
export function consoleTarget(
  to: string,
  {
    records,
    claimed,
  }: { records: Pick<ReadonlyMap<string, SessionSeen>, "get">; claimed: (topic: string) => boolean },
  naming: Naming,
): ConsoleTarget {
  if (to === "backlog") return { kind: "backlog" };
  if (to === "coordinator") return { kind: "coordinator" };
  const here = records.get(to);
  if (here?.live) return { kind: "session" };
  if (here) {
    const topic = here.topic || topicInName(to, naming);
    if (topic && claimed(topic)) return { kind: "queue" };
    if (here.idle) return { kind: "session" };
    return { kind: "refused", why: `${to} has ended on this machine, and no other machine runs it` };
  }
  const slice = naming.topicOf(to, "slice");
  const orchestrator = slice && naming.orchestratorOf(slice);
  if (orchestrator && records.get(orchestrator)?.live)
    return {
      kind: "refused",
      why: `${to} has no record while ${orchestrator} runs here: it is ${orchestrator}'s subagent and can't be addressed; send it to ${orchestrator}`,
    };
  const topic = topicInName(to, naming);
  if (topic && !claimed(topic))
    return {
      kind: "refused",
      why: `${to} has no record on this machine, and no other machine runs ${topic}`,
    };
  return { kind: "queue" };
}
