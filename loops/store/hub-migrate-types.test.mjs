// The test hub migrator (types/hub-migrate.mjs, RISA-1937): on a fresh in-memory PGlite,
// `migrate` with PGlite's own `query` and `exec` applies every release migration and
// records each, applies none a second time, and leaves the same tables and views as
// hub-db.mjs's `migrate`; its file order is hub-db's; it imports `node:` built-ins only
// (a release installs no driver for it).
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, describe, expect, it } from "vitest";
import { migrate, migrationFiles } from "../../types/hub-migrate.mjs";
import { migrate as hubMigrate, migrationFiles as hubFiles } from "./hub-db.mjs";

const SOURCE = new URL("../../types/hub-migrate.mjs", import.meta.url);
const RELATIONS = `select table_schema || '.' || table_name || ':' || table_type as r
  from information_schema.tables where table_schema not in ('pg_catalog', 'information_schema') order by 1`;

/** @type {PGlite[]} */
const open = [];
afterAll(async () => {
  for (const pg of open) await pg.close();
});

/** A fresh in-memory PGlite, closed after the file. */
async function fresh() {
  const pg = await PGlite.create();
  open.push(pg);
  return pg;
}

/** RELATIONS on PG, as strings. @param {PGlite} pg */
const relations = async (pg) => (await pg.query(RELATIONS)).rows.map((/** @type {any} */ x) => x.r);

describe("types/hub-migrate.mjs", () => {
  it("applies every migration once, recording each, with hub-db's tables", async () => {
    const pg = await fresh();
    const query = (/** @type {string} */ text, /** @type {any[]} */ params) => pg.query(text, params);
    const exec = (/** @type {string} */ text) => pg.exec(text);
    const files = hubFiles().map((f) => f.file);
    expect(files.length).toBeGreaterThan(1);

    expect(await migrate(query, { exec })).toEqual(files);
    const recorded = (await pg.query("select n, name from schema_migrations order by n")).rows;
    expect(recorded).toEqual(hubFiles().map((f) => ({ n: f.n, name: f.name })));
    expect(await migrate(query, { exec })).toEqual([]);

    const other = await fresh();
    const face = (/** @type {any} */ s) => ({
      query: async (/** @type {string} */ text, params = []) => (await s.query(text, params)).rows,
      exec: async (/** @type {string} */ script) => void (await s.exec(script)),
    });
    await hubMigrate({
      ...face(other),
      tx: (/** @type {any} */ fn) => other.transaction((t) => fn(face(t))),
    });
    expect(await relations(pg)).toEqual(await relations(other));
  });

  it("orders the files as hub-db.mjs does", () => {
    expect(migrationFiles().map((f) => f.file)).toEqual(hubFiles().map((f) => f.file));
  });

  it("imports node: built-ins only", () => {
    const text = readFileSync(SOURCE, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    const specifiers = [...text.matchAll(/^\s*(?:import|export)\b[^"'`;]*?from\s*["']([^"']+)["']/gm)].map(
      (m) => m[1],
    );
    expect(specifiers.length).toBeGreaterThan(0);
    expect(specifiers.filter((s) => !s.startsWith("node:"))).toEqual([]);
    expect(text).not.toMatch(/\bimport\s*\(/);
  });
});
