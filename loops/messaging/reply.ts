// The sender's side of the mail (PAGE.md): a reply to a message of the caller's mailbox, the caller's
// sent messages with their state, and the whole thread a message is in.
import { dirname, resolve } from "node:path";
import { toolCmd } from "../config/config.ts";
import { isSessionName } from "../shared/session-name.ts";
import { defaultHub, defaultLog, hereHub, unserved, viaHub } from "../store/live-backend.ts";
import { NOT_SESSIONS } from "./address.ts";
import {
  MessageError,
  RISA_SENDER,
  listMessages,
  listMessagesHere,
  markDoneHere,
  newStoreId,
} from "./messages.ts";
import { formatThread } from "./message-text.ts";
import { entries, outboxDir } from "./outbox.ts";
import type { RouteFacts } from "./route.ts";
import { drainLine, sendResultHere, sendViaHub } from "./send.ts";
import type { Env, HubOpts, SendFacts } from "./send.ts";
import { watcherLive } from "./watch-lock.ts";

/** Who asks: the mailbox DIR its session reads, and that session's own FOLDER, null for a caller with no session. */
export type Caller = { dir: string; folder: string | null };

/** CALLER's own folder where it is another than the mailbox it reads, else null. */
const ownFolder = ({ dir, folder }: Caller): string | null =>
  folder && resolve(folder) !== resolve(dir) ? folder : null;

export type ReplyArgs = HubOpts & {
  id: string;
  text: string;
  /** The folder its message is read from: `project` or `own` (RISA-2457). */
  box?: string | null;
  /** The replier's session. */
  session?: string | null;
  env?: Env;
};

/** A message id: a bare decimal N is `m<N>` (the number `messages` prints), else ID as it is (RISA-3603). */
export const messageId = (id: string | number) => (/^\d+$/.test(String(id)) ? `m${id}` : String(id));

/**
 * The message ID in CALLER's mailbox (done ones too) and, where it differs, the caller's own folder
 * (the backlog session's, the tender's, where a reply to its sends is filed), with the folder it is
 * in. Ids are numbered per folder, so an ID in both is refused, naming both, never guessed. BOX
 * (`project` or `own`) reads that folder alone (RISA-2457). Rejects with a MessageError when none or both.
 */
