// The hub's claims operations (loops/store/hub-ops.mjs) on a fresh hub per case (a database on the test
// Postgres copied from one migrated template, else in-memory PGlite), and the bridge (loops/store/hub.mjs
// hubCall) through a child process against a hub from freshHub (test-support/test-hub.ts).
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HubDown, HubOld, MIGRATIONS_DIR, connect, migrate } from "./hub-db.mjs";
import { OPS } from "./hub-ops.mjs";
import { hubCall } from "./hub.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";

// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const T0 = "2026-11-30T09:00:00.000Z";
const T1 = "2026-11-30T09:05:00.000Z";
const T2 = "2026-11-30T09:10:00.000Z";
const TOPIC = { project: "bakery", topic: "oven-timer" };

const SERVER = process.env.RISA_TEST_PG_URL ?? "";
/** Folder for the hubs' names (a database on the test Postgres needs none). */
const ROOT = tempDir("hub-claims-");
/** @type {(() => Promise<void>)[]} */
const drops = [];
afterAll(() => removeTemp(ROOT));
afterAll(async () => {
  for (const drop of drops) await drop();
});
/** The migrated template each case's hub copies on the test Postgres. */
let template = "";
beforeAll(async () => {
  if (!SERVER) return;
  const hub = await freshHub(join(ROOT, "template"));
  drops.push(hub.drop);
  template = hub.url;
});

/** FN on a fresh migrated hub: a copy of the template on the test Postgres, else in-memory PGlite. */
async function withHub(fn) {
  let url = "pglite:";
  if (template) {
    const hub = await freshHub(join(ROOT, "db"), SERVER, { template });
    drops.push(hub.drop);
    url = hub.url;
  }
  const db = await connect(url);
  try {
    if (!template) await migrate(db);
    return await fn(db);
  } finally {
    await db.end();
  }
}

const edit = (db, kind, args) =>
  OPS["claims.edit"](db, { project: TOPIC.project, edit: kind, args: { topic: TOPIC.topic, ...args } });
const row = async (db) => (await OPS["claims.list"](db, TOPIC)).claims.find((c) => c.topic === TOPIC.topic);

describe("claims.edit", () => {
  it("writes a claim on a free topic, and a second machine's claim returns the first as holder", async () => {
    await withHub(async (db) => {
      const first = await edit(db, "claim", { machine: "galley", account: "crew", at: T0 });
      expect(first.written).toBe(1);
      expect(first.holder).toMatchObject({ machine: "galley", state: "running", at: T0, renewedAt: T0 });
      expect(first.holder.fence).toBeGreaterThan(0);
      const second = await edit(db, "claim", { machine: "pantry", at: T1 });
      expect(second).toEqual({ holder: first.holder, written: null });
      expect(await OPS["claims.list"](db)).toEqual({ v: 1, claims: [first.holder] });
    });
  });

  it("moves renewed_at on the holder's renew and writes nothing on another machine's", async () => {
    await withHub(async (db) => {
      const { holder } = await edit(db, "claim", { machine: "galley", at: T0 });
      expect(await edit(db, "renew", { machine: "pantry", at: T1 })).toEqual({ holder, written: null });
      expect((await row(db)).renewedAt).toBe(T0);
      const r = await edit(db, "renew", { machine: "galley", at: T1 });
      expect(r.written).toBe(1);
      expect(await row(db)).toEqual({ ...holder, renewedAt: T1 });
    });
  });

  it("lands and drops as the pure functions do", async () => {
    await withHub(async (db) => {
      const { holder } = await edit(db, "claim", { machine: "galley", at: T0 });
      expect((await edit(db, "land", { machine: "pantry", at: T1 })).written).toBeNull();
      expect((await row(db)).state).toBe("running");
      const landed = await edit(db, "land", { machine: "galley", at: T1 });
      expect(landed.holder).toEqual({ ...holder, state: "landed", renewedAt: T1 });
      expect(await row(db)).toEqual(landed.holder);
      // A landed topic claims again, anyone's.
      const again = await edit(db, "claim", { machine: "pantry", at: T2 });
      expect(again.holder).toMatchObject({ machine: "pantry", state: "running" });
      const dropped = await edit(db, "drop", {});
      expect(dropped).toEqual({ holder: again.holder, written: 1 });
      expect(await row(db)).toBeUndefined();
      expect(await edit(db, "drop", {})).toEqual({ holder: null, written: null });
    });
  });

  it("keeps other projects' claims apart", async () => {
    await withHub(async (db) => {
      await edit(db, "claim", { machine: "galley", at: T0 });
      const other = await OPS["claims.edit"](db, {
        project: "smithy",
        edit: "claim",
        args: { topic: TOPIC.topic, machine: "pantry", at: T0 },
      });
      expect(other.holder.machine).toBe("pantry");
      expect((await OPS["claims.list"](db, { project: "smithy" })).claims).toEqual([other.holder]);
      expect((await OPS["claims.list"](db)).claims.map((c) => c.project)).toEqual(["bakery", "smithy"]);
    });
  });

  it("raises the fence on a new holder and keeps it on a renew", async () => {
    await withHub(async (db) => {
      const { holder } = await edit(db, "claim", { machine: "galley", at: T0 });
      await edit(db, "renew", { machine: "galley", at: T1 });
      expect((await row(db)).fence).toBe(holder.fence);
      await edit(db, "drop", {});
      const next = await edit(db, "claim", { machine: "pantry", at: T2 });
      expect(next.holder.fence).toBeGreaterThan(holder.fence);
      expect((await row(db)).fence).toBe(next.holder.fence);
    });
  });

  it("refuses an edit it doesn't know", async () => {
    await withHub(async (db) => {
      await expect(edit(db, "steal", { machine: "galley" })).rejects.toThrow(/no edit "steal"/);
    });
  });
});

