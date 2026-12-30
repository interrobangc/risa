// The turn log on the hub (offload-hub-turns-2, RISA-4085): the turns.* operations of
// the hub, which loops/store/hub-ops.ts serves from messaging's door, over db/migrations/NNN-session-turns.sql and NNN-session-drafts.sql. The one
// writer of session_turns and session_drafts.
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
//   It also deletes each draft its added rows overtake (same machine, project, session and run,
//   an added n at least the draft's), notifying `drafts` with its project.
//   A conversation of run_logs (hub-run-turns.ts) that gains a turn from before its project was last switched on to
//   phone chat is no longer caught up there: what was said until then may be here alone.
// - turns.last({ machine, project, session, run }): the highest n stored for that run, -1 with none. Older releases'.
// - turns.stored({ machine, project, session, run }): every n stored for that run, lowest first (a restarted tender
//   sends the others; one number for all below it would hide a turn that came late, RISA-6070).
// - turns.draft({ machine, project, session, run, n, text, now? }): a reply's text so far, one
//   row per session (db/migrations/NNN-session-drafts.sql), N the turn number the finished item
//   will take. With TEXT (cut as a turn's is) it stores the session's row; with `text: null` it
//   deletes it. When a row changed it notifies the channel `drafts` with the project, in the same
//   transaction; it deletes drafts not updated for DRAFT_DAYS before NOW. Returns whether the
//   session's row changed. Only finished turns are kept: a draft is never history.
//
// Each refuses a missing machine (and turns.last and turns.stored a missing project, session or run) and answers
// HubOld on a hub below the session-turns migration (turns.draft: session-drafts).
import { HubOld, migrationFiles, schemaOf } from "../store/hub-db.ts";
import type { Db, Tx } from "../store/hub-db.ts";

/** The session-turns migration's number, from the release's files (renumbered at landing). */
export const turnsSchema = () =>
  migrationFiles().find((f: { name: string; n: number }) => f.name === "session-turns")?.n ?? Infinity;

/** The session-drafts migration's number, found by name as turnsSchema finds its own. */
export const draftsSchema = () =>
  migrationFiles().find((f: { name: string; n: number }) => f.name === "session-drafts")?.n ?? Infinity;

/** The run-turns migration's number, found by name too. */
export const runTurnsSchema = () => migrationFiles().find((f) => f.name === "run-turns")?.n ?? Infinity;

/**
 * T has CONVERSATION's place in run_logs to judge, until it ends: a late turn of it, and the end of its file, each
 * wait here for the other, so whichever is second sees the first. Taken before the conversation's row there.
 */
export const judgeConversation = (t: Tx, conversation: string) =>
  t.query("select pg_advisory_xact_lock(hashtextextended($1, 6067))", [conversation]);

/** CONVERSATION is known to be from before PROJECT was last switched on, for good: its turns that tell so are trimmed. */
export const keepBefore = (t: Tx, conversation: string, project: string) =>
  t.query(
    `update console_conversations c set bound_at = p.switched_at - interval '1 millisecond'
     from console_projects p where p.project = $2 and c.conversation = $1 and c.bound_at >= p.switched_at`,
    [conversation, project],
  );

/** The conversations that ROWS, turns just stored, show to be from before their project was last switched on. */
async function lateTurns(t: Tx, rows: { project: string; run: string; at: Date | null }[]) {
  const late: { project: string; run: string }[] = await t.query(
    `select distinct e.project, e.run from jsonb_to_recordset($1::text::jsonb) as e(project text, run text, at timestamptz)
     join console_projects p on p.project = e.project and e.at < p.switched_at order by e.run`,
    [JSON.stringify(rows)],
  );
  for (const { project, run } of late) {
    await judgeConversation(t, run);
    await keepBefore(t, run, project);
    const left = await t.query(
      `update run_logs set caught_up_at = null
       where conversation = $1 and project = $2 and caught_up_at is not null returning project`,
      [run, project],
    );
    if (left.length) await t.query("select pg_notify('run_turns', $1)", [project]);
  }
}

