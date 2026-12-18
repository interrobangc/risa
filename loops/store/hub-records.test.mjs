// The hub's record operations (loops/store/hub-ops.ts records.*, store.moved) on one migrated
// PGlite for the file, and the records module (loops/store/hub-records.ts) with the hub call
// injected.
import { copyFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HubDown, HubOld, MIGRATIONS_DIR, connect, migrate, migrationFiles } from "./hub-db.ts";
import { OPS, recordsSchema } from "./hub-ops.ts";
import { listRecords, putRecord } from "./hub-records.ts";
import { HUB_STATE, MARKER_FILE, markerText } from "./live-backend.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const T0 = "2026-12-01T09:00:00.000Z";
const T1 = "2026-12-01T09:05:00.000Z";

const put = (db, kind, key, record, at = T0) => OPS["records.put"](db, { kind, key, record, at });
const list = (db, kind) => OPS["records.list"](db, { kind });

describe("the record operations on PGlite", () => {
  /** @type {any} */
  let db;
  beforeAll(async () => {
    db = await connect("pglite:", { cache: true });
    await migrate(db);
  });
  afterAll(async () => db?.end());

  it("puts, replaces, keeps the kinds apart and imports many", async () => {
    await db.query("delete from records");
    await put(db, "digest", "bakery", { project: "bakery", release: "0.6.7" });
    expect(await list(db, "digest")).toEqual([
      { key: "bakery", record: { project: "bakery", release: "0.6.7" } },
    ]);

    await put(db, "digest", "bakery", { project: "bakery", release: "0.6.8" }, T1);
    expect(await list(db, "digest")).toEqual([
      { key: "bakery", record: { project: "bakery", release: "0.6.8" } },
    ]);
    const [{ at }] = await db.query("select at from records where kind = 'digest' and key = 'bakery'");
    expect(new Date(at).toISOString()).toBe(T1);

    await put(db, "machine", "galley", { machine: "galley" });
    expect((await list(db, "digest")).map((r) => r.key)).toEqual(["bakery"]);
    expect((await list(db, "machine")).map((r) => r.key)).toEqual(["galley"]);

    const rows = ["cellar", "pantry", "larder"].map((key) => ({ key, record: { project: key }, at: T0 }));
    expect(await OPS["records.import"](db, { kind: "digest", rows })).toEqual({ imported: 3 });
    expect((await list(db, "digest")).map((r) => r.key)).toEqual(["bakery", "cellar", "larder", "pantry"]);
    expect((await list(db, "machine")).map((r) => r.key)).toEqual(["galley"]);
  });

  it("refuses a kind the table doesn't hold", async () => {
    await expect(list(db, "answer")).rejects.toThrow(/no record kind/);
  });

  it("wakes a listener on store with the id store.moved was given", async () => {
    const heard = [];
    const stop = await db.listen("store", (s) => heard.push(s));
    await OPS["store.moved"](db, { store: "a1b2c3d4" });
    await db.query("select 1");
    await new Promise((r) => setTimeout(r, 200));
    await stop();
    expect(heard).toEqual(["a1b2c3d4"]);
  });
});

describe("the record operations on a hub below the records migration", () => {
  it("records.list throws HubOld", async () => {
    const dir = testTempDir("hub-records-old-");
    for (const f of migrationFiles())
      if (f.n < recordsSchema()) copyFileSync(join(MIGRATIONS_DIR, f.file), join(dir, f.file));
    const db = await connect("pglite:");
    try {
      await migrate(db, { dir });
      await expect(list(db, "digest")).rejects.toThrow(HubOld);
      await expect(put(db, "digest", "bakery", {})).rejects.toThrow(HubOld);
    } finally {
      await db.end();
    }
  });
});

