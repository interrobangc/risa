// The phone notices on the hub: the operations the store serves (hub-ops.ts) over the `phone_notices` table of
// db/migrations/NNN-phone-notices.sql. A notice is a ping the user asked for, an alarm for an outage, the line that
// says it is over, or a usage warning; a question is none (hub-asks.ts). A console reads fleet_read.phone_notices.
//
// - phone.file({ kind, project, title, text, machine, session?, tag?, said?, id?, createdAt?, sentAt? }): files one,
//   which lapses LAPSE_HOURS after it was made. With ID a second filing of it changes nothing. CREATEDAT and SENTAT:
//   one that rang while the hub was down. An alarm needs a TAG, one an outage: { id, filed: true }; or, one with its
//   tag being open, { id, filed: false, open } with that one, which is marked sent when SENTAT says this one rang.
//   One that rang so while another machine's of its tag was open, over since, is filed as over too: { id, filed: true }.
//   Deletes what is over KEEP_DAYS old, and ends the agents' alarms, and one of its tag, past
//   their time: a machine that never came back ends none of its own.
// - phone.over({ id } or { tag }, with { text, title?, project?, session?, machine }): ends the open alarm:
//   { ended, over }, its id and its `over` notice's, which is filed only when a phone took the alarm; both null when
//   none is open. One whose sender says only later that a phone took it gets its `over` then.
// - phone.claim({ id, machine }): { claimed: true, seconds }, or { claimed: false, reason }: `closed` (expired, over or
//   unknown), `sent`, `failed`, or `held` by another machine, whose unsent claim lapses after CLAIM_SECONDS. The one
//   that has it may claim again.
// - phone.sent({ id }): { sent }, whether it is there to mark. phone.failed({ id, why }): { failed }, false for one
//   sent or gone.
// - phone.open(): the open alarms, oldest first. phone.unsent({ seconds }): the alarms and overs to send that were made
//   over SECONDS ago and that no claim holds. Both as noticeOf gives one.
//
// Each answers HubOld on a hub below the migration.
import { randomUUID } from "node:crypto";
import { HubOld, iso, migrationFiles, schemaOf } from "../store/hub-db.ts";
import type { Db, Tx } from "../store/hub-db.ts";
import { CLAIM_SECONDS } from "./hub-asks.ts";

/** How long after it was made a notice of each kind may still ring, in hours. */
export const LAPSE_HOURS = { ping: 1, alarm: 24, over: 6, usage: 12 } as const;
export type PhoneKind = keyof typeof LAPSE_HOURS;
/** How long a notice is kept. */
const KEEP_DAYS = 30;
/** The tag of an agent's alarm; one that rang beside an open one adds `:<its own>`. */
export const AGENT_TAG = "agent";

/** The record that holds the devices signed up for pushes, `{ devices }`: useless without a console's signing key. */
export const PHONE_DEVICES = { kind: "phone-devices", key: "fleet" } as const;

/** A notice as the operations give it. */
export type PhoneNotice = {
  id: string;
  kind: PhoneKind;
  project: string;
  session: string | null;
  title: string;
  text: string;
  tag: string | null;
  machine: string;
  created_at: string;
  expires_at: string;
  sent_at: string | null;
};

const COLUMNS =
  "id, kind, project, session, title, text, tag, machine, created_at, expires_at, sent_at, over_text";
const OPEN = "kind = 'alarm' and over_at is null";
const AGENTS = `(tag = '${AGENT_TAG}' or tag like '${AGENT_TAG}:%')`;
/** Still to be sent. */
const LIVE = "expires_at > now() and over_at is null and sent_at is null and failed_at is null";

const noticeOf = (r: any): PhoneNotice => ({
  id: r.id,
  kind: r.kind,
  project: r.project,
  session: r.session ?? null,
  title: r.title,
  text: r.text,
  tag: r.tag ?? null,
  machine: r.machine,
  created_at: iso(r.created_at),
  expires_at: iso(r.expires_at),
  sent_at: r.sent_at == null ? null : iso(r.sent_at),
});

/** Throws HubOld on a hub without the table, and an Error for a WANTED field of A that is no text. */
async function checked(db: Db, name: string, a: any, wanted: string[]) {
  for (const key of wanted)
    if (typeof a?.[key] !== "string" || !a[key].trim()) throw new Error(`${name}: no ${key}`);
  const schema = await schemaOf(db);
  // By name: the number may change at a landing.
  const needed = migrationFiles().find((f) => f.name === "phone-notices")?.n ?? Infinity;
  if (schema < needed) throw new HubOld(schema, needed);
}

/** Insert one; its id, or null when its id or its tag's open alarm is there already. */
async function insert(t: Tx, n: any): Promise<string | null> {
  const [row] = await t.query(
    `insert into phone_notices
       (id, kind, project, session, title, text, tag, machine, said, created_at, sent_at, expires_at)
     select $1, $2, $3, $4, $5, $6, $7, $8, $9, x.made, $11::timestamptz, x.made + make_interval(hours => $12::int)
       from (select coalesce($10::timestamptz, now()) as made) x
     on conflict do nothing returning id`,
    [
      n.id ?? randomUUID(),
      n.kind,
      n.project,
      n.session ?? null,
      n.title,
      n.text,
      n.tag ?? null,
      n.machine,
      n.said ?? null,
      n.createdAt ?? null,
      n.sentAt ?? null,
      LAPSE_HOURS[n.kind as PhoneKind],
    ],
  );
  return row?.id ?? null;
}

