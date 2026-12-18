// The hub's operations (fleet-state, RISA-1325): one table of async functions of (db, args),
// each run by the child process loops/store/hub.ts hubCall starts, and called directly by tests.
//
// - claims.list({ project? }): the claims as a Claims value (fleet-claims.ts), each claim
//   with its `fence`; one project's with PROJECT.
// - claims.edit({ project, edit, args }): in one transaction, under a per-project advisory
//   lock, loads PROJECT's rows as a Claims value, runs the pure edit EDIT names (claim,
//   renew, land, drop: claimTopic, renew, land, drop) on it with ARGS, and writes what
//   changed: a new row, or one whose machine changed, takes a new fence from claims_fence;
//   any other changed row keeps its fence; a removed claim is deleted. Returns
//   { holder, written } as the store wrappers do: holder with its fence, written the
//   number of rows changed, null when none.
// - claims.import(claims): replaces every row with a Claims value (the git file's, at the
//   cutover), each claim given a new fence; returns { imported }.
// - claims.export(): every claim as the git file holds them, without fences.
// - messages.sync({ entries, imported?, check?, accepted? }): ENTRIES are outbox records (loops/asks/messages.ts
//   messages, each with its store id); in one transaction it inserts each the table lacks,
//   keyed by its id, to_project its `to`, marked imported with IMPORTED (the cutover's copy
//   from git), notifies the channel `messages` once with each project that gained a row
//   (delivered on commit), and returns { taken: [ids] }: the entries whose row is taken; with
//   CHECK (the outbox's stale ids, never inserted) also `held`: those of them the table holds;
//   with ACCEPTED true also `accepted`: the entries the table holds once the call commits.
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
// - messages.thread({ id }): { rows, missing } the conversation holding ID: `inReplyTo` walked up
//   to the first row on the hub, then every row whose chain reaches it, rows as messages.sent's
//   by seq; MISSING the id the upward walk named with no row, else null.
// - mailbox.file, list, shown, done, move, summary: a machine's mailboxes, their state on the
//   message rows (loops/store/hub-mailbox.ts MAILBOX_OPS), each answering HubOld on a hub
//   below the mailbox migration.
// - turns.append, turns.last, turns.draft: the turn log of every session's turns and a reply's
//   text so far (loops/store/hub-turns.ts TURNS_OPS), each answering HubOld on a hub below its
//   migration (session-turns; turns.draft session-drafts).
// - keys.publish({ machine, publicKey }): files MACHINE's public key: { published: true };
//   the same key again { published: false }; a different one refused naming the machine and
//   `risa db keys --replace` (replacing a key takes the user's word).
// - keys.get({ machines }): { keys: { [machine]: publicKey } } for those of MACHINES with one.
// - keys.replace({ machine, publicKey }): sets MACHINE's key; { replaced: the old key | null }.
//   read, drop, sent and keys.* answer HubOld on a hub below the messages-protocol migration,
//   as does sync with IMPORTED.
// - facts.publish, facts.list: the machines' facts (loops/fleet/state-facts.ts publishFacts,
//   listFacts).
// - notes.add({ project, text }): files one coordinator note (agent-roles: loops/sessions/coordinator.ts)
//   and returns its id; refuses an empty text or one over NOTE_MAX characters.
// - notes.list({ project }): PROJECT's notes, oldest first: [{ id, text, at }].
// - notes.done({ project, ids }): deletes PROJECT's notes of IDS; returns how many.
//   Each refuses a missing project, and each answers HubOld (naming the migrate command) on
//   a hub below the coordinator-notes migration: LOWEST_SCHEMA stays below it, so every
//   other caller still works on such a hub.
// - records.put({ kind, key, record, at, ifAt? }): replaces the row of KIND (digest, machine) and
//   KEY with RECORD (a JSON document) and AT (the record's own time; default the clock); given IFAT
//   only where the row's at is still that (null: only where there is no row), in one statement.
//   Returns { written }, false for a row left so.
// - records.list({ kind }): KIND's rows, ordered by key: [{ key, record }].
// - records.import({ kind, rows }): puts each of ROWS ([{ key, record, at }]) in one
//   transaction; returns { imported }.
// - records.delete({ kind, key, notAfter?, ifAt? }): deletes the one row of KIND (digest, machine or
//   dispatch-pause only; any other kind refused) and KEY, given NOTAFTER only where its at is no later,
//   given IFAT only where its at is exactly that (one statement, so a row rewritten since the
//   caller's stale check stays); returns { deleted: <its at> | null }, and
//   { deleted: null, newer: <its at> } for a row NOTAFTER kept.
//   Each refuses a hub below the fleet-records migration with HubOld, as the notes do.
// - answers.add({ project, entry, now?, keepMs? }): in one transaction, raises PROJECT's
//   answer_seq row (which locks it) and inserts ENTRY (an answers file's entry, its n and
//   applied ignored) under the new n; refused (AnswerRefused) when an unapplied row
//   answers the same ask (id and askedAt, as fleet-asks.ts addAnswer matches); deletes
//   PROJECT's rows applied more than KEEPMS (the caller's KEEP_MS; default 7 days) before
//   NOW. Returns { n }.
// - answers.list({ project? }): { [project]: { v: 1, seq, answers } }, each project's
//   entries in the answers file's shape (n and applied included), by n; one project's with
//   PROJECT (an empty one when it has none).
// - answers.applied({ project, marks }): sets the applied mark ({ at, ok, line }) of each
//   of MARKS ([{ n, at, ok, line }]) on PROJECT's unapplied row n; returns { marked }.
// - answers.import({ files }): FILES are [{ project, seq, answers }] (an answers file's
//   value with its project); in one transaction writes each entry under its own n and
//   raises each project's answer_seq to the file's seq (or its highest n); { imported }.
//   Each refuses a hub below the fleet-records migration with HubOld.
// - landing.edit({ project, edit, args, now? }): in one transaction, under a per-project
//   advisory lock, loads PROJECT's landing_queue rows, sweeps them (loops/landing/land-queue.ts
//   sweep, the cap from capMs), runs the edit EDIT names (join, renew, commit, leave) with
//   ARGS at NOW (an ISO time, else the clock), and writes only what changed: a row deleted
//   for each entry gone, inserted for a new one, updated for a changed one; a
//   coordinator_notes row (noteText) for each note the sweep names, its noted_at stamped.
//   Returns the edit's result, a new entry's id filled in.
// - landing.list({ project, now? }): PROJECT's entries in queue order after a sweep at NOW
//   that writes nothing.
//   Both answer HubOld on a hub below the landing-queue migration, as the notes do.
// - journal.step({ project, machine, branch, step?, fields?, now? }): writes the landing journal's
//   row of PROJECT, MACHINE and BRANCH in one statement: FIELDS (an object) merged into its record,
//   and with STEP its step and `at` (NOW, an ISO time, else the clock) set; a new row's record
//   starts with `started` (NOW). A call with no STEP is a note. Returns the record.
// - journal.drop({ project, machine, branch }): deletes that row; { dropped: true | false }.
// - journal.list({ project, machine }): MACHINE's records of PROJECT, by branch: [record], each
//   with its row's branch unless the record names one.
//   Each refuses a missing project, machine or branch and answers HubOld on a hub below the
//   landing-journal migration.
// - skeptic.record, get, list, use, planStart, planStartOf, import: the skeptic's records
//   (loops/store/hub-skeptics.ts SKEPTIC_OPS), each answering HubOld on a hub below the
//   skeptic-records migration.
// - requests.create, list, change, prune: the session requests of hub-backed projects
//   (loops/store/hub-requests.ts REQUEST_OPS), each answering HubOld on a hub below the
//   session-requests migration.
// - cost.put, cost.rows, cost.topics: the cost ledger (loops/cost/hub-cost.ts COST_OPS), each
//   answering HubOld on a hub below the cost-rows migration.
// - asks.create({ project, machine, ask, key? }): in one transaction raises PROJECT's ask_seq row
//   (which locks it) and stores ASK (an ask's document) under the new id a<n>, its id set to
//   it, rev 1, MACHINE the filer, kind, asked_at and done_at from its kind, askedAt and
//   doneAt; returns { id }. With KEY (asks-queue.ts: a queued ask's key, kept as the
//   document's queueKey), once that row is locked and before a number is taken, a row of
//   PROJECT whose document's queueKey is KEY returns its id and nothing is created.
// - asks.get({ project, id }): { ask, rev, machine, archived }, or null.
// - asks.list({ project, archived? }): PROJECT's asks by number, each as asks.get gives it;
//   archived ones only with ARCHIVED.
// - asks.update({ project, id, rev, ask }): writes ASK and raises rev when the row's rev is
//   REV and it is not archived: { ok: true, rev }; { ok: false } otherwise.
// - asks.archive({ project, ids, at? }): sets archived_at (AT, else the clock) on the
//   unarchived rows of IDS; returns how many.
// - asks.state({ project }): { home }: whether PROJECT's first import has happened.
// - asks.import({ project, machine, home, asks, highest }): in one transaction, holding
//   PROJECT's ask_seq row. With HOME false before the first import: { wait: "home" },
//   nothing stored. Else each of ASKS (documents with their id; `archived: true` stores one
//   archived, the flag dropped) is stored under its id when that is free, skipped when it is
//   held by the same ask (same askedAt and session), and stored under the next number when
//   held by another ask, unless a row of the project already holds the same ask (an
//   earlier run renumbered it: skipped): never overwritten. ask_seq ends at least at HIGHEST and every
//   number stored; the first import sets its home_at. Returns { imported, skipped,
//   renumbered: [{ from, to }] }.
//   Each refuses a missing project and answers HubOld on a hub below the asks migration;
//   create, update, archive and import notify the channel `asks` with the project.
// - backlog.state({ project }): { rows, live, rev }: whether PROJECT has a backlog_projects
//   row, whether its live_at is set, its rev (null without a row).
// - backlog.read({ project, archived?, queue? }): { rev, preamble, archivePreamble, items, topics }:
//   the items ({ n, id, type, title, status, prd, owner, commit, waits, notify, notes,
//   archived }) by n, the topics ({ topic, pos, flags, held, after, hot, notes, review,
//   archived }) by pos, unarchived only; the archived ones too with ARCHIVED. Null without a
//   row. One state: the project's row is read first, held for share. ARCHIVEPREAMBLE null:
//   no archive file (import and write store a null as null, "" as ""). With QUEUE (a
//   queue's key) also `applied`: the highest number backlog.write applied for it (0: none).
// - backlog.write({ project, rev, put?, drop?, topics?, preamble?, archivePreamble?, queue? }):
//   in one transaction holding PROJECT's row (REV 0 creates a missing one). With QUEUE
//   ({ key, n }) and queues[key] >= n: { ok: true, already: true }, nothing stored, whatever
//   REV. REV not the row's: { ok: false }, nothing stored. Else upserts each of PUT (items,
//   their n given or the id's number) by n, deletes each n of DROP, replaces all PROJECT's
//   topic rows (archived ones included) with TOPICS when given, sets the texts when given
//   (ARCHIVEPREAMBLE given as null: no archive file),
//   raises rev by one, sets live_at when null and queues[key] to n: { ok: true, rev }.
//   With SNAPSHOT, on a project not live whose stored snapshot isn't SNAPSHOT:
//   { ok: false, stale: true }, nothing stored (a live project ignores it).
// - backlog.import({ project, items, topics, preamble, archivePreamble, snapshot? }):
//   { ok: false, live: true } for a live project; else in one transaction replaces
//   PROJECT's items, topics and texts with these and records SNAPSHOT (the copied files'
//   hashes, as the switch file holds them), rev raised by one (never reset: a write read
//   on an earlier import fails its rev check and edits again), live_at left null:
//   { ok: true, items, topics } (counts).
// - backlog.confirm({ project, snapshot? }): in one transaction, sets live_at when null:
//   { ok: true }; with SNAPSHOT not the stored one on a project not live, { ok: false,
//   stale: true }, not live (the mover imports again); { ok: false } without a row.
//   Each refuses a missing project and answers HubOld on a hub below the backlog migration.
//   No history is kept: rev is a counter, a write stores no message.
// - store.moved({ store }): notifies the channel `store` with STORE (the inbox store's
//   identity), so the watchers fetch it.
//
// Claims come back ordered by project and topic; `at` and `renewedAt` as ISO strings
// (timestamptz, so a time without milliseconds comes back with them).
//
// Run as a program it is the child: it reads { op, args } as JSON on stdin, connects to
// RISA_HUB_URL, refuses a hub below LOWEST_SCHEMA (HubOld), runs the operation and prints
// one line: { ok: true, result } or { ok: false, error: { name, message, … } }.
import { readFileSync, realpathSync, writeSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CLAIMS_V, ClaimsError, claimTopic, drop, land, renew } from "../fleet/fleet-claims.ts";
import type { Claim, Claims, Edit } from "../fleet/fleet-claims.ts";
import { COST_OPS } from "../cost/hub-cost.ts";
import { HubDown, HubOld, LOWEST_SCHEMA, connect, migrationFiles, schemaOf } from "./hub-db.ts";
import type { Db, Tx } from "./hub-db.ts";
import { MAILBOX_OPS, mailboxSchema } from "./hub-mailbox.ts";
import { REQUEST_OPS } from "./hub-requests.ts";
import { SKEPTIC_OPS } from "./hub-skeptics.ts";
import { TURNS_OPS } from "./hub-turns.ts";
import { EDITS as QUEUE_EDITS, capMs, noteText, order, sweep } from "../landing/land-queue.ts";
import type { QueueEdit, QueueEntry } from "../landing/land-queue.ts";
import { listFacts, publishFacts } from "../fleet/state-facts.ts";

