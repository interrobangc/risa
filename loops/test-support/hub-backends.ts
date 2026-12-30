// The test Postgres's own list of a hub's connections, read in a child: a hub held in the test's process
// (loops/store/hub-worker.ts) answers while that process is blocked, and an async read there couldn't run meanwhile.
import { fileURLToPath } from "node:url";
import { scaledWait } from "./test-limits.mjs";
import { runGroup } from "./test-temp.mjs";

const DB = fileURLToPath(new URL("../store/hub-db.ts", import.meta.url));
const CHILD = `const { connect } = await import(process.env.HUB_DB);
const db = await connect(process.env.RISA_TEST_PG_URL);
const { SQL, NAME, MOST, WAIT_MS } = process.env;
const read = () => db.query(SQL, [NAME]);
let rows = await read();
for (const end = Date.now() + Number(WAIT_MS); rows.length > Number(MOST) && Date.now() < end; rows = await read())
  await new Promise((r) => setTimeout(r, 50));
console.log(JSON.stringify(rows));
await db.end();`;

/** SELECT over the connections of the hub at URL: each row's value, once at most MOST are left or a while has passed. */
function rowsOf(url: string, select: string, most = Infinity): unknown[] {
  // A client's only: the server's own workers (autovacuum's) come and go in any database (RISA-6037).
  const SQL = `select ${select} as v from pg_stat_activity
    where datname = $1 and backend_type = 'client backend' order by pid`;
  const env = {
    ...process.env,
    HUB_DB: DB,
    WAIT_MS: `${scaledWait(10_000)}`,
    SQL,
    NAME: new URL(url).pathname.slice(1),
    MOST: `${most}`,
  };
  const r = runGroup(process.execPath, ["--input-type=module", "-e", CHILD], {
    encoding: "utf8",
    env,
    limit: 60,
  });
  if (r.status !== 0) throw new Error(`the test server's connections couldn't be read: ${r.stderr}`);
  return JSON.parse(r.stdout).map((row: { v: unknown }) => row.v);
}

/**
 * The server processes of the hub's connections, of which the caller expects at most MOST: the server lists a
 * connection a moment after its client closed it, so more are looked at again, and given if they stay.
 */
export const hubBackends = (url: string, most: number): unknown[] => rowsOf(url, "pid", most);

/**
 * The server closes every connection of the hub at URL, each process gone before this returns: only signalled, one
 * could still take the caller's next call and drop it.
 */
export function closeBackends(url: string): void {
  const told = rowsOf(url, `json_build_array(pid, pg_terminate_backend(pid, ${scaledWait(10_000)}))`);
  // False is one that outlived the wait, or one that had ended by itself before its signal: the server's list tells.
  const doubted = (told as [number, boolean][]).filter(([, gone]) => !gone).map(([pid]) => pid);
  if (!doubted.length) return;
  const open = hubBackends(url, 0).filter((pid) => doubted.includes(pid as number));
  if (open.length)
    throw new Error(`a connection the test closed is still open on the server: ${open.join(", ")}`);
}