/** A turn's stored text, at most this many UTF-8 bytes. */
export const TEXT_MAX = 64 * 1024;
/** What ends a text cut to TEXT_MAX. */
export const CUT_MARKER = "\n[… cut: over 64 KB]";
/** Rows are kept this many days after the hub took them. */
export const KEEP_DAYS = 30;
export const KEEP_MS = KEEP_DAYS * 24 * 60 * 60_000;
/** A draft not updated for this many days is deleted. */
export const DRAFT_DAYS = 1;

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
async function needTurns(db: Pick<Db, "query">, needed = turnsSchema()) {
  const schema = await schemaOf(db);
  if (schema < needed) throw new HubOld(schema, needed);
  return schema;
}

/** Notify `drafts` once for each project of ROWS. */
async function notifyDrafts(t: Pick<Db, "query">, rows: { project: string }[]) {
  for (const project of new Set(rows.map((r) => r.project)))
    await t.query("select pg_notify('drafts', $1)", [project]);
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
  const schema = await needTurns(db);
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
           returning project, session, run, n, at`,
          [JSON.stringify(turns.map((e: any, ord: number) => ({ ...e, ord }))), a.machine, now],
        )
      : [];
    for (const project of new Set(rows.map((r) => r.project)))
      await t.query("select pg_notify('turns', $1)", [project]);
    if (rows.length && schema >= runTurnsSchema()) await lateTurns(t, rows);
    if (rows.length && schema >= draftsSchema())
      await notifyDrafts(
        t,
        await t.query(
          `delete from session_drafts d
           using jsonb_to_recordset($1::text::jsonb) as e(project text, session text, run text, n int)
           where d.machine = $2 and d.project = e.project and d.session = e.session
             and d.run = e.run and e.n >= d.n
           returning d.project`,
          [JSON.stringify(rows), a.machine],
        ),
      );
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

async function storedTurns(db: Db, a: any, op = "turns.stored"): Promise<number[]> {
  for (const k of ["machine", "project", "session", "run"])
    if (!isText(a?.[k])) throw new Error(`${op}: no ${k}`);
  await needTurns(db);
  const rows = await db.query(
    `select n from session_turns
     where machine = $1 and project = $2 and session = $3 and run = $4 order by n`,
    [a.machine, a.project, a.session, a.run],
  );
  return rows.map((r) => Number(r.n));
}

const lastTurn = async (db: Db, a: any) => (await storedTurns(db, a, "turns.last")).at(-1) ?? -1;

async function draftTurn(db: Db, a: any) {
  for (const k of ["machine", "project", "session", "run"])
    if (!isText(a?.[k])) throw new Error(`turns.draft: no ${k}`);
  if (!Number.isSafeInteger(a.n) || a.n < 0) throw new Error("turns.draft: a draft needs an n from 0");
  if (a.text !== null && typeof a.text !== "string")
    throw new Error("turns.draft: a draft's text is a string or null");
  await needTurns(db, draftsSchema());
  const now = nowOf(a);
  const key = [a.machine, a.project, a.session];
  return db.tx(async (t) => {
    const changed =
      a.text === null
        ? await t.query(
            "delete from session_drafts where machine = $1 and project = $2 and session = $3 returning project",
            key,
          )
        : await t.query(
            `insert into session_drafts as d (machine, project, session, run, n, text, updated_at)
             values ($1, $2, $3, $4, $5, $6, $7)
             on conflict (machine, project, session) do update
               set run = excluded.run, n = excluded.n, text = excluded.text, updated_at = excluded.updated_at
               where (d.run, d.n, d.text) is distinct from (excluded.run, excluded.n, excluded.text)
             returning project`,
            [...key, a.run, a.n, storedText(a.text), now],
          );
    const stale = await t.query(
      `delete from session_drafts where updated_at < $1::timestamptz - make_interval(days => $2)
       returning project`,
      [now, DRAFT_DAYS],
    );
    await notifyDrafts(t, [...changed, ...stale]);
    return changed.length > 0;
  });
}

/** The turn log's operations, by name (hub-ops.ts OPS): async (db, args) → a JSON value. */
export const turnsOps = {
  "turns.append": appendTurns,
  "turns.last": lastTurn,
  "turns.stored": (db: Db, a: any) => storedTurns(db, a),
  "turns.draft": draftTurn,
};
