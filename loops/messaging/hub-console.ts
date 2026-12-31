// Phone chat's own mailbox on the hub (realtime-chat-courier-1, RISA-5548): the console.* operations and
// courier.beat, which the store serves from messaging's door over db/migrations/NNN-console-mail.sql and
// NNN-console-pictures.sql. The one writer of their tables, with hub-pictures.ts: a picture is on the hub only while its
// message is queued, so whatever ends that wait drops it in the same transaction.
//
// Each operation is one transaction, judged by the hub's own clock, and answers what is committed; it notifies
// the channel `console` with the project when a message changed, and answers HubOld below the migration.
// A message's text is given out once, by console.take's answer: no operation gives a claimed text again, and
// none puts a claimed message back. What became of a take whose answer was lost is console.taken's to say.
//
// - console.send(envelope with DATA, its pictures' base64), console.cancel({ id, project, sentAt }), console.lookup({ id }): the console's.
//   Each answers a Standing: the row's, or `none` (no such message), `unknown` (a time too old or too far
//   ahead: nothing was made) or `conflict` (another message has the id).
// - console.bind({ project, name, conversation }): who owns the conversation, the first to bind it.
// - console.take({ project, name, machine, run, conversation, token, room, ready }): the oldest queued messages
//   that fit whole in ROOM characters, up to the first with pictures that isn't in READY, claimed under TOKEN.
// - console.taken({ tokens, machine }): the ids each token claimed, but for those rejected. Reads only.
// - console.reject, seen({ id, token }); console.unanswered({ ids, machine }); console.refuse({ id, machine, reason }).
// - console.picture, console.strays, console.sweep: hub-pictures.ts's. An expiry sweeps too, each minute.
// - console.queued({ projects }): what waits in them, and which are switched on.
// - console.expire(), courier.beat({ machine, … }), courier.last({ machine }).
// - console.switch({ project, on }): the project's messages take this path (ON left out: they do), or no longer.
//   Off, what still waits for it is refused in the same transaction and its conversations are no longer caught up in
//   run_logs, so a reader goes back to session_turns; a claimed message stays as it is.
// - console.switched({ project }): since when it is on, and what waits.
import { HubOld, isoOrNull, migrationFiles, schemaOf } from "../store/hub-db.ts";
import type { Db, Tx } from "../store/hub-db.ts";
import { envelopeId, envelopeTime, parseEnvelope } from "./console-envelope.ts";
import type { ConsoleEnvelope } from "./console-envelope.ts";
import * as pics from "./hub-pictures.ts";
import type { Picture } from "./hub-pictures.ts";

/** The number of the newest migration needed here, found by name (it is renumbered at landing). */
export const consoleSchema = () => migrationFiles().find((f) => f.name === "console-pictures")?.n ?? Infinity;

/** The longest text that fits one take whole. */
export const MAX_CONSOLE_TEXT = 8_000;
/** Hours a message waits to be picked up, minutes its time may be ahead of the hub's, days its row is kept. */
export const WAIT_HOURS = 24;
export const AHEAD_MINUTES = 5;
export const KEPT_DAYS = 90;
/** A courier's beat older than this says nothing about what runs there now. */
export const FRESH_SECONDS = 60;
/** A take that can't commit within this never does, so its token can be judged after. */
export const TAKE_TIMEOUT_MS = 10_000;
/** The most messages one take looks at. */
const TAKE_ROWS = 50;

/** What stands before a message's text where the agent reads it. */
export const consoleMark = (id: string) => `[c:${id}] `;
/** The characters a message costs of a take's room: its line, those of its pictures, and its id once more in the line that names the take. */
const costOf = (m: { id: string; text: string; pictures: Picture[] | null }) =>
  consoleMark(m.id).length +
  m.text.length +
  m.id.length +
  ",\n".length +
  (m.pictures?.length ?? 0) * pics.PICTURE_ROOM;

/** A live session as its machine's courier tells it. */
export type CourierRun = {
  project: string;
  name: string;
  /** What a person calls its program, and whether that program's sessions can take phone chat. */
  program: string;
  chat: boolean;
  /** Whether this machine may take for the name: no other machine's claim holds its topic. */
  mayTake: boolean;
  idle?: boolean;
  /** Whether its courier gives pictures: one of an older release doesn't say. */
  pictures?: boolean;
  /** Another name's conversation, which so takes nothing. */
  otherOwner?: string;
  /** Why it may take no mail now (being replaced or over, its chat file unreadable); absent: it may. */
  closed?: string;
  /** Since when it has had turns the hub hasn't got (run-publish.ts). */
  behindSince?: string;
};

