// hub-backends.ts against the test Postgres's own workers (RISA-6037): needs RISA_TEST_PG_URL.
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { connect } from "../store/hub-db.ts";
import { closeBackends, hubBackends } from "./hub-backends.ts";
import { freshHub } from "./test-hub.ts";
import { scaledWait } from "./test-limits.mjs";
import { testTempDir } from "./test-temp.mjs";

const SERVER = process.env.RISA_TEST_PG_URL ?? "";

it.skipIf(!SERVER)(
  "a worker the server starts in the hub's database is no connection of the hub's",
  async () => {
    const hub = await freshHub(join(testTempDir("hub-backends-"), "hub"));
    onTestFinished(hub.drop);
    const server = await connect(SERVER);
    onTestFinished(() => server.end());
    const client = await connect(hub.url);
    // A query the server hands to a worker of its own; the setting's name differs by its version.
    const ended = client
      .tx(async (t) => {
        await t.query(
          "select set_config(name, 'on', true) from pg_settings where name in ('debug_parallel_query', 'force_parallel_mode')",
        );
        await t.query("select pg_sleep(60)");
      })
      .then(
        () => "slept",
        () => "closed",
      );
    const name = new URL(hub.url).pathname.slice(1);
    const kinds = async () =>
      (await server.query("select backend_type as k from pg_stat_activity where datname = $1", [name])).map(
        (r) => r.k,
      );
    await expect
      .poll(kinds, { timeout: scaledWait(20_000) })
      .toEqual(expect.arrayContaining(["client backend", "parallel worker"]));
    expect(hubBackends(hub.url, 1)).toHaveLength(1);
    closeBackends(hub.url);
    expect(await ended).toBe("closed");
    expect(hubBackends(hub.url, 0)).toEqual([]);
    await client.end();
  },
  scaledWait(120_000),
);
