// freshHub (test-hub.ts) on the test Postgres when RISA_TEST_PG_URL names one, else on a
// `pglite:` folder in the test's temp folder: a hub made from a template holds the template's
// rows and is its own copy.
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { connect } from "../store/hub-db.mjs";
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
