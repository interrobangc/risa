// The hub's operations on messages and the machines' public keys, and `mailOps`: them with the
// mailbox's (hub-mailbox.ts), for the store to serve. Each is an async function of (db, args) to a
// JSON value.
//
// - messages.sync({ entries, imported?, check?, accepted? }): ENTRIES are outbox records (messages.ts
//   messages, each with its store id); in one transaction it inserts each the table lacks,
//   keyed by its id, to_project its `to`, marked imported with IMPORTED (the cutover's copy
//   from git), notifies the channel `messages` once with each project that gained a row
//   (delivered on commit), and returns { taken: [ids] }: the entries whose row is taken; with
//   CHECK (the outbox's stale ids, never inserted) also `held`: those of them the table holds;
//   with ACCEPTED true also `accepted`: the entries the table holds once the call commits. An entry's `launch` (who
//   wrote it, never stored) that was replaced in its seat since: not inserted, and in `replaced` as { id, why }.
// - messages.untaken({ project }): { records, imported: [ids] } for PROJECT's untaken rows in
//   the hub's order (seq), IMPORTED the ids of those the cutover copied; none for project
//   `console` (its rows are read through fleet_read.console_replies). On a hub below the
//   messages-protocol migration, oldest sent first and none imported.
// - messages.taken({ ids, now? }): stamps taken_at (NOW, an ISO time, else the clock) on the
//   rows of IDS not yet stamped, deletes the rows taken (not dropped) over 90 days before NOW,
//   those dropped over 90 days before, and the rows to `console` sent over 90 days before
//   (a dropped row's state stays readable for 90 days after its drop); a row filed in a
//   mailbox goes only once done or dropped over 90 days, never while open; { stamped, deleted }.
// - messages.read({ ids, now? }): stamps read_at (and taken_at, if unset) on the rows of IDS
//   neither read nor dropped; { stamped }.
// - messages.drop({ id, reason, now? }): stamps dropped_at, REASON and taken_at (if unset) on
//   row ID when neither read nor dropped; { dropped: true | false }.
// - messages.sent({ project, session? }): { rows } of the messages PROJECT sent (from SESSION
//   only, when given), by seq: { record, seq, state, takenAt, shownAt, readAt, droppedAt,
//   dropReason }, STATE queued (untaken), delivered (taken), read or dropped, SHOWNAT when a
//   session was first shown it in its mailbox (null below the mailbox migration).
// - messages.states({ ids }): { states: { [id]: { state, dropReason } } }, messages.sent's STATE of those
//   of IDS the table holds.
// - messages.thread({ id }): { rows, missing } the conversation holding ID: `inReplyTo` walked up
//   to the first row on the hub, then every row whose chain reaches it, rows as messages.sent's
//   by seq; MISSING the id the upward walk named with no row, else null.
// - keys.publish({ machine, publicKey }): files MACHINE's public key: { published: true };
//   the same key again { published: false }; a different one refused naming the machine and
//   `risa db keys --replace` (replacing a key takes the user's word).
// - keys.get({ machines }): { keys: { [machine]: publicKey } } for those of MACHINES with one.
// - keys.replace({ machine, publicKey }): sets MACHINE's key; { replaced: the old key | null }.
//   read, drop, sent, states and keys.* answer HubOld on a hub below the messages-protocol migration,
//   as does sync with IMPORTED.
import { mailboxOps, mailboxSchema } from "./hub-mailbox.ts";
import { HubOld, iso, isoOrNull, migrationFiles, schemaOf } from "../store/hub-db.ts";
import type { Db, Tx } from "../store/hub-db.ts";
import { replacedLaunches } from "../store/seat-fence.ts";

/** How long a row is kept: a taken row after its taking (one filed in a mailbox after its done), a dropped row after its drop, a console row after its sending. */
const TAKEN_KEEP = "90 days";

/** The messages-protocol migration's number, from the release's files (renumbered at landing). */
export const protocolSchema = () =>
  migrationFiles().find((f) => f.name === "messages-protocol")?.n ?? Infinity;

/** Whether the hub holds the protocol's columns (seq, imported, read and drop marks, keys). */
const protocolReady = async (db: Tx) => (await schemaOf(db)) >= protocolSchema();

/** The hub checked to hold the protocol's columns first: HubOld naming the migrate command; its schema. */
async function needProtocol(db: Tx) {
  const schema = await schemaOf(db);
  const needed = protocolSchema();
  if (schema < needed) throw new HubOld(schema, needed);
  return schema;
}

/** The project the console's own rows go to: never picked up, read through its view. */
export const CONSOLE_PROJECT = "console";

