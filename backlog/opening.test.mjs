// A backlog run's hub connection (opening.ts, RISA-5272): its own, ended by its close, or in a dispatcher's tick
// the tick's, left open. Needs the test Postgres, whose list of connections it reads. Names are fictional.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { loadConfig } from "../loops/config/config.ts";
import { heldHub } from "../loops/store/hub-worker.ts";
import { withHeldHub } from "../loops/store/tick-hub.ts";
import { FIXTURE_CONFIG } from "../loops/test-support/config-fixture.mjs";
import { hubBackends } from "../loops/test-support/hub-backends.ts";
import { freshHub } from "../loops/test-support/test-hub.ts";
import { scaledWait } from "../loops/test-support/test-limits.mjs";
import { testTempDir } from "../loops/test-support/test-temp.mjs";
import { opening } from "./opening.ts";

it.skipIf(!process.env.RISA_TEST_PG_URL)(
  "leaves a tick's connection open as it closes, and elsewhere ends its own",
  async () => {
    const root = testTempDir("backlog-opening-");
    const { url, drop } = await freshHub(join(root, "hub"));
    onTestFinished(drop);
    const path = join(root, "risa.json");
    const inbox = { repo: join(root, "store.git"), planning: true };
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")), inbox }));
    const here = fileURLToPath(new URL(".", import.meta.url));
    /** The hub's connections while a run is open, and after its close, which should leave LEFT. */
    const around = (/** @type {number} */ left) => {
      const o = opening(loadConfig({ path }), { env: { ...process.env, RISA_HUB_URL: url }, here });
      o.run().hub?.("backlog.state", { project: "orchard" });
      const during = hubBackends(url, 1);
      o.close();
      return { during, after: hubBackends(url, left) };
    };
    withHeldHub(heldHub, () => {
      const { during, after } = around(1);
      expect(during).toHaveLength(1);
      expect(after).toEqual(during);
    });
    const { during, after } = around(0);
    expect(during).toHaveLength(1);
    expect(after).toEqual([]);
  },
  scaledWait(60_000),
);
