// The backlog operations (fleet-backlog slice 1): backlog.state, read, write, import and
// confirm (loops/store/hub-ops.ts) called directly on one PGlite hub migrated from the real
// folder, and through runOp on a hub migrated only below the backlog migration. All projects
// and items are fictional.
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MIGRATIONS_DIR, connect, migrate, migrationFiles } from "./hub-db.ts";
import { OPS, backlogSchema, runOp } from "./hub-ops.ts";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";

const root = tempDir("hub-backlog-");
/** @type {any} */
let db;
beforeAll(async () => {
  db = await connect(`pglite:${join(root, "hub")}`);
  await migrate(db);
  // A new PGlite folder takes about 2 s, far more under a loaded check.
});
afterAll(async () => {
  await db?.end();
  removeTemp(root);
});

const op = (/** @type {string} */ name, /** @type {any} */ args) => OPS[name](db, args);

/** An item as backlog.read gives it. */
const item = (/** @type {number} */ n, over = {}) => ({
  n,
  id: `BAKE-${n}`,
  type: "task",
  title: `Loaf ${n}`,
  status: "open",
  prd: null,
  owner: null,
  commit: null,
  waits: null,
  notify: null,
  notes: null,
  archived: false,
  ...over,
});
/** A topic as backlog.read gives it. */
const topic = (/** @type {string} */ name, /** @type {number} */ pos, over = {}) => ({
  topic: name,
  pos,
  flags: null,
  held: null,
  after: null,
  hot: null,
  notes: null,
  review: null,
  archived: false,
  ...over,
});

const sample = {
  preamble: "# Bakery backlog\n\nRules above the items.\n",
  archivePreamble: "# Bakery archive\n",
  items: [
    item(1, { status: "done", archived: true, commit: "abc1234" }),
    item(2, { prd: "rye", owner: "galley", notes: "- 2026-12-01: proofed overnight" }),
    item(5, { type: "bug", waits: "BAKE-2", notify: "range" }),
  ],
  topics: [
    topic("spelt", 0, { flags: ["prd"], hot: ["oven.mjs"] }),
    topic("rye", 1, {
      held: { at: "2026-12-01", reason: "flour late" },
      after: ["spelt"],
      review: { ok: true },
    }),
    topic("barley", 0, { archived: true, notes: "landed" }),
  ],
};
const open = (/** @type {any[]} */ xs) => xs.filter((x) => !x.archived);

describe("backlog.import and backlog.read", () => {
  it("read returns what import stored; without archived it leaves the archived out; another project is untouched", async () => {
    await op("backlog.import", { project: "larder", ...sample, items: [item(9)], topics: [] });
    expect(await op("backlog.import", { project: "bakery", ...sample })).toEqual({
      ok: true,
      items: 3,
      topics: 3,
    });
    expect(await op("backlog.read", { project: "bakery", archived: true })).toEqual({
      rev: 1,
      preamble: sample.preamble,
      archivePreamble: sample.archivePreamble,
      items: sample.items,
      topics: [sample.topics[0], sample.topics[1], sample.topics[2]],
    });
    const read = await op("backlog.read", { project: "bakery" });
    expect(read.items).toEqual(open(sample.items));
    expect(read.topics).toEqual(open(sample.topics));
    expect((await op("backlog.read", { project: "larder" })).items).toEqual([item(9)]);
    expect(await op("backlog.read", { project: "cellar" })).toBeNull();
    await expect(op("backlog.read", {})).rejects.toThrow(/no project/);
  });

  it("narrowed, it gives one topic's open items, or the open ones beside the archived topics", async () => {
    const items = [...sample.items, item(6, { prd: "rye", archived: true }), item(7, { prd: "spelt" })];
    await op("backlog.import", { project: "cooler", ...sample, items });
    await op("backlog.import", { project: "loft", ...sample });
    const read = (/** @type {any} */ a) => op("backlog.read", { project: "cooler", archived: true, ...a });
    const ids = (/** @type {any} */ r) => r.items.map((/** @type {any} */ i) => i.n);
    const rye = await read({ prd: "rye" });
    expect(ids(rye)).toEqual([2]);
    expect(rye.topics).toEqual(sample.topics);
    const some = await read({ items: "open" });
    expect(ids(some)).toEqual([2, 5, 7]);
    expect(some.topics).toEqual(sample.topics);
    expect(ids(await read({}))).toEqual([1, 2, 5, 6, 7]);
  });

  it("topics come back in pos order, not the order given", async () => {
    await op("backlog.import", {
      project: "scullery",
      items: [],
      topics: [topic("b", 2), topic("a", 0), topic("c", 1)],
    });
    expect((await op("backlog.read", { project: "scullery" })).topics.map((t) => t.topic)).toEqual([
      "a",
      "c",
      "b",
    ]);
  });
});

