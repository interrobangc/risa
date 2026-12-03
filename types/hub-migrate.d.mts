// A test hub database from an installed release (RISA-1937), for a project's tests:
// `import { migrate } from "<the link>/hub-migrate.mjs"`, then `await migrate(query, { exec })`
// with its own client (PGlite's `query` and `exec`, or postgres.js's `sql.unsafe` alone).

/** Runs one statement (with PARAMS) or, with none, a script; resolves to rows or `{ rows }`. */
export type MigrateQuery = (
  text: string,
  params?: readonly unknown[],
) => PromiseLike<readonly unknown[] | { rows: readonly unknown[] }>;

/** The options of `migrate`. */
export interface MigrateOptions {
  exec?: (text: string) => PromiseLike<unknown>; // runs a script of several statements
  dir?: string; // the migrations' folder; the release's db/migrations by default
}

/** The release's db/migrations folder. */
export const MIGRATIONS_DIR: string;

/** The migration files in DIR, in number order. */
export function migrationFiles(dir?: string): { n: number; name: string; file: string }[];

/** Apply the pending migrations; resolves to the file names applied, in order. */
export function migrate(query: MigrateQuery, options?: MigrateOptions): Promise<string[]>;