// pg_advisory_xact_lock's first key for claims.edit; the second is the project's hash.
const CLAIMS_LOCK = 1325;

const EDITS: Record<string, (claims: Claims, args: any) => Edit> = { claim: claimTopic, renew, land, drop };

const COLUMNS = `project, topic, machine, account, at, renewed_at, state, fence`;

const iso = (v: any) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());

type Fenced = Claim & { fence: number };

/** A row as a claim, with its fence. */
const toClaim = (r: any): Fenced => ({
  project: r.project,
  topic: r.topic,
  machine: r.machine,
  account: r.account ?? null,
  at: iso(r.at),
  renewedAt: iso(r.renewed_at),
  state: r.state,
  fence: Number(r.fence),
});

/** A claim's column values, fence aside: project … state. */
const values = (c: Claim) => [c.project, c.topic, c.machine, c.account ?? null, c.at, c.renewedAt, c.state];

async function list(db: Tx, a?: any): Promise<{ v: typeof CLAIMS_V; claims: Fenced[] }> {
  const project = a?.project;
  const rows = project
    ? await db.query(`select ${COLUMNS} from claims where project = $1 order by project, topic`, [project])
    : await db.query(`select ${COLUMNS} from claims order by project, topic`);
  return { v: CLAIMS_V, claims: rows.map(toClaim) };
}

/** Write CLAIM's row: a new fence when FRESH, else its fence kept. Returns the fence. */
async function put(t: Tx, c: Claim, fresh: boolean) {
  const [r] = await t.query(
    `insert into claims (${COLUMNS}) values ($1, $2, $3, $4, $5, $6, $7, nextval('claims_fence'))
     on conflict (project, topic) do update set machine = excluded.machine,
       account = excluded.account, at = excluded.at, renewed_at = excluded.renewed_at,
       state = excluded.state, fence = case when $8 then excluded.fence else claims.fence end
     returning fence`,
    [...values(c), fresh],
  );
  return Number(r.fence);
}

