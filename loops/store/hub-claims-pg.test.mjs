// The hub's races on a real Postgres (fleet-state, RISA-1325): claims.edit and migrate
// from many connections at once. CI's test job runs a Postgres service and sets
// RISA_TEST_PG_URL; anywhere it is unset (a local check) every test here is skipped.
// Locally, `risa test-db`'s shared Postgres serves it. Each test makes a database of its
// own on that server, a random name dropped after, so shards and reruns never meet.
import { describe, expect, it, onTestFinished } from "vitest";
import { connect, migrate, migrationFiles } from "./hub-db.ts";
import { OPS } from "./hub-ops.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const SERVER = process.env.RISA_TEST_PG_URL ?? "";
const T0 = "2026-11-30T09:00:00.000Z";
const N = 20;

/** COUNT open connections to URL, closed when the test finishes. */
async function connections(url, count) {
  const dbs = await Promise.all(Array.from({ length: count }, () => connect(url)));
  onTestFinished(() => Promise.all(dbs.map((db) => db.end().catch(() => {}))));
  return dbs;
}

/** A fresh database's URL, migrated unless OPTIONS says `migrate: false`, dropped when the test finishes. */
async function hub(options) {
  const { url, drop } = await freshHub(testTempDir("hub-claims"), SERVER, options);
  onTestFinished(drop);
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

  it(`starts only an account's budget of ${N} concurrent claims across projects, whatever their times (RISA-1782)`, async () => {
    const dbs = await connections(await hub(), N);
    // Each from another project and machine, the later callers with the earlier times.
    const results = await Promise.all(
      dbs.map((db, i) =>
        OPS["claims.edit"](db, {
          project: `bakery-${i}`,
          edit: "claim",
          args: {
            topic: "oven-timer",
            machine: `galley-${i}`,
            account: "crew",
            at: new Date(Date.parse(T0) - i * 60_000).toISOString(),
            budget: 2,
          },
        }),
      ),
    );
    expect(results.filter((r) => r.written === 1)).toHaveLength(2);
    const refused = results.filter((r) => r.over);
    expect(refused).toHaveLength(N - 2);
    expect(refused[0]).toEqual({ holder: null, written: null, over: "crew" });
    const { claims } = await OPS["claims.list"](dbs[0]);
    expect(claims.filter((c) => c.account === "crew" && c.state === "running")).toHaveLength(2);
    // The same project's second topic is refused too; another account's, and one with no budget, aren't.
    const holder = results.findIndex((r) => r.written === 1);
    const more = (args) =>
      OPS["claims.edit"](dbs[0], {
        project: `bakery-${holder}`,
        edit: "claim",
        args: { topic: "pies", machine: "galley-x", at: T0, ...args },
      });
    expect((await more({ account: "crew", budget: 2 })).over).toBe("crew");
    expect((await more({ account: "mess", budget: 1 })).written).toBe(1);
    expect((await more({ topic: "bread", account: "crew" })).written).toBe(1);
  });

  it(`moves only an account's budget of ${N} lanes onto it at once, across projects (RISA-5357)`, async () => {
    const dbs = await connections(await hub(), N);
    const edit = (i, kind, args) =>
      OPS["claims.edit"](dbs[i], {
        project: `orchard-${i}`,
        edit: kind,
        args: { topic: "plum-jam", machine: `galley-${i}`, at: T0, ...args },
      });
    await Promise.all(dbs.map((_, i) => edit(i, "claim", { account: "dry" })));
    const results = await Promise.all(dbs.map((_, i) => edit(i, "renew", { account: "fresh", budget: 1 })));
    expect(results.filter((r) => r.over === "fresh")).toHaveLength(N - 1);
    const { claims } = await OPS["claims.list"](dbs[0]);
    expect(claims.filter((c) => c.account === "fresh")).toHaveLength(1);
    expect(claims.filter((c) => c.account === "dry")).toHaveLength(N - 1);
  });

  it("a renewal with an account is what the list then reads (RISA-1782)", async () => {
    const [db] = await connections(await hub(), 1);
    const edit = (kind, args) =>
      OPS["claims.edit"](db, { project: "bakery", edit: kind, args: { topic: "oven-timer", ...args } });
    await edit("claim", { machine: "galley-1", account: "crew", at: T0 });
    const later = "2026-11-30T09:04:00.000Z";
    const moved = await edit("renew", { machine: "galley-1", account: "mess", at: later });
    expect(moved.holder).toMatchObject({ account: "mess", at: T0, renewedAt: later, state: "running" });
    const { claims } = await OPS["claims.list"](db, { project: "bakery" });
    expect(claims).toEqual([moved.holder]);
    // Another machine's renewal with an account changes nothing; a plain renewal keeps the account.
    expect((await edit("renew", { machine: "galley-2", account: "crew", at: later })).written).toBeNull();
    const plain = await edit("renew", { machine: "galley-1", at: "2026-11-30T09:09:00.000Z" });
    expect(plain.holder).toMatchObject({ account: "mess", renewedAt: "2026-11-30T09:09:00.000Z" });
  });

  it("records each file once when two migrators run at once on an empty database", async () => {
    const [a, b] = await connections(await hub({ migrate: false }), 2);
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