export type Standing = {
  state:
    "queued" | "claimed" | "cancelled" | "expired" | "refused" | "rejected" | "none" | "unknown" | "conflict";
  id: string;
  reason?: string | null;
  project?: string;
  to?: string | null;
  queuedAt?: string | null;
  endedAt?: string | null;
  claimedAt?: string | null;
  machine?: string | null;
  session?: string | null;
  run?: string | null;
  seenAt?: string | null;
  unansweredAt?: string | null;
};
export type Owner = { project: string; name: string };
export type TakeAsk = Owner & {
  machine: string;
  run: string;
  conversation: string;
  token: string;
  room: number;
  /** The messages whose pictures are on the asking machine, or lost for good. */
  ready?: string[];
};
export type TakeAnswer =
  { messages: ConsoleEnvelope[]; used?: string[] } | { refused: "conversation"; owner: Owner };

const isText = (v: unknown): v is string => typeof v === "string" && v !== "";

/** A's fields KEYS, each a text; the error names OP and the first that isn't. */
export function need(op: string, a: any, ...keys: string[]) {
  for (const k of keys) if (!isText(a?.[k])) throw new Error(`${op}: no ${k}`);
}
/** V as a list of texts. */
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter(isText) : []);

async function needConsole(db: Tx) {
  const [schema, lowest] = [await schemaOf(db), consoleSchema()];
  if (schema < lowest) throw new HubOld(schema, lowest);
}

/** Notify `console` once for each project of ROWS. */
async function notify(t: Tx, rows: { project: string }[]) {
  for (const project of new Set(rows.map((r) => r.project)))
    await t.query("select pg_notify('console', $1)", [project]);
}

/** Row R's text as it was sent: one with pictures keeps it apart. */
const textOf = (r: any): string => r.caption ?? r.text;

const standing = (r: any): Standing => ({
  state: r.state,
  id: r.id,
  reason: r.reason,
  project: r.project,
  to: r.recipient,
  queuedAt: isoOrNull(r.queued_at),
  endedAt: isoOrNull(r.ended_at),
  claimedAt: isoOrNull(r.claimed_at),
  machine: r.machine,
  session: r.session,
  run: r.run,
  seenAt: isoOrNull(r.seen_at),
  unansweredAt: isoOrNull(r.unanswered_at),
});

const rowOf = async (t: Tx, id: string, lock = "") =>
  (await t.query(`select * from console_mail where id = $1 ${lock}`, [id]))[0];

/** Why a row can't be made for SENTAT, or null: by the hub's clock. */
async function offTime(t: Tx, sentAt: string): Promise<string | null> {
  const [r] = await t.query(
    `select $1::timestamptz < now() - make_interval(hours => $2) as old,
            $1::timestamptz > now() + make_interval(mins => $3) as ahead`,
    [sentAt, WAIT_HOURS, AHEAD_MINUTES],
  );
  if (r.old) return "too old to tell: it may have arrived";
  return r.ahead ? "its time is ahead of the hub's clock: nothing was sent" : null;
}

/** The live sessions of a name that may take, by the machines' fresh beats; MACHINE's own left out where given. */
const beatRuns = async (t: Tx, { project, name }: Owner, but = ""): Promise<CourierRun[]> =>
  (
    await t.query(
      `select e.run from couriers c cross join lateral jsonb_array_elements(c.runs) as e(run)
       where c.beat_at > now() - make_interval(secs => $3) and c.machine <> $4
         and e.run->>'project' = $1 and e.run->>'name' = $2 and (e.run->>'mayTake')::boolean`,
      [project, name, FRESH_SECONDS, but],
    )
  ).map((r) => (typeof r.run === "string" ? JSON.parse(r.run) : r.run));

/** The words a program without phone chat is refused with. */
export const noChatWords = (program: string) => `${program} agents can't take chat yet`;

/** How long a switch waits for the sends and appends under way; then it fails, nothing changed. */
const SWITCH_WAIT_MS = 10_000;
/** What a message still waiting is refused with as its project is switched off. */
const OFF_WORDS = "phone chat was switched off for this project before anyone picked it up";