async function edit(db: Db, a: any) {
  const { project, edit: kind, args } = a ?? {};
  const fn = Object.hasOwn(EDITS, kind) ? EDITS[kind] : null;
  if (!fn) throw new Error(`claims.edit: no edit ${JSON.stringify(kind)} (claim, renew, land, drop)`);
  if (typeof project !== "string" || !project) throw new Error("claims.edit: no project");
  return db.tx(async (t) => {
    await t.query("select pg_advisory_xact_lock($1, hashtext($2))", [CLAIMS_LOCK, project]);
    const before = await list(t, { project });
    const r = fn(before, { ...args, project });
    let holder: (Claim & { fence?: number }) | null = r.holder;
    let written = 0;
    if (r.claims !== before) {
      const after = new Set(r.claims.claims);
      const kept = new Set(r.claims.claims.map((c) => c.topic));
      for (const old of before.claims)
        if (!kept.has(old.topic)) {
          await t.query("delete from claims where project = $1 and topic = $2", [project, old.topic]);
          written++;
        }
      for (const c of after) {
        if ((before.claims as Claim[]).includes(c)) continue;
        const old = before.claims.find((b) => b.topic === c.topic);
        const fence = await put(t, c, !old || old.machine !== c.machine);
        written++;
        if (c === holder) holder = { ...c, fence };
      }
    }
    return { holder, written: written || null };
  });
}

/** A whole Claims value, checked as the git file's reader checks it. */
function claimsValue(v: any): Claims {
  if (typeof v !== "object" || v === null || v.v !== CLAIMS_V || !Array.isArray(v.claims))
    throw new ClaimsError(`claims.import: not a claims value (v: ${CLAIMS_V}, claims: [...])`);
  return v;
}

async function importClaims(db: Db, claims: unknown) {
  const { claims: list } = claimsValue(claims);
  return db.tx(async (t) => {
    await t.query("lock table claims in exclusive mode");
    await t.query("delete from claims");
    for (const c of list) await put(t, c, true);
    return { imported: list.length };
  });
}

async function exportClaims(db: Tx) {
  const { claims } = await list(db);
  return { v: CLAIMS_V, claims: claims.map(({ fence: _, ...c }) => c) };
}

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
    for (const e of entries) {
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
    return { taken: entries.map((e) => e.id).filter((id) => ids.has(id)), ...(await held(t)), ...accepted };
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

/** The longest coordinator note's text. */
export const NOTE_MAX = 500;

/** The coordinator-notes migration's number, from the release's files (renumbered at landing). */
export const notesSchema = () => migrationFiles().find((f) => f.name === "coordinator-notes")?.n ?? Infinity;

/** NAME's project, the hub checked to hold the notes table first. */
async function notesProject(db: Db, name: string, a: any): Promise<string> {
  const project = a?.project;
  if (typeof project !== "string" || !project) throw new Error(`${name}: no project`);
  const schema = await schemaOf(db);
  const needed = notesSchema();
  if (schema < needed) throw new HubOld(schema, needed);
  return project;
}

async function addNote(db: Db, a: any) {
  const project = await notesProject(db, "notes.add", a);
  const text = typeof a?.text === "string" ? a.text.trim() : "";
  if (!text) throw new Error("notes.add: a note needs a text");
  if (text.length > NOTE_MAX)
    throw new Error(`notes.add: a note is at most ${NOTE_MAX} characters (this one is ${text.length})`);
  const [r] = await db.query("insert into coordinator_notes (project, text) values ($1, $2) returning id", [
    project,
    text,
  ]);
  return Number(r.id);
}

async function listNotes(db: Db, a: any) {
  const project = await notesProject(db, "notes.list", a);
  const rows = await db.query(
    "select id, text, at from coordinator_notes where project = $1 order by at, id",
    [project],
  );
  return rows.map((r) => ({ id: Number(r.id), text: r.text, at: iso(r.at) }));
}

async function doneNotes(db: Db, a: any) {
  const project = await notesProject(db, "notes.done", a);
  const ids = (Array.isArray(a?.ids) ? a.ids : []).map(Number).filter(Number.isSafeInteger);
  if (!ids.length) return 0;
  const rows = await db.query(
    `delete from coordinator_notes where project = $1
       and id in (select (jsonb_array_elements_text($2::text::jsonb))::bigint) returning id`,
    [project, JSON.stringify(ids)],
  );
  return rows.length;
}

/** The fleet-records migration's number, from the release's files (renumbered at landing). */
export const recordsSchema = () => migrationFiles().find((f) => f.name === "fleet-records")?.n ?? Infinity;

/** The kinds the records table holds. */
export const RECORD_KINDS = [
  "digest",
  "machine",
  "releases",
  "pin-bump",
  "usage-notice",
  "hub-next",
  "tender",
  "lander",
  "dispatch-pause",
  "fleet-brief",
];

/** NAME's kind, the hub checked to hold the records table first. */
async function recordsKind(db: Db, name: string, a: any): Promise<string> {
  const kind = a?.kind;
  if (!RECORD_KINDS.includes(kind))
    throw new Error(`${name}: no record kind ${JSON.stringify(kind)} (${RECORD_KINDS.join(", ")})`);
  const schema = await schemaOf(db);
  const needed = recordsSchema();
  if (schema < needed) throw new HubOld(schema, needed);
  return kind;
}

/** One record row's values, checked: [key, record as JSON text, at]. */
function recordValues(name: string, r: any) {
  const key = r?.key;
  if (typeof key !== "string" || !key) throw new Error(`${name}: a record needs a key`);
  if (r.record === undefined) throw new Error(`${name}: the record for ${key} is missing`);
  const at = r.at ?? new Date().toISOString();
  if (Number.isNaN(Date.parse(at))) throw new Error(`${name}: the record for ${key} has no time: ${at}`);
  return [key, JSON.stringify(r.record), iso(at)];
}

const PUT_RECORD = `insert into records (kind, key, record, at) values ($1, $2, $3::text::jsonb, $4)
  on conflict (kind, key) do update set record = excluded.record, at = excluded.at`;

async function putRecord(db: Db, a: any) {
  const kind = await recordsKind(db, "records.put", a);
  const values = [kind, ...recordValues("records.put", a)];
  if (a.ifAt === undefined) {
    await db.query(PUT_RECORD, values);
    return { written: true };
  }
  if (a.ifAt !== null && Number.isNaN(Date.parse(a.ifAt))) throw new Error(`records.put: no time: ${a.ifAt}`);
  const rows =
    a.ifAt === null
      ? await db.query(
          `insert into records (kind, key, record, at) values ($1, $2, $3::text::jsonb, $4)
             on conflict (kind, key) do nothing returning key`,
          values,
        )
      : await db.query(
          `update records set record = $3::text::jsonb, at = $4
             where kind = $1 and key = $2 and at = $5::timestamptz returning key`,
          [...values, iso(a.ifAt)],
        );
  return { written: rows.length > 0 };
}

async function listRecords(db: Db, a: any) {
  const kind = await recordsKind(db, "records.list", a);
  const rows = await db.query("select key, record from records where kind = $1 order by key", [kind]);
  return rows.map((r) => ({
    key: r.key,
    record: typeof r.record === "string" ? JSON.parse(r.record) : r.record,
  }));
}

/** The kinds records.delete may delete a row of: a retired project's or machine's, or a lifted dispatch pause. */
const DELETABLE_KINDS = ["digest", "machine", "dispatch-pause"];

async function deleteRecord(db: Db, a: any) {
  const kind = await recordsKind(db, "records.delete", a);
  if (!DELETABLE_KINDS.includes(kind))
    throw new Error(`records.delete: a ${kind} row is not deleted by name (${DELETABLE_KINDS.join(", ")})`);
  const key = a?.key;
  if (typeof key !== "string" || !key) throw new Error("records.delete: a record needs a key");
  const notAfter = a?.notAfter ?? null;
  if (notAfter !== null && Number.isNaN(Date.parse(notAfter)))
    throw new Error(`records.delete: no time: ${notAfter}`);
  const ifAt = a?.ifAt ?? null;
  if (ifAt !== null && Number.isNaN(Date.parse(ifAt))) throw new Error(`records.delete: no time: ${ifAt}`);
  const [r] = await db.query(
    `delete from records where kind = $1 and key = $2
       and ($3::timestamptz is null or at <= $3::timestamptz)
       and ($4::timestamptz is null or at = $4::timestamptz) returning at`,
    [kind, key, notAfter === null ? null : iso(notAfter), ifAt === null ? null : iso(ifAt)],
  );
  if (r) return { deleted: iso(r.at) };
  if (notAfter === null) return { deleted: null };
  const [kept] = await db.query("select at from records where kind = $1 and key = $2", [kind, key]);
  return kept ? { deleted: null, newer: iso(kept.at) } : { deleted: null };
}

async function importRecords(db: Db, a: any) {
  const kind = await recordsKind(db, "records.import", a);
  const rows = (Array.isArray(a?.rows) ? a.rows : []).map((r: any) => recordValues("records.import", r));
  return db.tx(async (t) => {
    for (const v of rows) await t.query(PUT_RECORD, [kind, ...v]);
    return { imported: rows.length };
  });
}

/** An applied answer is deleted this long after it was applied (fleet-asks.ts KEEP_MS). */
const ANSWERS_KEEP_MS = 7 * 24 * 3600_000;

/** NAME's project, the hub checked to hold the answers tables first. */
async function answersProject(db: Db, name: string, a: any, required = true) {
  const project = a?.project;
  if (required || project !== undefined)
    if (typeof project !== "string" || !project) throw new Error(`${name}: no project`);
  const schema = await schemaOf(db);
  const needed = recordsSchema();
  if (schema < needed) throw new HubOld(schema, needed);
  return project ?? null;
}

/** An answer refused by the hub: one line, by name through hubCall. */
class AnswerRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AnswerRefused";
  }
}

