// freshHub (test-hub.ts) on the test Postgres when RISA_TEST_PG_URL names one, else on a
// `pglite:` folder in the test's temp folder: a hub made from a template holds the template's
// rows and is its own copy.
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { connect, HubDown, migrationFiles } from "../store/hub-db.ts";
import { freshHub } from "./test-hub.ts";
import { removeTemp, tempDir } from "./test-temp.mjs";

const root = tempDir("test-hub-");
/** @type {(() => Promise<void>)[]} */
const drops = [];
afterAll(async () => {
  for (const drop of drops) await drop();
  removeTemp(root);
});

/** SQL on the hub at URL, its connection closed after. */
async function on(/** @type {string} */ url, /** @type {string} */ sql) {
  const db = await connect(url);
  try {
    return await db.query(sql);
  } finally {
    await db.end();
  }
}

it("makes a hub from a template: the template's rows, in a copy of its own", async () => {
  const template = await freshHub(join(root, "template"), undefined, { migrate: false });
  drops.push(template.drop);
  await on(template.url, "create table loaves (name text)");
  await on(template.url, "insert into loaves values ('rye')");
  const copy = await freshHub(join(root, "copy"), undefined, { template: template.url });
  drops.push(copy.drop);
  expect(copy.url).not.toBe(template.url);
  await on(copy.url, "insert into loaves values ('spelt')");
  const names = async (/** @type {string} */ url) =>
    (await on(url, "select name from loaves order by name")).map((/** @type {any} */ r) => r.name);
  expect(await names(copy.url)).toEqual(["rye", "spelt"]);
  expect(await names(template.url)).toEqual(["rye"]);
});

/** The hub's error for the driver's CODE, as hub-db.ts throws it. */
const late = (/** @type {string} */ code) =>
  new HubDown(`the hub at postgres://bakery failed: ${code}`, {
    cause: Object.assign(new Error(code), { code }),
  });

it("a set-up the server doesn't answer is tried again, three times in all; a refused one isn't (RISA-4997)", async () => {
  /** @type {string[]} */
  const lines = [];
  /** A hub whose first connects fail with CODES. */
  const hubAfter = (/** @type {string[]} */ ...codes) =>
    freshHub(join(root, `late-${codes.length}`), undefined, {
      log: (line) => lines.push(line),
      open: (url, opts) => {
        const code = codes.shift();
        return code ? Promise.reject(late(code)) : connect(url, opts);
      },
    });
  const hub = await hubAfter("CONNECT_TIMEOUT", "QUERY_TIMEOUT");
  drops.push(hub.drop);
  expect(lines).toHaveLength(2);
  expect(await on(hub.url, "select 1 as one")).toEqual([{ one: 1 }]);
  const always = Array(4).fill("CONNECT_TIMEOUT");
  await expect(hubAfter(...always)).rejects.toThrow("bakery");
  expect(lines).toHaveLength(4);
  await expect(hubAfter("ECONNREFUSED")).rejects.toThrow("bakery");
  expect(lines).toHaveLength(4);
});

it("a migration the server doesn't answer part-way is tried again; one that fails for another reason isn't, and its database is dropped (RISA-5417)", async () => {
  /** A hub on a server in memory (no real one: under load each database costs seconds) whose second migration fails with FAILURE once. */
  const hubFailing = async (/** @type {Error} */ failure) => {
    const seen = {
      /** @type {string[]} */ lines: [],
      /** @type {number[]} */ applied: [],
      /** @type {string[]} */ databases: [],
    };
    let txs = 0;
    const query = async (/** @type {string} */ sql, /** @type {any[]} */ params = []) => {
      const [, act, name] = sql.match(/^(create|drop) database (?:if exists )?(\w+)/) ?? [];
      if (act === "create") seen.databases.push(name);
      if (act === "drop") seen.databases = seen.databases.filter((d) => d !== name);
      if (sql.startsWith("insert into schema_migrations")) seen.applied.push(params[0]);
      if (sql.includes("to_regclass")) return [{ t: seen.applied.length > 0 }];
      if (sql.includes("max(n)")) return [{ n: Math.max(0, ...seen.applied) }];
      return sql === "select n from schema_migrations" ? seen.applied.map((n) => ({ n })) : [];
    };
    const db = {
      query,
      exec: async () => {},
      tx: async (/** @type {(t: any) => Promise<any>} */ fn) => {
        if (++txs === 2) throw failure;
        return fn({ query, exec: async () => {} });
      },
      end: async () => {},
    };
    const made = freshHub(join(root, "unused"), "postgres://bakery/fleet", {
      log: (line) => seen.lines.push(line),
      open: async () => /** @type {any} */ (db),
    });
    const error = await made.then(
      () => "",
      (e) => String(e.message),
    );
    return { ...seen, error };
  };
  const slow = await hubFailing(late("QUERY_TIMEOUT"));
  expect(slow.error).toBe("");
  expect(slow.lines).toHaveLength(1);
  expect(slow.lines[0]).toContain("migration 002");
  expect(slow.applied).toEqual(migrationFiles().map((f) => f.n));
  expect(slow.databases).toHaveLength(1);
  for (const failure of [late("ECONNREFUSED"), new Error("syntax error")]) {
    const failed = await hubFailing(failure);
    expect(failed.error).toContain("migration 002");
    expect(failed).toMatchObject({ lines: [], applied: [1], databases: [] });
  }
});

it.skipIf(!process.env.RISA_TEST_PG_URL)(
  "a drop the server doesn't answer says so and fails nothing; any other failure is thrown (RISA-4997)",
  async () => {
    /** @type {string[]} */
    const lines = [];
    let failure = /** @type {any} */ (null);
    const hub = await freshHub(join(root, "unanswered"), undefined, {
      migrate: false,
      log: (line) => lines.push(line),
      open: (url, opts) => (failure ? Promise.reject(failure) : connect(url, opts)),
    });
    const name = new URL(hub.url).pathname.slice(1);
    failure = late("CONNECT_TIMEOUT");
    await hub.drop();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(name);
    expect(lines[0]).toContain("risa tidy");
    failure = late("QUERY_TIMEOUT");
    await hub.drop();
    expect(lines).toHaveLength(2);
    failure = new Error("permission denied to drop database");
    await expect(hub.drop()).rejects.toThrow("permission denied");
    // A server that is down, not slow, still fails the clean-up.
    failure = late("ECONNREFUSED");
    await expect(hub.drop()).rejects.toThrow("ECONNREFUSED");
    // The real drop: the database is gone, and nothing more is said.
    failure = null;
    await hub.drop();
    expect(lines).toHaveLength(2);
    const left = await on(
      process.env.RISA_TEST_PG_URL ?? "",
      `select 1 from pg_database where datname = '${name}'`,
    );
    expect(left).toEqual([]);
  },
);