describe("backlog.write", () => {
  it("stores a put, a drop and a topic list at the read rev; a stale rev changes nothing", async () => {
    await op("backlog.import", { project: "pantry", ...sample });
    const { rev } = await op("backlog.read", { project: "pantry" });
    const topics = [topic("oat", 0, { flags: ["fix"] }), topic("barley", 0, { archived: true })];
    expect(
      await op("backlog.write", {
        project: "pantry",
        rev,
        put: [item(2, { status: "claimed" }), item(6)],
        drop: [5],
        topics,
        preamble: "# New rules\n",
      }),
    ).toEqual({ ok: true, rev: rev + 1 });
    const after = await op("backlog.read", { project: "pantry", archived: true });
    expect(after).toEqual({
      rev: rev + 1,
      preamble: "# New rules\n",
      archivePreamble: sample.archivePreamble,
      items: [sample.items[0], item(2, { status: "claimed" }), item(6)],
      topics,
    });
    expect(
      await op("backlog.write", { project: "pantry", rev, put: [item(7)], drop: [2], topics: [] }),
    ).toEqual({ ok: false });
    expect(await op("backlog.read", { project: "pantry", archived: true })).toEqual(after);
  });

  it("a put that only flips archived moves the item between the reads under the same n", async () => {
    await op("backlog.import", { project: "buttery", ...sample });
    const { rev } = await op("backlog.read", { project: "buttery" });
    await op("backlog.write", { project: "buttery", rev, put: [item(2, { archived: true })] });
    expect((await op("backlog.read", { project: "buttery" })).items).toEqual([sample.items[2]]);
    const all = await op("backlog.read", { project: "buttery", archived: true });
    expect(all.items.filter((x) => x.n === 2)).toEqual([item(2, { archived: true })]);
  });

  it("a queued write is stored once per key and number; another key is independent", async () => {
    await op("backlog.import", { project: "dairy", items: [], topics: [] });
    const w = (/** @type {number} */ rev, /** @type {string} */ key, /** @type {number} */ n, x) =>
      op("backlog.write", { project: "dairy", rev, put: [x], queue: { key, n } });
    expect(await w(1, "galley", 3, item(1))).toEqual({ ok: true, rev: 2 });
    // The same call again (its answer lost), at the old rev or the new one, and an older number.
    expect(await w(1, "galley", 3, item(1))).toEqual({ ok: true, already: true });
    expect(await w(2, "galley", 3, item(1))).toEqual({ ok: true, already: true });
    expect(await w(2, "galley", 2, item(2))).toEqual({ ok: true, already: true });
    expect((await op("backlog.read", { project: "dairy" })).items).toEqual([item(1)]);
    expect(await w(2, "range", 1, item(3))).toEqual({ ok: true, rev: 3 });
    expect(await w(3, "galley", 4, item(4))).toEqual({ ok: true, rev: 4 });
    expect((await op("backlog.read", { project: "dairy" })).items.map((x) => x.n)).toEqual([1, 3, 4]);
  });
});

describe("the archive preamble (RISA-1882)", () => {
  it("a null is stored and read back as null by import and write; an empty text stays empty", async () => {
    await op("backlog.import", { project: "attic", ...sample, archivePreamble: null });
    expect((await op("backlog.read", { project: "attic" })).archivePreamble).toBeNull();
    await op("backlog.import", { project: "cupboard", ...sample, archivePreamble: "" });
    expect((await op("backlog.read", { project: "cupboard" })).archivePreamble).toBe("");
    // A write that leaves it out keeps it; one that gives a text sets it; one that gives null clears it.
    expect(await op("backlog.write", { project: "attic", rev: 1, put: [item(3)] })).toMatchObject({
      ok: true,
    });
    expect((await op("backlog.read", { project: "attic" })).archivePreamble).toBeNull();
    await op("backlog.write", { project: "attic", rev: 2, archivePreamble: "# Attic archive\n" });
    expect((await op("backlog.read", { project: "attic" })).archivePreamble).toBe("# Attic archive\n");
    await op("backlog.write", { project: "attic", rev: 3, archivePreamble: null });
    expect((await op("backlog.read", { project: "attic" })).archivePreamble).toBeNull();
    await op("backlog.write", { project: "cupboard", rev: 1, put: [item(3)] });
    expect((await op("backlog.read", { project: "cupboard" })).archivePreamble).toBe("");
  });
});

