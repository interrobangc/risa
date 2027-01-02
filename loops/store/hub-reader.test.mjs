// The reader role's SQL (hub-readonly, loops/store/hub-reader.ts) on one in-memory PGlite for
// the describe, migrated from the release's own migrations by a fictional hub role `fleet`, as
// the real hub is; the statements then run as the server's owner, as `risa db reader` runs them.
// PGlite, not the test Postgres (freshHub): a role is the whole server's, so copies of this file
// on one server would share `fleet_read`. In memory, not a folder: a folder's initdb writes and
// its close take about a second more of the hook's boot (RISA-2290).
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, migrate } from "./hub-db.ts";
import { OPS } from "./hub-ops.ts";
import { READER, readerState, readerStatements, schemaOwner } from "./hub-reader.ts";

const VIEWS = [
  "claims",
  "messages",
  "digests",
  "machines",
  "answers",
  "sessions",
  "accounts",
  "console_sends",
  "sent_files",
  "sent_file_bytes",
];
const OWNER = "fleet";

/** The statements as one script, the way psql takes them on standard input. */
const runAll = (db, statements) => db.exec(statements.map((s) => `${s};`).join("\n"));

/** FN run with the session's role set to ROLE, set back after. */
async function as(db, role, fn) {
  await db.exec(`set role "${role}"`);
  try {
    return await fn();
  } finally {
    await db.exec("reset role");
  }
}

/** Everything the statements set: the role, its settings, the schema's and views' grants, the defaults. */
async function snapshot(db) {
  const [role] = await db.query(
    "select rolcanlogin, rolconnlimit, rolpassword from pg_authid where rolname = $1",
    [READER],
  );
  const settings = await db.query(
    `select s.setdatabase, s.setconfig from pg_db_role_setting s
     join pg_roles r on r.oid = s.setrole where r.rolname = $1`,
    [READER],
  );
  const [schema] = await db.query("select nspacl::text as acl from pg_namespace where nspname = $1", [
    READER,
  ]);
  const views = await db.query(
    `select c.relname, c.relacl::text as acl from pg_class c
     join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 order by c.relname`,
    [READER],
  );
  const defaults = await db.query(
    `select pg_get_userbyid(d.defaclrole) as role, d.defaclobjtype, d.defaclacl::text as acl
     from pg_default_acl d join pg_namespace n on n.oid = d.defaclnamespace where n.nspname = $1`,
    [READER],
  );
  return { role, settings, schema, views, defaults };
}

