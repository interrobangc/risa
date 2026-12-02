// The cost ledger on the hub (loops/hub-cost.mjs, the cost.* operations in hub-ops.mjs):
// the operations on one migrated in-memory PGlite, a hub below the cost-rows migration, and
// the module through hubCall against one `pglite:` folder (each call a child opening it,
// about 2 s) and a dead port. Projects, topics and message ids are fictional.
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { costRows, costSchema, costTopics, putCostRows } from "./hub-cost.mjs";
import { HubDown, HubOld, MIGRATIONS_DIR, connect, migrate, migrationFiles } from "./hub-db.mjs";
import { OPS } from "./hub-ops.mjs";
import { hubCall } from "./hub.mjs";
import { removeTemp, tempDir, testTempDir } from "./test-temp.mjs";

// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";

const row = (/** @type {string} */ id, /** @type {any} */ extra = {}) => ({
  id,
  line: "slice 1",
  model: "claude-opus-5-5",
  input: 10,
  output: 20,
  cacheRead: 30,
  cacheWrite: 40,
  ...extra,
});

const put = (db, project, topic, rows) => OPS["cost.put"](db, { project, topic, rows });
const rows = (db, project, filter = {}) => OPS["cost.rows"](db, { project, ...filter });
const ids = (/** @type {any[]} */ rs) => rs.map((r) => r.id);

describe("the cost operations on PGlite", () => {
  /** @type {any} */
  let db;
  beforeAll(async () => {
    db = await connect("pglite:");
    await migrate(db);
  });
  afterAll(async () => db?.end());

  it("finds its migration by name", () => {
    expect(migrationFiles().find((f) => f.n === costSchema())?.file).toMatch(/^\d+-cost-rows\.sql$/);
  });

  it("puts rows twice with the same ids as one row each; a dated row re-put undated keeps its date", async () => {
    await db.query("delete from cost_rows");
    const first = [
      row("m1", { at: "2026-11-28T10:00:00.000Z", cacheWrite1h: 15, ci: true, runs: 2 }),
      row("m2"),
    ];
    expect(await put(db, "bakery", "sourdough", first)).toEqual({ put: 2 });
    expect(await put(db, "bakery", "sourdough", [row("m1", { output: 99 }), row("m2")])).toEqual({ put: 2 });
    const [{ n }] = await db.query("select count(*)::int as n from cost_rows");
    expect(n).toBe(2);
    expect(await rows(db, "bakery")).toEqual([
      {
        id: "m2",
        topic: "sourdough",
        line: "slice 1",
        model: "claude-opus-5-5",
        input: 10,
        output: 20,
        cacheRead: 30,
        cacheWrite: 40,
        cacheWrite1h: 0,
        ci: false,
        runs: 0,
        at: null,
      },
      {
        id: "m1",
        topic: "sourdough",
        line: "slice 1",
        model: "claude-opus-5-5",
        input: 10,
        output: 99,
        cacheRead: 30,
        cacheWrite: 40,
        cacheWrite1h: 0,
        ci: false,
        runs: 0,
        at: "2026-11-28T10:00:00.000Z",
      },
    ]);
    // A later time replaces the stored one.
    await put(db, "bakery", "sourdough", [row("m2", { at: "2026-11-29T08:00:00.000Z" })]);
    expect((await rows(db, "bakery")).find((r) => r.id === "m2")?.at).toBe("2026-11-29T08:00:00.000Z");
  });

  it("filters by project, topic and inclusive UTC days; undated rows only without a range", async () => {
    await db.query("delete from cost_rows");
    await put(db, "bakery", "sourdough", [
      row("a1", { at: "2026-11-27T23:59:59.000Z" }),
      row("a2", { at: "2026-11-28T00:00:00.000Z" }),
      row("a3", { at: "2026-11-30T23:59:59.999Z" }),
      row("a4"),
    ]);
    await put(db, "bakery", "rye", [row("b1", { at: "2026-11-29T12:00:00.000Z" }), row("b2")]);
    await put(db, "pantry", "jam", [row("c1", { at: "2026-11-29T12:00:00.000Z" }), row("c2")]);

    expect(ids(await rows(db, "bakery"))).toEqual(["a4", "b2", "a1", "a2", "b1", "a3"]);
    expect(ids(await rows(db, "bakery", { topic: "rye" }))).toEqual(["b2", "b1"]);
    expect(ids(await rows(db, "bakery", { since: "2026-11-28", until: "2026-11-30" }))).toEqual([
      "a2",
      "b1",
      "a3",
    ]);
    expect(ids(await rows(db, "bakery", { since: "2026-11-29" }))).toEqual(["b1", "a3"]);
    expect(ids(await rows(db, "bakery", { until: "2026-11-28" }))).toEqual(["a1", "a2"]);
    expect(
      ids(await rows(db, "bakery", { topic: "sourdough", since: "2026-11-28", until: "2026-11-28" })),
    ).toEqual(["a2"]);
    expect(ids(await rows(db, "pantry"))).toEqual(["c2", "c1"]);
    expect(ids(await rows(db, "cellar"))).toEqual([]);

    expect(await OPS["cost.topics"](db, { project: "bakery" })).toEqual(["rye", "sourdough"]);
    expect(await OPS["cost.topics"](db, { project: "pantry" })).toEqual(["jam"]);
    expect(await OPS["cost.topics"](db, { project: "cellar" })).toEqual([]);
  });

  it("refuses a row with no id, a bad count, a bad time or a bad day", async () => {
    await expect(put(db, "bakery", "rye", [row("")])).rejects.toThrow(/needs an id/);
    await expect(put(db, "bakery", "rye", [row("x", { input: -1 })])).rejects.toThrow(/not a count/);
    await expect(put(db, "bakery", "rye", [row("x", { at: "yesterday" })])).rejects.toThrow(/no time/);
    await expect(put(db, "", "rye", [row("x")])).rejects.toThrow(/no project/);
    await expect(rows(db, "bakery", { since: "28/11/2026" })).rejects.toThrow(/not a date/);
  });
});

