// The landing line on the hub: the operations hub-ops.ts serves, over the landing_queue rows.
//
// - landing.edit({ project, edit, args, now? }): in one transaction, under a per-project
//   advisory lock, loads PROJECT's landing_queue rows, sweeps them (line.ts sweep, the cap from
//   capMs), runs the edit EDIT names (join, renew, commit, leave) with ARGS at NOW (an ISO time,
//   else the clock), and writes only what changed: a row deleted for each entry gone, inserted for
//   a new one, updated for a changed one; NOTE called for each note the sweep names, its noted_at
//   stamped. Returns the edit's result, a new entry's id filled in.
// - landing.list({ project, now? }): PROJECT's entries in queue order after a sweep at NOW
//   that writes nothing.
//   Both answer HubOld on a hub below the landing-queue migration.
import { HubOld, migrationFiles, schemaOf } from "../store/hub-db.ts";
import type { Db, Tx } from "../store/hub-db.ts";
import { EDITS, capMs, order, sweep } from "./line.ts";
import type { LineNote, LineRules, QueueEntry } from "./line.ts";

/** The landing-queue migration's number, from the release's files (renumbered at landing). */
export const landingSchema = () => migrationFiles().find((f) => f.name === "landing-queue")?.n ?? Infinity;

// pg_advisory_xact_lock's first key for landing.edit; the second is the project's hash.
const LANDING_LOCK = 1325_0008;

const QUEUE_COLUMNS = `id, project, branch, kind, machine, session, hot, hot_by, enqueued_at, renewed_at,
  head_at, merging_at, noted_at`;

const iso = (v: any) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());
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
  const project = a?.project;
  if (typeof project !== "string" || !project) throw new Error(`${name}: no project`);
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

/** Writes one of a sweep's notes, inside the edit's transaction: the edit fails with it, and it with the edit. */
export type NoteWriter = (tx: Tx, project: string, facts: LineNote) => Promise<void>;

/** The landing line's hub operations, by name (hub-ops.ts OPS), by its owner's rules. */
export function lineOps({ note, ...rules }: LineRules & { note: NoteWriter }) {
  return {
    "landing.edit": (db: Db, a: any) => editLanding(db, a, rules, note),
    "landing.list": listLanding,
  };
}

async function editLanding(db: Db, a: any, rules: LineRules, note: NoteWriter) {
  const kind = a?.edit;
  const fn = Object.hasOwn(EDITS, kind) ? EDITS[kind as keyof typeof EDITS] : null;
  if (!fn) throw new Error(`landing.edit: no edit ${JSON.stringify(kind)} (join, renew, commit, leave)`);
  const { project, now } = await landingArgs(db, "landing.edit", a);
  return db.tx(async (t) => {
    await t.query("select pg_advisory_xact_lock($1, hashtext($2))", [LANDING_LOCK, project]);
    const before = await loadQueue(t, project);
    const swept = sweep(before, now, { cap: capMs() });
    const { entries, result } = fn(swept.entries, { ...a.args, project }, now, rules);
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
    for (const n of swept.notes) await note(t, project, { ...n, next });
    return result && "id" in result ? { ...result, id } : result;
  });
}

async function listLanding(db: Db, a: any) {
  const { project, now } = await landingArgs(db, "landing.list", a);
  return sweep(await loadQueue(db, project), now, { cap: capMs() }).entries;
}