/** Why E's message, its pictures' bytes DATA, can't be taken at all, or null. */
async function refusal(t: Tx, e: ConsoleEnvelope, data: unknown): Promise<string | null> {
  const [on] = await t.query("select 1 from console_projects where project = $1", [e.project]);
  if (!on) return "this project doesn't take phone chat this way yet";
  if (e.text.length > MAX_CONSOLE_TEXT)
    return `too long: ${e.text.length} characters, and a message takes at most ${MAX_CONSOLE_TEXT}`;
  const runs = await beatRuns(t, { project: e.project, name: e.to });
  if (runs.length && runs.every((r) => !r.chat)) return noChatWords(runs[0].program);
  if (e.pictures && runs.length && runs.every((r) => !r.pictures))
    return "the Risa on this session's machine is too old to take pictures";
  return pics.picturesRefusal(t, e.pictures ?? [], data);
}

/** Whether row R is of envelope E: a cancel's row, made with no envelope, is of any of its project's. */
const sameEnvelope = (r: any, e: ConsoleEnvelope) =>
  r.project === e.project &&
  (r.sig === null ||
    (r.version === e.version &&
      r.path === e.path &&
      r.recipient === e.to &&
      textOf(r) === e.text &&
      new Date(r.sent_at).toISOString() === e.sentAt &&
      pics.samePictures(r.pictures, e.pictures) &&
      r.sig === e.sig));

const conflict = (id: string): Standing => ({ state: "conflict", id, reason: "another message has this id" });

async function send(db: Db, a: any): Promise<Standing> {
  const e = parseEnvelope(a);
  await needConsole(db);
  return db.tx(async (t) => {
    const off = await offTime(t, e.sentAt);
    if (off) {
      const r = await rowOf(t, e.id);
      if (!r) return { state: "unknown", id: e.id, reason: off };
      return sameEnvelope(r, e) ? standing(r) : conflict(e.id);
    }
    const why = await refusal(t, e, a.data);
    const pictures = e.pictures ? JSON.stringify(e.pictures) : null;
    const sent = [
      e.id,
      e.version,
      e.path,
      e.project,
      e.to,
      pictures ? pics.STAND_IN : e.text,
      e.sentAt,
      e.sig,
    ];
    // A second attempt at the same moment waits here for the first to commit, then reads its row.
    const [made] = await t.query(
      `insert into console_mail (id, version, path, project, recipient, text, sent_at, sig, state, reason, ended_at,
         pictures, caption)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::text, case when $10::text is not null then now() end,
         $11::text::jsonb, $12)
       on conflict (id) do nothing returning *`,
      [...sent, why ? "refused" : "queued", why, pictures, pictures && e.text],
    );
    if (made && !why && e.pictures) await pics.putPictures(t, e.id, a.data);
    if (made) await notify(t, [made]);
    const r = made && !pictures ? made : await rowOf(t, e.id);
    return sameEnvelope(r, e) ? standing(r) : conflict(e.id);
  });
}

async function cancel(db: Db, a: any): Promise<Standing> {
  need("console.cancel", a, "project");
  const [id, sentAt] = [envelopeId(a.id), envelopeTime(a.sentAt)];
  await needConsole(db);
  return db.tx(async (t) => {
    if (!(await offTime(t, sentAt))) {
      // The send may still be on its way: this row is what it then finds.
      const [made] = await t.query(
        `insert into console_mail (id, project, sent_at, state, reason, ended_at)
         values ($1, $2, $3, 'cancelled', 'cancelled before it was sent', now())
         on conflict (id) do nothing returning *`,
        [id, a.project, sentAt],
      );
      if (made) {
        await notify(t, [made]);
        return standing(made);
      }
    }
    const [ended] = await t.query(
      `update console_mail set state = 'cancelled', reason = 'cancelled', ended_at = now()
       where id = $1 and project = $2 and state = 'queued' returning *`,
      [id, a.project],
    );
    if (ended) await pics.dropPictures(t);
    if (ended) await notify(t, [ended]);
    const r = ended ?? (await rowOf(t, id));
    if (!r) return { state: "unknown", id, reason: await offTime(t, sentAt) };
    return r.project === a.project ? standing(r) : conflict(id);
  });
}

async function lookup(db: Db, a: any): Promise<Standing> {
  const id = envelopeId(a?.id);
  await needConsole(db);
  const r = await rowOf(db, id);
  return r ? standing(r) : { state: "none", id };
}

