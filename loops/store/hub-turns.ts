// The turn log on the hub (offload-hub-turns-2, RISA-4085): the turns.* operations of
// hub-ops.ts, over db/migrations/NNN-session-turns.sql. The one writer of session_turns.
//
// A turn is { project, session, run, n, role, text, at? }: SESSION the Risa session's name, RUN
// the tool's own session or thread id, N its order within the run from 0, ROLE user or assistant,
// AT the transcript's ISO time (null: none). A turn is one row per (machine, project, session,
// run, n), so writing it twice is a no-op. NOW is an ISO time, else the clock.
//
// - turns.append({ machine, turns, now? }): in one transaction inserts each turn not yet stored,
//   in TURNS' order (so seq follows it), its text cut to TEXT_MAX bytes with a marker; notifies
//   the channel `turns` with each project that gained a row; deletes the rows added over
//   KEEP_DAYS days before NOW, but never a run's highest-n row (turns.last answers from it, so a
//   restarted tender never re-sends a trimmed run, RISA-4230). Returns how many it added.
// - turns.last({ machine, project, session, run }): the highest n stored for that run,
//   -1 with none (a restarted tender resumes after it).
//
// Each refuses a missing machine (and turns.last a missing project, session or run) and answers
// HubOld on a hub below the session-turns migration.
import { HubOld, migrationFiles, schemaOf } from "./hub-db.ts";
import type { Db } from "./hub-db.ts";

/** The session-turns migration's number, from the release's files (renumbered at landing). */
export const turnsSchema = () =>
  migrationFiles().find((f: { name: string; n: number }) => f.name === "session-turns")?.n ?? Infinity;

/** A turn's stored text, at most this many UTF-8 bytes. */
export const TEXT_MAX = 64 * 1024;
/** What ends a text cut to TEXT_MAX. */
export const CUT_MARKER = "\n[… cut: over 64 KB]";
/** Rows are kept this many days after the hub took them. */
export const KEEP_DAYS = 30;

const ROLES = new Set(["user", "assistant"]);
const isText = (v: any): v is string => typeof v === "string" && v !== "";
const nowOf = (a: any) => (a?.now ? new Date(a.now).toISOString() : new Date().toISOString());

/** TEXT as stored: no NUL (Postgres text refuses it), at most TEXT_MAX bytes. */
export function storedText(text: string): string {
  const clean = text.replaceAll("\u0000", "");
  const bytes = new TextEncoder().encode(clean);
  if (bytes.length <= TEXT_MAX) return clean;
  const room = new Uint8Array(TEXT_MAX - new TextEncoder().encode(CUT_MARKER).length);
  const { read } = new TextEncoder().encodeInto(clean, room);
  return clean.slice(0, read) + CUT_MARKER;
}

/** Refuse a hub below the session-turns migration. */
async function needTurns(db: Pick<Db, "query">) {
  const schema = await schemaOf(db);
  const needed = turnsSchema();
  if (schema < needed) throw new HubOld(schema, needed);
}

/** NAME's turn E, checked, its text as stored. */
function turnOf(name: string, e: any) {
  for (const k of ["project", "session", "run"])
    if (!isText(e?.[k])) throw new Error(`${name}: a turn needs a ${k}: ${JSON.stringify(e)}`);
  if (!Number.isSafeInteger(e.n) || e.n < 0) throw new Error(`${name}: a turn needs an n from 0`);
  if (!ROLES.has(e.role)) throw new Error(`${name}: a turn's role is user or assistant, not ${e.role}`);
  if (typeof e.text !== "string") throw new Error(`${name}: a turn needs a text`);
  if (e.at != null && Number.isNaN(Date.parse(e.at))) throw new Error(`${name}: a turn's at is not a time`);
  return {
    project: e.project,
    session: e.session,
    run: e.run,
    n: e.n,
    role: e.role,
    text: storedText(e.text),
    at: e.at == null ? null : new Date(e.at).toISOString(),
  };
}

async function appendTurns(db: Db, a: any) {
  if (!isText(a?.machine)) throw new Error("turns.append: no machine");
  const turns = (Array.isArray(a?.turns) ? a.turns : []).map((e: any) => turnOf("turns.append", e));
  await needTurns(db);
  const now = nowOf(a);
  return db.tx(async (t) => {
    const rows = turns.length
      ? await t.query(
          `insert into session_turns (machine, project, session, run, n, role, text, at, added_at)
           select $2, e.project, e.session, e.run, e.n, e.role, e.text, e.at, $3
           from jsonb_to_recordset($1::text::jsonb) as e(project text, session text,
             run text, n int, role text, text text, at timestamptz, ord int)
           order by e.ord
           on conflict (machine, project, session, run, n) do nothing
           returning project`,
          [JSON.stringify(turns.map((e: any, ord: number) => ({ ...e, ord }))), a.machine, now],
        )
      : [];
    for (const project of new Set(rows.map((r) => r.project)))
      await t.query("select pg_notify('turns', $1)", [project]);
    await t.query(
      `delete from session_turns s
       where s.added_at < $1::timestamptz - make_interval(days => $2)
         and s.n < (select max(k.n) from session_turns k where k.machine = s.machine
           and k.project = s.project and k.session = s.session and k.run = s.run)`,
      [now, KEEP_DAYS],
    );
    return rows.length;
  });
}

async function lastTurn(db: Db, a: any) {
  for (const k of ["machine", "project", "session", "run"])
    if (!isText(a?.[k])) throw new Error(`turns.last: no ${k}`);
  await needTurns(db);
  const [r] = await db.query(
    `select coalesce(max(n), -1)::int as n from session_turns
     where machine = $1 and project = $2 and session = $3 and run = $4`,
    [a.machine, a.project, a.session, a.run],
  );
  return Number(r.n);
}

/** The turn log's operations, by name (hub-ops.ts OPS): async (db, args) → a JSON value. */
export const TURNS_OPS = {
  "turns.append": appendTurns,
  "turns.last": lastTurn,
};
