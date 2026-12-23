// The skeptic's records on the hub (fleet-state-4, RISA-1528): the skeptic.* operations of
// store/hub-ops.ts, over
// db/migrations/NNN-skeptic-records.sql. The callers are record-store.ts and skeptic-move.ts.
//
// A record is the verdict's document (verdict-values.ts SkepticRecord without id and usedAt), its
// id `s<n>`, N unique per project. NOW and AT are ISO times; NOW defaults to the clock.
//
// - skeptic.record({ project, machine, record }): stores RECORD under a new id from skeptic_seq
//   (100000 up; a number an import took is skipped); returns it with its id and usedAt null.
// - skeptic.get({ project, id }): the record with its id and usedAt, or null.
// - skeptic.list({ project, topic?, since? }): PROJECT's records, oldest first (by when made, then
//   id: two machines' moved folders interleave), only TOPIC's with TOPIC, only those made after
//   SINCE with SINCE.
// - skeptic.use({ project, id, now?, token? }): spends ID in one conditional update, only if it
//   isn't yet: { used: true, usedAt } when this call spent it, { used: false, usedAt } when it was
//   already spent (usedAt null: no such record). Two machines racing: exactly one gets true.
//   TOKEN (one per caller's use) is kept with the mark: the same call tried again, its first
//   answer lost, finds its own token there and gets true, with the first try's time.
// - skeptic.planStart({ project, topic, at? }): stamps when TOPIC's draft began (AT, else now).
// - skeptic.planStartOf({ project, topic }): that stamp (ISO), or null.
// - skeptic.landed({ project, topic, at? }): marks TOPIC landed at AT (else now), keeping the later
//   of AT and a mark already there; { at } the mark kept.
// - skeptic.landedAt({ project, topic }): TOPIC's landing mark (ISO), or null.
// - skeptic.import({ project, machine, records, planStarts?, landed?, renumber? }): a machine's old
//   folder, each of RECORDS (with its id and usedAt) inserted when its id is free; returns
//   { imported, same, clashes }, ids: SAME an id holding the same document already, CLASHES one
//   holding a different record (nothing done). With RENUMBER a clash is stored, its use time kept,
//   under a new id from the sequence, or is the id an earlier run gave it (the same document), and
//   the result adds RENUMBERED, [{ from, to }]. A record already there takes the use time it
//   brings when it has none, so a rerun never leaves a spent one unspent. The sequence is raised
//   past the highest id number imported. PLANSTARTS and LANDED ([{ topic, at }]) keep the later time.
//
// Each refuses a missing project (and record, use and import a missing machine or id) and
// answers HubOld on a hub below the skeptic-records migration.
import { HubOld, migrationFiles, schemaOf } from "../store/hub-db.ts";
import type { Db, Tx } from "../store/hub-db.ts";

/** The skeptic-records migration's number, from the release's files (renumbered at landing). */
export const skepticSchema = () =>
  migrationFiles().find((f: { name: string; n: number }) => f.name === "skeptic-records")?.n ?? Infinity;

/** The lowest number a record made on the hub takes. */
export const HUB_FIRST_ID = 100000;

const ID = /^s(\d+)$/;
/** One lock for the imports, so two never race the sequence's raise. */
const IMPORT_LOCK = 0x5ce971c;

const text = (name: string, a: any, key: string): string => {
  const v = a?.[key];
  if (typeof v !== "string" || !v) throw new Error(`${name}: no ${key}`);
  return v;
};

const idNumber = (name: string, id: unknown): number => {
  const m = ID.exec(typeof id === "string" ? id : "");
  if (!m) throw new Error(`${name}: not a skeptic id: ${id}`);
  return Number(m[1]);
};

const isoOf = (name: string, v: unknown): string => {
  const t = Date.parse(v instanceof Date ? v.toISOString() : String(v));
  if (!Number.isFinite(t)) throw new Error(`${name}: no time: ${v}`);
  return new Date(t).toISOString();
};

const isoOrNull = (v: unknown): string | null => (v == null ? null : isoOf("skeptic", v));

/** A record's document as stored: its fields less id and usedAt, refused without a time. */
const documentOf = (name: string, record: any): Record<string, unknown> => {
  if (typeof record !== "object" || record === null || Array.isArray(record))
    throw new Error(`${name}: the record is not an object`);
  const { id: _id, usedAt: _used, ...doc } = record;
  isoOf(name, doc.at);
  return doc;
};

/** Refuse a hub below the skeptic-records migration. */
async function needSkeptics(db: Pick<Db, "query">) {
  const schema = await schemaOf(db);
  const needed = skepticSchema();
  if (schema < needed) throw new HubOld(schema, needed);
}

const rowRecord = (r: any) => ({ id: `s${r.id}`, ...r.record, usedAt: isoOrNull(r.used_at) });