/** The conversation's owner, WHO where it had none. */
export async function ownerOf(t: Tx, who: Owner, conversation: string): Promise<Owner> {
  await t.query(
    `insert into console_conversations (conversation, project, name) values ($1, $2, $3)
     on conflict (conversation) do nothing`,
    [conversation, who.project, who.name],
  );
  const [r] = await t.query("select project, name from console_conversations where conversation = $1", [
    conversation,
  ]);
  return { project: r.project, name: r.name };
}

async function bind(db: Db, a: any): Promise<Owner> {
  need("console.bind", a, "project", "name", "conversation");
  await needConsole(db);
  return db.tx((t) => ownerOf(t, a, a.conversation));
}

/** The leading ROWS that fit whole in ROOM, up to one whose pictures aren't READY. */
function fitting(rows: any[], room: number, ready: string[]): any[] {
  const end = rows.findIndex((r) => (r.pictures && !ready.includes(r.id)) || (room -= costOf(r)) < 0);
  return end < 0 ? rows : rows.slice(0, end);
}

/** Row R's message as it was signed. */
const signedOf = (r: any): ConsoleEnvelope => ({
  version: r.version,
  path: r.path,
  project: r.project,
  id: r.id,
  to: r.recipient,
  text: textOf(r),
  sentAt: new Date(r.sent_at).toISOString(),
  ...(r.pictures ? { pictures: r.pictures } : {}),
  sig: r.sig,
});

async function take(db: Db, a: TakeAsk): Promise<TakeAnswer> {
  need("console.take", a, "project", "name", "machine", "run", "conversation", "token");
  if (!Number.isFinite(a.room)) throw new Error("console.take: no room");
  await needConsole(db);
  return db.tx(async (t) => {
    await t.exec(`set local statement_timeout = ${TAKE_TIMEOUT_MS}`);
    // Two asks under one token are one take: the second waits, and finds it used.
    await t.query("select pg_advisory_xact_lock(hashtextextended($1, 5548))", [a.token]);
    const owner = await ownerOf(t, a, a.conversation);
    if (owner.project !== a.project || owner.name !== a.name)
      return { refused: "conversation" as const, owner };
    const used = await t.query("select id from console_mail where take_token = $1 order by queued_at, id", [
      a.token,
    ]);
    if (used.length) return { messages: [], used: used.map((r) => r.id) };
    // A second taker waits for these rows, then finds them claimed and passes them over.
    const rows = await t.query(
      `select id, coalesce(caption, text) as text, pictures from console_mail
       where project = $1 and recipient = $2 and state = 'queued'
         and sent_at > now() - make_interval(hours => $3)
       order by queued_at, id limit $4 for update`,
      [a.project, a.name, WAIT_HOURS, TAKE_ROWS],
    );
    const ids = fitting(rows, a.room, texts(a.ready)).map((r) => r.id);
    if (!ids.length) return { messages: [] };
    const claimed = await t.query(
      `update console_mail set state = 'claimed', claimed_at = now(), machine = $2, session = $3, run = $4,
         conversation = $5, take_token = $6
       where id in (select jsonb_array_elements_text($1::text::jsonb)) returning *`,
      [JSON.stringify(ids), a.machine, a.name, a.run, a.conversation, a.token],
    );
    await pics.dropPictures(t);
    await notify(t, claimed);
    const byId = new Map(claimed.map((r) => [r.id, r]));
    return {
      messages: ids.map((id) => signedOf(byId.get(id))),
    };
  });
}

async function taken(db: Db, a: any): Promise<Record<string, string[]>> {
  need("console.taken", a, "machine");
  const tokens = texts(a.tokens);
  await needConsole(db);
  const rows = await db.query(
    `select id, take_token from console_mail
     where machine = $1 and state = 'claimed' and take_token in (select jsonb_array_elements_text($2::text::jsonb))
     order by queued_at, id`,
    [a.machine, JSON.stringify(tokens)],
  );
  return Object.fromEntries(
    tokens.map((token) => [token, rows.filter((r) => r.take_token === token).map((r) => r.id)]),
  );
}

/** Set SET on the claimed rows WHERE names, and answer their ids. */
async function mark(db: Db, set: string, where: string, params: unknown[]): Promise<string[]> {
  await needConsole(db);
  return db.tx(async (t) => {
    const rows = await t.query(
      `update console_mail set ${set} where state = 'claimed' and ${where} returning id, project`,
      params,
    );
    await notify(t, rows);
    return rows.map((r) => r.id);
  });
}

