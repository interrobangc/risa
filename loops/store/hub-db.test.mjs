// The hub's database module and migrator (loops/store/hub-db.ts), on PGlite; a dropped or hung
// query on the test Postgres (RISA_TEST_PG_URL).
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CONNECT_SECONDS,
  HubDown,
  clientOptions,
  connectFailure,
  connectSeconds,
  withRetry,
  LOWEST_SCHEMA,
  MIGRATIONS_DIR,
  connect,
  migrate,
  migrationFiles,
  openPglite,
  pgliteCacheFile,
  schemaOf,
  versionBelow,
} from "./hub-db.ts";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { scaledWait } from "../test-support/test-limits.mjs";

const SERVER = process.env.RISA_TEST_PG_URL ?? "";

// Nothing listens on port 1.
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";

/** A migrations folder holding FILES ({ name: sql }) besides the release's own 001. */
function migrationsDir(files) {
  const dir = testTempDir("hub-db-mig-");
  copyFileSync(join(MIGRATIONS_DIR, "001-schema-migrations.sql"), join(dir, "001-schema-migrations.sql"));
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, name), sql);
  return dir;
}

// One in-memory PGlite for the migrate cases, emptied before each: a PGlite boot costs 10-25 s
// of CPU at a load of ~15, where a migrate costs 1-2 s (RISA-4362). It loads the run's dump of the
// release's migrations (RISA-4398), built here when no file before built it: a boot and a load,
// so twice a hook's limit, scaled for the load. The cache cases plant that dump.
/** The run's PGlite dumps (the global setup's), or this file's own. */
let runCache = "";
/** @type {any} */
let shared;
beforeAll(async () => {
  runCache = process.env.RISA_PGLITE_CACHE || testTempDir("hub-db-run-cache-");
  shared = await connect("pglite:", { cache: { dir: runCache } });
}, scaledWait(120_000));
afterAll(async () => {
  await shared?.end();
});

/** FN on the shared database, emptied first, as a new one would be. */
async function withDb(fn) {
  await shared.exec("drop schema public cascade; create schema public;");
  return await fn(shared);
}

const tables = async (db) =>
  (await db.query("select tablename from pg_tables where schemaname = 'public' order by 1")).map(
    (r) => r.tablename,
  );
const recorded = async (db) =>
  (await db.query("select n, name from schema_migrations order by n")).map((r) => `${r.n} ${r.name}`);

describe("migrate", () => {
  it("applies every file in number order, records each, and a second run applies nothing", async () => {
    const dir = migrationsDir({
      // Listed out of order: applied by number.
      "010-boats.sql": "alter table crews add column boat text;",
      "002-crews.sql": "create table crews (name text primary key);",
    });
    await withDb(async (db) => {
      expect(await schemaOf(db)).toBe(0);
      const first = await migrate(db, { dir });
      expect(first).toEqual({
        applied: [
          { n: 1, name: "schema-migrations" },
          { n: 2, name: "crews" },
          { n: 10, name: "boats" },
        ],
        refused: null,
      });
      expect(await recorded(db)).toEqual(["1 schema-migrations", "2 crews", "10 boats"]);
      expect(await schemaOf(db)).toBe(10);
      expect(await migrate(db, { dir })).toEqual({ applied: [], refused: null });
      expect(await recorded(db)).toHaveLength(3);
    });
  });

  it("creates nothing outside the files", async () => {
    await withDb(async (db) => {
      await migrate(db, { dir: migrationsDir({}) });
      expect(await tables(db)).toEqual(["schema_migrations"]);
    });
  });

  it("rolls back a failing file alone and names it", async () => {
    const dir = migrationsDir({
      "002-crews.sql": "create table crews (name text primary key);",
      "003-broken.sql": "create table berths (id int);\ninsert into nowhere values (1);",
      "004-later.sql": "create table later (id int);",
    });
    await withDb(async (db) => {
      await expect(migrate(db, { dir })).rejects.toThrow(/003-broken\.sql/);
      expect(await schemaOf(db)).toBe(2);
      expect(await recorded(db)).toEqual(["1 schema-migrations", "2 crews"]);
      expect(await tables(db)).toEqual(["crews", "schema_migrations"]);
    });
  });

  it("refuses a contract file, with every later one, while a pin is lower", async () => {
    const dir = migrationsDir({
      "002-crews.sql": "create table crews (name text primary key, old text);",
      "003-drop-old.sql": "-- contract: 0.9.0\nalter table crews drop column old;",
      "004-later.sql": "create table later (id int);",
    });
    await withDb(async (db) => {
      const r = await migrate(db, { dir, pins: ["0.9.2", "0.8.0"] });
      expect(r.applied.map((a) => a.n)).toEqual([1, 2]);
      expect(r.refused).toEqual({ n: 3, name: "drop-old", contract: "0.9.0", below: ["0.8.0"] });
      expect(await schemaOf(db)).toBe(2);
      expect(await migrate(db, { dir, pins: ["0.9.0", "v0.10.1"] })).toEqual({
        applied: [
          { n: 3, name: "drop-old" },
          { n: 4, name: "later" },
        ],
        refused: null,
      });
      expect(await schemaOf(db)).toBe(4);
    });
  });

  it("writes nothing on a dry run", async () => {
    await withDb(async (db) => {
      const r = await migrate(db, { dir: migrationsDir({}), dryRun: true });
      expect(r.applied).toEqual([{ n: 1, name: "schema-migrations" }]);
      expect(await schemaOf(db)).toBe(0);
    });
  });

  it("refuses two files with one number", () => {
    const dir = migrationsDir({ "001-again.sql": "select 1;" });
    expect(() => migrationFiles(dir)).toThrow(/two migrations numbered 1/);
  });

  it("the release's own files reach the lowest schema it needs", async () => {
    await withDb(async (db) => {
      await migrate(db);
      expect(await schemaOf(db)).toBeGreaterThanOrEqual(LOWEST_SCHEMA);
    });
  });
});

