// The lead lease on the hub (fleet-reconciler, RISA-1333): the two operations loops/store/hub-ops.ts
// OPS holds, async functions of (db, args) as state-facts.ts's are.
//
// - leads.edit({ project, edit: "take" | "renew" | "give" | "offer", machine, force? }): in one transaction,
//   under a per-project advisory lock, reads PROJECT's row, applies the rule (lead-rules.ts) with
//   the hub's now() and writes what changed. A take by the holder renews. Returns
//   { ready: true, lead, changed, lapsed }: the row after the edit (null: none), whether it was
//   written, and whether the row left standing has lapsed.
// - leads.list({ project? }): { ready: true, leads, now }: every row (PROJECT's alone when given),
//   each with `lapsed` judged at the hub's now().
//
// On a hub whose schema is below leadsSchema() (no `leads` table yet) both answer
// { ready: false } and query nothing more. No caller's clock is read: machines' clocks never matter.
import { migrationFiles, schemaOf } from "../store/hub-db.ts";
import { giveLead, lapsed, offerLead, renewLead, takeLead } from "./lead-rules.ts";
import type { Lead } from "./lead-rules.ts";

/** The migration that adds `leads`: a hub below it has no lease. */
export const leadsSchema = () => migrationFiles().find((f) => f.name === "leads")?.n ?? Infinity;

// pg_advisory_xact_lock's first key for leads.edit; the second is the project's hash.
const LEADS_LOCK = 1325_0029;

type Query = (sql: string, params?: unknown[]) => Promise<any[]>;
type LeadsDb = { query: Query };
type LeadsTxDb = LeadsDb & { tx: <T>(run: (t: LeadsDb) => Promise<T>) => Promise<T> };

const iso = (v: unknown) => (v instanceof Date ? v : new Date(v as string)).toISOString();
const named = (v: unknown): v is string => typeof v === "string" && v !== "";

const toLead = (r: any): Lead => ({
  project: r.project,
  machine: r.machine,
  since: iso(r.since),
  renewedAt: iso(r.renewed_at),
});

/** The hub's clock, in milliseconds. */
const hubNow = async (db: LeadsDb) => Date.parse(iso((await db.query("select now() as now"))[0].now));

const EDITS = ["take", "renew", "give", "offer"];

async function editLead(db: LeadsTxDb, a: any) {
  const { project, edit, machine, force = false } = a ?? {};
  if (!EDITS.includes(edit))
    throw new Error(`leads.edit: no edit ${JSON.stringify(edit)} (${EDITS.join(", ")})`);
  if (!named(project)) throw new Error("leads.edit: no project");
  if (!named(machine)) throw new Error("leads.edit: no machine");
  if ((await schemaOf(db)) < leadsSchema()) return { ready: false };
  return db.tx(async (t) => {
    await t.query("select pg_advisory_xact_lock($1, hashtext($2))", [LEADS_LOCK, project]);
    const now = await hubNow(t);
    const [found] = await t.query(
      "select project, machine, since, renewed_at from leads where project = $1",
      [project],
    );
    const before = found ? toLead(found) : null;
    const r =
      edit === "give"
        ? giveLead(before, machine)
        : edit === "offer"
          ? offerLead(before, machine, now)
          : edit === "renew" || before?.machine === machine
            ? renewLead(before, machine, now)
            : takeLead(before, { project, machine }, now, { force: force === true });
    if (r.changed && r.row)
      await t.query(
        `insert into leads (project, machine, since, renewed_at) values ($1, $2, $3, $4)
         on conflict (project) do update set machine = excluded.machine, since = excluded.since,
           renewed_at = excluded.renewed_at`,
        [r.row.project, r.row.machine, r.row.since, r.row.renewedAt],
      );
    else if (r.changed) await t.query("delete from leads where project = $1", [project]);
    return { ready: true, lead: r.row, changed: r.changed, lapsed: r.row ? lapsed(r.row, now) : false };
  });
}

async function listLeads(db: LeadsDb, a?: any) {
  if ((await schemaOf(db)) < leadsSchema()) return { ready: false };
  const project = named(a?.project) ? a.project : null;
  const now = await hubNow(db);
  const rows = await db.query(
    `select project, machine, since, renewed_at from leads
     where ($1::text is null or project = $1) order by project`,
    [project],
  );
  return {
    ready: true,
    now: new Date(now).toISOString(),
    leads: rows.map(toLead).map((l) => ({ ...l, lapsed: lapsed(l, now) })),
  };
}

/** The operations the hub serves (its hub-ops.ts), by name. */
export const leadOps = { "leads.edit": editLead, "leads.list": listLeads };
