// A migrated hub for a test file: a fresh database on the test Postgres (test-db.mjs) when
// RISA_TEST_PG_URL names one, else a `pglite:` folder. A hub call is a child process; on the
// test Postgres it costs about a tenth of opening a PGlite folder. The database is named
// under test-db.mjs's prefix (risa_test_hub_…), so a killed run's leftover is one of
// `test-db.mjs orphans`, which `risa tidy` drops.
import { randomBytes } from "node:crypto";
import { connect, migrate } from "./hub-db.mjs";
import { PREFIX } from "./test-db.mjs";

/**
 * A migrated hub: its URL, and `drop`, which removes its database (nothing for a PGlite
 * FOLDER, which goes with the test's temp folder). SERVER: the test Postgres's URL.
 */
export async function freshHub(
  folder: string,
  server: string = process.env.RISA_TEST_PG_URL ?? "",
): Promise<{ url: string; drop: () => Promise<void> }> {
  let url = `pglite:${folder}`;
  let drop = async () => {};
  if (server) {
    const name = `${PREFIX}hub_${randomBytes(6).toString("hex")}`;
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
  const db = await connect(url);
  try {
    await migrate(db);
  } finally {
    await db.end();
  }
  return { url, drop };
}
