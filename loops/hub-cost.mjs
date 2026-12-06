// The cost ledger on the hub (cost-measure, RISA-1542): one cost_rows row per assistant
// message (db/migrations/NNN-cost-rows.sql), keyed by its message id, each carrying its
// project, so one hub holds every machine's and project's spend.
//
// - putCostRows(project, topic, rows): upserts ROWS (cost.mjs rows: { id, line, model,
//   input, output, cacheRead, cacheWrite, cacheWrite1h?, ci?, runs?, at?, kind?, subagent? })
//   under PROJECT and TOPIC, in one transaction; a row put again replaces its counts, kind
//   and subagent mark, and one with no time keeps the time stored for it. KIND (a standing
//   session's kind) and SUBAGENT (a subagent transcript's row) are null when absent.
//   Returns { put }.
// - costRows(project, { topic, since, until }): PROJECT's rows (TOPIC's alone with it), as
//   cost.mjs rows with topic, cacheWrite1h, ci, runs, at (an ISO time or null), kind and
//   subagent (each null when unset), ordered
//   by time (undated first) and id. SINCE and UNTIL (YYYY-MM-DD) keep the rows dated on
//   those UTC days, inclusive; with either, undated rows are left out; with neither, they
//   come back too.
// - costTopics(project): the topics PROJECT has rows for, sorted.
// - costProjects(): the projects with rows, each once, sorted (cost-measure-4, RISA-1895:
//   `risa cost --all`).
//
// Each is one hub call (loops/hub.mjs hubCall into hub-ops.mjs OPS, whose cost.* entries
// are COST_OPS here): HubDown when the hub can't be reached, HubOld (naming the migrate
// command) on a hub below the cost-rows migration, found by its name (costSchema), never its
// number. On a hub below the cost-kinds migration (costKindsSchema), rows read back with kind
// and subagent null, a put drops subagent, and a put carrying a kind throws HubOld
// (cost-measure-3). Nothing falls back to a file. OPTS inject the env (RISA_HUB_URL) or the hub call.
import { HubOld, migrationFiles, schemaOf } from "./hub-db.mjs";
import { hubCall } from "./hub.mjs";

/**
 * @typedef {{ id: string, line: string, model: string, input: number, output: number,
 *   cacheRead: number, cacheWrite: number, cacheWrite1h?: number, ci?: boolean,
 *   runs?: number, at?: string | null, kind?: string | null, subagent?: boolean | null }} CostRow
 * @typedef {{ env?: NodeJS.ProcessEnv, hub?: (op: string, args?: any) => any }} CostOpts
 */

/** The cost-rows migration's number, from the release's files (renumbered at landing). */
export const costSchema = () => migrationFiles().find((f) => f.name === "cost-rows")?.n ?? Infinity;

/** The cost-kinds migration's number (kind and subagent on cost_rows), found by name. */
export const costKindsSchema = () => migrationFiles().find((f) => f.name === "cost-kinds")?.n ?? Infinity;

const callOf = (/** @type {CostOpts} */ opts) =>
  opts.hub ?? ((/** @type {string} */ op, /** @type {any} */ a) => hubCall(op, a, { env: opts.env }));

/**
 * Put ROWS on the hub as PROJECT's spend on TOPIC.
 * @param {string} project @param {string} topic @param {CostRow[]} rows @param {CostOpts} [opts]
 * @returns {{ put: number }}
 */
export const putCostRows = (project, topic, rows, opts = {}) =>
  callOf(opts)("cost.put", { project, topic, rows });

/**
 * PROJECT's rows on the hub, filtered by TOPIC and the UTC days SINCE … UNTIL.
 * @param {string} project @param {{ topic?: string, since?: string, until?: string }} [filter]
 * @param {CostOpts} [opts]
 * @returns {(CostRow & { topic: string })[]}
 */
export const costRows = (project, { topic, since, until } = {}, opts = {}) =>
  callOf(opts)("cost.rows", { project, topic, since, until });

/**
 * The topics PROJECT has rows for.
 * @param {string} project @param {CostOpts} [opts] @returns {string[]}
 */
export const costTopics = (project, opts = {}) => callOf(opts)("cost.topics", { project });

/**
 * The projects with rows on the hub, each once, sorted.
 * @param {CostOpts} [opts] @returns {string[]}
 */
export const costProjects = (opts = {}) => callOf(opts)("cost.projects", {});

// The operations, run in hub-ops.mjs's child on a connected db.

const iso = (/** @type {any} */ v) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** NAME's project and the hub's schema (KINDS: at or past cost-kinds), the hub checked to hold cost_rows first. */
async function costProject(/** @type {any} */ db, /** @type {string} */ name, /** @type {any} */ a) {
  const project = a?.project;
  if (typeof project !== "string" || !project) throw new Error(`${name}: no project`);
  const schema = await schemaOf(db);
  const needed = costSchema();
  if (schema < needed) throw new HubOld(schema, needed);
  return { project, schema, kinds: schema >= costKindsSchema() };
}

/** A count: a whole number of tokens, 0 when missing. */
const count = (/** @type {any} */ v, /** @type {string} */ what) => {
  const n = v == null ? 0 : Number(v);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`cost.put: ${what} is not a count: ${v}`);
  return n;
};

// The place of kind in rowValues; subagent follows it, last.
const KIND_AT = 11;