async function reject(db: Db, a: any): Promise<boolean> {
  need("console.reject", a, "id", "token");
  const set = "state = 'rejected', reason = 'its signature does not verify', ended_at = now()";
  return (await mark(db, set, "id = $1 and take_token = $2", [a.id, a.token])).length > 0;
}

/** The messages IDS that TOKEN claimed are in the conversation: their first time stands. Answers those it marked. */
export async function markSeen(t: Tx, ids: string[], token: string): Promise<string[]> {
  const rows = await t.query(
    `update console_mail set seen_at = now()
     where state = 'claimed' and take_token = $1 and seen_at is null
       and id in (select jsonb_array_elements_text($2::text::jsonb)) returning id, project`,
    [token, JSON.stringify(ids)],
  );
  await notify(t, rows);
  return rows.map((r) => r.id);
}

async function seen(db: Db, a: any): Promise<boolean> {
  need("console.seen", a, "id", "token");
  await needConsole(db);
  return db.tx(async (t) => (await markSeen(t, [a.id], a.token)).length > 0);
}

async function unanswered(db: Db, a: any): Promise<string[]> {
  need("console.unanswered", a, "machine");
  const where = `machine = $1 and unanswered_at is null
    and id in (select jsonb_array_elements_text($2::text::jsonb))`;
  return mark(db, "unanswered_at = now()", where, [a.machine, JSON.stringify(texts(a.ids))]);
}

async function refuse(db: Db, a: any): Promise<boolean> {
  need("console.refuse", a, "id", "machine", "reason");
  await needConsole(db);
  return db.tx(async (t) => {
    const r = await rowOf(t, a.id, "for update");
    if (r?.state !== "queued") return false;
    const elsewhere = await beatRuns(t, { project: r.project, name: r.recipient }, a.machine);
    if (elsewhere.some((run) => run.chat)) return false;
    await t.query("update console_mail set state = 'refused', reason = $2, ended_at = now() where id = $1", [
      a.id,
      a.reason,
    ]);
    await pics.dropPictures(t);
    await notify(t, [r]);
    return true;
  });
}

async function expire(db: Db): Promise<number> {
  await needConsole(db);
  return db.tx(async (t) => {
    const rows = await t.query(
      `update console_mail set state = 'expired', reason = 'nobody picked it up in ${WAIT_HOURS} hours', ended_at = now()
       where state = 'queued' and sent_at <= now() - make_interval(hours => $1) returning project`,
      [WAIT_HOURS],
    );
    await t.query("delete from console_mail where sent_at < now() - make_interval(days => $1)", [KEPT_DAYS]);
    // Those of a message an older release ended too, which leaves its pictures.
    await pics.dropPictures(t);
    await notify(t, rows);
    return rows.length;
  });
}

export type QueuedRow = {
  id: string;
  project: string;
  to: string;
  queuedAt: string;
  /** Of what types and hashes its pictures are; empty: it has none. */
  pictures: Picture[];
};

/** What waits in the projects asked for, and which of them have this mailbox switched on, SINCE when each. */
export type Queued = { on: string[]; since: Record<string, string>; rows: QueuedRow[] };

async function queued(db: Db, a: any): Promise<Queued> {
  await needConsole(db);
  const asked = JSON.stringify(texts(a?.projects));
  const on = await db.query(
    `select project, switched_at from console_projects
     where project in (select jsonb_array_elements_text($1::text::jsonb)) order by project`,
    [asked],
  );
  const rows = await db.query(
    `select id, project, recipient, queued_at, pictures from console_mail
     where state = 'queued' and sent_at > now() - make_interval(hours => $2)
       and project in (select jsonb_array_elements_text($1::text::jsonb)) order by queued_at, id`,
    [asked, WAIT_HOURS],
  );
  return {
    on: on.map((r) => r.project),
    since: Object.fromEntries(on.map((r) => [r.project, new Date(r.switched_at).toISOString()])),
    rows: rows.map((r) => ({
      id: r.id,
      project: r.project,
      to: r.recipient,
      queuedAt: new Date(r.queued_at).toISOString(),
      pictures: r.pictures ?? [],
    })),
  };
}

/** CHANGED: it wasn't so before; ENDED: the messages that waited, refused by a switch to off. */
export type Switched = { changed: boolean; ended: number };