describe("the cost operations on a hub below the cost-rows migration", () => {
  it("each throws HubOld", async () => {
    const dir = testTempDir("hub-cost-old-");
    for (const f of migrationFiles())
      if (f.n < costSchema()) copyFileSync(join(MIGRATIONS_DIR, f.file), join(dir, f.file));
    const db = await connect("pglite:");
    try {
      await migrate(db, { dir });
      await expect(put(db, "bakery", "rye", [row("x")])).rejects.toThrow(HubOld);
      await expect(rows(db, "bakery")).rejects.toThrow(HubOld);
      await expect(OPS["cost.topics"](db, { project: "bakery" })).rejects.toThrow(HubOld);
    } finally {
      await db.end();
    }
  });
});

describe("the cost module through hubCall", () => {
  /** @type {NodeJS.ProcessEnv} */
  let env;
  const root = tempDir("hub-cost-");
  afterAll(() => removeTemp(root));
  beforeAll(async () => {
    const folder = join(root, "hub");
    mkdirSync(folder);
    const db = await connect(`pglite:${folder}`);
    try {
      await migrate(db);
    } finally {
      await db.end();
    }
    env = { ...process.env, RISA_HUB_URL: `pglite:${folder}`, HOME: root };
  }, 60_000);

  it("puts, reads and lists a project's topics", () => {
    expect(
      putCostRows("bakery", "rye", [row("h1", { at: "2026-12-01T09:00:00.000Z" }), row("h2")], { env }),
    ).toEqual({ put: 2 });
    expect(ids(costRows("bakery", { since: "2026-12-01" }, { env }))).toEqual(["h1"]);
    expect(costTopics("bakery", { env })).toEqual(["rye"]);
  }, 30_000);

  it("reads a ledger past 1 MB whole, and a result past maxBuffer as an overflow, not HubDown", () => {
    const many = Array.from({ length: 8000 }, (_, i) => row(`big-${i}`, { at: "2026-11-30T08:00:00.000Z" }));
    expect(putCostRows("mill", "flour", many, { env })).toEqual({ put: 8000 });
    expect(JSON.stringify(costRows("mill", {}, { env })).length).toBeGreaterThan(1024 * 1024);
    expect(costRows("mill", {}, { env })).toHaveLength(8000);
    /** @type {any} */
    let err;
    try {
      hubCall("cost.rows", { project: "mill" }, { env, maxBuffer: 64 * 1024 });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(HubDown);
    expect(err.message).toMatch(/^the hub call cost\.rows printed over 65536 bytes/);
  }, 60_000);

  it("raises HubDown when the hub is down", () => {
    const dead = { ...env, RISA_HUB_URL: DEAD };
    expect(() => putCostRows("bakery", "rye", [row("h3")], { env: dead })).toThrow(HubDown);
    expect(() => costRows("bakery", {}, { env: dead })).toThrow(HubDown);
    expect(() => costTopics("bakery", { env: dead })).toThrow(HubDown);
  }, 60_000);
});