/** An answers file's entry as the row's record: without n and applied. */
const answerRecord = (e: any) => {
  const { n: _n, applied: _applied, ...record } = e;
  return record;
};

/** A row as the answers file's entry. */
const answerEntry = (r: any) => ({
  n: Number(r.n),
  ...(typeof r.record === "string" ? JSON.parse(r.record) : r.record),
  applied: (typeof r.applied === "string" ? JSON.parse(r.applied) : r.applied) ?? null,
});

async function addAnswerRow(db: Db, a: any) {
  const project = await answersProject(db, "answers.add", a);
  const entry = a?.entry;
  if (typeof entry !== "object" || entry === null || typeof entry.id !== "string" || !entry.id)
    throw new Error("answers.add: an entry needs an ask id");
  const now = a.now === undefined ? Date.now() : Date.parse(a.now);
  if (Number.isNaN(now)) throw new Error(`answers.add: no time: ${a.now}`);
  const keepMs = Number(a.keepMs ?? ANSWERS_KEEP_MS);
  const record = answerRecord(entry);
  return db.tx(async (t) => {
    const [s] = await t.query(
      `insert into answer_seq (project, seq) values ($1, 1)
         on conflict (project) do update set seq = answer_seq.seq + 1 returning seq`,
      [project],
    );
    const [waiting] = await t.query(
      `select n, record from answers where project = $1 and applied is null
         and record->>'id' = $2 and (record->>'askedAt') is not distinct from $3 order by n limit 1`,
      [project, record.id, record.askedAt ?? null],
    );
    if (waiting) {
      const w = answerEntry({ ...waiting, applied: null });
      throw new AnswerRefused(
        `${w.kind === "done" ? "a dismiss" : `an answer ("${w.reply}")`} for ${project} ${record.id} already waits to be applied (entry ${w.n}, filed ${w.at})`,
      );
    }
    const n = Number(s.seq);
    await t.query(
      "insert into answers (project, n, record, applied, at) values ($1, $2, $3::text::jsonb, null, $4)",
      [project, n, JSON.stringify(record), iso(now)],
    );
    await t.query(
      `delete from answers where project = $1 and applied is not null
         and (applied->>'at')::timestamptz < $2`,
      [project, iso(now - keepMs)],
    );
    return { n };
  });
}

async function listAnswerRows(db: Db, a?: any) {
  const project = await answersProject(db, "answers.list", a, false);
  const rows = await db.query(
    `select project, n, record, applied from answers where ($1::text is null or project = $1)
       order by project, n`,
    [project],
  );
  const seqs = await db.query(
    "select project, seq from answer_seq where ($1::text is null or project = $1) order by project",
    [project],
  );
  const out: Record<string, { v: 1; seq: number; answers: any[] }> = {};
  const of = (p: string) => (out[p] ??= { v: 1, seq: 0, answers: [] });
  if (project) of(project);
  for (const s of seqs) of(s.project).seq = Number(s.seq);
  for (const r of rows) of(r.project).answers.push(answerEntry(r));
  return out;
}

async function appliedAnswers(db: Db, a: any) {
  const project = await answersProject(db, "answers.applied", a);
  const marks: any[] = (Array.isArray(a?.marks) ? a.marks : []).filter((m: any) =>
    Number.isSafeInteger(m?.n),
  );
  return db.tx(async (t) => {
    let marked = 0;
    for (const { n, at, ok, line } of marks) {
      const rows = await t.query(
        `update answers set applied = $3::text::jsonb where project = $1 and n = $2 and applied is null
           returning n`,
        [project, n, JSON.stringify({ at, ok: Boolean(ok), line: String(line ?? "") })],
      );
      marked += rows.length;
    }
    return { marked };
  });
}

async function importAnswers(db: Db, a: any) {
  await answersProject(db, "answers.import", a, false);
  const files: any[] = Array.isArray(a?.files) ? a.files : [];
  for (const f of files) {
    if (typeof f?.project !== "string" || !f.project)
      throw new Error("answers.import: a file needs a project");
    if (!Array.isArray(f.answers)) throw new Error(`answers.import: ${f.project}'s answers must be a list`);
    for (const e of f.answers)
      if (!Number.isSafeInteger(e?.n) || Number.isNaN(Date.parse(e?.at)))
        throw new Error(`answers.import: ${f.project} has an entry without its n or time`);
  }
  return db.tx(async (t) => {
    let imported = 0;
    for (const f of files) {
      for (const e of f.answers) {
        await t.query(
          `insert into answers (project, n, record, applied, at) values ($1, $2, $3::text::jsonb, $4::text::jsonb, $5)
             on conflict (project, n) do update set record = excluded.record, applied = excluded.applied,
               at = excluded.at`,
          [
            f.project,
            e.n,
            JSON.stringify(answerRecord(e)),
            e.applied ? JSON.stringify(e.applied) : null,
            iso(e.at),
          ],
        );
        imported++;
      }
      const seq = Math.max(Number(f.seq) || 0, ...f.answers.map((e: any) => e.n));
      await t.query(
        `insert into answer_seq (project, seq) values ($1, $2)
           on conflict (project) do update set seq = greatest(answer_seq.seq, excluded.seq)`,
        [f.project, seq],
      );
    }
    return { imported };
  });
}

/** The asks migration's number, from the release's files (renumbered at landing). */
export const asksSchema = () => migrationFiles().find((f) => f.name === "asks")?.n ?? Infinity;

/** NAME's project, the hub checked to hold the asks tables first. */
async function asksProject(db: Db, name: string, a: any): Promise<string> {
  const project = a?.project;
  if (typeof project !== "string" || !project) throw new Error(`${name}: no project`);
  const schema = await schemaOf(db);
  const needed = asksSchema();
  if (schema < needed) throw new HubOld(schema, needed);
  return project;
}

