// The test Postgres's own list of a hub's connections, read in a child: a hub held in the test's process
// (loops/store/hub-worker.ts) answers while that process is blocked, and an async read there couldn't run meanwhile.
import { fileURLToPath } from "node:url";
import { runGroup } from "./test-temp.mjs";

const DB = fileURLToPath(new URL("../store/hub-db.ts", import.meta.url));
const CHILD = `const { connect } = await import(process.env.HUB_DB);
const db = await connect(process.env.RISA_TEST_PG_URL);
console.log(JSON.stringify(await db.query(process.env.SQL, [process.env.NAME])));
await db.end();`;

/** SELECT over the connections of the hub at URL now: each row's value. */
function rowsOf(url: string, select: string): unknown[] {
  const SQL = `select ${select} as v from pg_stat_activity where datname = $1 order by pid`;
  const env = { ...process.env, HUB_DB: DB, SQL, NAME: new URL(url).pathname.slice(1) };
  const r = runGroup(process.execPath, ["--input-type=module", "-e", CHILD], {
    encoding: "utf8",
    env,
    limit: 60,
  });
  if (r.status !== 0) throw new Error(`the test server's connections couldn't be read: ${r.stderr}`);
  return JSON.parse(r.stdout).map((row: { v: unknown }) => row.v);
}

/** The server processes of the hub's connections. */
export const hubBackends = (url: string): unknown[] => rowsOf(url, "pid");

/** The server closes every connection of the hub at URL. */
export const closeBackends = (url: string): void => void rowsOf(url, "pg_terminate_backend(pid)");
