// The cost ledger on the hub (loops/usage/hub-cost.ts, the cost.* operations in hub-ops.ts):
// the operations on one migrated in-memory PGlite, hubs below the cost-rows and cost-kinds migrations,
// and the module through hubCall against one hub (freshHub: a test Postgres database, else a
// `pglite:` folder, each call a child opening it, about 2 s) and a dead port. Projects, topics and message ids are fictional.
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { costKindsSchema, costRows, costSchema, costTopics, putCostRows } from "./hub-cost.ts";
import { HubDown, HubOld, MIGRATIONS_DIR, connect, migrate, migrationFiles } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { hubCall } from "../store/hub.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";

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
    db = await connect("pglite:", { cache: true });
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
        kind: null,
        subagent: null,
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
        kind: null,
        subagent: null,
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

  it("finds the cost-kinds migration by name, past cost-rows", () => {
    expect(migrationFiles().find((f) => f.n === costKindsSchema())?.file).toMatch(/^\d+-cost-kinds\.sql$/);
    expect(costKindsSchema()).toBeGreaterThan(costSchema());
  });

  it("puts and reads a row's kind and subagent mark, null when absent; a re-put updates kind and keeps at", async () => {
    await db.query("delete from cost_rows");
    await put(db, "bakery", "backlog", [
      row("k1", { at: "2026-12-01T09:00:00.000Z", kind: "backlog", subagent: true }),
      row("k2", { at: "2026-12-01T10:00:00.000Z" }),
      row("k3", { at: "2026-12-01T11:00:00.000Z", subagent: false }),
    ]);
    const pick = (rs) => rs.map((r) => ({ id: r.id, kind: r.kind, subagent: r.subagent, at: r.at }));
    expect(pick(await rows(db, "bakery"))).toEqual([
      { id: "k1", kind: "backlog", subagent: true, at: "2026-12-01T09:00:00.000Z" },
      { id: "k2", kind: null, subagent: null, at: "2026-12-01T10:00:00.000Z" },
      { id: "k3", kind: null, subagent: false, at: "2026-12-01T11:00:00.000Z" },
    ]);
    await put(db, "bakery", "tender", [row("k1", { kind: "tender", subagent: true })]);
    expect((await rows(db, "bakery")).find((r) => r.id === "k1")).toMatchObject({
      topic: "tender",
      kind: "tender",
      subagent: true,
      at: "2026-12-01T09:00:00.000Z",
    });
    await expect(put(db, "bakery", "rye", [row("x", { kind: 7 })])).rejects.toThrow(/kind is not a name/);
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

describe("the cost operations on a hub below the cost-kinds migration", () => {
  it("reads kind and subagent as null, drops a subagent mark and refuses a kind with HubOld", async () => {
    const dir = testTempDir("hub-cost-kinds-old-");
    for (const f of migrationFiles())
      if (f.n < costKindsSchema()) copyFileSync(join(MIGRATIONS_DIR, f.file), join(dir, f.file));
    const db = await connect("pglite:");
    try {
      await migrate(db, { dir });
      expect(await put(db, "bakery", "rye", [row("o1", { at: "2026-12-01T09:00:00.000Z" })])).toEqual({
        put: 1,
      });
      expect(await put(db, "bakery", "rye", [row("o2", { subagent: true })])).toEqual({ put: 1 });
      expect((await rows(db, "bakery")).map((r) => [r.id, r.kind, r.subagent])).toEqual([
        ["o2", null, null],
        ["o1", null, null],
      ]);
      await expect(put(db, "bakery", "backlog", [row("o3", { kind: "backlog" })])).rejects.toThrow(HubOld);
      expect(ids(await rows(db, "bakery"))).toEqual(["o2", "o1"]);
    } finally {
      await db.end();
    }
  });
});

describe("the cost module through hubCall", () => {
  /** @type {NodeJS.ProcessEnv} */
  let env;
  const root = tempDir("hub-cost-");
  let dropHub = async () => {};
  afterAll(() => removeTemp(root));
  afterAll(() => dropHub());
  beforeAll(async () => {
    const folder = join(root, "hub");
    mkdirSync(folder);
    const hub = await freshHub(folder);
    dropHub = hub.drop;
    env = { ...process.env, RISA_HUB_URL: hub.url, HOME: root };
  });

  it(
    "puts, reads and lists a project's topics",
    () => {
      expect(
        putCostRows("bakery", "rye", [row("h1", { at: "2026-12-01T09:00:00.000Z" }), row("h2")], { env }),
      ).toEqual({ put: 2 });
      expect(ids(costRows("bakery", { since: "2026-12-01" }, { env }))).toEqual(["h1"]);
      expect(costTopics("bakery", { env })).toEqual(["rye"]);
    },
    scaledWait(30_000),
  );

  it(
    "reads a ledger past 1 MB whole, and a result past maxBuffer as an overflow, not HubDown",
    () => {
      // Few rows with long lines: 8,000 short ones took a busy test Postgres over the call's 30 s (RISA-4941).
      const many = Array.from({ length: 500 }, (_, i) =>
        row(`big-${i}`, { at: "2026-11-30T08:00:00.000Z", line: "slice 1 ".repeat(300) }),
      );
      expect(putCostRows("mill", "flour", many, { env })).toEqual({ put: 500 });
      expect(JSON.stringify(costRows("mill", {}, { env })).length).toBeGreaterThan(1024 * 1024);
      expect(costRows("mill", {}, { env })).toHaveLength(500);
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
    },
    scaledWait(60_000),
  );

  it(
    "raises HubDown when the hub is down",
    () => {
      const dead = { ...env, RISA_HUB_URL: DEAD };
      expect(() => putCostRows("bakery", "rye", [row("h3")], { env: dead })).toThrow(HubDown);
      expect(() => costRows("bakery", {}, { env: dead })).toThrow(HubDown);
      expect(() => costTopics("bakery", { env: dead })).toThrow(HubDown);
    },
    scaledWait(60_000),
  );
});