// Ids and records travel as JSON text, read with jsonb functions: one form both clients
// pass without array types.
const IDS = "(select jsonb_array_elements_text($1::text::jsonb))";

/** A message record, checked enough to file it. */
function entryOf(e: any) {
  const ok =
    typeof e === "object" &&
    e !== null &&
    typeof e.id === "string" &&
    e.id &&
    typeof e.to === "string" &&
    e.to &&
    typeof e.sentAt === "string" &&
    !Number.isNaN(Date.parse(e.sentAt));
  if (!ok) throw new Error(`messages.sync: not a message record (id, to, sentAt): ${JSON.stringify(e)}`);
  return e;
}

/**
 * Those of ENTRIES whose own `launch` was replaced in its seat since it wrote them, each with why, whoever sends them
 * now; one the hub took before that is no such (HOLDING: the ids the table has).
 */
async function replacedEntries(
  t: Tx,
  entries: any[],
  holding: (q: Tx, ids: string[]) => Promise<string[]>,
): Promise<{ id: string; why: string }[]> {
  const launches = entries.map((e) => e.launch).filter((l) => typeof l === "string" && l);
  const lost = await replacedLaunches(t, [...new Set<string>(launches)]);
  if (!lost.size) return [];
  const late = entries.flatMap((e) => (lost.has(e.launch) ? [{ id: e.id, why: lost.get(e.launch)! }] : []));
  const here = new Set(
    await holding(
      t,
      late.map((e) => e.id),
    ),
  );
  return late.filter((e) => !here.has(e.id));
}

async function syncMessages(db: Db, a: any) {
  const entries: any[] = (Array.isArray(a?.entries) ? a.entries : []).map(entryOf);
  const imported = a?.imported === true;
  const check: string[] = (Array.isArray(a?.check) ? a.check : []).filter(
    (id: unknown) => typeof id === "string" && id,
  );
  /** Those of IDS the table holds. */
  const holding = async (q: Tx, ids: string[]) =>
    (await q.query(`select id from messages where id in ${IDS}`, [JSON.stringify(ids)])).map((r) => r.id);
  /** With CHECK, `held`: those of its ids the table holds; without, no `held`. */
  const held = async (q: Tx) => (check.length ? { held: await holding(q, check) } : {});
  if (!entries.length)
    return { taken: [], ...(await held(db)), ...(a?.accepted === true ? { accepted: [] } : {}) };
  if (imported) await needProtocol(db);
  return db.tx(async (t) => {
    const gained = new Set();
    const replaced = await replacedEntries(t, entries, holding);
    const known = new Set(replaced.map((r) => r.id));
    for (const { launch: _wrote, ...e } of entries) {
      if (known.has(e.id)) continue;
      const rows = await t.query(
        imported
          ? `insert into messages (id, to_project, record, sent_at, imported) values ($1, $2, $3::text::jsonb, $4, true)
             on conflict (id) do nothing returning to_project`
          : `insert into messages (id, to_project, record, sent_at) values ($1, $2, $3::text::jsonb, $4)
             on conflict (id) do nothing returning to_project`,
        [e.id, e.to, JSON.stringify(e), e.sentAt],
      );
      for (const r of rows) gained.add(r.to_project);
    }
    for (const project of gained) await t.query("select pg_notify('messages', $1)", [project]);
    const taken = await t.query(`select id from messages where id in ${IDS} and taken_at is not null`, [
      JSON.stringify(entries.map((e) => e.id)),
    ]);
    const ids = new Set(taken.map((r) => r.id));
    const accepted =
      a?.accepted === true
        ? {
            accepted: await holding(
              t,
              entries.map((e) => e.id),
            ),
          }
        : {};
    return {
      taken: entries.map((e) => e.id).filter((id) => ids.has(id)),
      ...(await held(t)),
      ...accepted,
      ...(replaced.length ? { replaced } : {}),
    };
  });
}

const recordOf = (r: any) => (typeof r.record === "string" ? JSON.parse(r.record) : r.record);

async function untakenMessages(db: Db, a: any) {
  const project = a?.project;
  if (typeof project !== "string" || !project) throw new Error("messages.untaken: no project");
  if (project === CONSOLE_PROJECT) return { records: [], imported: [] };
  if (!(await protocolReady(db))) {
    const rows = await db.query(
      `select record from messages where to_project = $1 and taken_at is null order by sent_at, id`,
      [project],
    );
    return { records: rows.map(recordOf), imported: [] };
  }
  const rows = await db.query(
    `select record, imported from messages where to_project = $1 and taken_at is null order by seq`,
    [project],
  );
  return {
    records: rows.map(recordOf),
    imported: rows.filter((r) => r.imported).map((r) => recordOf(r).id),
  };
}

