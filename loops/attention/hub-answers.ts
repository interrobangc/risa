// The answers' hub operations, served by the store's hub-ops.ts through the door.
//
// - answers.add({ project, entry, now?, keepMs? }): in one transaction, raises PROJECT's
//   answer_seq row (which locks it) and inserts ENTRY (an answers file's entry, its n and
//   applied ignored) under the new n; refused (AnswerRefused) when an unapplied row
//   answers the same ask (id and time, as answers.ts askedOf gives it); deletes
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
import { HubOld, iso, migrationFiles, schemaOf } from "../store/hub-db.ts";
import type { Db } from "../store/hub-db.ts";
import { KEEP_MS, askedOf } from "./answers.ts";

/** The fleet-records migration's number, from the release's files (renumbered at landing). */
const answersSchema = () => migrationFiles().find((f) => f.name === "fleet-records")?.n ?? Infinity;

/** NAME's project, the hub checked to hold the answers tables first. */
async function answersProject(db: Db, name: string, a: any, required = true) {
  const project = a?.project;
  if (required || project !== undefined)
    if (typeof project !== "string" || !project) throw new Error(`${name}: no project`);
  const schema = await schemaOf(db);
  const needed = answersSchema();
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
  const keepMs = Number(a.keepMs ?? KEEP_MS);
  const record = answerRecord(entry);
  return db.tx(async (t) => {
    const [s] = await t.query(
      `insert into answer_seq (project, seq) values ($1, 1)
         on conflict (project) do update set seq = answer_seq.seq + 1 returning seq`,
      [project],
    );
    const [waiting] = await t.query(
      `select n, record from answers where project = $1 and applied is null
         and record->>'id' = $2 and coalesce(record->>'wordAskedAt', record->>'sessionAskedAt', record->>'askedAt') is not distinct from $3 order by n limit 1`,
      [project, record.id, askedOf(record) ?? null],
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

/** The answers' operations, each under its name on the hub. */
export const answersOps = {
  "answers.add": addAnswerRow,
  "answers.list": listAnswerRows,
  "answers.applied": appliedAnswers,
  "answers.import": importAnswers,
};