const ASK_ID = /^a([1-9]\d*)$/;
/** An ask id's number, null for one not a<n>. */
const askNumber = (id: unknown) => {
  const m = typeof id === "string" ? id.match(ASK_ID) : null;
  return m ? Number(m[1]) : null;
};
/** A time column's value from a document's field, null when it holds none. */
const timeOrNull = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? iso(v) : null);
/** An ask's document checked as one: a plain object. */
function askDoc(name: string, ask: any) {
  if (typeof ask !== "object" || ask === null || Array.isArray(ask))
    throw new Error(`${name}: an ask must be a JSON object`);
  return ask;
}
const ASK_COLUMNS = "id, machine, rev, archived_at, ask";
/** A row as asks.get gives it. */
const askRow = (r: any) => ({
  ask: typeof r.ask === "string" ? JSON.parse(r.ask) : r.ask,
  rev: Number(r.rev),
  machine: r.machine,
  archived: r.archived_at != null,
});
const INSERT_ASK = `insert into asks (project, id, machine, kind, asked_at, done_at, archived_at, rev, ask)
  values ($1, $2, $3, $4, $5, $6, $7, 1, $8::text::jsonb)`;
/** INSERT_ASK's values for DOC under ID (DOC's id set to it). */
const askValues = (
  project: string,
  id: string,
  machine: string,
  doc: any,
  archivedAt: string | null = null,
) => {
  const ask = { ...doc, id };
  return [
    project,
    id,
    machine,
    String(ask.kind ?? "question"),
    timeOrNull(ask.askedAt),
    timeOrNull(ask.doneAt),
    archivedAt,
    JSON.stringify(ask),
  ];
};
const notifyAsks = (t: Tx, project: string) => t.query("select pg_notify('asks', $1)", [project]);

async function createAsk(db: Db, a: any) {
  const project = await asksProject(db, "asks.create", a);
  if (typeof a?.machine !== "string" || !a.machine) throw new Error("asks.create: no machine");
  const doc = askDoc("asks.create", a.ask);
  const key = a.key ?? null;
  if (key !== null && (typeof key !== "string" || !key)) throw new Error("asks.create: a key is a string");
  return db.tx(async (t) => {
    if (key !== null) {
      await t.query("insert into ask_seq (project, n) values ($1, 0) on conflict (project) do nothing", [
        project,
      ]);
      await t.query("select n from ask_seq where project = $1 for update", [project]);
      const [had] = await t.query(
        "select id from asks where project = $1 and ask->>'queueKey' = $2 limit 1",
        [project, key],
      );
      if (had) return { id: had.id };
    }
    const [s] = await t.query(
      `insert into ask_seq (project, n) values ($1, 1)
         on conflict (project) do update set n = ask_seq.n + 1 returning n`,
      [project],
    );
    const id = `a${Number(s.n)}`;
    await t.query(INSERT_ASK, askValues(project, id, a.machine, doc));
    await notifyAsks(t, project);
    return { id };
  });
}

async function getAskRow(db: Db, a: any) {
  const project = await asksProject(db, "asks.get", a);
  const [r] = await db.query(`select ${ASK_COLUMNS} from asks where project = $1 and id = $2`, [
    project,
    String(a.id ?? ""),
  ]);
  return r ? askRow(r) : null;
}

async function listAskRows(db: Db, a: any) {
  const project = await asksProject(db, "asks.list", a);
  const rows = await db.query(
    `select ${ASK_COLUMNS} from asks where project = $1 and ($2 or archived_at is null)
       order by length(id), id`,
    [project, Boolean(a.archived)],
  );
  return rows.map(askRow);
}

async function updateAsk(db: Db, a: any) {
  const project = await asksProject(db, "asks.update", a);
  const id = String(a.id ?? "");
  const doc = askDoc("asks.update", a.ask);
  if (!Number.isSafeInteger(a.rev)) throw new Error("asks.update: no rev");
  return db.tx(async (t) => {
    const [, , , kind, askedAt, doneAt, , ask] = askValues(project, id, "", doc);
    const rows = await t.query(
      `update asks set ask = $4::text::jsonb, kind = $5, asked_at = $6, done_at = $7, rev = rev + 1
         where project = $1 and id = $2 and rev = $3 and archived_at is null returning rev`,
      [project, id, a.rev, ask, kind, askedAt, doneAt],
    );
    if (!rows.length) return { ok: false };
    await notifyAsks(t, project);
    return { ok: true, rev: Number(rows[0].rev) };
  });
}

async function archiveAsks(db: Db, a: any) {
  const project = await asksProject(db, "asks.archive", a);
  const ids = (Array.isArray(a?.ids) ? a.ids : []).map(String);
  if (!ids.length) return 0;
  const at = a.at === undefined ? new Date().toISOString() : timeOrNull(a.at);
  if (!at) throw new Error(`asks.archive: no time: ${a.at}`);
  return db.tx(async (t) => {
    const rows = await t.query(
      `update asks set archived_at = $3 where project = $1 and archived_at is null
         and id in (select jsonb_array_elements_text($2::text::jsonb)) returning id`,
      [project, JSON.stringify(ids), at],
    );
    await notifyAsks(t, project);
    return rows.length;
  });
}

async function askState(db: Db, a: any) {
  const project = await asksProject(db, "asks.state", a);
  const [r] = await db.query("select home_at from ask_seq where project = $1", [project]);
  return { home: r?.home_at != null };
}

async function importAsks(db: Db, a: any) {
  const project = await asksProject(db, "asks.import", a);
  if (typeof a?.machine !== "string" || !a.machine) throw new Error("asks.import: no machine");
  const asks: any[] = (Array.isArray(a.asks) ? a.asks : []).map((x: unknown) => askDoc("asks.import", x));
  for (const x of asks)
    if (askNumber(x.id) === null) throw new Error(`asks.import: an ask needs an id a<n>, not ${x.id}`);
  const highest = Number(a.highest) || 0;
  return db.tx(async (t) => {
    if (!a.home) {
      const [r] = await t.query("select home_at from ask_seq where project = $1 for update", [project]);
      if (r?.home_at == null) return { wait: "home" };
    }
    await t.query("insert into ask_seq (project, n) values ($1, 0) on conflict (project) do nothing", [
      project,
    ]);
    const [seq] = await t.query("select n, home_at from ask_seq where project = $1 for update", [project]);
    let n = Math.max(Number(seq.n), highest, ...asks.map((x) => askNumber(x.id) ?? 0));
    let imported = 0;
    let skipped = 0;
    const renumbered: { from: string; to: string }[] = [];
    for (const x of asks) {
      const { archived, ...doc } = x;
      const archivedAt = archived
        ? (timeOrNull(doc.doneAt) ?? timeOrNull(doc.answeredAt) ?? iso(Date.now()))
        : null;
      const [held] = await t.query("select ask from asks where project = $1 and id = $2", [project, doc.id]);
      if (!held) {
        await t.query(INSERT_ASK, askValues(project, doc.id, a.machine, doc, archivedAt));
        imported++;
        continue;
      }
      const h = typeof held.ask === "string" ? JSON.parse(held.ask) : held.ask;
      if ((h.askedAt ?? null) === (doc.askedAt ?? null) && (h.session ?? null) === (doc.session ?? null)) {
        skipped++;
        continue;
      }
      // Renumbered by an earlier run: the same ask already under another id, its mapping
      // returned again (a retry after a lost answer must still mark it, RISA-1805).
      const [same] = await t.query(
        `select id from asks where project = $1 and id <> $4 and (ask->>'askedAt') is not distinct from $2
           and (ask->>'session') is not distinct from $3 order by length(id), id limit 1`,
        [project, doc.askedAt ?? null, doc.session ?? null, doc.id],
      );
      if (same) {
        renumbered.push({ from: doc.id, to: same.id });
        skipped++;
        continue;
      }
      const to = `a${++n}`;
      await t.query(INSERT_ASK, askValues(project, to, a.machine, doc, archivedAt));
      renumbered.push({ from: doc.id, to });
      imported++;
    }
    await t.query("update ask_seq set n = $2, home_at = coalesce(home_at, now()) where project = $1", [
      project,
      n,
    ]);
    await notifyAsks(t, project);
    return { imported, skipped, renumbered };
  });
}