async function takenMessages(db: Db, a: any) {
  const ids: string[] = Array.isArray(a?.ids) ? a.ids.filter((id: unknown) => typeof id === "string") : [];
  const now = a?.now ? iso(a.now) : new Date().toISOString();
  const schema = await schemaOf(db);
  return db.tx(async (t) => {
    const stamped = ids.length
      ? await t.query(
          `update messages set taken_at = $2 where id in ${IDS} and taken_at is null returning id`,
          [JSON.stringify(ids), now],
        )
      : [];
    const keep = `$1::timestamptz - interval '${TAKEN_KEEP}'`;
    const unfiled = `(taken_at < ${keep} and dropped_at is null)
             or dropped_at < ${keep}
             or (to_project = '${CONSOLE_PROJECT}' and sent_at < ${keep})`;
    const deleted = await t.query(
      schema >= mailboxSchema()
        ? `delete from messages where (box is null and (${unfiled}))
             or (box is not null and (read_at < ${keep} or dropped_at < ${keep}))
           returning id`
        : schema >= protocolSchema()
          ? `delete from messages where ${unfiled} returning id`
          : `delete from messages where taken_at < ${keep} returning id`,
      [now],
    );
    return { stamped: stamped.length, deleted: deleted.length };
  });
}

async function readMessages(db: Db, a: any) {
  await needProtocol(db);
  const ids: string[] = Array.isArray(a?.ids) ? a.ids.filter((id: unknown) => typeof id === "string") : [];
  if (!ids.length) return { stamped: 0 };
  const now = a?.now ? iso(a.now) : new Date().toISOString();
  const rows = await db.query(
    `update messages set read_at = $2, taken_at = coalesce(taken_at, $2)
     where id in ${IDS} and read_at is null and dropped_at is null returning id`,
    [JSON.stringify(ids), now],
  );
  return { stamped: rows.length };
}

async function dropMessage(db: Db, a: any) {
  await needProtocol(db);
  const id = a?.id;
  const reason = typeof a?.reason === "string" ? a.reason.trim() : "";
  if (typeof id !== "string" || !id) throw new Error("messages.drop: no id");
  if (!reason) throw new Error(`messages.drop: no reason to drop ${id}`);
  const now = a?.now ? iso(a.now) : new Date().toISOString();
  const rows = await db.query(
    `update messages set dropped_at = $2, drop_reason = $3, taken_at = coalesce(taken_at, $2)
     where id = $1 and dropped_at is null and read_at is null returning id`,
    [id, now, reason],
  );
  return { dropped: rows.length === 1 };
}

/** A row's state for its sender: dropped, read, delivered (taken) or queued. */
const stateOf = (r: any) =>
  r.dropped_at ? "dropped" : r.read_at ? "read" : r.taken_at ? "delivered" : "queued";

/** The shown_at column PREFIX'd as a hub at SCHEMA holds it: null below the mailbox migration. */
const shownAtOf = (schema: number, prefix = "") =>
  schema >= mailboxSchema() ? `${prefix}shown_at` : "null::timestamptz as shown_at";

/** A row as its sender reads it. */
const sentRow = (r: any) => ({
  record: recordOf(r),
  seq: Number(r.seq),
  state: stateOf(r),
  takenAt: isoOrNull(r.taken_at),
  shownAt: isoOrNull(r.shown_at),
  readAt: isoOrNull(r.read_at),
  droppedAt: isoOrNull(r.dropped_at),
  dropReason: r.drop_reason ?? null,
});

async function sentMessages(db: Db, a: any) {
  const schema = await needProtocol(db);
  const project = a?.project;
  if (typeof project !== "string" || !project) throw new Error("messages.sent: no project");
  const session = typeof a?.session === "string" && a.session ? a.session : null;
  const rows = await db.query(
    `select record, seq, taken_at, ${shownAtOf(schema)}, read_at, dropped_at, drop_reason from messages
     where record->'from'->>'project' = $1 and ($2::text is null or record->'from'->>'session' = $2)
     order by seq`,
    [project, session],
  );
  return {
    rows: rows.map(sentRow),
  };
}

async function messageStates(db: Db, a: any) {
  await needProtocol(db);
  const ids: string[] = Array.isArray(a?.ids) ? a.ids.filter((id: unknown) => typeof id === "string") : [];
  const rows = await db.query(
    `select id, taken_at, read_at, dropped_at, drop_reason from messages where id in ${IDS}`,
    [JSON.stringify(ids)],
  );
  return {
    states: Object.fromEntries(
      rows.map((r) => [r.id, { state: stateOf(r), dropReason: r.drop_reason ?? null }]),
    ),
  };
}

