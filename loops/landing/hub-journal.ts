// The landing journal on the hub: the journal.* operations of store/hub-ops.ts, over
// db/migrations/NNN-landing-journal.sql. The caller is journal-store.ts.
//
// - journal.step({ project, machine, branch, step?, fields?, now? }): writes the landing journal's
//   row of PROJECT, MACHINE and BRANCH in one statement: FIELDS (an object) merged into its record,
//   and with STEP its step and `at` (NOW, an ISO time, else the clock) set; a new row's record
//   starts with `started` (NOW). A call with no STEP is a note. Returns the record.
// - journal.drop({ project, machine, branch }): deletes that row; { dropped: true | false }.
// - journal.list({ project, machine }): MACHINE's records of PROJECT, by branch: [record], each
//   with its row's branch unless the record names one.
//   Each refuses a missing project, machine or branch and answers HubOld on a hub below the
//   landing-journal migration.
import { HubOld, iso, migrationFiles, schemaOf } from "../store/hub-db.ts";
import type { Db } from "../store/hub-db.ts";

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

/** The journal's operations, by name, as the hub's list spreads them. */
export const JOURNAL_OPS = {
  "journal.step": journalStep,
  "journal.drop": journalDrop,
  "journal.list": journalList,
};