// ----- The backlog (fleet-backlog slice 1) -----

/** The newest backlog migration's number (`backlog`, `backlog-…`), from the release's files (renumbered at landing). */
export const backlogSchema = () => {
  const ns = migrationFiles()
    .filter((f) => f.name === "backlog" || f.name.startsWith("backlog-"))
    .map((f) => f.n);
  return ns.length ? Math.max(...ns) : Infinity;
};

/** NAME's project, the hub checked to hold the backlog tables first. */
async function backlogProject(db: Db, name: string, a: any): Promise<string> {
  const project = a?.project;
  if (typeof project !== "string" || !project) throw new Error(`${name}: no project`);
  const schema = await schemaOf(db);
  const needed = backlogSchema();
  if (schema < needed) throw new HubOld(schema, needed);
  return project;
}

const ITEM_TEXTS = ["id", "type", "title", "status", "prd", "owner", "commit", "waits", "notify", "notes"];
const TOPIC_JSON = ["flags", "held", "after", "hot", "review"];
const q = (c: string) => (c === "commit" || c === "after" ? `"${c}"` : c);
const ITEM_COLS = ["n", ...ITEM_TEXTS, "archived"];
const TOPIC_COLS = ["topic", "archived", "pos", ...TOPIC_JSON, "notes"];
const ITEM_RECORD = `n integer, ${ITEM_TEXTS.map((c) => `${q(c)} text`).join(", ")}, archived boolean`;
const TOPIC_RECORD = `topic text, archived boolean, pos integer, ${TOPIC_JSON.map((c) => `${q(c)} jsonb`).join(", ")}, notes text`;
const INSERT_ITEMS = `insert into backlog_items (project, ${ITEM_COLS.map(q).join(", ")})
  select $1, ${ITEM_COLS.map((c) => `x.${q(c)}`).join(", ")} from jsonb_to_recordset($2::text::jsonb) as x(${ITEM_RECORD})`;
const UPSERT_ITEMS = `${INSERT_ITEMS}
  on conflict (project, n) do update set ${ITEM_COLS.slice(1)
    .map((c) => `${q(c)} = excluded.${q(c)}`)
    .join(", ")}`;
const INSERT_TOPICS = `insert into backlog_topics (project, ${TOPIC_COLS.map(q).join(", ")})
  select $1, ${TOPIC_COLS.map((c) => `x.${q(c)}`).join(", ")} from jsonb_to_recordset($2::text::jsonb) as x(${TOPIC_RECORD})`;

const ITEM_N = /(\d+)$/;
/** An item as stored: N (given, else the id's number), its text fields or null, archived. */
function itemValue(name: string, x: any) {
  if (typeof x !== "object" || x === null) throw new Error(`${name}: an item must be a JSON object`);
  const n = x.n ?? Number(String(x.id ?? "").match(ITEM_N)?.[1] ?? NaN);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`${name}: an item needs a number: ${x.id}`);
  if (typeof x.id !== "string" || !x.id) throw new Error(`${name}: an item needs an id`);
  const v: any = { n, archived: Boolean(x.archived) };
  for (const c of ITEM_TEXTS) v[c] = x[c] == null ? null : String(x[c]);
  return v;
}
/** A topic as stored: its fields or null, POS when it has none. */
function topicValue(name: string, x: any, pos: number) {
  if (typeof x !== "object" || x === null || typeof x.topic !== "string" || !x.topic)
    throw new Error(`${name}: a topic needs its name`);
  const v: any = {
    topic: x.topic,
    archived: Boolean(x.archived),
    pos: Number.isSafeInteger(x.pos) ? x.pos : pos,
  };
  for (const c of TOPIC_JSON) v[c] = x[c] ?? null;
  v.notes = x.notes == null ? null : String(x.notes);
  return v;
}
const jsonOf = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v);
const itemRow = (r: any) => ({
  n: Number(r.n),
  ...Object.fromEntries(ITEM_TEXTS.map((c) => [c, r[c] ?? null])),
  archived: Boolean(r.archived),
});
const topicRow = (r: any) => ({
  topic: r.topic,
  pos: Number(r.pos),
  ...Object.fromEntries(TOPIC_JSON.map((c) => [c, r[c] == null ? null : jsonOf(r[c])])),
  notes: r.notes ?? null,
  archived: Boolean(r.archived),
});
const listOf = (v: unknown): any[] => (Array.isArray(v) ? v : []);

async function backlogState(db: Db, a: any) {
  const project = await backlogProject(db, "backlog.state", a);
  const [r] = await db.query("select rev, live_at from backlog_projects where project = $1", [project]);
  return r
    ? { rows: true, live: r.live_at != null, rev: Number(r.rev) }
    : { rows: false, live: false, rev: null };
}

async function backlogRead(db: Db, a: any) {
  const project = await backlogProject(db, "backlog.read", a);
  const all = Boolean(a.archived);
  return db.tx(async (t) => {
    // Shared lock on the project's row first: a write (which holds it for update) is
    // either wholly before the item and topic reads or wholly after them.
    const [p] = await t.query(
      "select rev, preamble, archive_preamble, queues from backlog_projects where project = $1 for share",
      [project],
    );
    if (!p) return null;
    const items = await t.query(
      `select ${ITEM_COLS.map(q).join(", ")} from backlog_items where project = $1 and ($2 or not archived)
         order by n`,
      [project, all],
    );
    const topics = await t.query(
      `select ${TOPIC_COLS.map(q).join(", ")} from backlog_topics where project = $1 and ($2 or not archived)
         order by archived, pos, topic`,
      [project, all],
    );
    return {
      rev: Number(p.rev),
      preamble: p.preamble,
      archivePreamble: p.archive_preamble ?? null,
      items: items.map(itemRow),
      topics: topics.map(topicRow),
      ...(typeof a.queue === "string" ? { applied: Number(jsonOf(p.queues)?.[a.queue] ?? 0) } : {}),
    };
  });
}

async function backlogWrite(db: Db, a: any) {
  const project = await backlogProject(db, "backlog.write", a);
  if (!Number.isSafeInteger(a.rev)) throw new Error("backlog.write: no rev");
  const put = listOf(a.put).map((x) => itemValue("backlog.write", x));
  const drop = listOf(a.drop).map(Number);
  if (drop.some((n) => !Number.isSafeInteger(n))) throw new Error("backlog.write: drop takes item numbers");
  const topics = a.topics == null ? null : listOf(a.topics).map((x, i) => topicValue("backlog.write", x, i));
  const queue = a.queue ?? null;
  if (queue && (typeof queue.key !== "string" || !queue.key || !Number.isSafeInteger(queue.n)))
    throw new Error("backlog.write: a queue is { key, n }");
  return db.tx(async (t) => {
    let [p] = await t.query(
      "select rev, queues, live_at, snapshot from backlog_projects where project = $1 for update",
      [project],
    );
    if (!p && a.rev === 0)
      [p] = await t.query(
        "insert into backlog_projects (project) values ($1) on conflict do nothing returning rev, queues, live_at, snapshot",
        [project],
      );
    if (!p) return { ok: false };
    // The first write on a project not live confirms it: only over the switch's snapshot.
    if (p.live_at == null && typeof a.snapshot === "string" && p.snapshot !== a.snapshot)
      return { ok: false, stale: true };
    // A replay is answered before the rev: a write the hub stored but never answered comes
    // back read at the rev it raised, or at the old one.
    const applied = queue ? Number(jsonOf(p.queues)?.[queue.key] ?? 0) : 0;
    if (queue && applied >= queue.n) return { ok: true, already: true };
    if (Number(p.rev) !== a.rev) return { ok: false };
    if (put.length) await t.query(UPSERT_ITEMS, [project, JSON.stringify(put)]);
    if (drop.length)
      await t.query(
        "delete from backlog_items where project = $1 and n in (select (jsonb_array_elements_text($2::text::jsonb))::int)",
        [project, JSON.stringify(drop)],
      );
    if (topics) {
      await t.query("delete from backlog_topics where project = $1", [project]);
      if (topics.length) await t.query(INSERT_TOPICS, [project, JSON.stringify(topics)]);
    }
    const [r] = await t.query(
      `update backlog_projects set rev = rev + 1, live_at = coalesce(live_at, now()),
         preamble = coalesce($2, preamble),
         archive_preamble = case when $6::boolean then $3 else archive_preamble end,
         queues = case when $4::text is null then queues else jsonb_set(queues, array[$4::text], to_jsonb($5::int)) end
       where project = $1 returning rev`,
      [
        project,
        a.preamble ?? null,
        a.archivePreamble == null ? null : String(a.archivePreamble),
        queue?.key ?? null,
        queue?.n ?? null,
        Object.hasOwn(a, "archivePreamble"),
      ],
    );
    return { ok: true, rev: Number(r.rev) };
  });
}