export async function findForReply(
  id: string,
  caller: Caller,
  box: string | null = null,
): Promise<{ dir: string; message: any }> {
  id = messageId(id);
  if (box != null && !BOXES.includes(box))
    throw new MessageError(`not sent: --box takes ${BOXES.join(" or ")}, not ${box}`);
  const { dir } = caller;
  const own = ownFolder(caller);
  if (box === "own" && !own)
    throw new MessageError(
      `not sent: this session has no own folder apart from the project mailbox; reply without --box`,
    );
  const dirs = [...(box === "own" ? [] : [dir]), ...(own && box !== "project" ? [own] : [])];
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

/** topic-mail.ts's rule, loaded on the call: the hub's child loads this module too. */
const readsNoMail = async (session: unknown) => (await import("./topic-mail.ts")).readsNoMail(session);

/** The folders `--reply --box` names: the project mailbox, or the session's own folder. */
const BOXES = ["project", "own"];

/**
 * Answers the message ID of CALLER's mailbox (findForReply) with TEXT; returns the line saying where
 * the reply went, and, on a line of its own, that the session it goes to isn't live, as a send with `--to` does
 * (RISA-6328). A peer's message: sent to its `from` (its project, its session as the address when
 * that is a session's name, else the project's mailbox), `inReplyTo` the sender's id for it (its store
 * id, else its mailbox id). A console message: a signed row to project `console` with `session` its
 * sender's, `inReplyTo` the console's id. A notice from Risa itself, or from a program that reads no mail, is refused. The original is marked
 * done once the reply is in the outbox, and a drain failing after that throws, saying so; the same
 * reply again drains the queued one rather than sending a second (RISA-2455). A refused send leaves the
 * original undone, and so does a hub that goes down before the mark, the error saying the reply went.
 * Its hub calls run in this process (RISA-4482), the send's by HUB when given.
 */
export async function reply(
  { id, text, box = null, session = null, env = process.env, ...hubOpts }: ReplyArgs,
  caller: Caller,
  facts: SendFacts,
): Promise<string> {
  id = messageId(id);
  const { dir, message: m } = await findForReply(id, caller, box);
  if (m.from?.session === RISA_SENDER)
    throw new MessageError(`not sent: ${id} is a notice from Risa itself, and it takes no reply`);
  if (m.via !== "console" && (await readsNoMail(m.from?.session)))
    throw new MessageError(
      `not sent: ${id} is a notice from ${m.from.project}'s ${m.from.session}, a program that reads no replies: mark it done (\`${toolCmd.prd} messages --done ${id}\`), or write to the project's session with \`${toolCmd.prd} message ${m.from.project} "<text>"\``,
    );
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
  const outbox = hubOpts.outbox ?? outboxDir(env);
  const hub = hubOpts.hub ?? hereHub(env);
  const linked = m.via === "console" ? (m.console?.id ?? m.storeId ?? m.id) : (m.storeId ?? m.id);
  // A retry of a reply whose drain failed: the one queued for this original with this text,
  // not yet taken by the hub, is drained, never a second one sent.
  const waiting = entries({ dir: outbox }).find(
    (e: any) => e.inReplyTo === linked && e.text === text && !e.syncedAt,
  );
  // A retry's drainLine answer is its whole object, printed as such (reported, never fixed here).
  let line: Went;
  let warning: string | null = null;
  try {
    if (waiting) {
      await queued();
      line = await drainLine(waiting.to, null, { dir: outbox, ...hubOpts, hub, env });
    } else
      ({ line, warning } = await sendReply(
        m,
        { id, text, session, env, ...hubOpts, hub, outbox },
        { linked, queued },
        facts,
      ));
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
  return `${line}; ${id} done${warning ? `\n${warning}` : ""}`;
}

/** What reply() says went: send's line, or a retry's drainLine answer. */
type Went = string | { line: string; queued: boolean };

/** Sends reply()'s answer to the message M, linked as LINKED; returns the send's line, and its warning that nothing reads it now. QUEUED is called once it is in the outbox. */
async function sendReply(
  m: any,
  { id, text, session = null, env = process.env, ...hubOpts }: Omit<ReplyArgs, "box">,
  { linked, queued }: { linked: string; queued: () => Promise<void> },
  facts: SendFacts,
): Promise<{ line: string; warning: string | null }> {
  if (m.via === "console") {
    const { self, machine } = facts.routes();
    const now = hubOpts.now ?? Date.now();
    const answer = {
      id: newStoreId(machine, now),
      from: { project: self, machine, session },
      to: "console",
      text,
      sentAt: new Date(now).toISOString(),
      session: m.from?.session || "console",
      inReplyTo: linked,
    };
    const { line } = await sendViaHub(answer, null, { ...hubOpts, queued, now, env });
    return { line, warning: null };
  }
  const project = m.from?.project;
  if (typeof project !== "string" || !project)
    throw new MessageError(`not sent: ${id} names no sending project to reply to`);
  // One of the own project's with no sending session: a send would go to that project's default
  // address, never to its sender (RISA-2624).
  if (!m.from?.session && project === facts.routes().self)
    throw new MessageError(
      `not sent: ${id} names no sending session; answer it with \`${toolCmd.prd} message ${project} --to <session> "<text>"\``,
    );
  const addressed = m.from?.session;
  const to =
    typeof addressed === "string" && isSessionName(addressed) && !NOT_SESSIONS.has(addressed)
      ? addressed
      : null;
  const toMachine = typeof m.from.machine === "string" ? m.from.machine : null;
  const sent = await sendResultHere(
    { project, text, session, to, toMachine, inReplyTo: linked, askedAt: m.sentAt, env, ...hubOpts, queued },
    facts,
  );
  return { line: sent.line, warning: sent.warning };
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
 * Why a message queued on the hub for PROJECT may not be picked up, when that can be told here: its
 * main checkout is on this machine (this project, or a peer's) and no pickup watcher is live in it
 * (RISA-2567). Else null: a project with no checkout here waits for another machine's watcher, which
 * this one can't see (RISA-2595); so does a row another machine's session is to read.
 */
export function unpickedNote(
  project: string,
  facts: Pick<RouteFacts, "self" | "peers" | "own">,
  live: (main: string) => boolean = watcherLive,
): string | null {
  const there = project === facts.self ? facts.own.main : facts.peers.find((p) => p.name === project)?.main;
  if (!there || live(there)) return null;
  return `not picked up here: ${project}'s pickup watcher isn't running on this machine (its dispatcher is stopped)`;
}

/**
 * The caller's sent messages (this project's, from SESSION only when given), oldest first:
 * the hub's rows (messages.sent) by their state, then the outbox's entries the hub doesn't
 * hold, queued. A hub row still queued for a project whose watcher isn't running here carries
 * its `note` (unpickedNote). With the hub down: the outbox's alone, `hubDown` true. The hub is
 * asked in this process (hereHub, RISA-4482) unless HUB is given.
 */
export async function sentList(
  {
    session = null,
    env = process.env,
    hub,
    log = defaultLog,
    outbox,
    stateDir,
    now,
  }: HubOpts & { session?: string | null; env?: Env },
  facts: RouteFacts,
): Promise<{ rows: SentRow[]; hubDown: boolean }> {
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
          h.state === "queued" ? unpickedNote(h.record.to, facts) : null,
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

/** A sent message's state, by its hub id, and why it was dropped. */
export type SentState = Pick<SentRow, "state" | "dropReason">;

/** What became of the sent messages IDS, by hub id: one the hub doesn't hold has none. A hub that can't answer throws. */
export const sentStates = (
  ids: string[],
  { env = process.env, hub }: { env?: Env; hub?: HubOpts["hub"] } = {},
): Record<string, SentState> => (hub ?? defaultHub(env))("messages.states", { ids }).states;

/**
 * The hub id a thread is asked for: ID's `storeId` when ID names a message of CALLER's mailbox
 * (project or own folder, done ones too), else ID itself (a hub id).
 */
function threadId(id: string, caller: Caller): string {
  const own = ownFolder(caller);
  for (const d of [caller.dir, ...(own ? [own] : [])]) {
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
export async function threadLines(
  {
    id,
    env = process.env,
    hub,
    log = defaultLog,
    stateDir,
    now,
  }: Omit<HubOpts, "outbox"> & { id: string; env?: Env },
  caller: Caller,
): Promise<string> {
  const hubId = threadId(id, caller);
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
  return formatThread(rows, missing);
}