describe("versionBelow", () => {
  it("compares releases by number, an unreadable one as lower", () => {
    expect(versionBelow("0.8.0", "0.9.0")).toBe(true);
    expect(versionBelow("v0.10.0", "0.9.0")).toBe(false);
    expect(versionBelow("0.9.0", "0.9.0")).toBe(false);
    expect(versionBelow("main", "0.9.0")).toBe(true);
  });
});

describe("openPglite", () => {
  /** A stand-in PGlite class whose `create` throws FAILS times, then returns a marker. */
  const fakePglite = (fails) => {
    const calls = [];
    return {
      calls,
      create: async (folder) => {
        calls.push(folder);
        if (calls.length <= fails) throw new Error(`failed to initialize ${calls.length}`);
        return { opened: folder };
      },
    };
  };

  it("retries a failed open and returns the third try's instance", async () => {
    const fake = fakePglite(2);
    expect(await openPglite(fake, "/nowhere/db", { pauseMs: 0 })).toEqual({ opened: "/nowhere/db" });
    expect(fake.calls).toEqual(["/nowhere/db", "/nowhere/db", "/nowhere/db"]);
  });

  it("makes TRIES calls on an open that always throws and rejects with the last error", async () => {
    const fake = fakePglite(Infinity);
    await expect(openPglite(fake, "", { tries: 4, pauseMs: 0 })).rejects.toThrow("failed to initialize 4");
    expect(fake.calls).toEqual([undefined, undefined, undefined, undefined]);
  });
});