describe("the reader role", () => {
  /** @type {any} */
  let db;
  beforeAll(async () => {
    db = await connect("pglite:");
    // The hub's own role: no superuser, owns what it migrates.
    await db.exec(`create role ${OWNER} login;
      grant create on database "${(await db.query("select current_database() as d"))[0].d}" to ${OWNER};
      grant create, usage on schema public to ${OWNER};`);
    await as(db, OWNER, () => migrate(db));
    await runAll(db, readerStatements({ owner: OWNER, password: "pantry-key-1" }));
  });
  afterAll(async () => {
    await db?.end();
  });

  it("the schema's owner is the role that migrated", async () => {
    expect(await schemaOwner(db)).toBe(OWNER);
  });

  it("reads each of these views and nothing else: no table, no write, no create", async () => {
    await as(db, READER, async () => {
      for (const v of VIEWS) await expect(db.query(`select * from fleet_read.${v}`)).resolves.toEqual([]);
      await expect(db.query("select * from public.claims")).rejects.toThrow(/permission denied/);
      await expect(db.query("select * from public.messages")).rejects.toThrow(/permission denied/);
      await expect(
        db.query(
          "insert into fleet_read.claims (project, topic, machine) values ('bakery', 'ovens', 'galley')",
        ),
      ).rejects.toThrow(/permission denied/);
      await expect(
        db.query("insert into public.claims (project, topic, machine) values ('bakery', 'ovens', 'galley')"),
      ).rejects.toThrow(/permission denied/);
      await expect(db.query("delete from fleet_read.claims")).rejects.toThrow(/permission denied/);
      await expect(db.query("create table notes (a int)")).rejects.toThrow(/permission denied|no schema/);
      await expect(db.query("create table fleet_read.notes (a int)")).rejects.toThrow(/permission denied/);
      await expect(db.query("create table public.notes (a int)")).rejects.toThrow(/permission denied/);
    });
    expect(await db.query("select to_regclass('public.notes') as t")).toEqual([{ t: null }]);
  });

  it("reads a ranked question and whose home it is, though not the tables and the view under them (RISA-5638)", async () => {
    const project = "bakery";
    const { id } = await as(db, OWNER, async () => {
      await OPS["records.put"](db, { kind: "digest", key: project, record: { machine: "galley" } });
      const filed = await OPS["asks.create"](db, {
        project,
        machine: "galley",
        ask: { kind: "question", askedAt: "2026-12-20T09:00:00.000Z", text: "Rye or spelt?", options: [] },
      });
      const fact = { project, questions: [{ id: filed.id, urgency: "now", reasons: [], push: true }] };
      await db.query(
        `insert into machine_facts (machine, kind, key, fact, seen_at, expires_at)
         values ('galley', 'asks-ranked', $1, $2, now(), now() + interval '1 hour')`,
        [project, fact],
      );
      return filed;
    });
    try {
      await as(db, READER, async () => {
        expect(await db.query("select questions, home from fleet_read.asks_ranked")).toEqual([
          { questions: [{ id, text: "Rye or spelt?", urgency: "now", reasons: [], push: true }], home: true },
        ]);
        await expect(db.query("select * from public.project_homes")).rejects.toThrow(/permission denied/);
      });
    } finally {
      await as(db, OWNER, () => db.exec("delete from machine_facts; delete from asks; delete from records"));
    }
  });

  it("a view the schema's owner adds later reads as the reader with no further grant", async () => {
    await as(db, OWNER, () => db.exec("create view fleet_read.later as select 'crumb' as what"));
    try {
      await as(db, READER, async () => {
        expect(await db.query("select * from fleet_read.later")).toEqual([{ what: "crumb" }]);
      });
    } finally {
      await as(db, OWNER, () => db.exec("drop view fleet_read.later"));
    }
  });

  it("the role's settings read back: login, 8 connections, read-only, a 5 s statement limit", async () => {
    const [r] = await db.query(
      "select rolcanlogin, rolconnlimit, rolconfig from pg_roles where rolname = $1",
      [READER],
    );
    expect(r.rolcanlogin).toBe(true);
    expect(r.rolconnlimit).toBe(8);
    const settings = await db.query(
      `select s.setdatabase, s.setconfig from pg_db_role_setting s
       join pg_roles r on r.oid = s.setrole where r.rolname = $1`,
      [READER],
    );
    expect(settings).toHaveLength(1);
    expect(settings[0].setdatabase).toBe(0);
    expect([...settings[0].setconfig].sort()).toEqual([
      "default_transaction_read_only=on",
      "statement_timeout=5s",
    ]);
    expect([...r.rolconfig].sort()).toEqual(["default_transaction_read_only=on", "statement_timeout=5s"]);
  });

  it("run again with the role there and no password: no statement names a password, nothing changes, nothing raises", async () => {
    const again = readerStatements({ owner: OWNER, exists: true });
    expect(again.filter((s) => /password/i.test(s))).toEqual([]);
    expect(again.filter((s) => /^create role/i.test(s))).toEqual([]);
    const before = await snapshot(db);
    expect(before.role.rolpassword).toBeTruthy();
    await runAll(db, again);
    await runAll(db, again);
    expect(await snapshot(db)).toEqual(before);
  });

  it("readerState answers as any role, here the hub's own", async () => {
    expect(await as(db, OWNER, () => readerState(db))).toEqual({ schema: true, role: true, usable: true });
  });

  it("a password holding a quote or a backslash is escaped: it is set, and nothing else runs", async () => {
    // md5 for this session only, so the stored password can be checked against the one given.
    await db.exec("set password_encryption = 'md5'");
    try {
      for (const password of [
        "flour'; create table public.taken (a int); --",
        "yeast\\'; create table public.taken (a int); --",
      ]) {
        const statements = readerStatements({ owner: OWNER, password, exists: true });
        expect(statements.filter((s) => /password/i.test(s))).toHaveLength(1);
        await runAll(db, statements);
        const [{ rolpassword }] = await db.query("select rolpassword from pg_authid where rolname = $1", [
          READER,
        ]);
        expect(rolpassword).toBe(`md5${createHash("md5").update(`${password}${READER}`).digest("hex")}`);
        expect(await db.query("select to_regclass('public.taken') as t")).toEqual([{ t: null }]);
      }
    } finally {
      await db.exec("reset password_encryption");
    }
  });
});

describe("readerState", () => {
  // One PGlite for both cases (a boot is most of each); each drops what it made.
  /** @type {any} */
  let mem;
  beforeAll(async () => {
    mem = await connect("pglite:");
  });
  afterAll(async () => {
    await mem?.end();
  });
  const clear = () => mem.exec(`drop schema if exists ${READER} cascade; drop role if exists ${READER}`);

  it("no schema, the schema without the role, the role without the grant, and all three", async () => {
    try {
      expect(await readerState(mem)).toEqual({ schema: false, role: false, usable: false });
      expect(await schemaOwner(mem)).toBeNull();
      await mem.exec(`create schema ${READER}`);
      expect(await readerState(mem)).toEqual({ schema: true, role: false, usable: false });
      await mem.exec(`create role ${READER}`);
      expect(await readerState(mem)).toEqual({ schema: true, role: true, usable: false });
      await mem.exec(`grant usage on schema ${READER} to ${READER}`);
      expect(await readerState(mem)).toEqual({ schema: true, role: true, usable: true });
    } finally {
      await clear();
    }
  });

  it("the role alone, with no schema, is not usable", async () => {
    try {
      await mem.exec(`create role ${READER}`);
      expect(await readerState(mem)).toEqual({ schema: false, role: true, usable: false });
    } finally {
      await clear();
    }
  });
});

describe("readerStatements", () => {
  it("quotes the names as identifiers and refuses no owner", () => {
    const s = readerStatements({ owner: 'odd"owner' });
    expect(s[0]).toBe('create role "fleet_read" login');
    expect(s.at(-1)).toBe(
      'alter default privileges for role "odd""owner" in schema "fleet_read" grant select on tables to "fleet_read"',
    );
    expect(() => readerStatements({ owner: "" })).toThrow(/owner/);
  });
});
