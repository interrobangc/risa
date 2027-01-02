// The hub's operations (fleet-state, RISA-1325): one table of async functions of (db, args),
// each run by the child process loops/store/hub.ts hubCall starts, and called directly by tests.
//
// - claims.list({ project? }): the claims as a Claims value (claim-rules.ts), each claim
//   with its `fence`; one project's with PROJECT.
// - claims.edit({ project, edit, args }): in one transaction, under a per-project advisory
//   lock, loads PROJECT's rows as a Claims value, runs the pure edit EDIT names (claim,
//   renew, land, drop: claimTopic, renew, land, drop) on it with ARGS, and writes what
//   changed: a new row, or one whose machine changed, takes a new fence from claims_fence;
//   any other changed row keeps its fence; a removed claim is deleted. A claim with a `budget`
//   (its account's lanes across the fleet) also takes the account's lock and is given `elsewhere`, the
//   running claims on that account in the other projects, so the rule refuses one too many (`over`)
//   in the same transaction, whichever machine writes first. Returns
//   { holder, written } as the store wrappers do: holder with its fence, written the
//   number of rows changed, null when none.
// - messages.sync, untaken, taken, read, drop, sent, thread: the messages between sessions
//   (loops/messaging/hub-messages.ts), as keys.publish, get, replace: the machines' public keys.
// - mailbox.file, list, shown, done, move, summary: a machine's mailboxes, their state on the
//   message rows (loops/messaging/hub-mailbox.ts), each answering HubOld on a hub
//   below the mailbox migration.
// - console.*, courier.beat: phone chat's own mailbox and each machine's courier (loops/messaging/hub-console.ts).
// - turns.append, turns.last, turns.stored, turns.draft: the turn log of every session's turns and a reply's
//   text so far (loops/messaging/hub-turns.ts turnsOps), each answering HubOld on a hub below its
//   migration (session-turns; turns.draft session-drafts).
// - run_turns.append, run_turns.positions: the agents' conversations as each machine's courier publishes them
//   (loops/messaging/hub-run-turns.ts).
// - files.put, files.expire, files.stale: the files agents sent the user (loops/messaging/hub-sent-files.ts).
// - facts.publish, facts.list: the machines' facts (fleet's factOps, loops/fleet/state-facts.ts).
// - seats.take, beat, yield, retire, list, mine: who sits in each role of a project (fleet's seatOps,
//   loops/fleet/seat-hub.ts).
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
// - answers.*: attention's (loops/attention/hub-answers.ts answersOps), here
//   through its door.
// - landing.edit, landing.list: the landing line's (loops/queueing/line-hub.ts lineOps), here
//   handed who may ask for a hot place and the writer of a sweep's note: a coordinator_notes row
//   (loops/landing/land-note.ts noteText), in the edit's own transaction.
// - journal.step, drop, list: the landing journal (loops/landing/hub-journal.ts JOURNAL_OPS), each
//   answering HubOld on a hub below the landing-journal migration.
// - skeptic.record, get, list, use, planStart, planStartOf, import: the skeptic's records
//   (loops/review/hub-skeptics.ts SKEPTIC_OPS), each answering HubOld on a hub below the
//   skeptic-records migration.
// - requests.create, list, change, prune: the session requests of hub-backed projects
//   (loops/store/hub-requests.ts REQUEST_OPS), each answering HubOld on a hub below the
//   session-requests migration.
// - cost.put, cost.rows, cost.topics: the cost ledger (usage's costOps), each
//   answering HubOld on a hub below the cost-rows migration.
// - asks.create, get, list, update, archive, state, import: the asks (attention's asksOps,
//   loops/attention/hub-asks.ts), each answering HubOld on a hub below the asks migration.
// - asks.claimPush, asks.pushSent: a console's claim on a question it pushes (asksOps too),
//   each answering HubOld on a hub below the console-push migration.
// - phone.file, over, claim, sent, failed, open, unsent: the phone notices (attention's phoneOps,
//   loops/attention/hub-phone.ts), each answering HubOld on a hub below the phone-notices migration.
// - backlog.state({ project }): { rows, live, rev }: whether PROJECT has a backlog_projects
//   row, whether its live_at is set, its rev (null without a row).
// - backlog.read({ project, archived?, queue?, items?, prd?, snapshot? }): { rev, preamble, archivePreamble, items, topics }:
//   the items ({ n, id, type, title, status, prd, owner, commit, waits, notify, notes,
//   archived }) by n, the topics ({ topic, pos, flags, held, after, hot, notes, review,
//   archived }) by pos, unarchived only; the archived ones too with ARCHIVED. ITEMS "open": no
//   archived item; false: no item; PRD: that topic's unarchived ones alone. Null without a
//   row. One state: the project's row is read first, held for share; with SNAPSHOT, for a read-only
//   connection, all is read from one snapshot, no lock taken. ARCHIVEPREAMBLE null:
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
// A call carries its caller's `launch`, when it has one: an act of one replaced in its seat is refused (SeatLost,
// seat-fence.ts).
//
// Run as a program it is the child: it reads { op, args, launch } as JSON on stdin, connects to
// RISA_HUB_URL, refuses a hub below LOWEST_SCHEMA (HubOld), runs the operation and prints
// one line: { ok: true, result } or { ok: false, error: { name, message, … } }.
import { readFileSync, realpathSync, writeSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CLAIMS_V, claimTopic, drop, land, renew } from "../scheduling/claim-rules.ts";
import type { Claim, Claims, Edit } from "../scheduling/claim-rules.ts";
import { HubDown, HubOld, LOWEST_SCHEMA, connect, iso, migrationFiles, schemaOf } from "./hub-db.ts";
import type { Db, Tx } from "./hub-db.ts";
import { dbFor } from "./seat-fence.ts";
import { REQUEST_OPS } from "./hub-requests.ts";
import { SKEPTIC_OPS } from "../review/hub-skeptics.ts";
import { answersOps, asksOps, phoneOps } from "../attention/door.ts";
import { consoleOps, mailOps, returnMail, runTurnsOps, sentFilesOps, turnsOps } from "../messaging/door.ts";
import { JOURNAL_OPS } from "../landing/hub-journal.ts";
import { LINE_RULES, NOTE_MAX, noteText } from "../landing/land-note.ts";
import { lineOps } from "../queueing/door.ts";
import { costOps, providerUsageOps } from "../usage/door.ts";
import { factOps, leadOps, seatOps } from "../fleet/door.ts";

