// The hub's message operations (loops/messaging/hub-messages.ts) and the database module's
// listen (loops/store/hub-db.ts), on one migrated PGlite for the file; the same on a real
// Postgres when RISA_TEST_PG_URL is set (CI), each such test in a database of its own.
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { HubOld, MIGRATIONS_DIR, connect, migrate, migrationFiles } from "../store/hub-db.ts";
import { claimsSchema, protocolSchema } from "./hub-messages.ts";
import { OPS } from "../store/hub-ops.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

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

/** A hub-borne record's sender: a session of project sample on machine alpha. */
const FROM = { project: "sample", machine: "alpha", session: "sample-backlog" };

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

  it("returns only the named project's records, in the hub's order, each as sent", async () => {
    await db.query("delete from messages");
    const late = message("pantry", "2026-11-30T09:05:00.000Z", "second");
    const early = message("pantry", "2026-11-30T09:00:00.000Z", "first");
    const other = message("cellar", "2026-11-30T08:00:00.000Z");
    await sync(db, [early, other, late]);
    expect(await untaken(db, "pantry")).toEqual({ records: [early, late], imported: [] });
    expect(await untaken(db, "cellar")).toEqual({ records: [other], imported: [] });
    expect(await untaken(db, "attic")).toEqual({ records: [], imported: [] });
  });

  it("deletes a row taken over 90 days ago, and keeps an untaken row of any age", async () => {
    await db.query("delete from messages");
    const old = message("pantry", "2025-01-01T00:00:00.000Z");
    const done = message("pantry");
    await sync(db, [old, done]);
    await taken(db, [done.id], T0);
    expect(await taken(db, [], new Date(Date.parse(T0) + 89 * DAY).toISOString())).toEqual({
      stamped: 0,
      deleted: 0,
    });
    expect(await taken(db, [], new Date(Date.parse(T0) + 91 * DAY).toISOString())).toEqual({
      stamped: 0,
      deleted: 1,
    });
    expect(await untaken(db, "pantry")).toEqual({ records: [old], imported: [] });
    expect(await count(db)).toBe(1);
  });

  it("lists untaken rows by seq even when sent_at runs backwards, marks imported ones, and never lists console's", async () => {
    await db.query("delete from messages");
    const first = message("sample", "2026-11-30T10:00:00.000Z", "sent last by the clock");
    const second = message("sample", "2026-11-30T09:00:00.000Z", "sent first by the clock");
    const copied = message("sample", "2026-11-30T08:00:00.000Z", "copied from git");
    const reply = { ...message("console"), from: FROM, inReplyTo: "c-1" };
    await sync(db, [first]);
    await sync(db, [second, reply]);
    await OPS["messages.sync"](db, { entries: [copied], imported: true });
    expect(await untaken(db, "sample")).toEqual({ records: [first, second, copied], imported: [copied.id] });
    expect(await untaken(db, "console")).toEqual({ records: [], imported: [] });
  });

  it("publishes a key once, refuses a different one naming the machine, and replaces it", async () => {
    await db.query("delete from machine_keys");
    const publish = (publicKey) => OPS["keys.publish"](db, { machine: "alpha", publicKey });
    expect(await publish("key-one")).toEqual({ published: true });
    expect(await publish("key-one")).toEqual({ published: false });
    await expect(publish("key-two")).rejects.toThrow(/alpha.*risa db keys --replace alpha/);
    const keys = () => OPS["keys.get"](db, { machines: ["alpha", "beta"] });
    expect(await keys()).toEqual({ keys: { alpha: "key-one" } });
    expect(await OPS["keys.replace"](db, { machine: "alpha", publicKey: "key-two" })).toEqual({
      replaced: "key-one",
    });
    expect(await keys()).toEqual({ keys: { alpha: "key-two" } });
    expect(await publish("key-two")).toEqual({ published: false });
  });

  it("stamps read and dropped marks, a dropped row leaves untaken, and sent reports each state", async () => {
    await db.query("delete from messages");
    const [queued, delivered, read, dropped] = ["q", "d", "r", "x"].map((t) => ({
      ...message("other", T0, t),
      from: FROM,
    }));
    const elsewhere = {
      ...message("other", T0, "from another session"),
      from: { ...FROM, session: "sample-coordinator" },
    };
    await sync(db, [queued, delivered, read, dropped, elsewhere]);
    await taken(db, [delivered.id, read.id], T0);
    const T1 = "2026-11-30T09:10:00.000Z";
    expect(await OPS["messages.read"](db, { ids: [read.id], now: T1 })).toEqual({ stamped: 1 });
    expect(await OPS["messages.read"](db, { ids: [read.id], now: T1 })).toEqual({ stamped: 0 });
    expect(await OPS["messages.drop"](db, { id: dropped.id, reason: "unknown name", now: T1 })).toEqual({
      dropped: true,
    });
    expect(await OPS["messages.drop"](db, { id: read.id, reason: "late", now: T1 })).toEqual({
      dropped: false,
    });
    expect((await untaken(db, "other")).records.map((r) => r.id)).toEqual([queued.id, elsewhere.id]);
    const { rows } = await OPS["messages.sent"](db, { project: "sample", session: "sample-backlog" });
    expect(rows.map((r) => [r.record.id, r.state, r.dropReason])).toEqual([
      [queued.id, "queued", null],
      [delivered.id, "delivered", null],
      [read.id, "read", null],
      [dropped.id, "dropped", "unknown name"],
    ]);
    expect(rows[2].readAt).toBe(T1);
    expect(rows[3].droppedAt).toBe(T1);
    expect((await OPS["messages.sent"](db, { project: "sample" })).rows).toHaveLength(5);
  });

  it("deletes console rows sent and dropped rows dropped over 90 days ago, and keeps an untaken row as old", async () => {
    await db.query("delete from messages");
    const OLD = "2026-11-01T09:00:00.000Z";
    const sentAgo = (days) => new Date(Date.parse(T0) - days * DAY).toISOString();
    const reply = { ...message("console", sentAgo(91)), from: FROM };
    const replyInside = { ...message("console", sentAgo(89)), from: FROM };
    const droppedLong = message("other", OLD);
    const droppedInside = message("other", OLD);
    const droppedNow = message("other", OLD);
    const waiting = message("other", OLD);
    const fresh = { ...message("console", T0), from: FROM };
    await sync(db, [reply, replyInside, droppedLong, droppedInside, droppedNow, waiting, fresh]);
    await OPS["messages.drop"](db, { id: droppedLong.id, reason: "unknown name", now: sentAgo(91) });
    await OPS["messages.drop"](db, { id: droppedInside.id, reason: "unknown name", now: sentAgo(89) });
    await OPS["messages.drop"](db, { id: droppedNow.id, reason: "bad signature", now: T0 });
    expect(await taken(db, [], T0)).toEqual({ stamped: 0, deleted: 2 });
    const left = await db.query("select id from messages order by id");
    expect(left.map((r) => r.id).sort()).toEqual(
      [replyInside.id, droppedInside.id, droppedNow.id, waiting.id, fresh.id].sort(),
    );
    expect((await OPS["messages.sent"](db, { project: "bakery" })).rows.map((r) => r.state)).toEqual([
      "dropped",
      "dropped",
      "queued",
    ]);
  });

  it("reads a console reply and an activity fact back through their views", async () => {
    await db.query("delete from messages");
    const reply = { ...message("console", T0, "the build is green"), from: FROM, inReplyTo: "c-7" };
    await sync(db, [message("other"), reply]);
    const [r] = await db.query("select * from fleet_read.console_replies");
    expect({ ...r, seq: undefined, sent_at: new Date(r.sent_at).toISOString(), record: undefined }).toEqual({
      id: reply.id,
      seq: undefined,
      from_project: "sample",
      from_machine: "alpha",
      from_session: "sample-backlog",
      in_reply_to: "c-7",
      text: "the build is green",
      sent_at: T0,
      record: undefined,
    });
    const fact = { project: "sample", session: "sample-backlog", state: "busy", since: T0, jobs: 1 };
    await OPS["facts.publish"](db, {
      machine: "beta",
      facts: [
        { kind: "activity", key: "sample/sample-backlog", fact },
        { kind: "session", key: "42", fact: { pid: 42 } },
      ],
      ttlSec: 3600,
    });
    const activity = await db.query(
      "select machine, key, project, session, state, since from fleet_read.console_activity",
    );
    expect(activity).toEqual([
      {
        machine: "beta",
        key: "sample/sample-backlog",
        project: "sample",
        session: "sample-backlog",
        state: "busy",
        since: T0,
      },
    ]);
  });

  it("calls a listener with the project after an inserting sync, not after one inserting nothing, nor after its stop", async () => {
    await db.query("delete from messages");
    await listenCase(db);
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

describe.skipIf(!SERVER)("messages on Postgres", () => {
  it("syncs, lists and takes records as sent", async () => {
    const db = await freshDatabase();
    const [a, b] = [message("pantry", T0), message("pantry", "2026-11-30T09:01:00.000Z")];
    expect(await sync(db, [a, b])).toEqual({ taken: [] });
    expect(await untaken(db, "pantry")).toEqual({ records: [a, b], imported: [] });
    await taken(db, [a.id], T0);
    expect(await sync(db, [a, b])).toEqual({ taken: [a.id] });
    expect(await taken(db, [], new Date(Date.parse(T0) + 91 * DAY).toISOString())).toEqual({
      stamped: 0,
      deleted: 1,
    });
  });

  it("listens as on PGlite", async () => {
    const db = await freshDatabase();
    await listenCase(db);
  });
});

describe("a hub below the messages-protocol migration", () => {
  it("still syncs, lists and takes, and answers HubOld to the rest and to an imported sync", async () => {
    const old = testTempDir("hub-messages-below");
    for (const f of migrationFiles())
      if (f.n < protocolSchema()) copyFileSync(join(MIGRATIONS_DIR, f.file), join(old, f.file));
    const { url, drop } = await freshHub(testTempDir("hub-below"), SERVER, { migrate: false });
    onTestFinished(drop);
    const below = await connect(url);
    try {
      await migrate(below, { dir: old });
      const m = message("mill");
      await sync(below, [m]);
      expect(await untaken(below, "mill")).toEqual({ records: [m], imported: [] });
      expect(await taken(below, [m.id], T0)).toEqual({ stamped: 1, deleted: 0 });
      const args = {
        project: "bakery",
        id: m.id,
        ids: [m.id],
        reason: "r",
        machine: "galley",
        publicKey: "k",
      };
      for (const op of Object.keys(OPS).filter(
        (o) => /^(?:messages|keys)\./.test(o) && !/\.(?:sync|untaken|claim|taken)$/.test(o),
      ))
        await expect(OPS[op](below, args), op).rejects.toThrow(HubOld);
      const later = { entries: [message("mill")], imported: true };
      await expect(OPS["messages.sync"](below, later)).rejects.toThrow(HubOld);
      expect(await count(below)).toBe(1);
    } finally {
      await below.end();
    }
  });
});

describe("messages.claim on a hub below its migration (RISA-5448)", () => {
  it("answers not ready, claiming nothing, never a hub too old to use", async () => {
    const old = testTempDir("hub-messages-claims-");
    for (const f of migrationFiles())
      if (f.n < claimsSchema()) copyFileSync(join(MIGRATIONS_DIR, f.file), join(old, f.file));
    const { url, drop } = await freshHub(join(old, "hub"), undefined, { migrate: false });
    const below = await connect(url);
    onTestFinished(async () => {
      await below.end();
      await drop();
    });
    await migrate(below, { dir: old });
    const m = message("pantry");
    await sync(below, [m]);
    expect(await OPS["messages.claim"](below, { ids: [m.id], machine: "galley" })).toEqual({ ready: false });
  });
});
