// The hub's races on a real Postgres (fleet-state, RISA-1325): claims.edit and migrate
// from many connections at once. CI's test job runs a Postgres service and sets
// RISA_TEST_PG_URL; anywhere it is unset (a local check) every test here is skipped.
// Locally, `risa test-db`'s shared Postgres serves it. Each test makes a database of its
// own on that server, a random name dropped after, so shards and reruns never meet.
import { randomBytes } from "node:crypto";
import { describe, expect, it, onTestFinished } from "vitest";
import { connect, migrate, migrationFiles } from "./store/hub-db.mjs";
import { OPS } from "./hub-ops.mjs";

const SERVER = process.env.RISA_TEST_PG_URL ?? "";
const T0 = "2026-11-30T09:00:00.000Z";
const N = 20;

/** A fresh empty database on SERVER for this test, dropped when it finishes: its URL. */
async function freshDatabase() {
  const name = `risa_hub_${randomBytes(6).toString("hex")}`;
  const admin = await connect(SERVER);
  try {
    await admin.query(`create database ${name}`);
  } finally {
    await admin.end();
  }
  onTestFinished(async () => {
    const db = await connect(SERVER);
    try {
      await db.query(`drop database if exists ${name} with (force)`);
    } finally {
      await db.end();
    }
  });
  const url = new URL(SERVER);
  url.pathname = `/${name}`;
  return url.toString();
}

/** COUNT open connections to URL, closed when the test finishes. */
async function connections(url, count) {
  const dbs = await Promise.all(Array.from({ length: count }, () => connect(url)));
  onTestFinished(() => Promise.all(dbs.map((db) => db.end().catch(() => {}))));
  return dbs;
}

/** A migrated database's URL. */
async function hub() {
  const url = await freshDatabase();
  const [db] = await connections(url, 1);
  await migrate(db);
  return url;
}

describe.skipIf(!SERVER)("the hub on real Postgres", () => {
  it(`writes one of ${N} concurrent claims on a topic, and every call names the same holder`, async () => {
    const dbs = await connections(await hub(), N);
    const results = await Promise.all(
      dbs.map((db, i) =>
        OPS["claims.edit"](db, {
          project: "bakery",
          edit: "claim",
          args: { topic: "oven-timer", machine: `galley-${i}`, account: "crew", at: T0 },
        }),
      ),
    );
    expect(results.filter((r) => r.written === 1)).toHaveLength(1);
    expect(results.filter((r) => r.written === null)).toHaveLength(N - 1);
    const holders = new Set(results.map((r) => JSON.stringify(r.holder)));
    expect(holders.size).toBe(1);
    const { claims } = await OPS["claims.list"](dbs[0], { project: "bakery" });
    expect(claims).toEqual([results[0].holder]);
  });

  it("records each file once when two migrators run at once on an empty database", async () => {
    const [a, b] = await connections(await freshDatabase(), 2);
    const [ra, rb] = await Promise.all([migrate(a), migrate(b)]);
    const files = migrationFiles();
    const applied = [...ra.applied, ...rb.applied].map((f) => f.n).sort((x, y) => x - y);
    expect(applied).toEqual(files.map((f) => f.n));
    expect([ra.refused, rb.refused]).toEqual([null, null]);
    const rows = await a.query("select n, count(*)::int as c from schema_migrations group by n order by n");
    expect(rows).toEqual(files.map((f) => ({ n: f.n, c: 1 })));
  });

  it("gives concurrent claims on different topics different fences", async () => {
    const dbs = await connections(await hub(), N);
    const results = await Promise.all(
      dbs.map((db, i) =>
        OPS["claims.edit"](db, {
          project: "bakery",
          edit: "claim",
          args: { topic: `batch-${i}`, machine: `galley-${i}`, at: T0 },
        }),
      ),
    );
    expect(results.every((r) => r.written === 1)).toBe(true);
    const fences = results.map((r) => r.holder.fence);
    expect(new Set(fences).size).toBe(N);
    const listed = (await OPS["claims.list"](dbs[0])).claims.map((c) => c.fence);
    expect(listed.sort((x, y) => x - y)).toEqual([...fences].sort((x, y) => x - y));
  });
});