// pg_advisory_xact_lock's first key for claims.edit; the second is the project's hash.
const CLAIMS_LOCK = 1325;
// The same for an account's budget: the second key is the account's hash.
const ACCOUNT_LOCK = 1326;

const EDITS: Record<string, (claims: Claims, args: any) => Edit> = { claim: claimTopic, renew, land, drop };

const COLUMNS = `project, topic, machine, account, at, renewed_at, state, fence`;
/** The claim-kind migration's number, from the release's files (renumbered at landing). */
const claimKindSchema = () => migrationFiles().find((f) => f.name === "claim-kind")?.n ?? Infinity;

type Fenced = Claim & { fence: number };

/** A row as a claim, with its fence; no `kind` from a hub without the column (RISA-5449). */
const toClaim = (r: any): Fenced => ({
  project: r.project,
  topic: r.topic,
  machine: r.machine,
  account: r.account ?? null,
  at: iso(r.at),
  renewedAt: iso(r.renewed_at),
  state: r.state,
  fence: Number(r.fence),
  ...(r.kind === undefined ? {} : { kind: r.kind }),
});

/** A claim's column values, fence aside: project … state. */
const values = (c: Claim) => [c.project, c.topic, c.machine, c.account ?? null, c.at, c.renewedAt, c.state];

