// The state tender's round (state-tender.ts run) driving the turn publisher: called each connected
// round with the scanned rows and each project's checkout, and given the hub's operations; its throw
// logged once and the facts still sent. The machine, its repo and its session are fictional.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { connect } from "../store/hub-db.ts";
import { createReader } from "../../types/hub-read.mjs";
import { run } from "./state-tender.ts";
import { scanners } from "../commands/state-tender.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

/** A tender over one fictional repo with a live session record, on a fresh hub; its rounds and what it saw. */
async function tender(turns, { projectConfig = "" } = {}) {
  // No process is named so: the default scan of this machine's claude processes finds none, and is quick.
  vi.stubEnv("RISA_CLAUDE_BIN", "no-such-claude-for-the-test");
  onTestFinished(() => vi.unstubAllEnvs());
  const home = testTempDir("tender-turns-");
  const repo = join(home, "bakery");
  const sessions = join(repo, ".loops", ".sessions");
  mkdirSync(sessions, { recursive: true });
  writeFileSync(
    join(sessions, "oven.json"),
    JSON.stringify({
      pid: process.pid,
      kind: "loop",
      started: new Date(Date.now() - process.uptime() * 1000).toISOString(),
    }),
  );
  if (projectConfig) writeFileSync(join(repo, "risa.json"), projectConfig);
  mkdirSync(join(home, ".risa"));
  const config = join(home, "machine.json");
  writeFileSync(config, JSON.stringify({ repos: [{ path: repo }] }));
  const { url, drop } = await freshHub(testTempDir("tender-turns-hub-"));
  const db = await connect(url);
  onTestFinished(async () => {
    await db.end();
    await drop();
  });
  const env = {
    HOME: home,
    RISA_HUB_URL: url,
    RISA_HUB_CONNECT_SECS: process.env.RISA_HUB_CONNECT_SECS, // stretched for the load (RISA-5674)
    RISA_MACHINE_CONFIG: config,
    RISA_MACHINE_NAME: "galley",
  };
  const code = await run(
    { ...scanners(), turns, nightly: async () => {} },
    {
      env,
      connect: async () => ({ ...db, end: async () => {} }),
      sleep: async () => {},
      rounds: 2,
    },
  );
  const reader = createReader((text) => db.query(text));
  const log = readFileSync(join(home, ".risa", "state-tender.log"), "utf8");
  return { code, repo, reader, log };
}

it("calls the publisher each connected round with the scanned rows the project's checkout, and a way to the hub's operations", async () => {
  const publish = vi.fn(async ({ call }) => call("records.list", { kind: "tender" }));
  const { code, repo } = await tender(publish);
  expect(code).toBe(0);
  expect(publish).toHaveBeenCalledTimes(2);
  for (const [args] of publish.mock.calls) {
    expect(args.scanned.map(([project, rows]) => [project, rows.map((r) => r.name)])).toEqual([
      ["bakery", ["oven"]],
    ]);
    expect(args.repos.get("bakery")).toBe(repo);
    expect(args.machine).toBe("galley");
    expect(args.at).toBeLessThanOrEqual(Date.now());
    expect([...args.unread]).toEqual([]);
  }
  // The operation ran on the tender's own connection: its lasting row is there.
  const [{ value }] = publish.mock.results;
  expect((await value).map((/** @type {any} */ r) => r.key)).toEqual(["galley"]);
});

it("tells the publisher which repo's config failed to load", async () => {
  const publish = vi.fn(async () => ({ sent: 0, failed: 0 }));
  await tender(publish, { projectConfig: "{ torn" });
  expect(publish).toHaveBeenCalledTimes(2);
  for (const [args] of publish.mock.calls) expect([...args.unread]).toEqual(["bakery"]);
});

it("a publisher that throws runs both rounds, is logged once, and the facts still reach the hub", async () => {
  const publish = vi.fn(async () => {
    throw new Error("boom");
  });
  const { reader, log } = await tender(publish);
  expect(publish).toHaveBeenCalledTimes(2);
  expect(log.split("the turn publisher failed").length - 1).toBe(1);
  expect((await reader.session_records()).map((r) => r.key ?? r.name)).toContain("oven");
});