async function backlogImport(db: Db, a: any) {
  const project = await backlogProject(db, "backlog.import", a);
  const items = listOf(a.items).map((x) => itemValue("backlog.import", x));
  const topics = listOf(a.topics).map((x, i) => topicValue("backlog.import", x, i));
  return db.tx(async (t) => {
    await t.query("insert into backlog_projects (project) values ($1) on conflict do nothing", [project]);
    const [p] = await t.query("select live_at from backlog_projects where project = $1 for update", [
      project,
    ]);
    if (p.live_at != null) return { ok: false, live: true };
    await t.query("delete from backlog_items where project = $1", [project]);
    await t.query("delete from backlog_topics where project = $1", [project]);
    if (items.length) await t.query(INSERT_ITEMS, [project, JSON.stringify(items)]);
    if (topics.length) await t.query(INSERT_TOPICS, [project, JSON.stringify(topics)]);
    await t.query(
      `update backlog_projects set rev = rev + 1, preamble = $2, archive_preamble = $3, queues = '{}', snapshot = $4
         where project = $1`,
      [
        project,
        String(a.preamble ?? ""),
        a.archivePreamble == null ? null : String(a.archivePreamble),
        typeof a.snapshot === "string" ? a.snapshot : null,
      ],
    );
    return { ok: true, items: items.length, topics: topics.length };
  });
}

async function backlogConfirm(db: Db, a: any) {
  const project = await backlogProject(db, "backlog.confirm", a);
  return db.tx(async (t) => {
    const [p] = await t.query(
      "select live_at, snapshot from backlog_projects where project = $1 for update",
      [project],
    );
    if (!p) return { ok: false };
    if (p.live_at != null) return { ok: true };
    if (typeof a.snapshot === "string" && p.snapshot !== a.snapshot) return { ok: false, stale: true };
    await t.query("update backlog_projects set live_at = now() where project = $1", [project]);
    return { ok: true };
  });
}

/** The landing-queue migration's number, from the release's files (renumbered at landing). */
export const landingSchema = () => migrationFiles().find((f) => f.name === "landing-queue")?.n ?? Infinity;

// pg_advisory_xact_lock's first key for landing.edit; the second is the project's hash.
const LANDING_LOCK = 1325_0008;

const QUEUE_COLUMNS = `id, project, branch, kind, machine, session, hot, hot_by, enqueued_at, renewed_at,
  head_at, merging_at, noted_at`;

const isoOrNull = (v: unknown) => (v == null ? null : iso(v));

/** A landing_queue row as an entry. */
const toEntry = (r: any): QueueEntry => ({
  id: Number(r.id),
  project: r.project,
  branch: r.branch,
  kind: r.kind,
  machine: r.machine,
  session: r.session ?? null,
  hot: Boolean(r.hot),
  hotBy: r.hot_by ?? null,
  enqueuedAt: iso(r.enqueued_at),
  renewedAt: iso(r.renewed_at),
  headAt: isoOrNull(r.head_at),
  mergingAt: isoOrNull(r.merging_at),
  notedAt: isoOrNull(r.noted_at),
});

/** An entry's column values after project and branch: kind … noted_at. */
const entryValues = (e: QueueEntry) => [
  e.kind,
  e.machine,
  e.session ?? null,
  Boolean(e.hot),
  e.hotBy ?? null,
  e.enqueuedAt,
  e.renewedAt,
  e.headAt ?? null,
  e.mergingAt ?? null,
  e.notedAt ?? null,
];

/** NAME's project and clock, the hub checked to hold the landing queue first. */
async function landingArgs(db: Db, name: string, a: any) {
  const project = textArg(name, a, "project");
  const now = a.now === undefined ? Date.now() : Date.parse(a.now);
  if (Number.isNaN(now)) throw new Error(`${name}: no time: ${a.now}`);
  const schema = await schemaOf(db);
  const needed = landingSchema();
  if (schema < needed) throw new HubOld(schema, needed);
  return { project, now };
}

const loadQueue = async (db: Tx, project: string) =>
  (
    await db.query(`select ${QUEUE_COLUMNS} from landing_queue where project = $1 order by id`, [project])
  ).map(toEntry);

async function editLanding(db: Db, a: any) {
  const kind = a?.edit;
  const fn = Object.hasOwn(QUEUE_EDITS, kind) ? QUEUE_EDITS[kind as keyof typeof QUEUE_EDITS] : null;
  if (!fn) throw new Error(`landing.edit: no edit ${JSON.stringify(kind)} (join, renew, commit, leave)`);
  const { project, now } = await landingArgs(db, "landing.edit", a);
  return db.tx(async (t) => {
    await t.query("select pg_advisory_xact_lock($1, hashtext($2))", [LANDING_LOCK, project]);
    const before = await loadQueue(t, project);
    const swept = sweep(before, now, { cap: capMs() });
    const { entries, result } = fn(swept.entries, { ...a.args, project }, now);
    const after = new Map(entries.filter((e) => e.id != null).map((e) => [e.id, e]));
    for (const old of before)
      if (!after.has(old.id)) await t.query("delete from landing_queue where id = $1", [old.id]);
    const same = (x: QueueEntry, y: QueueEntry) =>
      JSON.stringify(entryValues(x)) === JSON.stringify(entryValues(y));
    let id = result?.id ?? null;
    for (const e of entries) {
      if (e.id == null) {
        const [r] = await t.query(
          `insert into landing_queue (project, branch, kind, machine, session, hot, hot_by, enqueued_at,
             renewed_at, head_at, merging_at, noted_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning id`,
          [project, e.branch, ...entryValues(e)],
        );
        id = Number(r.id);
        continue;
      }
      const old = before.find((b) => b.id === e.id);
      if (old && same(old, e)) continue;
      await t.query(
        `update landing_queue set kind = $2, machine = $3, session = $4, hot = $5, hot_by = $6,
           enqueued_at = $7, renewed_at = $8, head_at = $9, merging_at = $10, noted_at = $11 where id = $1`,
        [e.id, ...entryValues(e)],
      );
    }
    const next = order(swept.entries)[0] ?? null;
    for (const n of swept.notes)
      await t.query("insert into coordinator_notes (project, text) values ($1, $2)", [
        project,
        noteText({ entry: n.entry, why: n.why, next, max: NOTE_MAX }),
      ]);
    return result && "id" in result ? { ...result, id } : result;
  });
}

async function listLanding(db: Db, a: any) {
  const { project, now } = await landingArgs(db, "landing.list", a);
  return sweep(await loadQueue(db, project), now, { cap: capMs() }).entries;
}