async function list(db: Tx, a?: any): Promise<{ v: typeof CLAIMS_V; claims: Fenced[] }> {
  const project = a?.project;
  const rows = project
    ? await db.query(`select * from claims where project = $1 order by project, topic`, [project])
    : await db.query(`select * from claims order by project, topic`);
  return { v: CLAIMS_V, claims: rows.map(toClaim) };
}

/** Write CLAIM's row: a new fence when FRESH, else its fence kept. Returns it as written, its kind where the hub has the column. */
async function put(t: Tx, c: Claim, fresh: boolean): Promise<Fenced> {
  const [r] = await t.query(
    `insert into claims (${COLUMNS}) values ($1, $2, $3, $4, $5, $6, $7, nextval('claims_fence'))
     on conflict (project, topic) do update set machine = excluded.machine,
       account = excluded.account, at = excluded.at, renewed_at = excluded.renewed_at,
       state = excluded.state, fence = case when $8 then excluded.fence else claims.fence end
     returning fence`,
    [...values(c), fresh],
  );
  const { kind = null, ...rest } = c;
  const row = { ...rest, fence: Number(r.fence) };
  if ((await schemaOf(t)) < claimKindSchema()) return row;
  await t.query("update claims set kind = $3 where project = $1 and topic = $2", [c.project, c.topic, kind]);
  return { ...row, kind };
}

async function edit(db: Db, a: any) {
  const { project, edit: kind, args } = a ?? {};
  const fn = Object.hasOwn(EDITS, kind) ? EDITS[kind] : null;
  if (!fn) throw new Error(`claims.edit: no edit ${JSON.stringify(kind)} (claim, renew, land, drop)`);
  if (typeof project !== "string" || !project) throw new Error("claims.edit: no project");
  return db.tx(async (t) => {
    await t.query("select pg_advisory_xact_lock($1, hashtext($2))", [CLAIMS_LOCK, project]);
    const before = await list(t, { project });
    const r = fn(before, { ...args, project, ...(await budgetFacts(t, kind, project, args)) });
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
        const row = await put(t, c, !old || old.machine !== c.machine);
        written++;
        if (c === holder) holder = row;
      }
    }
    return r.over ? { holder, written: written || null, over: r.over } : { holder, written: written || null };
  });
}

/**
 * For a claim, or a renewal onto an account, with a budget: the running claims on its account in the other projects, read under the
 * account's lock (taken after the project's, always in that order), which the transaction holds to its end.
 */
async function budgetFacts(t: Tx, kind: string, project: string, args: any) {
  const { account, budget } = args ?? {};
  if (
    (kind !== "claim" && kind !== "renew") ||
    typeof budget !== "number" ||
    typeof account !== "string" ||
    !account
  )
    return {};
  await t.query("select pg_advisory_xact_lock($1, hashtext($2))", [ACCOUNT_LOCK, account]);
  const [r] = await t.query(
    "select count(*) as n from claims where account = $1 and state = 'running' and project <> $2",
    [account, project],
  );
  return { elsewhere: Number(r.n) };
}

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
  "account-mode",
  "away-mode",
  "area-lead",
  "phone-devices",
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
const DELETABLE_KINDS = ["digest", "machine", "dispatch-pause", "area-lead"];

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

/** The statuses and commits of a project's items NS (their numbers), the archived ones too; null for a project with no backlog here. */
async function backlogStatuses(db: Db, a: any) {
  const project = await backlogProject(db, "backlog.statuses", a);
  const ns = listOf(a.ns);
  if (ns.some((n) => !Number.isSafeInteger(n))) throw new Error("backlog.statuses: ns takes item numbers");
  const [p] = await db.query("select 1 from backlog_projects where project = $1 and live_at is not null", [
    project,
  ]);
  if (!p) return null;
  const rows = await db.query(
    "select n, status, commit, archived from backlog_items where project = $1 and n = any($2::int[]) order by archived desc",
    [project, ns],
  );
  return rows.map((r: any) => ({
    n: Number(r.n),
    status: r.status ?? "",
    commit: r.commit || null,
    archived: Boolean(r.archived),
  }));
}

