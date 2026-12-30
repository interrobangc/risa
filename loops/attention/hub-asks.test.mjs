// The asks operations (fleet-state-3 slice 1): asks.create, get, list, update, archive,
// state and import (hub-asks.ts, served by loops/store/hub-ops.ts) called directly on one PGlite hub migrated from the
// real folder, and through runOp on a hub migrated only below the asks migration. All
// projects, machines and asks are fictional.
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MIGRATIONS_DIR, connect, migrate, migrationFiles } from "../store/hub-db.ts";
import { storeFor, storeHooks } from "./asks-store.ts";
import { answerAsk } from "./asks.ts";
import { asksSchema } from "./hub-asks.ts";
import { OPS, runOp } from "../store/hub-ops.ts";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";

const root = tempDir("hub-asks-");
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
/** A question's document, as asks.ts files one (without its id). */
const question = (/** @type {string} */ text, over = {}) => ({
  kind: "question",
  session: "prd-pantry",
  topic: "pantry",
  text,
  options: ["rye", "spelt"],
  askedAt: "2026-12-01T08:50:00.000Z",
  answer: null,
  doneAt: null,
  ...over,
});
const ids = (/** @type {any[]} */ rows) => rows.map((r) => r.ask.id);

describe("asks.create and asks.get", () => {
  it("number each project's asks from a1, and get returns the document, rev 1 and the machine", async () => {
    const doc = question("Which flour for the loaf?", { handedAt: "2026-12-01T08:51:00.000Z" });
    expect(await op("asks.create", { project: "bakery", machine: "galley", ask: doc })).toEqual({ id: "a1" });
    expect(await op("asks.create", { project: "bakery", machine: "range", ask: question("Proof?") })).toEqual(
      {
        id: "a2",
      },
    );
    expect(await op("asks.create", { project: "cellar", machine: "galley", ask: question("Cask?") })).toEqual(
      {
        id: "a1",
      },
    );
    expect(await op("asks.get", { project: "bakery", id: "a1" })).toEqual({
      ask: { id: "a1", ...doc },
      rev: 1,
      machine: "galley",
      archived: false,
    });
    expect((await op("asks.get", { project: "bakery", id: "a2" })).machine).toBe("range");
    expect(await op("asks.get", { project: "bakery", id: "a9" })).toBeNull();
    await expect(op("asks.create", { machine: "galley", ask: doc })).rejects.toThrow(/no project/);
  });
});

describe("asks.update", () => {
  it("writes at the read rev and refuses a stale one, changing nothing", async () => {
    const { id } = await op("asks.create", { project: "larder", machine: "galley", ask: question("Jam?") });
    const read = await op("asks.get", { project: "larder", id });
    const answered = { ...read.ask, answer: "rye", answeredAt: "2026-12-01T09:00:00.000Z" };
    expect(await op("asks.update", { project: "larder", id, rev: read.rev, ask: answered })).toEqual({
      ok: true,
      rev: 2,
    });
    const after = await op("asks.get", { project: "larder", id });
    expect(after).toMatchObject({ ask: answered, rev: 2 });
    const stale = { ...read.ask, answer: "spelt" };
    expect(await op("asks.update", { project: "larder", id, rev: read.rev, ask: stale })).toEqual({
      ok: false,
    });
    expect(await op("asks.get", { project: "larder", id })).toEqual(after);
  });
});

describe("asks.archive and asks.list", () => {
  it("archive hides a row from list, shows it with archived, and update then refuses it", async () => {
    for (const t of ["One?", "Two?", "Three?"])
      await op("asks.create", { project: "scullery", machine: "galley", ask: question(t) });
    expect(
      await op("asks.archive", { project: "scullery", ids: ["a2", "a7"], at: "2026-12-01T10:00:00.000Z" }),
    ).toBe(1);
    expect(ids(await op("asks.list", { project: "scullery" }))).toEqual(["a1", "a3"]);
    const all = await op("asks.list", { project: "scullery", archived: true });
    expect(ids(all)).toEqual(["a1", "a2", "a3"]);
    expect(all[1]).toMatchObject({ archived: true, rev: 1 });
    expect(
      await op("asks.update", { project: "scullery", id: "a2", rev: 1, ask: { ...all[1].ask, answer: "x" } }),
    ).toEqual({ ok: false });
  });

  it("list gives only the asks some sessions filed, the archived ones too when asked", async () => {
    for (const session of ["watch-oven", "watch-mill", "watch-oven", "watch-well"])
      await op("asks.create", { project: "granary", machine: "galley", ask: question("Hot?", { session }) });
    await op("asks.archive", { project: "granary", ids: ["a1"], at: "2026-12-01T10:00:00.000Z" });
    const of = async (/** @type {any} */ more) => ids(await op("asks.list", { project: "granary", ...more }));
    expect(await of({ sessions: ["watch-oven", "watch-well"] })).toEqual(["a3", "a4"]);
    expect(await of({ sessions: ["watch-oven"], archived: true })).toEqual(["a1", "a3"]);
    expect(await of({ sessions: [] })).toEqual([]);
  });

  it("list gives every unarchived ask with its document, rev and machine, by number", async () => {
    for (let i = 1; i <= 11; i++)
      await op("asks.create", {
        project: "buttery",
        machine: i % 2 ? "galley" : "range",
        ask: question(`Q${i}?`),
      });
    const rows = await op("asks.list", { project: "buttery" });
    expect(ids(rows)).toEqual(Array.from({ length: 11 }, (_, i) => `a${i + 1}`));
    expect(rows[1]).toEqual({
      ask: { id: "a2", ...question("Q2?") },
      rev: 1,
      machine: "range",
      archived: false,
    });
  });
});

