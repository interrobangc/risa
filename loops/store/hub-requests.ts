// Session requests on the hub (fleet-state-4, RISA-1532): the requests.* operations of
// hub-ops.ts, over db/migrations/NNN-session-requests.sql. The one writer of session_requests;
// its one caller is loops/sessions/request-store.ts, the hub backend of a hub-backed project.
//
// A row is { id, machine, state, changedAt, record }: RECORD the request's document (its id and
// state among its fields), CHANGEDAT the row's last change as an ISO time to the microsecond,
// the mark a change compares on.
//
// - requests.create({ project, machine, record }): stores RECORD under a new id r<n> (n from
//   session_request_ids), its id set to it, state its state (default pending); returns the row.
// - requests.list({ project, machine?, state?, id? }): PROJECT's rows, by id number; only
//   MACHINE's, STATE's or the one ID's when given.
// - requests.change({ project, id, state, changedAt, record, machine? }): the compare-and-set: writes
//   RECORD (and MACHINE, given one: the row is that machine's from then on) (its state the row's) only while the row's state is STATE and its changedAt
//   CHANGEDAT, its changedAt moved past both the clock and the old one: { won: true, row }; else
//   { won: false, row: the row as it stands, or null when gone }.
// - requests.prune({ project, before }): deletes PROJECT's settled rows (never one asked or pending, nor one whose asker has still to be told: `untold`) whose
//   record's doneAt is before BEFORE (an ISO time); returns the ids deleted.
//
// Each refuses a missing project (and machine, id or record where named) and answers HubOld
// on a hub below the session-requests migration.
import { HubOld, migrationFiles, schemaOf } from "./hub-db.ts";
import type { Db, Tx } from "./hub-db.ts";

/** The session-requests migration's number, from the release's files (renumbered at landing). */
export const requestsSchema = () =>
  migrationFiles().find((f: { name: string; n: number }) => f.name === "session-requests")?.n ?? Infinity;

/** A request row as the operations answer it. */
export type RequestRow = {
  id: string;
  machine: string;
  state: string;
  changedAt: string;
  record: Record<string, unknown>;
};

const STATES = new Set(["asked", "pending", "opened", "refused", "failed", "cancelled"]);
const isText = (v: unknown): v is string => typeof v === "string" && v !== "";

/** NAME's text argument KEY, refused when missing or empty. */
const textArg = (name: string, a: any, key: string): string => {
  if (!isText(a?.[key])) throw new Error(`${name}: no ${key}`);
  return a[key];
};

/** NAME's RECORD argument, an object whose state is a request's. */
function recordArg(name: string, a: any) {
  const r = a?.record;
  if (typeof r !== "object" || r === null || Array.isArray(r)) throw new Error(`${name}: no record`);
  const state = r.state ?? "pending";
  if (!STATES.has(state)) throw new Error(`${name}: not a request state: ${state}`);
  return { ...r, state };
}

/** Refuse a hub below the session-requests migration. */
async function needRequests(db: Pick<Tx, "query">) {
  const schema = await schemaOf(db);
  const needed = requestsSchema();
  if (schema < needed) throw new HubOld(schema, needed);
}

/** The columns a row is read by: changed_at to the microsecond, in UTC. */
const ROW = `id, machine, state, record,
  to_char(changed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as changed_at`;

const rowOf = (r: any): RequestRow => ({
  id: r.id,
  machine: r.machine,
  state: r.state,
  changedAt: r.changed_at,
  record: typeof r.record === "string" ? JSON.parse(r.record) : r.record,
});

async function createRequest(db: Db, a: any) {
  const project = textArg("requests.create", a, "project");
  const machine = textArg("requests.create", a, "machine");
  const record = recordArg("requests.create", a);
  await needRequests(db);
  const [r] = await db.query(
    `with n as (select 'r' || nextval('session_request_ids') as id)
     insert into session_requests (project, id, machine, state, record, changed_at)
     select $1, n.id, $2, $3, $4::text::jsonb || jsonb_build_object('id', n.id), clock_timestamp() from n
     returning ${ROW}`,
    [project, machine, record.state, JSON.stringify(record)],
  );
  return rowOf(r);
}

async function listRequests(db: Db, a: any) {
  const project = textArg("requests.list", a, "project");
  for (const k of ["machine", "state", "id"])
    if (a?.[k] != null && !isText(a[k])) throw new Error(`requests.list: ${k} is not a name`);
  await needRequests(db);
  const rows = await db.query(
    `select ${ROW} from session_requests
     where project = $1 and ($2::text is null or machine = $2) and ($3::text is null or state = $3)
       and ($4::text is null or id = $4)
     order by length(id), id`,
    [project, a?.machine ?? null, a?.state ?? null, a?.id ?? null],
  );
  return rows.map(rowOf);
}

async function changeRequest(db: Db, a: any) {
  const project = textArg("requests.change", a, "project");
  const id = textArg("requests.change", a, "id");
  const state = textArg("requests.change", a, "state");
  const changedAt = textArg("requests.change", a, "changedAt");
  if (Number.isNaN(Date.parse(changedAt))) throw new Error(`requests.change: no time: ${changedAt}`);
  if (a?.machine != null && !isText(a.machine)) throw new Error("requests.change: machine is not a name");
  const record = { ...recordArg("requests.change", a), id };
  await needRequests(db);
  const [won] = await db.query(
    `update session_requests
     set record = $5::text::jsonb, state = $6, machine = coalesce($7::text, machine),
       changed_at = greatest(clock_timestamp(), changed_at + interval '1 microsecond')
     where project = $1 and id = $2 and state = $3 and changed_at = $4::timestamptz
     returning ${ROW}`,
    [project, id, state, changedAt, JSON.stringify(record), record.state, a?.machine ?? null],
  );
  if (won) return { won: true, row: rowOf(won) };
  const [now] = await db.query(`select ${ROW} from session_requests where project = $1 and id = $2`, [
    project,
    id,
  ]);
  return { won: false, row: now ? rowOf(now) : null };
}

async function pruneRequests(db: Db, a: any) {
  const project = textArg("requests.prune", a, "project");
  const before = textArg("requests.prune", a, "before");
  if (Number.isNaN(Date.parse(before))) throw new Error(`requests.prune: no time: ${before}`);
  await needRequests(db);
  const rows = await db.query(
    `delete from session_requests
     where project = $1 and state not in ('asked', 'pending') and record->>'untold' is null
       and record->>'doneAt' ~ '^\\d{4}-\\d\\d-\\d\\dT' and (record->>'doneAt')::timestamptz < $2::timestamptz
     returning id`,
    [project, new Date(before).toISOString()],
  );
  return rows.map((r: any) => r.id);
}

/** The session requests' operations, by name (hub-ops.ts OPS): async (db, args) → a JSON value. */
export const REQUEST_OPS = {
  "requests.create": createRequest,
  "requests.list": listRequests,
  "requests.change": changeRequest,
  "requests.prune": pruneRequests,
};
