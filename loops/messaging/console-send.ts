// A console's signed send (PAGE.md): the object it hands over checked in shape (whoever reads the mail
// checks its signature), then filed for the session it names, or sent over the hub to where that runs.
import { SESSION_NAME_RULE, isSessionName } from "../shared/session-name.ts";
import { consoleTarget } from "./address.ts";
import type { ConsoleTarget, Naming, SessionSeen } from "./address.ts";
import {
  MAX_TEXT,
  MessageError,
  backlogMailbox,
  lineOf,
  localId,
  newStoreId,
  ownMailbox,
  sessionMailbox,
} from "./messages.ts";
import { deliverLocal, sendViaHub, settled } from "./send.ts";
import type { Env, HubOpts } from "./send.ts";

/** What a console's send is told of the world, each function called only once it is needed. */
export type ConsoleFacts = Naming & {
  /** This checkout's main. */
  main: string;
  self: () => { project: string; machine: string };
  /** This machine's sessions. */
  records: () => ReadonlyMap<string, SessionSeen>;
  /** Whether another machine runs TOPIC. */
  claimed: (topic: string) => boolean;
  /** Whether E, thrown by `claimed`, says the claims can't be read. */
  claimsUnread: (e: unknown) => boolean;
  /** This project's home, named in the line of a queued message. */
  home: () => string | null;
  /** The other machine that is this project's home, or null; throws when that can't be read. */
  homeElsewhere: () => string | null;
};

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

/**
 * Files or queues a console message (stdin's RAW) for the session its `to` names (consoleTarget);
 * the backlog's and the coordinator's go to the project's home. Returns the one line saying where it
 * went. Throws a MessageError when refused.
 */
export function consoleTo(
  raw: string,
  { env = process.env, ...hubOpts }: HubOpts & { env?: Env },
  facts: ConsoleFacts,
): string {
  const signed = parseConsole(raw);
  const target = targetOf(signed.to, facts);
  if (target.kind === "refused") throw new MessageError(`not filed: ${target.why}`);
  const now = hubOpts.now ?? Date.now();
  const { project, machine } = facts.self();
  /** A hub send to this project's session, under ID; HOME is only named in the line. */
  const overHub = (id: string, home: string | null): string => {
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
  // Its session runs on another machine, or nowhere yet: filed by whichever machine's pickup runs it.
  if (target.kind === "queue")
    return `queued console message ${signed.id} for ${signed.to}, for whichever machine runs it: ${overHub(newStoreId(machine, now), facts.home())}`;
  const file = (dir: string, session: string | null = null) =>
    `${fileConsole(dir, raw, { project, machine, now: hubOpts.now, session }, { ...hubOpts, env })} for ${signed.to}`;
  if (target.kind === "session") return file(sessionMailbox(facts.main, signed.to, env), signed.to);
  const home = roleHome(signed.to, project, facts);
  // The row's id is made from the console's, so the same message again is the same row.
  if (home)
    return `console message ${signed.id} for ${signed.to}, at the project's home: ${overHub(localId({ project, machine }, signed.id), home)}`;
  return file(target.kind === "backlog" ? backlogMailbox(facts.main) : ownMailbox(facts.main, env));
}

/** consoleTarget over FACTS; claims that can't be read are said as such, never "no other machine runs it". */
function targetOf(to: string, facts: ConsoleFacts): ConsoleTarget {
  const records = facts.records();
  try {
    return consoleTarget(to, { records, claimed: facts.claimed }, facts);
  } catch (e) {
    if (!facts.claimsUnread(e)) throw e;
    const why = records.has(to) ? "has ended on this machine" : "has no record on this machine";
    throw new MessageError(
      `not filed: ${to} ${why}, and the fleet claims can't be read to look for it on another: ${(e as Error).message}`,
    );
  }
}

/** The other machine that is PROJECT's home, or null; a home that can't be read refuses the message to its TO. */
function roleHome(to: string, project: string, { homeElsewhere }: ConsoleFacts): string | null {
  try {
    return homeElsewhere();
  } catch (e) {
    throw new MessageError(
      `not filed: ${project}'s home can't be read, so which machine runs its ${to} is unknown: ${lineOf(e)}`,
    );
  }
}
