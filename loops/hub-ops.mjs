// The hub's operations (fleet-state, RISA-1325): one table of async functions of (db, args),
// each run by the child process loops/hub.mjs hubCall starts, and called directly by tests.
//
// - claims.list({ project? }): the claims as a Claims value (fleet-claims.mjs), each claim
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
// - messages.sync({ entries }): ENTRIES are outbox records (loops/messages.mjs messages, each
//   with its store id); in one transaction it inserts each the table lacks, keyed by its id,
//   to_project its `to`, notifies the channel `messages` once with each project that gained
//   a row (delivered on commit), and returns { taken: [ids] }: the entries whose row is taken.
// - messages.untaken({ project }): { records } for PROJECT's untaken rows, oldest sent first.
// - messages.taken({ ids, now? }): stamps taken_at (NOW, an ISO time, else the clock) on the
//   rows of IDS not yet stamped, deletes the rows taken over 7 days before NOW; returns
//   { stamped, deleted }.
// - facts.publish, facts.list: the machines' facts (loops/state-facts.mjs publishFacts,
//   listFacts).
// - notes.add({ project, text }): files one coordinator note (agent-roles: loops/coordinator.mjs)
//   and returns its id; refuses an empty text or one over NOTE_MAX characters.
// - notes.list({ project }): PROJECT's notes, oldest first: [{ id, text, at }].
// - notes.done({ project, ids }): deletes PROJECT's notes of IDS; returns how many.
//   Each refuses a missing project, and each answers HubOld (naming the migrate command) on
//   a hub below the coordinator-notes migration: LOWEST_SCHEMA stays below it, so every
//   other caller still works on such a hub.
// - records.put({ kind, key, record, at }): replaces the row of KIND (digest, machine) and
//   KEY with RECORD (a JSON document) and AT (the record's own time; default the clock).
// - records.list({ kind }): KIND's rows, ordered by key: [{ key, record }].
// - records.import({ kind, rows }): puts each of ROWS ([{ key, record, at }]) in one
//   transaction; returns { imported }.
//   Each refuses a hub below the fleet-records migration with HubOld, as the notes do.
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
import { CLAIMS_V, ClaimsError, claimTopic, drop, land, renew } from "./fleet-claims.mjs";
import { HubDown, HubOld, LOWEST_SCHEMA, connect, migrationFiles, schemaOf } from "./hub-db.mjs";
import { listFacts, publishFacts } from "./state-facts.mjs";

// pg_advisory_xact_lock's first key for claims.edit; the second is the project's hash.
const CLAIMS_LOCK = 1325;

const EDITS = { claim: claimTopic, renew, land, drop };

const COLUMNS = `project, topic, machine, account, at, renewed_at, state, fence`;

const iso = (v) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());

