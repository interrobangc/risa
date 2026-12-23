// The reads made in a caller's process (tick-read.ts), on a project on the hub: they start no
// process but git's, and a close-out's runs share what they find for the caller to send. What each
// gives is the command's own: blocked.test.mjs and loops/commands/backlog-front.test.mjs compare them.
import { createRequire, syncBuiltinESMExports } from "node:module";
import { expect, it, onTestFinished } from "vitest";
import { loadConfig } from "../loops/config/config.ts";
import { closeOut, prdRows, sliceRead, tickRead } from "./tick-read.ts";
import { entry, envOf, hubItems, put, side, useQueueFixture } from "./test-backlog-queue-fixture.mjs";

useQueueFixture("tick-read-");

/** The programs this process starts from now on, by name. */
function programs() {
  const cp = createRequire(import.meta.url)("node:child_process");
  /** @type {Set<string>} */
  const seen = new Set();
  for (const name of ["execFileSync", "spawnSync", "spawn", "execFile", "fork"]) {
    const real = cp[name];
    cp[name] = (/** @type {any[]} */ ...a) => {
      seen.add(name === "fork" ? "fork" : String(a[0]));
      return real(...a);
    };
    onTestFinished(() => {
      cp[name] = real;
      syncBuiltinESMExports();
    });
  }
  syncBuiltinESMExports();
  return seen;
}

it("starts no process but git, for every read and a sweep", () => {
  const env = envOf();
  const config = loadConfig({ path: side.config, env });
  const given = { env, planned: () => ["garden"], areas: () => null };
  put(side.queue, entry(["set", "B-2", "status=in-progress"]));
  put(side.queue, entry(["set", "B-1", "prd=gone"]));
  const seen = programs();

  const tick = tickRead(config, side.dir, { ...given, fetch: true, digest: true });
  expect(tick.rows.map((r) => [r.topic, r.state])).toContainEqual(["garden", "planned"]);
  expect(tick.items.map((i) => i.id)).toEqual(["B-1", "B-2", "B-3"]);
  expect(sliceRead(config, side.dir, "garden", given).items?.map((i) => i.id)).toEqual(["B-2", "B-3"]);
  expect(prdRows(config, side.dir, given).rows).toHaveLength(2);

  const close = closeOut(config, side.dir, given);
  try {
    expect(close.rows()).toHaveLength(2);
    expect(close.sweep("garden")).toEqual(["B-2"]);
    expect(close.items("garden").find((i) => i.id === "B-2")?.status).toBe("landed");
    // Found by each of the three runs, given once.
    expect(close.notices().map((n) => n.ids)).toEqual([["f2"]]);
    expect(close.notices()).toEqual([]);
  } finally {
    close.drop();
  }
  expect([...seen]).toEqual(["git"]);
  expect(hubItems().find((/** @type {any} */ i) => i.id === "B-2").status).toBe("landed");
});