describe("the store by project (storeFor, RISA-1426)", () => {
  it("lists, reads and changes another project's rows, a second answer refused, and files none", async () => {
    await op("asks.create", { project: "undercroft", machine: "galley", ask: question("Hot?") });
    // The store calls the hub as a plain function: its rows are read ahead, and what it writes is run after.
    const row = await op("asks.get", { project: "undercroft", id: "a1" });
    /** @type {any} */ let wrote = null;
    const hub = (/** @type {string} */ name, /** @type {any} */ a) => {
      expect(a.project).toBe("undercroft");
      if (name === "asks.list") return [row];
      if (name === "asks.get") return a.id === "a1" ? row : null;
      wrote = { name, a };
      return { ok: true };
    };
    const store = storeFor({ project: "undercroft" }, { hub });
    expect(store.list().map((s) => s.ask.text)).toEqual(["Hot?"]);
    expect(store.read("a1")?.ask.machine).toBe("galley");
    expect(store.read("a2")).toBeNull();
    expect(() => store.change("a2", (a) => a)).toThrow("no ask undercroft/a2");
    expect(() => store.create({ kind: "question" })).toThrow(/no ask is filed for undercroft/);

    store.change("a1", (a) => ({ ...a, answer: "rye", answeredAt: "2026-12-01T09:00:00.000Z" }));
    expect(await op(wrote.name, wrote.a)).toEqual({ ok: true, rev: 2 });
    const answered = await op("asks.get", { project: "undercroft", id: "a1" });
    expect(answered.ask.answer).toBe("rye");
    storeHooks.hub = () => answered;
    try {
      expect(() => answerAsk({ project: "undercroft" }, "a1", "spelt")).toThrow(
        "undercroft/a1 is already answered: rye",
      );
    } finally {
      delete storeHooks.hub;
    }
  });
});

