// The hub's message operations (loops/hub-ops.mjs messages.*) and the database module's
// listen (loops/hub-db.mjs), on one migrated PGlite for the file; the same on a real
// Postgres when RISA_TEST_PG_URL is set (CI), each such test in a database of its own.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { connect, migrate } from "./hub-db.mjs";
import { OPS } from "./hub-ops.mjs";

const SERVER = process.env.RISA_TEST_PG_URL ?? "";
const T0 = "2026-11-30T09:00:00.000Z";
const DAY = 24 * 60 * 60_000;

let n = 0;
/** A fictional message to PROJECT, sent at AT: a fresh id each call. */
const message = (to, at = T0, text = "the oven timer is back") => ({
  id: `galley-${Date.parse(at)}-${(n++).toString(36).padStart(6, "0")}`,
  from: { project: "bakery", machine: "galley", session: null },
  to,
  text,
  sentAt: at,
});

const sync = (db, entries) => OPS["messages.sync"](db, { entries });
const untaken = (db, project) => OPS["messages.untaken"](db, { project });
const taken = (db, ids, now) => OPS["messages.taken"](db, { ids, now });
const count = async (db) => Number((await db.query("select count(*)::int as c from messages"))[0].c);

/** Settle pending notifications: a round trip and a turn of the event loop. */
const settle = async (db) => {
  await db.query("select 1");
  await new Promise((r) => setTimeout(r, 200));
};

/** The listen criterion on DB: called with the project after an insert, not after none or a stop. */
async function listenCase(db) {
  const heard = [];
  let listens = 0;
  const stop = await db.listen(
    "messages",
    (p) => heard.push(p),
    () => listens++,
  );
  expect(listens).toBe(1);
  const m = message("pantry");
  await sync(db, [m]);
  await settle(db);
  expect(heard).toEqual(["pantry"]);
  await sync(db, [m]);
  await settle(db);
  expect(heard).toEqual(["pantry"]);
  await stop();
  await sync(db, [message("pantry")]);
  await settle(db);
  expect(heard).toEqual(["pantry"]);
}

describe("messages on PGlite", () => {
  /** @type {any} */
  let db;
  beforeAll(async () => {
    db = await connect("pglite:");
    await migrate(db);
  });
  afterAll(async () => db?.end());

  it("syncs two records for two projects as two rows, and the same call again inserts none", async () => {
    await db.query("delete from messages");
    const entries = [message("pantry"), message("cellar")];
    expect(await sync(db, entries)).toEqual({ taken: [] });
    expect(await count(db)).toBe(2);
    expect(await sync(db, entries)).toEqual({ taken: [] });
    expect(await count(db)).toBe(2);
  });

  it("omits a taken message from untaken, and sync reports it taken", async () => {
    await db.query("delete from messages");
    const [a, b] = [message("pantry", T0), message("pantry", "2026-11-30T09:01:00.000Z")];
    await sync(db, [a, b]);
    expect(await taken(db, [a.id])).toEqual({ stamped: 1, deleted: 0 });
    expect((await untaken(db, "pantry")).records.map((r) => r.id)).toEqual([b.id]);
    expect(await sync(db, [a, b])).toEqual({ taken: [a.id] });
    expect(await taken(db, [a.id])).toEqual({ stamped: 0, deleted: 0 });
  });

  it("returns only the named project's records, oldest first, each as sent", async () => {
    await db.query("delete from messages");
    const late = message("pantry", "2026-11-30T09:05:00.000Z", "second");
    const early = message("pantry", "2026-11-30T09:00:00.000Z", "first");
    const other = message("cellar", "2026-11-30T08:00:00.000Z");
    await sync(db, [late, other, early]);
    expect(await untaken(db, "pantry")).toEqual({ records: [early, late] });
    expect(await untaken(db, "cellar")).toEqual({ records: [other] });
    expect(await untaken(db, "attic")).toEqual({ records: [] });
  });

  it("deletes a row taken over 7 days ago, and keeps an untaken row of any age", async () => {
    await db.query("delete from messages");
    const old = message("pantry", "2025-01-01T00:00:00.000Z");
    const done = message("pantry");
    await sync(db, [old, done]);
    await taken(db, [done.id], T0);
    expect(await taken(db, [], new Date(Date.parse(T0) + 6 * DAY).toISOString())).toEqual({
      stamped: 0,
      deleted: 0,
    });
    expect(await taken(db, [], new Date(Date.parse(T0) + 8 * DAY).toISOString())).toEqual({
      stamped: 0,
      deleted: 1,
    });
    expect(await untaken(db, "pantry")).toEqual({ records: [old] });
    expect(await count(db)).toBe(1);
  });

  it("calls a listener with the project after an inserting sync, not after one inserting nothing, nor after its stop", async () => {
    await db.query("delete from messages");
    await listenCase(db);
  });
});

/** A fresh migrated database on SERVER for this test, dropped when it finishes. */
async function freshDatabase() {
  const name = `risa_hub_${randomBytes(6).toString("hex")}`;
  const admin = await connect(SERVER);
  try {
    await admin.query(`create database ${name}`);
  } finally {
    await admin.end();
  }
  const url = new URL(SERVER);
  url.pathname = `/${name}`;
  const db = await connect(url.toString());
  onTestFinished(async () => {
    await db.end().catch(() => {});
    const a = await connect(SERVER);
    try {
      await a.query(`drop database if exists ${name} with (force)`);
    } finally {
      await a.end();
    }
  });
  await migrate(db);
  return db;
}

describe.skipIf(!SERVER)("messages on Postgres", () => {
  it("syncs, lists and takes records as sent", async () => {
    const db = await freshDatabase();
    const [a, b] = [message("pantry", T0), message("pantry", "2026-11-30T09:01:00.000Z")];
    expect(await sync(db, [a, b])).toEqual({ taken: [] });
    expect(await untaken(db, "pantry")).toEqual({ records: [a, b] });
    await taken(db, [a.id], T0);
    expect(await sync(db, [a, b])).toEqual({ taken: [a.id] });
    expect(await taken(db, [], new Date(Date.parse(T0) + 8 * DAY).toISOString())).toEqual({
      stamped: 0,
      deleted: 1,
    });
  });

  it("listens as on PGlite", async () => {
    const db = await freshDatabase();
    await listenCase(db);
  });
});
