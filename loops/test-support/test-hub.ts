// A migrated hub for a test file: a fresh database on the test Postgres (test-db.mjs) when
// RISA_TEST_PG_URL names one, else a `pglite:` folder. A hub call is a child process; on the
// test Postgres it costs about a tenth of opening a PGlite folder. The database is named
// risa_hub_test_p<pid>_…, outside test-db.mjs's worktree prefix (risa_test_), carrying the
// pid of the process that made it: `risa tidy` drops it once that process is gone, never
// while it is alive.
import { cpSync, rmSync } from "node:fs";
import { connect, migrate } from "../store/hub-db.ts";
import { hubDbName } from "./test-db.mjs";

/** Whether E is the hub's connect or query timing out (HubDown's words), never a refused or dropped connection. */
const unanswered = (e: unknown) =>
  (e as Error)?.name === "HubDown" && /CONNECT_TIMEOUT|took over \d+ s/.test(String((e as Error)?.message));

/**
 * A migrated hub (empty with `{ migrate: false }`): its URL, and `drop`, which removes its database (nothing for a PGlite
 * FOLDER, which goes with the test's temp folder). SERVER: the test Postgres's URL. TEMPLATE: an earlier hub's URL
 * (on the same SERVER, closed), copied as it stands instead of migrated: `create database … template` on the server,
 * its folder copied to FOLDER (replacing it) for PGlite. A `drop` the server doesn't answer (a connect or the
 * query timing out under load) says so through LOG and returns: `risa tidy` drops the database later. OPEN (tests' seam) is the drop's connect.
 */
export async function freshHub(
  folder: string,
  server: string = process.env.RISA_TEST_PG_URL ?? "",
  {
    migrate: doMigrate = true,
    template = "",
    log = (line) => console.error(line),
    open = connect,
  }: { migrate?: boolean; template?: string; log?: (line: string) => void; open?: typeof connect } = {},
): Promise<{ url: string; drop: () => Promise<void> }> {
  let url = `pglite:${folder}`;
  let drop = async () => {};
  if (server) {
    const name = hubDbName(process.pid);
    const from = template ? ` template ${new URL(template).pathname.slice(1)}` : "";
    const admin = await connect(server);
    try {
      await admin.query(`create database ${name}${from}`);
    } finally {
      await admin.end();
    }
    drop = async () => {
      try {
        const db = await open(server);
        try {
          await db.query(`drop database if exists ${name} with (force)`);
        } finally {
          await db.end();
        }
      } catch (e) {
        // fallback: a clean-up the loaded server didn't answer fails no test whose assertions
        // passed (RISA-4997); the database carries this process's pid, and `risa tidy` drops it.
        if (!unanswered(e)) throw e;
        log(`${name} is left for risa tidy: ${(e as Error).message}`);
      }
    };
    const u = new URL(server);
    u.pathname = `/${name}`;
    url = u.toString();
  } else if (template) {
    rmSync(folder, { recursive: true, force: true });
    cpSync(template.slice("pglite:".length), folder, { recursive: true });
  }
  if (doMigrate && !template) {
    // A PGlite folder loads the run's migrated dump instead of a fresh boot (RISA-4398).
    const db = await connect(url, { cache: true });
    try {
      await migrate(db);
    } finally {
      await db.end();
    }
  }
  return { url, drop };
}
