// A migrated hub for a test file: a fresh database on the test Postgres (test-db.mjs) when
// RISA_TEST_PG_URL names one, else a `pglite:` folder. A hub call is a child process; on the
// test Postgres it costs about a tenth of opening a PGlite folder. The database is named
// risa_hub_test_p<pid>_…, outside test-db.mjs's worktree prefix (risa_test_), carrying the
// pid of the process that made it: `risa tidy` drops it once that process is gone, never
// while it is alive.
import { connect, migrate } from "../store/hub-db.mjs";
import { hubDbName } from "./test-db.mjs";

/**
 * A migrated hub (empty with `{ migrate: false }`): its URL, and `drop`, which removes its database (nothing for a PGlite
 * FOLDER, which goes with the test's temp folder). SERVER: the test Postgres's URL.
 */
export async function freshHub(
  folder: string,
  server: string = process.env.RISA_TEST_PG_URL ?? "",
  { migrate: doMigrate = true }: { migrate?: boolean } = {},
): Promise<{ url: string; drop: () => Promise<void> }> {
  let url = `pglite:${folder}`;
  let drop = async () => {};
  if (server) {
    const name = hubDbName(process.pid);
    const admin = await connect(server);
    try {
      await admin.query(`create database ${name}`);
    } finally {
      await admin.end();
    }
    drop = async () => {
      const db = await connect(server);
      try {
        await db.query(`drop database if exists ${name} with (force)`);
      } finally {
        await db.end();
      }
    };
    const u = new URL(server);
    u.pathname = `/${name}`;
    url = u.toString();
  }
  if (doMigrate) {
    const db = await connect(url);
    try {
      await migrate(db);
    } finally {
      await db.end();
    }
  }
  return { url, drop };
}