/** The landing-journal migration's number, from the release's files (renumbered at landing). */
export const journalSchema = () => migrationFiles().find((f) => f.name === "landing-journal")?.n ?? Infinity;

/** NAME's text argument KEY, refused when missing or empty. */
const textArg = (name: string, a: any, key: string): string => {
  const v = a?.[key];
  if (typeof v !== "string" || !v) throw new Error(`${name}: no ${key}`);
  return v;
};

/** NAME's project, machine and (unless LISTING) branch, the hub checked to hold the journal first. */
async function journalArgs(db: Db, name: string, a: any, listing = false) {
  const project = textArg(name, a, "project");
  const machine = textArg(name, a, "machine");
  const branch = listing ? "" : textArg(name, a, "branch");
  const schema = await schemaOf(db);
  const needed = journalSchema();
  if (schema < needed) throw new HubOld(schema, needed);
  return { project, machine, branch };
}

async function journalStep(db: Db, a: any) {
  const { project, machine, branch } = await journalArgs(db, "journal.step", a);
  const fields = a.fields ?? {};
  if (typeof fields !== "object" || fields === null || Array.isArray(fields))
    throw new Error("journal.step: fields is not an object");
  const step = a.step ?? null;
  if (step !== null && (typeof step !== "string" || !step))
    throw new Error("journal.step: step is not a name");
  const now = a.now === undefined ? new Date().toISOString() : a.now;
  if (Number.isNaN(Date.parse(now))) throw new Error(`journal.step: no time: ${now}`);
  const at = iso(now);
  const [r] = await db.query(
    `with put as (select $4::text::jsonb || case when $5::text is null then '{}'::jsonb
                    else jsonb_build_object('step', $5::text, 'at', $6::text) end as fields)
     insert into landing_journal (project, machine, branch, record, updated_at)
     select $1, $2, $3, jsonb_build_object('started', $6::text) || put.fields, $6::timestamptz from put
     on conflict (project, machine, branch) do update
       set record = landing_journal.record || (excluded.record - 'started'), updated_at = excluded.updated_at
     returning record`,
    [project, machine, branch, JSON.stringify(fields), step, at],
  );
  return r.record;
}

async function journalDrop(db: Db, a: any) {
  const { project, machine, branch } = await journalArgs(db, "journal.drop", a);
  const rows = await db.query(
    "delete from landing_journal where project = $1 and machine = $2 and branch = $3 returning branch",
    [project, machine, branch],
  );
  return { dropped: rows.length > 0 };
}

async function journalList(db: Db, a: any) {
  const { project, machine } = await journalArgs(db, "journal.list", a, true);
  const rows = await db.query(
    `select jsonb_build_object('branch', branch) || record as record from landing_journal
     where project = $1 and machine = $2 order by branch`,
    [project, machine],
  );
  return rows.map((r: any) => r.record);
}

async function storeMoved(db: Db, a: any) {
  const store = a?.store;
  if (typeof store !== "string" || !store) throw new Error("store.moved: no store");
  await db.query("select pg_notify('store', $1)", [store]);
  return null;
}

/** The operations, by name: async (db, args) → a JSON value. */
export const OPS = {
  "claims.list": list,
  "claims.edit": edit,
  "claims.import": importClaims,
  "claims.export": exportClaims,
  "messages.sync": syncMessages,
  "messages.untaken": untakenMessages,
  "messages.taken": takenMessages,
  "messages.read": readMessages,
  "messages.drop": dropMessage,
  "messages.sent": sentMessages,
  "messages.thread": threadMessages,
  ...MAILBOX_OPS,
  ...TURNS_OPS,
  "keys.publish": publishKey,
  "keys.get": getKeys,
  "keys.replace": replaceKey,
  "facts.publish": publishFacts,
  "facts.list": listFacts,
  "notes.add": addNote,
  "notes.list": listNotes,
  "notes.done": doneNotes,
  "records.put": putRecord,
  "records.list": listRecords,
  "records.import": importRecords,
  "records.delete": deleteRecord,
  "answers.add": addAnswerRow,
  "answers.list": listAnswerRows,
  "answers.applied": appliedAnswers,
  "answers.import": importAnswers,
  "store.moved": storeMoved,
  "landing.edit": editLanding,
  "landing.list": listLanding,
  "journal.step": journalStep,
  "journal.drop": journalDrop,
  "journal.list": journalList,
  ...SKEPTIC_OPS,
  ...REQUEST_OPS,
  "asks.create": createAsk,
  "asks.get": getAskRow,
  "asks.list": listAskRows,
  "asks.update": updateAsk,
  "asks.archive": archiveAsks,
  "asks.state": askState,
  "asks.import": importAsks,
  "backlog.state": backlogState,
  "backlog.read": backlogRead,
  "backlog.write": backlogWrite,
  "backlog.import": backlogImport,
  "backlog.confirm": backlogConfirm,
  ...COST_OPS,
};

/** An error as the child prints it. */
const errorOf = (e: unknown) => ({
  name: e instanceof Error ? e.name : "Error",
  message: e instanceof Error ? e.message : String(e),
  ...(e instanceof HubOld ? { schema: e.schema, lowest: e.lowest } : {}),
});

/**
 * A connection kept from one runOp to the next (hub-worker.ts, RISA-4475): its holder closes
 * it. A PGlite one is never kept: an open folder shuts every other process out.
 */
export type KeptDb = { db?: Db; url?: string };

/**
 * The child's run: OP on the hub at URL, schema checked first. Returns what it prints. SIGNAL
 * (hubCallHere's deadline, RISA-4486) aborts the connection when it fires: the calls in flight
 * are cancelled and the connection closed before the run returns. With KEEP the run uses the
 * connection kept for URL, its schema checked when it was opened, and leaves it open unless the
 * run was stopped or found the hub down. ENV is connect's.
 */
export async function runOp(
  url: string | undefined,
  { op, args }: { op: string; args?: any } = {} as any,
  { signal, env, keep }: { signal?: AbortSignal; env?: NodeJS.ProcessEnv; keep?: KeptDb } = {},
) {
  try {
    if (!Object.hasOwn(OPS, op)) throw new Error(`no hub operation ${JSON.stringify(op)}`);
    if (!url) throw new HubDown("no hub: RISA_HUB_URL is empty");
    const kept = keep?.url === url ? keep?.db : undefined;
    if (keep?.db && !kept) await keep.db.end().catch(() => {});
    if (keep) keep.db = undefined;
    const db = kept ?? (await connect(url, { env }));
    let keeping = false;
    let stopping: Promise<void> | undefined;
    const stop = () => {
      stopping ??= (db.abort ? db.abort() : db.end()).catch(() => {});
    };
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
    try {
      if (stopping) throw new HubDown(`the hub call ${op} was stopped`);
      if (!kept) {
        const schema = await schemaOf(db);
        if (schema < LOWEST_SCHEMA) throw new HubOld(schema);
      }
      keeping = keep !== undefined && !url.startsWith("pglite:");
      const result = (await (OPS as Record<string, (db: Db, args?: any) => unknown>)[op](db, args)) ?? null;
      return { ok: true, result };
    } catch (e) {
      if (e instanceof HubDown) keeping = false;
      throw e;
    } finally {
      signal?.removeEventListener("abort", stop);
      if (keep && keeping && !stopping) Object.assign(keep, { db, url });
      else await (stopping ?? db.end().catch(() => {}));
    }
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

const main = (() => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (main) {
  let out;
  try {
    out = await runOp(process.env.RISA_HUB_URL, JSON.parse(readFileSync(0, "utf8")));
  } catch (e) {
    out = { ok: false, error: errorOf(e) };
  }
  writeSync(1, `${JSON.stringify(out)}\n`);
  process.exit(out.ok ? 0 : 1);
}
