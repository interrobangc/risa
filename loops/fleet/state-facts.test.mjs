// The machines' facts on the hub (loops/fleet/state-facts.ts, through loops/store/hub-ops.ts OPS
// facts.*), on one migrated PGlite for the file; the same cases on a real Postgres when
// RISA_TEST_PG_URL is set (CI), each in a database of its own.
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { MIGRATIONS_DIR, connect, migrate, migrationFiles } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { FACTS_SCHEMA } from "./state-facts.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const SERVER = process.env.RISA_TEST_PG_URL ?? "";
const T0 = "2026-12-01T09:00:00.000Z";
const at = (sec) => new Date(Date.parse(T0) + sec * 1000).toISOString();
const TTL = 60;

const publish = (db, machine, facts, now, ttlSec = TTL) =>
  OPS["facts.publish"](db, { machine, facts, ttlSec, now });
const list = (db, args) => OPS["facts.list"](db, args);
const count = async (db) => Number((await db.query("select count(*)::int as c from machine_facts"))[0].c);

// Fictional facts for a fictional machine.
const TENDER = {
  kind: "tender",
  key: "tender",
  fact: { release: "0.9.0", pid: 4101, startedAt: T0, scanSec: 5 },
};
const SESSION = {
  kind: "session",
  key: "4207",
  fact: {
    pid: 4207,
    startedAt: T0,
    account: "pastry",
    project: "bakery",
    name: "ovens",
    kind: "loop",
    topic: "sourdough",
    dir: "/home/baker/bakery",
    state: "busy",
    since: null,
    risa: true,
  },
};
const ACCOUNT = {
  kind: "account",
  key: "pastry",
  fact: {
    name: "pastry",
    fingerprint: "0123456789abcdef",
    loggedIn: true,
    plan: "max",
    fiveHour: { percent: 40, resetsAt: at(3600) },
    sevenDay: null,
    stalledUntil: null,
    readAt: T0,
    headroom: 50,
    sessions: 1,
  },
};
const THREE = [TENDER, SESSION, ACCOUNT];

/** The acceptance cases on DB, a migrated hub. */
const CASES = {
  "publishes three facts and lists them as sent, seenAt and expiresAt ttlSec apart": async (db) => {
    expect(await publish(db, "galley", THREE, T0)).toEqual({ written: 3 });
    const { ready, rows } = await list(db, { now: at(1) });
    expect(ready).toBe(true);
    expect(rows.map((r) => [r.machine, r.kind, r.key])).toEqual([
      ["galley", "account", "pastry"],
      ["galley", "session", "4207"],
      ["galley", "tender", "tender"],
    ]);
    for (const r of rows) {
      expect(r.fact).toEqual(THREE.find((f) => f.kind === r.kind).fact);
      expect(r.seenAt).toBe(T0);
      expect(Date.parse(r.expiresAt) - Date.parse(r.seenAt)).toBe(TTL * 1000);
    }
  },

  "a second publish of two facts leaves two rows, the kept ones seen again": async (db) => {
    await publish(db, "galley", THREE, T0);
    expect(await publish(db, "galley", [TENDER, ACCOUNT], at(20))).toEqual({ written: 2 });
    const { rows } = await list(db, { now: at(21) });
    expect(rows.map((r) => r.key)).toEqual(["pastry", "tender"]);
    expect(rows.map((r) => r.seenAt)).toEqual([at(20), at(20)]);
    expect(await count(db)).toBe(2);
  },

  "a second machine's publish removes none of the first's, and kind and machine narrow the list": async (
    db,
  ) => {
    await publish(db, "galley", THREE, T0);
    await publish(db, "pantry", [TENDER, ACCOUNT], at(5));
    const all = (await list(db, { now: at(6) })).rows;
    expect(all.map((r) => `${r.machine} ${r.kind}`)).toEqual([
      "galley account",
      "galley session",
      "galley tender",
      "pantry account",
      "pantry tender",
    ]);
    const galley = (await list(db, { machine: "galley", now: at(6) })).rows;
    expect(galley.map((r) => r.kind)).toEqual(["account", "session", "tender"]);
    const tenders = (await list(db, { kind: "tender", now: at(6) })).rows;
    expect(tenders.map((r) => r.machine)).toEqual(["galley", "pantry"]);
    const one = (await list(db, { kind: "account", machine: "pantry", now: at(6) })).rows;
    expect(one.map((r) => `${r.machine} ${r.key}`)).toEqual(["pantry pastry"]);
  },

  "omits an expired row from the list, and any machine's next publish deletes it": async (db) => {
    await publish(db, "galley", THREE, T0);
    await publish(db, "pantry", [TENDER], at(30));
    const later = (await list(db, { now: at(61) })).rows;
    expect(later.map((r) => r.machine)).toEqual(["pantry"]);
    expect(await count(db)).toBe(4);
    await publish(db, "pantry", [TENDER], at(61));
    expect(await count(db)).toBe(1);
  },

  "publishes 2500 facts in as many statements as one fact, and a key given twice keeps its last fact": async (
    db,
  ) => {
    let statements = 0;
    const counted = (t) => ({ query: (sql, params) => (statements++, t.query(sql, params)) });
    const counting = { query: db.query.bind(db), tx: (run) => db.tx((t) => run(counted(t))) };
    const many = Array.from({ length: 2500 }, (_, i) => ({
      kind: "job",
      key: `bakery/j${i}`,
      fact: { n: i },
    }));
    const twice = [{ ...TENDER, fact: { old: true } }, ...many, TENDER];
    await publish(counting, "galley", [TENDER], T0);
    const forOne = statements;
    statements = 0;
    expect(await publish(counting, "galley", twice, T0)).toEqual({ written: twice.length });
    expect(statements).toBe(forOne);
    const { rows } = await list(db, { now: at(1) });
    expect(rows).toHaveLength(2501);
    expect(rows.find((r) => r.kind === "tender").fact).toEqual(TENDER.fact);
    expect(rows.find((r) => r.key === "bakery/j2499").fact).toEqual({ n: 2499 });
  },

  "a publish with a fact lacking key, or an empty machine, throws and writes nothing": async (db) => {
    await publish(db, "galley", [TENDER], T0);
    const { key: _, ...keyless } = SESSION;
    await expect(publish(db, "galley", [ACCOUNT, keyless], at(1))).rejects.toThrow(/kind and a key/);
    await expect(publish(db, "galley", [{ ...ACCOUNT, kind: "" }], at(1))).rejects.toThrow(/kind and a key/);
    await expect(publish(db, "", [ACCOUNT], at(1))).rejects.toThrow(/no machine/);
    const { rows } = await list(db, { now: at(2) });
    expect(rows.map((r) => [r.kind, r.seenAt])).toEqual([["tender", T0]]);
  },
};