async function record(db: Db, a: any) {
  const project = text("skeptic.record", a, "project");
  const machine = text("skeptic.record", a, "machine");
  const doc = documentOf("skeptic.record", a?.record);
  await needSkeptics(db);
  // An import may have taken the next number between its insert and its raise: take another.
  for (;;) {
    const rows = await db.query(
      `insert into skeptic_records (project, id, machine, record, at)
       values ($1, nextval('skeptic_seq'), $2, $3::text::jsonb, $4::timestamptz)
       on conflict (project, id) do nothing
       returning id, record, used_at`,
      [project, machine, JSON.stringify(doc), isoOf("skeptic.record", doc.at)],
    );
    if (rows.length) return rowRecord(rows[0]);
  }
}

async function get(db: Db, a: any) {
  const project = text("skeptic.get", a, "project");
  const id = idNumber("skeptic.get", a?.id);
  await needSkeptics(db);
  const [r] = await db.query(
    "select id, record, used_at from skeptic_records where project = $1 and id = $2",
    [project, id],
  );
  return r ? rowRecord(r) : null;
}

async function list(db: Db, a: any) {
  const project = text("skeptic.list", a, "project");
  const topic = a?.topic ?? null;
  if (topic !== null && (typeof topic !== "string" || !topic))
    throw new Error("skeptic.list: topic is not a name");
  const since = a?.since == null ? null : isoOf("skeptic.list", a.since);
  await needSkeptics(db);
  const rows = await db.query(
    `select id, record, used_at from skeptic_records
     where project = $1 and ($2::text is null or record->>'topic' = $2::text)
       and ($3::timestamptz is null or at > $3::timestamptz)
     order by at, id`,
    [project, topic, since],
  );
  return rows.map(rowRecord);
}

async function use(db: Db, a: any) {
  const project = text("skeptic.use", a, "project");
  const id = idNumber("skeptic.use", a?.id);
  const now = a?.now == null ? new Date().toISOString() : isoOf("skeptic.use", a.now);
  const token = a?.token == null ? null : text("skeptic.use", a, "token");
  await needSkeptics(db);
  const spent = await db.query(
    `update skeptic_records set used_at = $3::timestamptz, used_by = $4
     where project = $1 and id = $2 and used_at is null returning used_at`,
    [project, id, now, token],
  );
  if (spent.length) return { used: true, usedAt: isoOrNull(spent[0].used_at) };
  const [r] = await db.query("select used_at, used_by from skeptic_records where project = $1 and id = $2", [
    project,
    id,
  ]);
  return { used: token !== null && r?.used_by === token, usedAt: isoOrNull(r?.used_at) };
}

const topicArg = (name: string, a: any): string => {
  const topic = text(name, a, "topic");
  if (!/^[\w.-]+$/.test(topic)) throw new Error(`${name}: not a topic: ${topic}`);
  return topic;
};

async function planStart(db: Db, a: any) {
  const project = text("skeptic.planStart", a, "project");
  const topic = topicArg("skeptic.planStart", a);
  const at = a?.at == null ? new Date().toISOString() : isoOf("skeptic.planStart", a.at);
  await needSkeptics(db);
  await db.query(
    `insert into skeptic_plan_starts (project, topic, at) values ($1, $2, $3::timestamptz)
     on conflict (project, topic) do update set at = excluded.at`,
    [project, topic, at],
  );
  return { at };
}

async function planStartOf(db: Db, a: any) {
  const project = text("skeptic.planStartOf", a, "project");
  const topic = topicArg("skeptic.planStartOf", a);
  await needSkeptics(db);
  const [r] = await db.query("select at from skeptic_plan_starts where project = $1 and topic = $2", [
    project,
    topic,
  ]);
  return r ? isoOrNull(r.at) : null;
}

async function landed(db: Db, a: any) {
  const project = text("skeptic.landed", a, "project");
  const topic = text("skeptic.landed", a, "topic");
  const at = a?.at == null ? new Date().toISOString() : isoOf("skeptic.landed", a.at);
  await needSkeptics(db);
  const [r] = await db.query(
    `insert into skeptic_landed (project, topic, at) values ($1, $2, $3::timestamptz)
     on conflict (project, topic) do update set at = greatest(skeptic_landed.at, excluded.at)
     returning at`,
    [project, topic, at],
  );
  return { at: isoOrNull(r.at) };
}

async function landedAt(db: Db, a: any) {
  const project = text("skeptic.landedAt", a, "project");
  const topic = text("skeptic.landedAt", a, "topic");
  await needSkeptics(db);
  const [r] = await db.query("select at from skeptic_landed where project = $1 and topic = $2", [
    project,
    topic,
  ]);
  return r ? isoOrNull(r.at) : null;
}