describe("backlog.read's one state (RISA-1881)", () => {
  it("reads the project's row for share before its items and topics, in one transaction", async () => {
    await op("backlog.import", { project: "larder2", ...sample });
    /** @type {{ sql: string, inTx: boolean }[]} */
    const seen = [];
    const spy = (/** @type {any} */ inner, /** @type {boolean} */ inTx) => ({
      query: (/** @type {string} */ sql, /** @type {any[]} */ params) => {
        seen.push({ sql, inTx });
        return inner.query(sql, params);
      },
      tx: (/** @type {(t: any) => any} */ fn) => inner.tx((/** @type {any} */ t) => fn(spy(t, true))),
    });
    await OPS["backlog.read"](spy(db, false), { project: "larder2", archived: true });
    const reads = seen.filter((s) => /from backlog_(projects|items|topics)/.test(s.sql));
    expect(reads.map((s) => s.sql.match(/from (backlog_\w+)/)?.[1])).toEqual([
      "backlog_projects",
      "backlog_items",
      "backlog_topics",
    ]);
    expect(reads.every((s) => s.inTx)).toBe(true);
    expect(reads[0].sql).toMatch(/for share/);
  });
});

describe("backlog.state, import and confirm", () => {
  it("state is no rows, then rows not live, then live; import is refused once live", async () => {
    expect(await op("backlog.state", { project: "oven" })).toEqual({ rows: false, live: false, rev: null });
    expect(await op("backlog.confirm", { project: "oven" })).toEqual({ ok: false });
    await op("backlog.import", { project: "oven", ...sample });
    expect(await op("backlog.import", { project: "oven", ...sample, items: [item(8)], topics: [] })).toEqual({
      ok: true,
      items: 1,
      topics: 0,
    });
    // Each import raises rev, so a write read on the first fails its rev check.
    expect(await op("backlog.read", { project: "oven", archived: true })).toMatchObject({
      rev: 2,
      items: [item(8)],
      topics: [],
    });
    expect(await op("backlog.state", { project: "oven" })).toEqual({ rows: true, live: false, rev: 2 });
    expect(await op("backlog.confirm", { project: "oven" })).toEqual({ ok: true });
    expect(await op("backlog.confirm", { project: "oven" })).toEqual({ ok: true });
    expect(await op("backlog.state", { project: "oven" })).toEqual({ rows: true, live: true, rev: 2 });
    const before = await op("backlog.read", { project: "oven", archived: true });
    expect(await op("backlog.import", { project: "oven", ...sample })).toEqual({ ok: false, live: true });
    expect(await op("backlog.read", { project: "oven", archived: true })).toEqual(before);
  });

  it("a write makes the project live, and import is refused after it", async () => {
    await op("backlog.import", { project: "toast", ...sample });
    expect(await op("backlog.write", { project: "toast", rev: 1, put: [item(3)] })).toEqual({
      ok: true,
      rev: 2,
    });
    expect(await op("backlog.state", { project: "toast" })).toEqual({ rows: true, live: true, rev: 2 });
    expect(await op("backlog.import", { project: "toast", ...sample })).toEqual({ ok: false, live: true });
    expect((await op("backlog.read", { project: "toast" })).items.map((x) => x.n)).toEqual([2, 3, 5]);
  });
});

describe("the backlog operations on a hub below the backlog migration", () => {
  it(
    "each throws HubOld through runOp, and the earlier operations still answer",
    async () => {
      const dir = testTempDir("hub-backlog-old-");
      for (const f of migrationFiles())
        if (f.n < backlogSchema()) copyFileSync(join(MIGRATIONS_DIR, f.file), join(dir, f.file));
      const url = `pglite:${join(testTempDir("hub-backlog-old-db-"), "hub")}`;
      const old = await connect(url);
      try {
        await migrate(old, { dir });
      } finally {
        await old.end();
      }
      const args = { project: "bakery", rev: 1, items: [], topics: [] };
      for (const name of [
        "backlog.state",
        "backlog.read",
        "backlog.write",
        "backlog.import",
        "backlog.confirm",
      ]) {
        expect(await runOp(url, { op: name, args }), name).toMatchObject({
          ok: false,
          error: { name: "HubOld", message: expect.stringMatching(/run risa db migrate/) },
        });
      }
      expect(
        await runOp(url, { op: "notes.add", args: { project: "bakery", text: "still here" } }),
      ).toMatchObject({ ok: true });
    },
    scaledWait(60_000),
  );
});