/**
 * A project's rows, the archive's too with ARCHIVED. ITEMS narrows the items alone: false gives none, for a
 * reader of the topics (RISA-5323), "open" none archived. PRD: only that topic's, none archived (RISA-5272).
 */
async function backlogRead(db: Db, a: any) {
  const project = await backlogProject(db, "backlog.read", a);
  const all = Boolean(a.archived);
  const prd = typeof a.prd === "string" ? a.prd : null;
  const archivedItems = all && a.items !== "open" && prd === null;
  const snapshot = a.snapshot === true;
  return db.tx(async (t) => {
    // Shared lock on the project's row first: a write (which holds it for update) is
    // either wholly before the item and topic reads or wholly after them. A read-only connection
    // may take no lock: one snapshot of all the reads says the same.
    if (snapshot) await t.query("set transaction isolation level repeatable read");
    const [p] = await t.query(
      `select rev, preamble, archive_preamble, queues from backlog_projects where project = $1${snapshot ? "" : " for share"}`,
      [project],
    );
    if (!p) return null;
    const items =
      a.items === false
        ? []
        : await t.query(
            `select ${ITEM_COLS.map(q).join(", ")} from backlog_items where project = $1 and ($2 or not archived)
         and ($3::text is null or prd = $3) order by n`,
            [project, archivedItems, prd],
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
  ...mailOps,
  ...turnsOps,
  ...consoleOps,
  ...runTurnsOps,
  ...sentFilesOps,
  ...factOps,
  ...leadOps,
  // Whoever takes a role's seat gets its open mail, in the same transaction.
  ...seatOps(returnMail),
  "notes.add": addNote,
  "notes.list": listNotes,
  "notes.done": doneNotes,
  "records.put": putRecord,
  "records.list": listRecords,
  "records.import": importRecords,
  "records.delete": deleteRecord,
  ...answersOps,
  "store.moved": storeMoved,
  ...lineOps({
    ...LINE_RULES,
    note: async (tx, project, facts) => {
      await tx.query("insert into coordinator_notes (project, text) values ($1, $2)", [
        project,
        noteText({ ...facts, max: NOTE_MAX }),
      ]);
    },
  }),
  ...JOURNAL_OPS,
  ...SKEPTIC_OPS,
  ...REQUEST_OPS,
  ...asksOps,
  ...phoneOps,
  "backlog.state": backlogState,
  "backlog.read": backlogRead,
  "backlog.statuses": backlogStatuses,
  "backlog.write": backlogWrite,
  "backlog.import": backlogImport,
  "backlog.confirm": backlogConfirm,
  ...costOps,
  ...providerUsageOps,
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
  { op, args, launch }: { op: string; args?: any; launch?: string | null } = {} as any,
  { signal, env, keep }: { signal?: AbortSignal; env?: NodeJS.ProcessEnv; keep?: KeptDb } = {},
) {
  try {
    if (!Object.hasOwn(OPS, op)) throw new Error(`no hub operation ${JSON.stringify(op)}`);
    if (!url)
      throw new HubDown(
        "no hub is set: hub.url in the machine config (~/.risa/machine.json), or RISA_HUB_URL",
      );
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
      const act = (OPS as Record<string, (db: Db, args?: any) => unknown>)[op];
      const result = (await act(await dbFor(db, op, launch, args), args)) ?? null;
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

/** The program's call. A function, not a top-level await: require() loads this module (sessions' door). */
async function program() {
  let out;
  try {
    out = await runOp(process.env.RISA_HUB_URL, JSON.parse(readFileSync(0, "utf8")));
  } catch (e) {
    out = { ok: false, error: errorOf(e) };
  }
  writeSync(1, `${JSON.stringify(out)}\n`);
  process.exit(out.ok ? 0 : 1);
}

if (main) void program();