/** Raise skeptic_seq so its next number is past N (never lowered). */
async function raisePast(t: Tx, n: number) {
  const [s] = await t.query("select last_value, is_called from skeptic_seq");
  const next = Number(s.last_value) + (s.is_called ? 1 : 0);
  if (n >= next) await t.query("select setval('skeptic_seq', $1::bigint, true)", [n]);
}

/** Put MARKS ([{ topic, at }], a machine's hundreds) in TABLE in one statement, the later time of each kept. */
async function putMarks(
  t: Tx,
  table: "skeptic_plan_starts" | "skeptic_landed",
  project: string,
  marks: { topic: string; at: string }[],
) {
  if (!marks.length) return;
  await t.query(
    `insert into ${table} (project, topic, at)
     select $1, m->>'topic', max((m->>'at')::timestamptz)
     from jsonb_array_elements($2::text::jsonb) m group by m->>'topic'
     on conflict (project, topic) do update set at = greatest(${table}.at, excluded.at)`,
    [project, JSON.stringify(marks)],
  );
}

async function importRecords(db: Db, a: any) {
  const project = text("skeptic.import", a, "project");
  const machine = text("skeptic.import", a, "machine");
  const records = a?.records ?? [];
  const starts = a?.planStarts ?? [];
  const marks = a?.landed ?? [];
  const renumber = a?.renumber === true;
  if (!Array.isArray(records)) throw new Error("skeptic.import: records is not a list");
  if (!Array.isArray(starts)) throw new Error("skeptic.import: planStarts is not a list");
  if (!Array.isArray(marks)) throw new Error("skeptic.import: landed is not a list");
  const items = records.map((r: any) => ({
    id: r?.id as string,
    n: idNumber("skeptic.import", r?.id),
    doc: documentOf("skeptic.import", r),
    usedAt: r?.usedAt == null ? null : isoOf("skeptic.import", r.usedAt),
  }));
  const stamps = starts.map((s: any) => ({
    topic: topicArg("skeptic.import", s),
    at: isoOf("skeptic.import", s?.at),
  }));
  const landings = marks.map((s: any) => ({
    topic: text("skeptic.import", s, "topic"),
    at: isoOf("skeptic.import", s?.at),
  }));
  await needSkeptics(db);
  return db.tx(async (t) => {
    await t.query("select pg_advisory_xact_lock($1)", [IMPORT_LOCK]);
    const out: {
      imported: string[];
      same: string[];
      clashes: string[];
      renumbered?: { from: string; to: string }[];
    } = { imported: [], same: [], clashes: [] };
    if (renumber) out.renumbered = [];
    for (const it of items) {
      const doc = JSON.stringify(it.doc);
      const at = isoOf("skeptic.import", it.doc.at);
      // Stored under ID (null: the sequence's next number): its id, or null when that is taken.
      const insert = async (id: number | null): Promise<string | null> => {
        const [r] = await t.query(
          `insert into skeptic_records (project, id, machine, record, used_at, at)
           values ($1, coalesce($2::bigint, nextval('skeptic_seq')), $3, $4::text::jsonb,
             $5::timestamptz, $6::timestamptz)
           on conflict (project, id) do nothing returning id`,
          [project, id, machine, doc, it.usedAt, at],
        );
        return r ? `s${r.id}` : null;
      };
      if (await insert(it.n)) {
        out.imported.push(it.id);
        continue;
      }
      // The same document: under its own id, or (renumbering) under the one an earlier run gave it.
      const [same] = await t.query(
        `select id from skeptic_records
         where project = $1 and at = $4::timestamptz and record = $3::text::jsonb
           and (id = $2 or $5::boolean)
         order by (id = $2) desc, id limit 1`,
        [project, it.n, doc, at, renumber],
      );
      if (same && it.usedAt)
        await t.query(
          `update skeptic_records set used_at = $3::timestamptz
           where project = $1 and id = $2 and used_at is null`,
          [project, same.id, it.usedAt],
        );
      if (same && Number(same.id) === it.n) out.same.push(it.id);
      else if (!renumber) out.clashes.push(it.id);
      else {
        let to = same ? `s${same.id}` : null;
        while (!to) to = await insert(null);
        out.clashes.push(it.id);
        out.renumbered?.push({ from: it.id, to });
      }
    }
    if (items.length) await raisePast(t, Math.max(...items.map((it: { n: number }) => it.n)));
    await putMarks(t, "skeptic_plan_starts", project, stamps);
    await putMarks(t, "skeptic_landed", project, landings);
    return out;
  });
}

/** The skeptic.* operations, by name: async (db, args) → a JSON value. */
export const SKEPTIC_OPS = {
  "skeptic.record": record,
  "skeptic.get": get,
  "skeptic.list": list,
  "skeptic.use": use,
  "skeptic.planStart": planStart,
  "skeptic.planStartOf": planStartOf,
  "skeptic.landed": landed,
  "skeptic.landedAt": landedAt,
  "skeptic.import": importRecords,
};
