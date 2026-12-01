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
import { HubDown, HubOld, LOWEST_SCHEMA, connect, schemaOf } from "./hub-db.mjs";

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

/** The operations, by name: async (db, args) → a JSON value. */
export const OPS = {
  "claims.list": list,
  "claims.edit": edit,
  "claims.import": importClaims,
  "claims.export": exportClaims,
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