describe("claims.import and claims.export", () => {
  it("returns the claims imported, and import replaces what was there", async () => {
    const claims = {
      v: 1,
      claims: [
        { ...TOPIC, machine: "galley", account: "crew", at: T0, renewedAt: T1, state: "running" },
        {
          project: "smithy",
          topic: "anvil",
          machine: "pantry",
          account: null,
          at: T0,
          renewedAt: T2,
          state: "landed",
        },
      ],
    };
    await withHub(async (db) => {
      await edit(db, "claim", { topic: "stale", machine: "pantry", at: T0 });
      expect(await OPS["claims.import"](db, claims)).toEqual({ imported: 2 });
      expect(await OPS["claims.export"](db)).toEqual(claims);
      const fences = (await OPS["claims.list"](db)).claims.map((c) => c.fence);
      expect(fences.every((f) => f > 0)).toBe(true);
    });
  });

  it("refuses a value that isn't a claims value", async () => {
    await withHub(async (db) => {
      await expect(OPS["claims.import"](db, { v: 2, claims: [] })).rejects.toThrow(/not a claims value/);
    });
  });
});

describe("hubCall", () => {
  /** A hub (freshHub) migrated to the release's schema, or only to 1 with ONLY_FIRST: its URL. */
  async function hubFolder(onlyFirst = false) {
    const hub = await freshHub(join(testTempDir("hub-claims-"), "db"), SERVER, { migrate: false });
    drops.push(hub.drop);
    let dir;
    if (onlyFirst) {
      dir = join(testTempDir("hub-claims-mig-"), "m");
      mkdirSync(dir);
      copyFileSync(join(MIGRATIONS_DIR, "001-schema-migrations.sql"), join(dir, "001-schema-migrations.sql"));
    }
    const db = await connect(hub.url);
    try {
      await migrate(db, dir ? { dir } : {});
      if (!onlyFirst) await edit(db, "claim", { machine: "galley", at: T0 });
    } finally {
      await db.end();
    }
    return hub.url;
  }

  it("returns the list through the child", async () => {
    const url = await hubFolder();
    const r = hubCall("claims.list", null, { env: { ...process.env, RISA_HUB_URL: url } });
    expect(r.claims).toHaveLength(1);
    expect(r.claims[0]).toMatchObject({ ...TOPIC, machine: "galley", at: T0 });
  });

  it("throws HubDown against an unreachable URL, and HubOld against a schema of 1", async () => {
    expect(() => hubCall("claims.list", null, { env: { ...process.env, RISA_HUB_URL: DEAD } })).toThrow(
      HubDown,
    );
    const url = await hubFolder(true);
    let e;
    try {
      hubCall("claims.list", null, { env: { ...process.env, RISA_HUB_URL: url } });
    } catch (x) {
      e = x;
    }
    expect(e).toBeInstanceOf(HubOld);
    expect(e).toMatchObject({ schema: 1, lowest: 3 });
  });
});