async function switchTo(db: Db, a: any): Promise<Switched> {
  need("console.switch", a, "project");
  const on = a.on === undefined ? true : a.on;
  if (typeof on !== "boolean") throw new Error("console.switch: on is neither true nor false");
  await needConsole(db);
  return db.tx(async (t) => {
    // Each send and append, an older release's too, has read this table and so holds it until it commits: none under
    // way is missed below, and one that comes later finds the project as it is by then.
    await t.exec(`set local lock_timeout = ${SWITCH_WAIT_MS}`);
    await t.exec("lock table console_projects in access exclusive mode");
    // Since now, not since the transaction began: what was said while it waited was said with the project off (RISA-6080).
    const rows = await t.query(
      on
        ? "insert into console_projects (project, switched_at) values ($1, clock_timestamp()) on conflict (project) do nothing returning project"
        : "delete from console_projects where project = $1 returning project",
      [a.project],
    );
    // Whether or not it was on: a message may wait from before this operation ended them.
    const ended = on
      ? []
      : await t.query(
          `update console_mail set state = 'refused', reason = $2, ended_at = now()
           where project = $1 and state = 'queued' returning project`,
          [a.project, OFF_WORDS],
        );
    if (ended.length) await pics.dropPictures(t);
    // A hub between the two migrations has no run_logs yet.
    const [{ there }] = await t.query("select to_regclass('run_logs') is not null as there");
    if (!on && there) {
      // What is said from now on is in session_turns alone, in a closed conversation too once it is resumed.
      const left = await t.query(
        `update run_logs set caught_up_at = null
         where project = $1 and caught_up_at is not null returning project`,
        [a.project],
      );
      if (left.length) await t.query("select pg_notify('run_turns', $1)", [a.project]);
    }
    await notify(t, [...rows, ...ended]);
    return { changed: rows.length > 0, ended: ended.length };
  });
}

/** SINCE: null: it is off. */
export type SwitchState = { since: string | null; waiting: number };

async function switched(db: Db, a: any): Promise<SwitchState> {
  need("console.switched", a, "project");
  await needConsole(db);
  const [r] = await db.query(
    `select (select switched_at from console_projects where project = $1) as since,
       (select count(*)::int from console_mail where project = $1 and state = 'queued'
          and sent_at > now() - make_interval(hours => $2)) as waiting`,
    [a.project, WAIT_HOURS],
  );
  return { since: isoOrNull(r.since), waiting: r.waiting };
}

/** OP on a hub that has the pictures' table. */
const onHub =
  <T>(op: (t: Tx, a: any) => Promise<T>) =>
  async (db: Db, a?: any): Promise<T> => {
    await needConsole(db);
    return op(db, a);
  };

async function beat(db: Db, a: any): Promise<null> {
  need("courier.beat", a, "machine");
  await needConsole(db);
  await db.query(
    `insert into couriers (machine, release, started_at, beat_at, door_at, key_print, runs)
     values ($1, $2, $3, now(), $4, $5, $6::text::jsonb)
     on conflict (machine) do update set release = excluded.release, started_at = excluded.started_at,
       beat_at = excluded.beat_at, door_at = excluded.door_at, key_print = excluded.key_print, runs = excluded.runs`,
    [
      a.machine,
      a.release ?? null,
      a.startedAt ?? null,
      a.doorAt ?? null,
      a.keyPrint ?? null,
      JSON.stringify(Array.isArray(a.runs) ? a.runs : []),
    ],
  );
  return null;
}

/** MACHINE's last beat: its release, its time and when its courier last had an answer from the hub; null: none yet. */
async function lastBeat(db: Db, a: any) {
  need("courier.last", a, "machine");
  await needConsole(db);
  const [r] = await db.query("select release, beat_at, door_at from couriers where machine = $1", [
    a.machine,
  ]);
  return r ? { release: r.release, beatAt: isoOrNull(r.beat_at), doorAt: isoOrNull(r.door_at) } : null;
}

/** Phone chat's operations, by name (the store's OPS): async (db, args) → a JSON value. */
export const consoleOps = {
  "console.send": send,
  "console.cancel": cancel,
  "console.lookup": lookup,
  "console.bind": bind,
  "console.take": take,
  "console.taken": taken,
  "console.reject": reject,
  "console.seen": seen,
  "console.unanswered": unanswered,
  "console.refuse": refuse,
  "console.expire": expire,
  "console.queued": queued,
  "console.picture": onHub(pics.readPicture),
  "console.strays": onHub(pics.countStrays),
  "console.sweep": onHub(pics.dropPictures),
  "console.switch": switchTo,
  "console.switched": switched,
  "courier.beat": beat,
  "courier.last": lastBeat,
};