async function file(db: Db, a: any) {
  await checked(db, "phone.file", a, ["kind", "project", "title", "text", "machine"]);
  if (!Object.hasOwn(LAPSE_HOURS, a.kind)) throw new Error(`phone.file: no kind ${JSON.stringify(a.kind)}`);
  if (a.kind === "alarm" && !a.tag) throw new Error("phone.file: an alarm needs a tag");
  return db.tx(async (t) => {
    await t.query(
      `update phone_notices set over_at = now() where ${OPEN} and (${AGENTS} or tag = $1) and expires_at <= now()`,
      // One that rang with the hub down may be of the same outage: that alarm is left to its own end.
      [a.sentAt ? null : (a.tag ?? null)],
    );
    await t.query(
      `delete from phone_notices where created_at < now() - make_interval(days => ${KEEP_DAYS}) and not (${OPEN})`,
    );
    const id = await insert(t, a);
    if (id && a.kind === "alarm" && a.sentAt) await endedElsewhere(t, id);
    if (id) return { id, filed: true };
    const [open] = await t.query(
      `update phone_notices set sent_at = coalesce(sent_at, $2::timestamptz) where ${OPEN} and tag = $1
         returning ${COLUMNS}`,
      [a.tag ?? null, a.sentAt ?? null],
    );
    // None open by that tag: this very notice was filed before.
    return open && open.id !== a.id
      ? { id: open.id, filed: false, open: noticeOf(open) }
      : { id: a.id, filed: true };
  });
}

/** Ends alarm ID, which rang with the hub down, where another of its tag that was open then is over: one outage has one end. */
const endedElsewhere = (t: Tx, id: string) =>
  t.query(
    `update phone_notices mine set over_at = now() from phone_notices other
       where mine.id = $1 and other.kind = 'alarm' and other.tag = mine.tag and other.id <> mine.id
         and other.sent_at is not null and other.over_at > mine.created_at`,
    [id],
  );

/** File ALARM's `over`, by MORE's texts where it has them. */
const fileOver = (t: Tx, alarm: any, more: any = {}) =>
  insert(t, {
    kind: "over",
    project: more.project ?? alarm.project,
    session: more.session ?? alarm.session,
    title: more.title ?? alarm.title,
    text: more.text ?? alarm.over_text,
    tag: alarm.tag,
    machine: more.machine ?? alarm.machine,
  });

async function over(db: Db, a: any) {
  await checked(db, "phone.over", a, [a?.id ? "id" : "tag", "text", "machine"]);
  return db.tx(async (t) => {
    const [alarm] = await t.query(
      `update phone_notices set over_at = now(), over_text = $2 where ${OPEN} and ${a.id ? "id" : "tag"} = $1
         returning ${COLUMNS}`,
      [a.id ?? a.tag, a.text],
    );
    if (!alarm) return { ended: null, over: null };
    return { ended: alarm.id, over: alarm.sent_at == null ? null : await fileOver(t, alarm, a) };
  });
}

async function claim(db: Db, a: any) {
  await checked(db, "phone.claim", a, ["id", "machine"]);
  const [got] = await db.query(
    `update phone_notices set claimed_by = $2, claimed_at = now() where id = $1 and ${LIVE}
       and (claimed_by is null or claimed_by = $2
         or claimed_at <= now() - make_interval(secs => ${CLAIM_SECONDS}))
     returning id`,
    [a.id, a.machine],
  );
  if (got) return { claimed: true, seconds: CLAIM_SECONDS };
  // Why not, for the caller to read: it decides nothing.
  const [now] = await db.query(
    `select sent_at is not null as sent, failed_at is not null as failed,
       expires_at <= now() or over_at is not null as closed from phone_notices where id = $1`,
    [a.id],
  );
  const reason = now?.sent ? "sent" : !now || now.closed ? "closed" : now.failed ? "failed" : "held";
  return { claimed: false, reason };
}

async function sent(db: Db, a: any) {
  await checked(db, "phone.sent", a, ["id"]);
  return db.tx(async (t) => {
    const [first] = await t.query(
      `update phone_notices set sent_at = now(), failed_at = null, failed_why = null where id = $1 and sent_at is null
         returning ${COLUMNS}`,
      [a.id],
    );
    // It ended as it was being sent: the user, rung after all, is told so.
    if (first?.over_text != null) await fileOver(t, first);
    if (first) return { sent: true };
    const [there] = await t.query("select 1 as there from phone_notices where id = $1", [a.id]);
    return { sent: Boolean(there) };
  });
}

async function failed(db: Db, a: any) {
  await checked(db, "phone.failed", a, ["id", "why"]);
  const [marked] = await db.query(
    `update phone_notices set failed_at = coalesce(failed_at, now()), failed_why = $2
       where id = $1 and sent_at is null returning id`,
    [a.id, a.why],
  );
  return { failed: Boolean(marked) };
}

async function openAlarms(db: Db, a: any) {
  await checked(db, "phone.open", a, []);
  const rows = await db.query(
    `select ${COLUMNS} from phone_notices where ${OPEN} and not (${AGENTS} and expires_at <= now())
       order by created_at, id`,
  );
  return rows.map(noticeOf);
}

async function unsent(db: Db, a: any) {
  await checked(db, "phone.unsent", a, []);
  const rows = await db.query(
    `select ${COLUMNS} from phone_notices where kind in ('alarm', 'over') and ${LIVE}
       and created_at <= now() - make_interval(secs => $1::int)
       and (claimed_at is null or claimed_at <= now() - make_interval(secs => ${CLAIM_SECONDS}))
       order by created_at, id`,
    [Number(a?.seconds ?? 0)],
  );
  return rows.map(noticeOf);
}

/** The phone notices' operations, by name: async (db, args) → a JSON value. */
export const phoneOps = {
  "phone.file": file,
  "phone.over": over,
  "phone.claim": claim,
  "phone.sent": sent,
  "phone.failed": failed,
  "phone.open": openAlarms,
  "phone.unsent": unsent,
};