describe("connect", () => {
  it("rejects with HubDown within a few seconds on an unreachable postgres URL, its password hidden", async () => {
    const e = await connect(DEAD).catch((x) => x);
    expect(e).toBeInstanceOf(HubDown);
    expect(e.message).not.toContain("secret");
    // Ended on the refusal, not a connect timeout.
    expect(e.cause?.code).toBe("ECONNREFUSED");
  });

  it("rejects with HubDown on a URL of no kind it knows", async () => {
    await expect(connect("mysql://fleet@127.0.0.1/fleet")).rejects.toBeInstanceOf(HubDown);
  });

  it("imports with no node_modules, and connect there rejects with HubDown naming the install", () => {
    const dir = testTempDir("hub-db-bare-");
    copyLoops(dir, { roots: ["loops/store/hub-db.ts"] });
    const script = `import("./loops/store/hub-db.ts").then((m) => m.connect(${JSON.stringify(DEAD)})).then(
      () => console.log("connected"), (e) => console.log(e.name + ": " + e.message))`;
    const r = runGroup(process.execPath, ["--input-type=module", "-e", script], {
      cwd: dir,
      encoding: "utf8",
      limit: 30,
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(
      /^HubDown: the postgres package isn't installed: run `npm install --prefix loops .* postgres`/,
    );
  });

  it("a package there that fails to load: HubDown names its real error, not a missing install (RISA-3731)", () => {
    const dir = testTempDir("hub-db-broken-");
    copyLoops(dir, { roots: ["loops/store/hub-db.ts"] });
    const pkg = join(dir, "node_modules", "postgres");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(
      join(pkg, "package.json"),
      JSON.stringify({ name: "postgres", type: "module", main: "index.js" }),
    );
    writeFileSync(join(pkg, "index.js"), "export default function (\n");
    const script = `import("./loops/store/hub-db.ts").then((m) => m.connect(${JSON.stringify(DEAD)})).then(
      () => console.log("connected"), (e) => console.log(e.name + ": " + e.message))`;
    const r = runGroup(process.execPath, ["--input-type=module", "-e", script], {
      cwd: dir,
      encoding: "utf8",
      limit: 30,
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^HubDown: .*postgres.*(SyntaxError|Unexpected)/);
    expect(r.stdout).not.toContain("isn't installed");
  });

  it("rejects with HubDown naming PGlite on a pglite folder that can't be opened", async () => {
    const file = join(testTempDir("hub-db-pglite-bad-"), "plain-file");
    writeFileSync(file, "not a folder");
    const e = await connect(`pglite:${join(file, "db")}`).catch((x) => x);
    expect(e).toBeInstanceOf(HubDown);
    expect(e.message).toContain("PGlite can't open");
  });

  // Two PGlite boots in one case, a hook's work: a hook's limit, scaled for the load (RISA-4362:
  // 19.8 s alone at a load of 21.5 against the 20 s test limit).
  it(
    "keeps a pglite folder's rows across a close and a second connect",
    { timeout: scaledWait(60_000) },
    async () => {
      const folder = join(testTempDir("hub-db-pglite-"), "db");
      const first = await connect(`pglite:${folder}`);
      await migrate(first, {
        dir: migrationsDir({ "002-crews.sql": "create table crews (name text primary key);" }),
      });
      await first.tx(async (t) => t.query("insert into crews (name) values ($1)", ["Rincewind"]));
      await first.end();
      const second = await connect(`pglite:${folder}`);
      try {
        expect(await second.query("select name from crews")).toEqual([{ name: "Rincewind" }]);
        expect(await schemaOf(second)).toBe(2);
      } finally {
        await second.end();
      }
    },
  );
});

// A load into a folder and a build (a boot and a load): twice a hook's limit, scaled for the load.
describe("connect's PGlite cache (RISA-4398)", () => {
  it(
    "a second connect loads the dump, migrated, into an empty folder and writes nothing back; a changed migration set builds a new one",
    { timeout: scaledWait(120_000) },
    async () => {
      const dir = testTempDir("hub-db-cache-");
      const built = pgliteCacheFile(runCache);
      const dump = readFileSync(built);
      // The release's dump, built for the shared database, planted as the berths set's: a
      // connect that loads it sees the release's schema, where a fresh boot would migrate berths.
      const berths = migrationsDir({ "002-berths.sql": "create table berths (id int);" });
      const planted = pgliteCacheFile(dir, berths);
      copyFileSync(built, planted);
      const folder = join(testTempDir("hub-db-cache-db-"), "db");
      const second = await connect(`pglite:${folder}`, { cache: { dir, migrations: berths } });
      try {
        expect(await schemaOf(second)).toBe(migrationFiles().at(-1).n);
        expect(await tables(second)).not.toContain("berths");
        await second.exec("create table crews (name text); insert into crews values ('Rincewind');");
      } finally {
        await second.end();
      }
      expect(readFileSync(planted).equals(dump)).toBe(true);
      expect(readFileSync(built).equals(dump)).toBe(true);

      const crews = migrationsDir({ "002-crews.sql": "create table crews (name text primary key);" });
      const third = await connect("pglite:", { cache: { dir, migrations: crews } });
      try {
        expect(await tables(third)).toEqual(["crews", "schema_migrations"]);
      } finally {
        await third.end();
      }
      expect(existsSync(pgliteCacheFile(dir, crews))).toBe(true);
      expect(readFileSync(planted).equals(dump)).toBe(true);
    },
  );

  it(
    "a lock left by a dead builder is taken over: the connect builds the dump and drops the lock (RISA-4424)",
    { timeout: scaledWait(120_000) },
    async () => {
      const dir = testTempDir("hub-db-cache-lock-");
      const docks = migrationsDir({ "002-docks.sql": "create table docks (id int);" });
      const lock = `${pgliteCacheFile(dir, docks)}.lock`;
      // No process runs as this pid: the builder that wrote it is gone.
      writeFileSync(lock, "99999999");
      const db = await connect("pglite:", { cache: { dir, migrations: docks, waitMs: 1_000_000 } });
      try {
        expect(await tables(db)).toEqual(["docks", "schema_migrations"]);
      } finally {
        await db.end();
      }
      expect(existsSync(pgliteCacheFile(dir, docks))).toBe(true);
      expect(existsSync(lock)).toBe(false);
    },
  );
});

describe("a postgres hub's connect wait (RISA-4997)", () => {
  it("is CONNECT_SECONDS unless RISA_HUB_CONNECT_SECS is a positive number", () => {
    expect(connectSeconds({})).toBe(CONNECT_SECONDS);
    expect(connectSeconds({ RISA_HUB_CONNECT_SECS: "25" })).toBe(25);
    for (const bad of ["", "0", "-3", "soon"])
      expect(connectSeconds({ RISA_HUB_CONNECT_SECS: bad })).toBe(CONNECT_SECONDS);
  });

  it("is the wait the client is opened with", () => {
    expect(clientOptions({}).connect_timeout).toBe(CONNECT_SECONDS);
    expect(clientOptions({ RISA_HUB_CONNECT_SECS: "25" }).connect_timeout).toBe(25);
    expect(clientOptions({ RISA_HUB_QUERY_SECS: "3" }).query_timeout).toBe(3);
  });

  it("a server that takes the connection and never answers is HubDown after the given wait", async () => {
    const server = createServer(() => {});
    await new Promise((done) => server.listen(0, "127.0.0.1", () => done(undefined)));
    try {
      const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
      const failed = await connect(`postgres://baker@127.0.0.1:${port}/loaves`, {
        env: { ...process.env, RISA_HUB_CONNECT_SECS: "1" },
        staged: false,
      }).catch((e) => e);
      expect(failed).toBeInstanceOf(HubDown);
      expect(connectFailure(failed)).toBe(true);
      expect(failed.message).toContain("CONNECT_TIMEOUT");
    } finally {
      server.closeAllConnections?.();
      server.close();
    }
  });
});

describe.skipIf(!SERVER)("a postgres hub's dropped or hung query (RISA-4349)", () => {
  let hub;
  let db;
  beforeAll(async () => {
    // The folder is for PGlite only: on the server it goes unused.
    hub = await freshHub("", SERVER, { migrate: false });
    db = await connect(hub.url, { env: { ...process.env, RISA_HUB_QUERY_SECS: "1" } });
  });
  afterAll(async () => {
    await db?.end();
    await hub?.drop();
  });

  const pid = async () => (await db.query("select pg_backend_pid() as pid"))[0].pid;

  it("a query whose backend is terminated rejects with HubDown, which connectFailure takes; the next query connects again", async () => {
    const before = await pid();
    const e = await db.query("select pg_terminate_backend(pg_backend_pid())").catch((x) => x);
    expect(e).toBeInstanceOf(HubDown);
    expect(e.cause?.code).toBe("57P01");
    expect(connectFailure(e)).toBe(true);
    expect(await pid()).not.toBe(before);
  });

  it("an exec blocked on a held lock past the deadline rejects with HubDown 'took over 1 s'", async () => {
    await db.exec("create table if not exists berths (id int)");
    const holder = await connect(hub.url);
    try {
      const e = await holder.tx(async (t) => {
        await t.exec("lock table berths in access exclusive mode");
        return db.exec("select * from berths").catch((x) => x);
      });
      expect(e).toBeInstanceOf(HubDown);
      expect(e.message).toMatch(/took over 1 s$/);
      expect(connectFailure(e)).toBe(true);
    } finally {
      await holder.end();
    }
  });

  it("a syntax error is not HubDown", async () => {
    const e = await db.query("selec 1").catch((x) => x);
    expect(e).not.toBeInstanceOf(HubDown);
    expect(e.code).toBe("42601");
  });

  it("withRetry over a query whose connection drops once tries again and answers on a fresh connection", async () => {
    const before = await pid();
    let tries = 0;
    const call = withRetry(
      () =>
        ++tries === 1
          ? db.query("select pg_terminate_backend(pg_backend_pid())")
          : db.query("select pg_backend_pid() as pid"),
      { delays: [0], sleep: () => {}, log: () => {} },
    );
    const [{ pid: after }] = await call();
    expect(tries).toBe(2);
    expect(after).not.toBe(before);
  });
});