describe("facts on PGlite", () => {
  /** @type {any} */
  let db;
  beforeAll(async () => {
    db = await connect("pglite:", { cache: true });
    await migrate(db);
  });
  afterAll(async () => db?.end());

  for (const [name, run] of Object.entries(CASES))
    it(name, async () => {
      await db.query("delete from machine_facts");
      await run(db);
    });

  it("without the time given, stamps rows by the hub's clock", async () => {
    await db.query("delete from machine_facts");
    await OPS["facts.publish"](db, { machine: "galley", facts: [TENDER], ttlSec: TTL });
    const [row] = (await list(db, {})).rows;
    expect(Math.abs(Date.parse(row.seenAt) - Date.now())).toBeLessThan(60_000);
    expect(Date.parse(row.expiresAt) - Date.parse(row.seenAt)).toBe(TTL * 1000);
  });

  it("is not ready on a hub migrated only up to the file before the facts migration", async () => {
    const files = migrationFiles();
    expect(files.find((f) => f.name === "machine-facts")?.n).toBe(FACTS_SCHEMA);
    const dir = join(testTempDir("state-facts-mig-"), "m");
    mkdirSync(dir);
    for (const f of files)
      if (f.n < FACTS_SCHEMA) copyFileSync(join(MIGRATIONS_DIR, f.file), join(dir, f.file));
    const old = await connect("pglite:");
    try {
      await migrate(old, { dir });
      expect(await list(old, {})).toEqual({ ready: false, rows: [], at: null });
    } finally {
      await old.end();
    }
  });
});

/** A fresh migrated database on SERVER for this test: an open connection, closed and dropped when it finishes. */
async function freshDatabase() {
  const { url, drop } = await freshHub(testTempDir("hub-pg"), SERVER);
  onTestFinished(drop);
  const db = await connect(url);
  onTestFinished(() => db.end().catch(() => {}));
  return db;
}

describe.skipIf(!SERVER)("facts on Postgres", () => {
  for (const [name, run] of Object.entries(CASES)) it(name, async () => run(await freshDatabase()));
});