/** One row's values after project and topic: id … at, kind, subagent. */
function rowValues(/** @type {any} */ r) {
  const id = r?.id;
  if (typeof id !== "string" || !id) throw new Error("cost.put: a row needs an id");
  for (const k of ["line", "model"])
    if (typeof r[k] !== "string" || !r[k]) throw new Error(`cost.put: row ${id} has no ${k}`);
  const at = r.at ?? null;
  if (at !== null && Number.isNaN(Date.parse(at))) throw new Error(`cost.put: row ${id} has no time: ${at}`);
  const kind = r.kind ?? null;
  if (kind !== null && (typeof kind !== "string" || !kind))
    throw new Error(`cost.put: row ${id}'s kind is not a name: ${kind}`);
  return [
    id,
    r.line,
    r.model,
    count(r.input, `row ${id}'s input`),
    count(r.output, `row ${id}'s output`),
    count(r.cacheRead, `row ${id}'s cacheRead`),
    count(r.cacheWrite, `row ${id}'s cacheWrite`),
    count(r.cacheWrite1h, `row ${id}'s cacheWrite1h`),
    Boolean(r.ci),
    count(r.runs, `row ${id}'s runs`),
    at === null ? null : iso(at),
    kind,
    r.subagent == null ? null : Boolean(r.subagent),
  ];
}

/** The upsert; KINDS (a hub at or past cost-kinds) adds kind and subagent. */
const putRow = (/** @type {boolean} */ kinds) => `insert into cost_rows (project, topic, id, line, model,
    input, output, cache_read, cache_write, cache_write_1h, ci, runs, at${kinds ? ", kind, subagent" : ""})
  values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13${kinds ? ", $14, $15" : ""})
  on conflict (id) do update set project = excluded.project, topic = excluded.topic,
    line = excluded.line, model = excluded.model, input = excluded.input, output = excluded.output,
    cache_read = excluded.cache_read, cache_write = excluded.cache_write,
    cache_write_1h = excluded.cache_write_1h, ci = excluded.ci, runs = excluded.runs,
    at = coalesce(excluded.at, cost_rows.at)${kinds ? ", kind = excluded.kind, subagent = excluded.subagent" : ""}`;
const PUT_ROW = putRow(true);
const PUT_ROW_OLD = putRow(false);

async function putRows(/** @type {any} */ db, /** @type {any} */ a) {
  const { project, schema, kinds } = await costProject(db, "cost.put", a);
  const topic = a?.topic;
  if (typeof topic !== "string" || !topic) throw new Error("cost.put: no topic");
  const rows = (Array.isArray(a?.rows) ? a.rows : []).map(rowValues);
  // Below cost-kinds a subagent mark is dropped, but a kind can't be: its row would read as
  // a topic row.
  if (!kinds && rows.some((v) => v[KIND_AT] !== null)) throw new HubOld(schema, costKindsSchema());
  return db.tx(async (/** @type {any} */ t) => {
    for (const v of rows)
      await t.query(kinds ? PUT_ROW : PUT_ROW_OLD, [project, topic, ...(kinds ? v : v.slice(0, KIND_AT))]);
    return { put: rows.length };
  });
}

/** A day's start as an ISO time; LATER moves it a day on. */
function dayStart(/** @type {string} */ name, /** @type {string} */ day, later = false) {
  if (!DAY.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`)))
    throw new Error(`cost.rows: ${name} is not a date (YYYY-MM-DD): ${day}`);
  return new Date(Date.parse(`${day}T00:00:00Z`) + (later ? 86_400_000 : 0)).toISOString();
}

async function listRows(/** @type {any} */ db, /** @type {any} */ a) {
  const { project, kinds } = await costProject(db, "cost.rows", a);
  const where = ["project = $1"];
  const params = [project];
  const add = (/** @type {string} */ sql, /** @type {any} */ v) => {
    params.push(v);
    where.push(sql.replace("?", `$${params.length}`));
  };
  if (a.topic != null) add("topic = ?", a.topic);
  if (a.since != null) add("at >= ?::timestamptz", dayStart("since", a.since));
  if (a.until != null) add("at < ?::timestamptz", dayStart("until", a.until, true));
  const rows = await db.query(
    `select id, topic, line, model, input, output, cache_read, cache_write, cache_write_1h, ci, runs, at${
      kinds ? ", kind, subagent" : ""
    }
       from cost_rows where ${where.join(" and ")} order by at nulls first, id`,
    params,
  );
  return rows.map((/** @type {any} */ r) => ({
    id: r.id,
    topic: r.topic,
    line: r.line,
    model: r.model,
    input: Number(r.input),
    output: Number(r.output),
    cacheRead: Number(r.cache_read),
    cacheWrite: Number(r.cache_write),
    cacheWrite1h: Number(r.cache_write_1h),
    ci: Boolean(r.ci),
    runs: Number(r.runs),
    at: r.at == null ? null : iso(r.at),
    kind: r.kind ?? null,
    subagent: r.subagent == null ? null : Boolean(r.subagent),
  }));
}

async function listTopics(/** @type {any} */ db, /** @type {any} */ a) {
  const { project } = await costProject(db, "cost.topics", a);
  const rows = await db.query("select distinct topic from cost_rows where project = $1 order by topic", [
    project,
  ]);
  return rows.map((/** @type {any} */ r) => r.topic);
}

async function listProjects(/** @type {any} */ db) {
  const schema = await schemaOf(db);
  if (schema < costSchema()) throw new HubOld(schema, costSchema());
  const rows = await db.query("select distinct project from cost_rows order by project");
  return rows.map((/** @type {any} */ r) => r.project);
}

/** The cost operations, spread into hub-ops.mjs OPS. */
export const COST_OPS = {
  "cost.put": putRows,
  "cost.rows": listRows,
  "cost.topics": listTopics,
  "cost.projects": listProjects,
};
