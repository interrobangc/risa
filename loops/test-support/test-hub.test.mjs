// freshHub (test-hub.ts) on the test Postgres when RISA_TEST_PG_URL names one, else on a
// `pglite:` folder in the test's temp folder: a hub made from a template holds the template's
// rows and is its own copy.
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { connect, HubDown } from "../store/hub-db.ts";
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

it.skipIf(!process.env.RISA_TEST_PG_URL)(
  "a drop the server doesn't answer says so and fails nothing; any other failure is thrown (RISA-4997)",
  async () => {
    /** @type {string[]} */
    const lines = [];
    /** @type {Error} */
    let failure = new HubDown(
      "the hub at postgres://bakery doesn't answer: write CONNECT_TIMEOUT 127.0.0.1:5438",
    );
    const hub = await freshHub(join(root, "unanswered"), undefined, {
      migrate: false,
      log: (line) => lines.push(line),
      open: (url, opts) => (failure ? Promise.reject(failure) : connect(url, opts)),
    });
    const name = new URL(hub.url).pathname.slice(1);
    await hub.drop();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(name);
    expect(lines[0]).toContain("risa tidy");
    failure = new HubDown("the hub at postgres://bakery didn't answer: the call took over 60 s");
    await hub.drop();
    expect(lines).toHaveLength(2);
    failure = new Error("permission denied to drop database");
    await expect(hub.drop()).rejects.toThrow("permission denied");
    // A server that is down, not slow, still fails the clean-up.
    failure = new HubDown("the hub at postgres://bakery doesn't answer: connect ECONNREFUSED 127.0.0.1:5438");
    await expect(hub.drop()).rejects.toThrow("ECONNREFUSED");
    // The real drop: the database is gone, and nothing more is said.
    failure = /** @type {any} */ (null);
    await hub.drop();
    expect(lines).toHaveLength(2);
    const left = await on(
      process.env.RISA_TEST_PG_URL ?? "",
      `select 1 from pg_database where datname = '${name}'`,
    );
    expect(left).toEqual([]);
  },
);
