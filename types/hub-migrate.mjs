// A test hub database from an installed release (RISA-1937): a project's fast test tier
// (an in-memory PGlite, say) calls `migrate(query, { exec })` to give it the hub's schema,
// with no driver of the release's own (a release installs no PGlite, so `risa db migrate
// --db pglite:<dir>` refuses). It applies the release's db/migrations/NNN-<name>.sql files
// in number order (the order loops/store/hub-db.mjs's `migrate` uses; a test pins the two
// together), skipping those `schema_migrations` already records and recording each one it
// applies. No pins, no contract check, no advisory lock: a test database has one user.
//
// The client is injected: `query(text, params?)` resolves to rows or to `{ rows }` (PGlite's
// `query`, postgres.js's `sql.unsafe`), and `exec(text)` runs a script of several statements
// (PGlite's `exec`); with no exec, `query` runs the script whole, as postgres.js's simple
// protocol does with no params. Each file runs as one script with its record appended, so
// the file and its row commit together (a multi-statement script is one implicit
// transaction). It imports `node:` built-ins only, and finds db/migrations from its own real
// path: `.risa-types` links to the release's types/ folder, so ../db/migrations of the
// resolved file.
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The release's migration files' folder, beside the real types/ folder. */
export const MIGRATIONS_DIR = join(
  dirname(realpathSync(fileURLToPath(import.meta.url))),
  "..",
  "db",
  "migrations",
);

const FILE = /^(\d+)-(.+)\.sql$/;

/** The rows of a query's result, an array or `{ rows }`. @param {any} got @returns {any[]} */
const rowsOf = (got) => (Array.isArray(got) ? got : (got?.rows ?? []));

/**
 * The migration files in DIR, in number order: { n, name, file }.
 * @param {string} [dir]
 * @returns {{ n: number, name: string, file: string }[]}
 */
export function migrationFiles(dir = MIGRATIONS_DIR) {
  const files = readdirSync(dir)
    .map((file) => ({ file, m: file.match(FILE) }))
    .filter(({ m }) => m)
    .map(({ file, m }) => ({
      n: Number(/** @type {RegExpMatchArray} */ (m)[1]),
      name: /** @type {RegExpMatchArray} */ (m)[2],
      file,
    }))
    .sort((a, b) => a.n - b.n);
  for (let i = 1; i < files.length; i++)
    if (files[i].n === files[i - 1].n)
      throw new Error(`two migrations numbered ${files[i].n}: ${files[i - 1].file}, ${files[i].file}`);
  return files;
}

/**
 * Apply the release's pending migrations through QUERY (and EXEC for the scripts);
 * resolves to the file names applied, in order. A failing file throws, naming it; the
 * earlier ones stay.
 * @param {import("./hub-migrate.mjs").MigrateQuery} query
 * @param {import("./hub-migrate.mjs").MigrateOptions} [options]
 * @returns {Promise<string[]>}
 */
export async function migrate(query, { exec, dir = MIGRATIONS_DIR } = {}) {
  const run = exec ?? ((/** @type {string} */ text) => query(text));
  const done = new Set();
  const [{ t }] = rowsOf(await query("select to_regclass('schema_migrations') is not null as t"));
  if (t) for (const r of rowsOf(await query("select n from schema_migrations"))) done.add(Number(r.n));
  const applied = [];
  for (const f of migrationFiles(dir)) {
    if (done.has(f.n)) continue;
    const sql = readFileSync(join(dir, f.file), "utf8");
    const record = `insert into schema_migrations (n, name) values (${f.n}, '${f.name.replaceAll("'", "''")}');`;
    try {
      await run(`${sql}\n;\n${record}\n`);
    } catch (e) {
      throw Object.assign(
        new Error(`migration ${f.file} failed: ${/** @type {Error} */ (e).message}`, { cause: e }),
        {
          file: f.file,
        },
      );
    }
    applied.push(f.file);
  }
  return applied;
}
