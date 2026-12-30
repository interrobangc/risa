// A console's signed send (PAGE.md): the object it hands over checked in shape (whoever reads the mail
// checks its signature), then filed for the session it names, or sent over the hub to where that runs.
import { SESSION_NAME_RULE, isSessionName } from "../shared/session-name.ts";
import { consoleTarget, openLeadOf } from "./address.ts";
import type { ConsoleTarget, Naming, SessionSeen } from "./address.ts";
import { MAX_TEXT, MessageError, backlogMailbox, localId, ownMailbox, sessionMailbox } from "./messages.ts";
import { deliverLocal, readerWords, sendViaHub, settled } from "./send.ts";
import type { Env, HubOpts, Leader } from "./send.ts";

/** What a console's send is told of the world, each function called only once it is needed. */
export type ConsoleFacts = Naming & {
  /** This checkout's main. */
  main: string;
  self: () => { project: string; machine: string };
  /** The session NAME of this machine, by its own record alone: reading every session's is the slowest part of a send. */
  record: (name: string) => SessionSeen | undefined;
  /** Whether another machine runs TOPIC. */
  claimed: (topic: string) => boolean;
  /** Who leads this project (fleet's lease): null: nobody, or no lease in use. Never throws. */
  lead: () => Leader;
  /** The request of the open lead NAME; null: it is closed, or was opened after AT; undefined: NAME is no lead's. Throws when that can't be read. */
  leadRequest: (name: string, at: string) => string | null | undefined;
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
 * the backlog's and the coordinator's are filed here where that session is live, this machine leads or nobody does, else
 * sent over the hub for the machine where it is live (deliver-here.ts). Returns the one line saying where it
 * went. One for an area's lead always goes over the hub, naming the open one: a closed lead may still be up here under
 * its name (RISA-5970). Throws a MessageError when refused, as one for a closed lead is, and for one opened since the
 * console signed it. READAT: when a message sent again was first read here (else now), as a console's clock may be ahead.
 */
export function consoleTo(
  raw: string,
  { env = process.env, readAt, ...hubOpts }: HubOpts & { env?: Env; readAt?: number },
  facts: ConsoleFacts,
): string {
  const signed = parseConsole(raw);
  const now = hubOpts.now ?? Date.now();
  const asked = new Date(Math.min(Date.parse(signed.sentAt), readAt ?? now)).toISOString();
  const areaLead = openLeadOf(signed.to, (name) => facts.leadRequest(name, asked));
  const target: ConsoleTarget = areaLead ? { kind: "queue" } : targetOf(signed.to, facts);
  if (target.kind === "refused") throw new MessageError(`not filed: ${target.why}`);
  const { project, machine } = facts.self();
  /** A hub send to this project's session, under ID; READER is only named in the line. */
  const overHub = (id: string, reader: string | null): string => {
    const message = {
      id,
      from: { project, machine, session: "console" },
      to: project,
      text: signed.text,
      sentAt: new Date(now).toISOString(),
      session: signed.to,
      via: "console",
      console: signed,
      ...(areaLead ? { lead: areaLead } : {}),
    };
    return settled(
      sendViaHub(message, reader === null ? null : { sent: reader, queued: reader }, {
        ...hubOpts,
        now,
        env,
      }),
      "consoleTo",
    ).line;
  };
  if (areaLead)
    return `console message ${signed.id} for ${signed.to}, for the machine where that lead is up: ${overHub(localId({ project, machine }, signed.id), null)}`;
  // Its session runs on another machine, or nowhere yet: filed by whichever machine's pickup runs it.
  if (target.kind === "queue")
    return `queued console message ${signed.id} for ${signed.to}, for whichever machine runs it: ${overHub(localId({ project, machine }, signed.id), null)}`;
  const file = (dir: string, session: string | null = null) =>
    `${fileConsole(dir, raw, { project, machine, now: hubOpts.now, session }, { ...hubOpts, env })} for ${signed.to}`;
  if (target.kind === "session") return file(sessionMailbox(facts.main, signed.to, env), signed.to);
  // A standing session not live here, on a machine that doesn't lead: over the hub, for the machine where it
  // is live. The row's id is made from the console's, so the same message again is the same row.
  // Where who leads can't be told, too: filed here, no other machine's session would ever see it (RISA-5447).
  const leads: Leader = facts.record(signed.to)?.live ? { lead: null } : facts.lead();
  if (leads.unread !== undefined || (leads.lead && leads.lead !== machine))
    return `console message ${signed.id} for ${signed.to}, for the machine where it is live: ${overHub(localId({ project, machine }, signed.id), readerWords(leads))}`;
  return file(target.kind === "backlog" ? backlogMailbox(facts.main) : ownMailbox(facts.main, env));
}

/** consoleTarget over FACTS. */
const targetOf = (to: string, facts: ConsoleFacts): ConsoleTarget =>
  consoleTarget(to, { records: { get: facts.record }, claimed: facts.claimed }, facts);
