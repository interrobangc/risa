// The machines' facts on the hub (state-tender): what each machine's state tender sees, kept
// in machine_facts (db/migrations/004-machine-facts.sql) until it expires. Two operations,
// async functions of (db, args) as loops/store/hub-ops.ts OPS holds them:
//
// - publishFacts(db, { machine, facts: [{ kind, key, fact }], ttlSec, now? }): in one
//   transaction, deletes every machine's expired rows, upserts every fact in one statement with seen_at = NOW
//   and expires_at = NOW + TTLSEC, and deletes MACHINE's rows not in FACTS. Returns
//   { written }, the count of facts upserted; it notifies channel `sessions` with MACHINE when any
//   of MACHINE's `presence` rows was added, changed or removed. An empty MACHINE, a fact with a missing or empty
//   kind or key, or a TTLSEC that isn't a positive number throws before anything is written.
// - listFacts(db, { kind?, machine?, now? }): { ready, rows, at }: AT the hub's time of the read (null with no
//   rows), the rows unexpired at NOW ({ machine, kind, key, fact, seenAt, expiresAt }, times as ISO strings), ordered by
//   machine, kind and key, narrowed to KIND and MACHINE when given. On a hub whose schema is
//   below FACTS_SCHEMA it is { ready: false, rows: [], at: null } and queries nothing more.
//
// NOW (an ISO time) is for tests; absent, it is the hub's now(), so machines' clocks never
// matter.
import { schemaOf } from "../store/hub-db.ts";

/** The migration that adds machine_facts: a hub below it has no facts. */
export const FACTS_SCHEMA = 4;
/** Seconds a published fact lives on the hub. */
export const TTL_SEC = 60;

export type FactsDb = { query: (sql: string, params?: unknown[]) => Promise<any[]> };
export type FactsTxDb = FactsDb & { tx: <T>(run: (t: FactsDb) => Promise<T>) => Promise<T> };
export type Fact = { kind: string; key: string; fact: any };

// Facts travel as JSON text, read with jsonb functions: one form both clients pass.
const NOW = "coalesce($1::timestamptz, now())";

const iso = (v: any) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());
const nowArg = (now: unknown) => (now == null ? null : iso(now));
const named = (v: unknown): v is string => typeof v === "string" && v !== "";

/** FACTS checked: each with a kind and key, before anything is written. */
function factsOf(facts: unknown): Fact[] {
  if (!Array.isArray(facts)) throw new Error("facts.publish: facts is not a list");
  return facts.map((f: any) => {
    if (typeof f !== "object" || f === null || !named(f.kind) || !named(f.key))
      throw new Error(`facts.publish: a fact needs a kind and a key: ${JSON.stringify(f)}`);
    return { kind: f.kind, key: f.key, fact: f.fact ?? null };
  });
}

/** Publish MACHINE's facts, replacing its earlier ones. */
export async function publishFacts(
  db: FactsTxDb,
  args: { machine: string; facts: Fact[]; ttlSec: number; now?: string },
) {
  const { machine, ttlSec, now } = args ?? ({} as any);
  if (!named(machine)) throw new Error("facts.publish: no machine");
  const facts = factsOf(args.facts);
  if (typeof ttlSec !== "number" || !(ttlSec > 0)) throw new Error(`facts.publish: not a ttl: ${ttlSec}`);
  const at = nowArg(now);
  return db.tx(async (t) => {
    await t.query(`delete from machine_facts where expires_at <= ${NOW}`, [at]);
    const presence = async () =>
      new Map<string, string>(
        (
          await t.query(
            `select key, fact::text as fact from machine_facts where machine = $1 and kind = 'presence'`,
            [machine],
          )
        ).map((r: any) => [r.key, r.fact] as [string, string]),
      );
    const before = await presence();
    // One statement over the whole list: a slow link pays one round trip, not one per fact, so
    // the transaction's now() (each row's seen_at, and its expiry's start) stays close to its commit.
    // A key given twice keeps its last fact, as row-by-row upserts did.
    const last = new Map(facts.map((f) => [`${f.kind}\u0000${f.key}`, f]));
    if (last.size > 0)
      await t.query(
        `insert into machine_facts (machine, kind, key, fact, seen_at, expires_at)
         select $2, e->>'kind', e->>'key', e->'fact', ${NOW}, ${NOW} + make_interval(secs => $4::float8)
         from jsonb_array_elements($3::text::jsonb) e
         on conflict (machine, kind, key) do update set fact = excluded.fact,
           seen_at = excluded.seen_at, expires_at = excluded.expires_at`,
        [at, machine, JSON.stringify([...last.values()]), ttlSec],
      );
    await t.query(
      `delete from machine_facts m where machine = $1 and not exists (
         select 1 from jsonb_array_elements($2::text::jsonb) e
         where e->>'kind' = m.kind and e->>'key' = m.key)`,
      [machine, JSON.stringify(facts.map(({ kind, key }) => ({ kind, key })))],
    );
    const after = await presence();
    const moved = after.size !== before.size || [...after].some(([k, v]) => before.get(k) !== v);
    if (moved) await t.query("select pg_notify('sessions', $1)", [machine]);
    return { written: facts.length };
  });
}

/** A row as a fact. */
const toFact = (r: any) => ({
  machine: r.machine,
  kind: r.kind,
  key: r.key,
  fact: typeof r.fact === "string" ? JSON.parse(r.fact) : r.fact,
  seenAt: iso(r.seen_at),
  expiresAt: iso(r.expires_at),
});

/** The unexpired facts, narrowed to KIND and MACHINE when given. */
export async function listFacts(db: FactsDb, args?: { kind?: string; machine?: string; now?: string }) {
  if ((await schemaOf(db)) < FACTS_SCHEMA) return { ready: false, rows: [], at: null };
  const { kind = null, machine = null, now } = args ?? {};
  const rows = await db.query(
    `select machine, kind, key, fact, seen_at, expires_at, ${NOW} as read_at from machine_facts
     where expires_at > ${NOW} and ($2::text is null or kind = $2) and ($3::text is null or machine = $3)
     order by machine, kind, key`,
    [nowArg(now), kind, machine],
  );
  return { ready: true, rows: rows.map(toFact), at: rows.length ? iso(rows[0].read_at) : null };
}

/** The operations the hub serves (its hub-ops.ts), by name. */
export const factOps = { "facts.publish": publishFacts, "facts.list": listFacts };