/** A row as a claim, with its fence. */
const toClaim = (r) => ({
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
const values = (c) => [c.project, c.topic, c.machine, c.account ?? null, c.at, c.renewedAt, c.state];

async function list(db, a) {
  const project = a?.project;
  const rows = project
    ? await db.query(`select ${COLUMNS} from claims where project = $1 order by project, topic`, [project])
    : await db.query(`select ${COLUMNS} from claims order by project, topic`);
  return { v: CLAIMS_V, claims: rows.map(toClaim) };
}

/** Write CLAIM's row: a new fence when FRESH, else its fence kept. Returns the fence. */
async function put(t, c, fresh) {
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

async function edit(db, a) {
  const { project, edit: kind, args } = a ?? {};
  const fn = Object.hasOwn(EDITS, kind) ? EDITS[kind] : null;
  if (!fn) throw new Error(`claims.edit: no edit ${JSON.stringify(kind)} (claim, renew, land, drop)`);
  if (typeof project !== "string" || !project) throw new Error("claims.edit: no project");
  return db.tx(async (t) => {
    await t.query("select pg_advisory_xact_lock($1, hashtext($2))", [CLAIMS_LOCK, project]);
    const before = await list(t, { project });
    const r = fn(before, { ...args, project });
    let holder = r.holder;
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
        if (before.claims.includes(c)) continue;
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
function claimsValue(v) {
  if (typeof v !== "object" || v === null || v.v !== CLAIMS_V || !Array.isArray(v.claims))
    throw new ClaimsError(`claims.import: not a claims value (v: ${CLAIMS_V}, claims: [...])`);
  return v;
}

async function importClaims(db, claims) {
  const { claims: list } = claimsValue(claims);
  return db.tx(async (t) => {
    await t.query("lock table claims in exclusive mode");
    await t.query("delete from claims");
    for (const c of list) await put(t, c, true);
    return { imported: list.length };
  });
}

async function exportClaims(db) {
  const { claims } = await list(db);
  return { v: CLAIMS_V, claims: claims.map(({ fence: _, ...c }) => c) };
}

/** How long a taken message's row is kept. */
const TAKEN_KEEP = "7 days";

// Ids and records travel as JSON text, read with jsonb functions: one form both clients
// pass without array types.
const IDS = "(select jsonb_array_elements_text($1::text::jsonb))";

/** A message record, checked enough to file it. */
function entryOf(e) {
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

async function syncMessages(db, a) {
  const entries = (Array.isArray(a?.entries) ? a.entries : []).map(entryOf);
  if (!entries.length) return { taken: [] };
  return db.tx(async (t) => {
    const gained = new Set();
    for (const e of entries) {
      const rows = await t.query(
        `insert into messages (id, to_project, record, sent_at) values ($1, $2, $3::text::jsonb, $4)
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
    return { taken: entries.map((e) => e.id).filter((id) => ids.has(id)) };
  });
}

async function untakenMessages(db, a) {
  const project = a?.project;
  if (typeof project !== "string" || !project) throw new Error("messages.untaken: no project");
  const rows = await db.query(
    `select record from messages where to_project = $1 and taken_at is null order by sent_at, id`,
    [project],
  );
  return { records: rows.map((r) => (typeof r.record === "string" ? JSON.parse(r.record) : r.record)) };
}

async function takenMessages(db, a) {
  const ids = Array.isArray(a?.ids) ? a.ids.filter((id) => typeof id === "string") : [];
  const now = a?.now ? iso(a.now) : new Date().toISOString();
  return db.tx(async (t) => {
    const stamped = ids.length
      ? await t.query(
          `update messages set taken_at = $2 where id in ${IDS} and taken_at is null returning id`,
          [JSON.stringify(ids), now],
        )
      : [];
    const deleted = await t.query(
      `delete from messages where taken_at < $1::timestamptz - interval '${TAKEN_KEEP}' returning id`,
      [now],
    );
    return { stamped: stamped.length, deleted: deleted.length };
  });
}

/** The longest coordinator note's text. */
export const NOTE_MAX = 500;

/** The coordinator-notes migration's number, from the release's files (renumbered at landing). */
export const notesSchema = () => migrationFiles().find((f) => f.name === "coordinator-notes")?.n ?? Infinity;

/** NAME's project, the hub checked to hold the notes table first. */
async function notesProject(db, name, a) {
  const project = a?.project;
  if (typeof project !== "string" || !project) throw new Error(`${name}: no project`);
  const schema = await schemaOf(db);
  const needed = notesSchema();
  if (schema < needed) throw new HubOld(schema, needed);
  return project;
}

async function addNote(db, a) {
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

async function listNotes(db, a) {
  const project = await notesProject(db, "notes.list", a);
  const rows = await db.query(
    "select id, text, at from coordinator_notes where project = $1 order by at, id",
    [project],
  );
  return rows.map((r) => ({ id: Number(r.id), text: r.text, at: iso(r.at) }));
}

async function doneNotes(db, a) {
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
export const RECORD_KINDS = ["digest", "machine"];

/** NAME's kind, the hub checked to hold the records table first. */
async function recordsKind(db, name, a) {
  const kind = a?.kind;
  if (!RECORD_KINDS.includes(kind))
    throw new Error(`${name}: no record kind ${JSON.stringify(kind)} (${RECORD_KINDS.join(", ")})`);
  const schema = await schemaOf(db);
  const needed = recordsSchema();
  if (schema < needed) throw new HubOld(schema, needed);
  return kind;
}

/** One record row's values, checked: [key, record as JSON text, at]. */
function recordValues(name, r) {
  const key = r?.key;
  if (typeof key !== "string" || !key) throw new Error(`${name}: a record needs a key`);
  if (r.record === undefined) throw new Error(`${name}: the record for ${key} is missing`);
  const at = r.at ?? new Date().toISOString();
  if (Number.isNaN(Date.parse(at))) throw new Error(`${name}: the record for ${key} has no time: ${at}`);
  return [key, JSON.stringify(r.record), iso(at)];
}

const PUT_RECORD = `insert into records (kind, key, record, at) values ($1, $2, $3::text::jsonb, $4)
  on conflict (kind, key) do update set record = excluded.record, at = excluded.at`;

async function putRecord(db, a) {
  const kind = await recordsKind(db, "records.put", a);
  await db.query(PUT_RECORD, [kind, ...recordValues("records.put", a)]);
  return { written: true };
}

async function listRecords(db, a) {
  const kind = await recordsKind(db, "records.list", a);
  const rows = await db.query("select key, record from records where kind = $1 order by key", [kind]);
  return rows.map((r) => ({
    key: r.key,
    record: typeof r.record === "string" ? JSON.parse(r.record) : r.record,
  }));
}

async function importRecords(db, a) {
  const kind = await recordsKind(db, "records.import", a);
  const rows = (Array.isArray(a?.rows) ? a.rows : []).map((r) => recordValues("records.import", r));
  return db.tx(async (t) => {
    for (const v of rows) await t.query(PUT_RECORD, [kind, ...v]);
    return { imported: rows.length };
  });
}

async function storeMoved(db, a) {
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
  "facts.publish": publishFacts,
  "facts.list": listFacts,
  "notes.add": addNote,
  "notes.list": listNotes,
  "notes.done": doneNotes,
  "records.put": putRecord,
  "records.list": listRecords,
  "records.import": importRecords,
  "store.moved": storeMoved,
};

/** An error as the child prints it. */
const errorOf = (e) => ({
  name: e instanceof Error ? e.name : "Error",
  message: e instanceof Error ? e.message : String(e),
  ...(e instanceof HubOld ? { schema: e.schema, lowest: e.lowest } : {}),
});

/**
 * The child's run: OP on the hub at URL, schema checked first. Returns what it prints.
 * @param {string | undefined} url @param {{ op: string, args?: any }} call
 */
export async function runOp(url, { op, args } = /** @type {any} */ ({})) {
  try {
    if (!Object.hasOwn(OPS, op)) throw new Error(`no hub operation ${JSON.stringify(op)}`);
    if (!url) throw new HubDown("no hub: RISA_HUB_URL is empty");
    const db = await connect(url);
    try {
      const schema = await schemaOf(db);
      if (schema < LOWEST_SCHEMA) throw new HubOld(schema);
      return { ok: true, result: (await OPS[op](db, args)) ?? null };
    } finally {
      await db.end().catch(() => {});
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