describe("asks.import and asks.state", () => {
  const imp = (/** @type {any} */ args) => op("asks.import", { machine: "galley", home: true, ...args });

  it("home's import keeps its ids and raises the sequence to highest; run again it imports nothing", async () => {
    expect(await op("asks.state", { project: "dairy" })).toEqual({ home: false });
    const asks = [
      { id: "a5", ...question("Five?") },
      { id: "a7", ...question("Seven?", { askedAt: "2026-12-01T08:55:00.000Z" }) },
    ];
    expect(await imp({ project: "dairy", asks, highest: 9 })).toEqual({
      imported: 2,
      skipped: 0,
      renumbered: [],
    });
    expect(await op("asks.state", { project: "dairy" })).toEqual({ home: true });
    expect(ids(await op("asks.list", { project: "dairy" }))).toEqual(["a5", "a7"]);
    expect((await op("asks.get", { project: "dairy", id: "a7" })).ask).toEqual(asks[1]);
    expect(await imp({ project: "dairy", asks, highest: 9 })).toEqual({
      imported: 0,
      skipped: 2,
      renumbered: [],
    });
    expect(await op("asks.create", { project: "dairy", machine: "galley", ask: question("Ten?") })).toEqual({
      id: "a10",
    });
  });

  it("another machine waits for home, then a clashing id is renumbered and home's ask kept", async () => {
    const away = { id: "a5", ...question("Away five?", { askedAt: "2026-12-01T07:00:00.000Z" }) };
    const eight = { id: "a8", ...question("Away eight?") };
    const before = await op("asks.import", {
      project: "pastry",
      machine: "range",
      home: false,
      asks: [away, eight],
      highest: 8,
    });
    expect(before).toEqual({ wait: "home" });
    expect(await op("asks.list", { project: "pastry", archived: true })).toEqual([]);
    expect(await op("asks.state", { project: "pastry" })).toEqual({ home: false });

    const home5 = { id: "a5", ...question("Home five?") };
    expect(await imp({ project: "pastry", asks: [home5], highest: 6 })).toMatchObject({ imported: 1 });
    const after = await op("asks.import", {
      project: "pastry",
      machine: "range",
      home: false,
      asks: [away, eight],
      highest: 8,
    });
    expect(after).toEqual({ imported: 2, skipped: 0, renumbered: [{ from: "a5", to: "a9" }] });
    expect(await op("asks.get", { project: "pastry", id: "a5" })).toMatchObject({
      ask: home5,
      machine: "galley",
    });
    expect(await op("asks.get", { project: "pastry", id: "a9" })).toMatchObject({
      ask: { ...away, id: "a9" },
      machine: "range",
    });
    expect((await op("asks.get", { project: "pastry", id: "a8" })).ask).toEqual(eight);
    expect(await op("asks.create", { project: "pastry", machine: "galley", ask: question("Next?") })).toEqual(
      {
        id: "a10",
      },
    );
  });

  it("away's clashing a5 imported twice is renumbered once, skipped the second time with its mapping (RISA-1805)", async () => {
    const home5 = { id: "a5", ...question("Home five?") };
    const away = { id: "a5", ...question("Away five?", { askedAt: "2026-12-01T07:00:00.000Z" }) };
    await imp({ project: "toast", asks: [home5], highest: 5 });
    const again = () => imp({ project: "toast", machine: "range", home: false, asks: [away], highest: 5 });
    expect(await again()).toEqual({ imported: 1, skipped: 0, renumbered: [{ from: "a5", to: "a6" }] });
    // A retry after a lost answer still learns the renumbering, so its marker names it.
    expect(await again()).toEqual({ imported: 0, skipped: 1, renumbered: [{ from: "a5", to: "a6" }] });
    expect(ids(await op("asks.list", { project: "toast" }))).toEqual(["a5", "a6"]);
  });

  it("two home imports of different a5s: the first keeps a5, the second's is renumbered", async () => {
    const first = { id: "a5", ...question("First five?") };
    const second = { id: "a5", ...question("Second five?", { session: "prd-crumb" }) };
    expect(await imp({ project: "crumb", asks: [first], highest: 5 })).toEqual({
      imported: 1,
      skipped: 0,
      renumbered: [],
    });
    expect(await imp({ project: "crumb", machine: "range", asks: [second], highest: 5 })).toEqual({
      imported: 1,
      skipped: 0,
      renumbered: [{ from: "a5", to: "a6" }],
    });
    const rows = await op("asks.list", { project: "crumb" });
    expect(rows.map((r) => r.ask)).toEqual([first, { ...second, id: "a6" }]);
  });
});

describe("the asks channel", () => {
  it("each writing operation notifies asks with the project", async () => {
    /** @type {string[]} */
    const heard = [];
    const stop = await db.listen("asks", (/** @type {string} */ p) => heard.push(p));
    const { id } = await op("asks.create", { project: "oven", machine: "galley", ask: question("Hot?") });
    await op("asks.update", { project: "oven", id, rev: 1, ask: { id, ...question("Hotter?") } });
    await op("asks.archive", { project: "oven", ids: [id] });
    await op("asks.import", {
      project: "oven",
      machine: "galley",
      home: true,
      asks: [{ id: "a4", ...question("Four?") }],
      highest: 4,
    });
    await op("asks.get", { project: "oven", id });
    await op("asks.list", { project: "oven" });
    await op("asks.state", { project: "oven" });
    await db.query("select 1");
    await new Promise((r) => setTimeout(r, 200));
    await stop();
    expect(heard).toEqual(["oven", "oven", "oven", "oven"]);
  });
});

describe("the asks operations on a hub below the asks migration", () => {
  it(
    "each throws HubOld through runOp, and the earlier operations still answer",
    async () => {
      const dir = testTempDir("hub-asks-old-");
      for (const f of migrationFiles())
        if (f.n < asksSchema()) copyFileSync(join(MIGRATIONS_DIR, f.file), join(dir, f.file));
      const url = `pglite:${join(testTempDir("hub-asks-old-db-"), "hub")}`;
      const old = await connect(url);
      try {
        await migrate(old, { dir });
      } finally {
        await old.end();
      }
      const args = {
        project: "bakery",
        machine: "galley",
        id: "a1",
        rev: 1,
        ask: question("Old?"),
        ids: ["a1"],
      };
      for (const name of [
        "asks.create",
        "asks.get",
        "asks.list",
        "asks.update",
        "asks.archive",
        "asks.state",
        "asks.import",
      ]) {
        const out = await runOp(url, { op: name, args: { ...args, home: true, asks: [], highest: 0 } });
        expect(out, name).toMatchObject({
          ok: false,
          error: { name: "HubOld", message: expect.stringMatching(/run risa db migrate/) },
        });
      }
      expect(
        await runOp(url, { op: "notes.add", args: { project: "bakery", text: "still here" } }),
      ).toMatchObject({
        ok: true,
      });
    },
    scaledWait(60_000),
  );
});