/**
 * The conversation holding ID: one recursive query walks `inReplyTo` up from ID's row to the
 * first row the hub holds, then down to every row whose chain reaches it. `rows` by seq
 * (as messages.sent's), `missing` the id the upward walk named with no row, else null. The upward
 * walk carries its path and stops at the first row it has met, so a loop of replies ends (RISA-3466).
 */
async function threadMessages(db: Db, a: any) {
  const schema = await needProtocol(db);
  const id = a?.id;
  if (typeof id !== "string" || !id) throw new Error("messages.thread: no id");
  const rows = await db.query(
    `with recursive up(id, parent, depth, path) as (
       select id, record->>'inReplyTo', 0, array[id] from messages where id = $1
       union
       select m.id, m.record->>'inReplyTo', up.depth + 1, up.path || m.id
       from messages m join up on m.id = up.parent
       where m.id <> all(up.path)
     ),
     root as (select id, parent from up order by depth desc limit 1),
     down(id) as (
       select id from root
       union
       select m.id from messages m join down on m.record->>'inReplyTo' = down.id
     )
     select m.record, m.seq, m.taken_at, ${shownAtOf(schema, "m.")}, m.read_at, m.dropped_at, m.drop_reason,
            (select parent from root
             where not exists (select 1 from messages p where p.id = root.parent)) as missing
     from messages m join down on m.id = down.id order by m.seq`,
    [id],
  );
  return {
    rows: rows.map(sentRow),
    missing: rows.length ? (rows[0].missing ?? null) : null,
  };
}

/** MACHINE and PUBLICKEY of NAME's args, both non-empty strings. */
function keyArgs(name: string, a: any) {
  const machine = a?.machine;
  const publicKey = a?.publicKey;
  if (typeof machine !== "string" || !machine) throw new Error(`${name}: no machine`);
  if (typeof publicKey !== "string" || !publicKey.trim())
    throw new Error(`${name}: no public key for ${machine}`);
  return { machine, publicKey: publicKey.trim() };
}

async function publishKey(db: Db, a: any) {
  await needProtocol(db);
  const { machine, publicKey } = keyArgs("keys.publish", a);
  return db.tx(async (t) => {
    const added = await t.query(
      `insert into machine_keys (machine, public_key, published_at) values ($1, $2, now())
       on conflict (machine) do nothing returning machine`,
      [machine, publicKey],
    );
    if (added.length) return { published: true };
    const [held] = await t.query("select public_key from machine_keys where machine = $1", [machine]);
    if (held.public_key === publicKey) return { published: false };
    throw new Error(
      `keys.publish: machine ${machine} already has a different public key on the hub; replacing it takes the user's word: risa db keys --replace ${machine} --key <public key>`,
    );
  });
}

async function getKeys(db: Db, a: any) {
  await needProtocol(db);
  const machines: string[] = Array.isArray(a?.machines)
    ? a.machines.filter((m: unknown) => typeof m === "string")
    : [];
  if (!machines.length) return { keys: {} };
  const rows = await db.query(`select machine, public_key from machine_keys where machine in ${IDS}`, [
    JSON.stringify(machines),
  ]);
  return { keys: Object.fromEntries(rows.map((r) => [r.machine, r.public_key])) };
}

async function replaceKey(db: Db, a: any) {
  await needProtocol(db);
  const { machine, publicKey } = keyArgs("keys.replace", a);
  return db.tx(async (t) => {
    const [held] = await t.query("select public_key from machine_keys where machine = $1 for update", [
      machine,
    ]);
    await t.query(
      `insert into machine_keys (machine, public_key, published_at) values ($1, $2, now())
       on conflict (machine) do update set public_key = excluded.public_key, published_at = excluded.published_at`,
      [machine, publicKey],
    );
    return { replaced: held?.public_key ?? null };
  });
}

/** The messages', the mailbox's and the keys' operations, by name (hub-ops.ts OPS). */
export const mailOps = {
  ...mailboxOps,
  "messages.sync": syncMessages,
  "messages.untaken": untakenMessages,
  "messages.taken": takenMessages,
  "messages.read": readMessages,
  "messages.drop": dropMessage,
  "messages.sent": sentMessages,
  "messages.states": messageStates,
  "messages.thread": threadMessages,
  "keys.publish": publishKey,
  "keys.get": getKeys,
  "keys.replace": replaceKey,
};