describe("the records module", () => {
  let stores = 0;
  /** A fake store whose marker lists KINDS; a folder of its own, so the memo is its own. */
  const storeWith = (/** @type {string[] | null} */ kinds) => ({
    dir: `/fictional/store-${stores++}`,
    read: (/** @type {string} */ f) => (f === MARKER_FILE && kinds ? markerText(kinds) : null),
  });

  /** A hub call that records its calls and answers records.list with ROWS. */
  const fakeHub = (rows = [{ key: "bakery", record: { project: "bakery" } }]) => {
    const calls = [];
    const hub = (/** @type {string} */ op, /** @type {any} */ args) => {
      calls.push({ op, args });
      return op === "records.list" ? rows : { written: true };
    };
    return { calls, hub };
  };

  /** The module's options for a test: its own cache folder, a silent log. */
  const optsFor = (/** @type {any} */ extra = {}) => {
    const lines = [];
    return { lines, opts: { dir: testTempDir("hub-records-cache-"), log: (l) => lines.push(l), ...extra } };
  };

  it("returns git and never calls the hub when the marker doesn't list the kind", () => {
    const { calls, hub } = fakeHub();
    const { opts } = optsFor({ hub });
    for (const store of [storeWith(null), storeWith(["claims", "machines"])]) {
      expect(
        putRecord({ store, markerKind: "digests", kind: "digest", key: "bakery", record: {}, ...opts }),
      ).toEqual({
        backend: "git",
      });
      expect(listRecords({ store, markerKind: "digests", kind: "digest", ...opts })).toEqual({
        backend: "git",
      });
    }
    expect(calls).toEqual([]);
  });

  it("on the hub, a put writes and a list returns the rows", () => {
    const { calls, hub } = fakeHub();
    const { opts } = optsFor({ hub });
    const store = storeWith(["digests"]);
    const record = { project: "bakery" };
    expect(
      putRecord({ store, markerKind: "digests", kind: "digest", key: "bakery", record, at: T0, ...opts }),
    ).toEqual({ written: true });
    expect(listRecords({ store, markerKind: "digests", kind: "digest", ...opts })).toEqual({
      rows: [{ key: "bakery", record }],
    });
    expect(calls).toEqual([
      { op: "records.put", args: { kind: "digest", key: "bakery", record, at: T0 } },
      { op: "records.list", args: { kind: "digest" } },
    ]);
  });

  it("with the hub down, a put and a list throw HubDown, one line names the kind, and no file is kept", () => {
    const calls = [];
    const hub = (/** @type {string} */ op) => {
      calls.push(op);
      throw new HubDown("no answer from the fictional hub");
    };
    const { lines, opts } = optsFor({ hub, now: Date.parse(T0) });
    const store = storeWith(["machines"]);
    expect(() =>
      putRecord({ store, markerKind: "machines", kind: "machine", key: "galley", record: {}, ...opts }),
    ).toThrow(HubDown);
    expect(() => listRecords({ store, markerKind: "machines", kind: "machine", fresh: 0, ...opts })).toThrow(
      HubDown,
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/machines/);
    expect(readdirSync(opts.dir)).toEqual([HUB_STATE]);
  });

  it("an old hub reads as a down one", () => {
    const hub = () => {
      throw new HubOld(5, 6);
    };
    const { opts } = optsFor({ hub });
    const store = storeWith(["digests"]);
    expect(() => listRecords({ store, markerKind: "digests", kind: "digest", ...opts })).toThrow(HubDown);
  });

  it("remembers a list for fresh ms, none with fresh 0, and forgets it on a put", () => {
    const { calls, hub } = fakeHub();
    const now = Date.parse(T0);
    const { opts } = optsFor({ hub });
    const store = storeWith(["digests"]);
    const listAt = (/** @type {number} */ at, fresh = 5_000) =>
      listRecords({ store, markerKind: "digests", kind: "digest", ...opts, now: at, fresh });
    const lists = () => calls.filter((c) => c.op === "records.list").length;

    listAt(now);
    listAt(now + 1_000);
    expect(lists()).toBe(1);
    listAt(now + 2_000, 0);
    expect(lists()).toBe(2);
    listAt(now + 6_000 + 2_000);
    expect(lists()).toBe(3);

    listAt(now + 9_000);
    expect(lists()).toBe(3);
    putRecord({
      store,
      markerKind: "digests",
      kind: "digest",
      key: "bakery",
      record: {},
      ...opts,
      now: now + 9_000,
    });
    listAt(now + 9_500);
    expect(lists()).toBe(4);

    // Another store's list is its own.
    listRecords({
      store: storeWith(["digests"]),
      markerKind: "digests",
      kind: "digest",
      ...opts,
      now: now + 9_500,
    });
    expect(lists()).toBe(5);
  });
});
