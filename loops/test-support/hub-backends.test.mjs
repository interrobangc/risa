// hub-backends.ts against the test Postgres's own workers (RISA-6037): needs RISA_TEST_PG_URL.
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { connect } from "../store/hub-db.ts";
import { closeBackends, hubBackends } from "./hub-backends.ts";
import { freshHub } from "./test-hub.ts";
import { scaledWait } from "./test-limits.mjs";
import { testTempDir } from "./test-temp.mjs";

const SERVER = process.env.RISA_TEST_PG_URL ?? "";

/** How often a query is made that the server is to hand to a worker: with none free, it runs it itself. */
const TRIES = 5;

it.skipIf(!SERVER)(
  "a worker the server starts in the hub's database is no connection of the hub's",
  async () => {
    const hub = await freshHub(join(testTempDir("hub-backends-"), "hub"));
    onTestFinished(hub.drop);
    const server = await connect(SERVER);
    onTestFinished(() => server.end());
    const name = new URL(hub.url).pathname.slice(1);
    // Every query of the hub's goes to a worker where one is free; the setting's name differs by the server's version.
    const [{ setting }] = await server.query(
      "select name as setting from pg_settings where name in ('debug_parallel_query', 'force_parallel_mode')",
    );
    await server.query(`alter database ${name} set ${setting} = on`);
    const client = await connect(hub.url);
    onTestFinished(() => client.end());

    const kinds = async () =>
      (await server.query("select backend_type as k from pg_stat_activity where datname = $1", [name])).map(
        (r) => r.k,
      );
    /** How the client's query ended: its error, or null for one that ran to its end. */
    let ended;
    for (let left = TRIES; ; left--) {
      let over = false;
      ended = client.query("select pg_sleep(60)").then(
        () => null,
        (e) => e,
      );
      void ended.then(() => (over = true));
      let found = false;
      for (const end = Date.now() + scaledWait(4_000); !found && !over && Date.now() < end;)
        found = (await kinds()).includes("parallel worker");
      if (found) break;
      if (over) throw (await ended) ?? new Error("the hub's query ended before its time");
      if (left <= 1) throw new Error("the server had no worker free for the hub's query");
      await server.query("select pg_cancel_backend(pid) from pg_stat_activity where datname = $1", [name]);
      await ended;
    }
    expect(hubBackends(hub.url, 1)).toHaveLength(1);
    closeBackends(hub.url);
    expect(await ended).toMatchObject({ name: "HubDown", message: expect.stringContaining("dropped") });
    expect(hubBackends(hub.url, 0)).toEqual([]);
  },
  scaledWait(120_000),
);
