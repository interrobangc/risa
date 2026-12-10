// The state tender (state-tender.mjs): its step as a pure function, its lock, and its loop
// with an injected collect and connect on one migrated in-memory PGlite for the file. The
// machine, its home and its facts are fictional; no real hub or tender is reached.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HubDown, connect, migrate } from "./store/hub-db.mjs";
import { FACTS_SCHEMA, listFacts } from "./fleet/state-facts.ts";
import {
  BACKOFF_MAX_SEC,
  LOCK_FILE,
  LOG_FILE,
  PUBLISH_SEC,
  SCAN_SEC,
  TTL_SEC,
  lockHolder,
  run,
  takeLock,
  tenderFacts,
  tenderStep,
} from "./state-tender.mjs";
import { testTempDir } from "./test-support/test-temp.mjs";

const T0 = Date.parse("2026-12-01T09:00:00.000Z");
const sec = (n) => T0 + n * 1000;

const TENDER = {
  kind: "tender",
  key: "tender",
  fact: { release: "0.9.0", pid: 4101, startedAt: null, scanSec: 5 },
};
const SESSION = (state) => ({
  kind: "session",
  key: "4207",
  fact: {
    pid: 4207,
    startedAt: null,
    account: "pastry",
    project: "bakery",
    name: "ovens",
    kind: "loop",
    topic: "sourdough",
    dir: "/home/baker/bakery",
    state,
    since: null,
    risa: true,
  },
});
const FACTS = [TENDER, SESSION("busy")];

/** Steps from STATE over INPUTS; the actions and lines. */
function steps(inputs, state = {}) {
  const out = [];
  for (const input of inputs) {
    const r = tenderStep(state, input);
    state = r.state;
    out.push(r);
  }
  return { out, state };
}

describe("tenderStep", () => {
  const up = (n, facts = FACTS) => ({ now: sec(n), facts, connected: true, schema: FACTS_SCHEMA });

  it("publishes first facts at once, waits while unchanged, publishes a change, and again after PUBLISH_SEC", () => {
    const { out } = steps([
      up(0),
      up(SCAN_SEC),
      up(2 * SCAN_SEC, [SESSION("busy"), TENDER]),
      up(3 * SCAN_SEC, [TENDER, SESSION("idle")]),
      up(3 * SCAN_SEC + PUBLISH_SEC - 1, [TENDER, SESSION("idle")]),
      up(3 * SCAN_SEC + PUBLISH_SEC, [TENDER, SESSION("idle")]),
    ]);
    expect(out.map((r) => r.action)).toEqual(["publish", "wait", "wait", "publish", "wait", "publish"]);
    expect(out.map((r) => r.line).filter(Boolean)).toHaveLength(1);
    expect(out[0].line).toMatch(/publishing/);
  });

  it("not connected, asks to connect, then waits out a backoff doubling to BACKOFF_MAX_SEC; a publish resets it", () => {
    let state = {};
    const connects = [];
    const lines = [];
    for (let n = 0; n <= 300; n++) {
      const r = tenderStep(state, { now: sec(n), facts: FACTS, connected: false });
      state = r.state;
      if (r.action === "connect") connects.push(n);
      if (r.line) lines.push(r.line);
    }
    expect(connects).toEqual([0, 5, 15, 35, 75, 135, 195, 255]);
    const gaps = connects.slice(1).map((n, i) => n - connects[i]);
    expect(Math.max(...gaps)).toBe(BACKOFF_MAX_SEC);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/hub is down/);
    // Connected again: publish, with the line, and the backoff starts over.
    const back = tenderStep(state, up(301));
    expect(back.action).toBe("publish");
    expect(back.line).toMatch(/publishing/);
    const lost = steps(
      [
        { now: sec(302), facts: FACTS, connected: false },
        { now: sec(303), facts: FACTS, connected: false },
        { now: sec(302 + SCAN_SEC), facts: FACTS, connected: false },
      ],
      back.state,
    );
    expect(lost.out.map((r) => r.action)).toEqual(["connect", "wait", "connect"]);
    expect(lost.out.map((r) => r.line).filter(Boolean)).toHaveLength(1);
  });

  it("with a schema one below FACTS_SCHEMA, never publishes and says the hub is old once", () => {
    const old = (n) => ({ now: sec(n), facts: FACTS, connected: true, schema: FACTS_SCHEMA - 1 });
    const { out, state } = steps([old(0), old(5), old(30), old(60)]);
    expect(out.map((r) => r.action)).toEqual(["wait", "wait", "wait", "wait"]);
    const lines = out.map((r) => r.line).filter(Boolean);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/migrate/);
    // Migrated: it publishes at once.
    expect(tenderStep(state, up(65)).action).toBe("publish");
  });

  it("with no facts yet, waits", () => {
    expect(tenderStep({}, up(0, null)).action).toBe("wait");
  });
});

describe("tenderFacts", () => {
  it("is the tender fact, then one per session and account, keyed by pid and name", () => {
    const home = testTempDir("state-tender-home-");
    const session = SESSION("busy").fact;
    const account = { name: "pastry", sessions: 1 };
    const facts = tenderFacts({
      env: { HOME: home },
      machine: { path: join(home, "machine.json"), repos: [] },
      now: T0,
      pid: 4101,
      startedAt: "2026-12-01T08:00:00.000Z",
      sessions: () => [session],
      accounts: ({ sessions }) => (expect(sessions).toEqual([session]), [account]),
    });
    expect(facts.map((f) => [f.kind, f.key])).toEqual([
      ["tender", "tender"],
      ["session", "4207"],
      ["account", "pastry"],
    ]);
    expect(facts[0].fact).toEqual({
      release: JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version,
      pid: 4101,
      startedAt: "2026-12-01T08:00:00.000Z",
      scanSec: SCAN_SEC,
    });
  });
});

describe("takeLock", () => {
  it("refuses while the holder's pid is alive, takes over a dead one's", () => {
    const dir = testTempDir("state-tender-lock-");
    const lock = join(dir, LOCK_FILE);
    expect(takeLock(lock, { release: "0.9.0", pid: process.pid, now: T0 })).toBe(true);
    expect(lockHolder(lock)).toEqual({
      pid: process.pid,
      release: "0.9.0",
      startedAt: new Date(T0).toISOString(),
    });
    expect(takeLock(lock, { release: "0.9.1", pid: process.pid + 1_000_000 })).toBe(false);
    const dead = spawnSync(process.execPath, ["-e", ""]).pid;
    writeFileSync(lock, JSON.stringify({ pid: dead, release: "0.8.0", startedAt: null }));
    expect(lockHolder(lock)).toBeNull();
    expect(takeLock(lock, { release: "0.9.1", pid: process.pid })).toBe(true);
    expect(lockHolder(lock)?.release).toBe("0.9.1");
  });
});

describe("run", () => {
  /** @type {any} */
  let db;
  beforeAll(async () => {
    db = await connect("pglite:");
    await migrate(db);
  });
  afterAll(async () => {
    await db?.end();
  });

  /** The shared database, its end a no-op so run's close leaves it open. */
  const shared = async () => ({ ...db, end: async () => {} });
  /** A fictional machine's env: its own home, the hub URL set, no machine config. */
  const envFor = (home, url = "pglite:") => ({
    HOME: home,
    RISA_HUB_URL: url,
    RISA_MACHINE_CONFIG: "",
    RISA_MACHINE_NAME: "galley",
  });

  it("with no hub URL takes no lock and returns 0", async () => {
    const home = testTempDir("state-tender-run-");
    let collected = 0;
    const code = await run({ env: envFor(home, ""), once: true, collect: () => (collected++, FACTS) });
    expect(code).toBe(0);
    expect(collected).toBe(0);
    expect(existsSync(join(home, ".risa", LOCK_FILE))).toBe(false);
    expect(readFileSync(join(home, ".risa", LOG_FILE), "utf8")).toMatch(/no hub URL/);
  });

  it("once, leaves the collected facts in facts.list under the machine's name, expiring TTL_SEC after seen", async () => {
    const home = testTempDir("state-tender-run-");
    const code = await run({ env: envFor(home), connect: shared, once: true, collect: () => FACTS });
    expect(code).toBe(0);
    const { ready, rows } = await listFacts(db, { machine: "galley" });
    expect(ready).toBe(true);
    expect(rows.map((r) => [r.kind, r.key, r.fact])).toEqual([
      ["session", "4207", SESSION("busy").fact],
      ["tender", "tender", TENDER.fact],
    ]);
    for (const r of rows) expect(Date.parse(r.expiresAt) - Date.parse(r.seenAt)).toBe(TTL_SEC * 1000);
    expect(existsSync(join(home, ".risa", LOCK_FILE))).toBe(false);
  });

  it("with the hub down publishes nothing, doesn't throw, and publishes once connect succeeds", async () => {
    const home = testTempDir("state-tender-run-");
    const machine = "scullery";
    let clock = T0;
    let tries = 0;
    let published = null;
    const connectSome = async () => {
      tries++;
      if (tries < 3) throw new HubDown("no answer from the fictional hub");
      return shared();
    };
    const env = { ...envFor(home), RISA_MACHINE_NAME: machine };
    await run({
      env,
      connect: connectSome,
      now: () => clock,
      collect: () => FACTS,
      rounds: 8,
      sleep: async (ms) => {
        clock += ms;
        if (published === null && tries < 3) expect((await listFacts(db, { machine })).rows).toEqual([]);
        if (tries >= 3 && published === null) published = (await listFacts(db, { machine })).rows.length;
      },
    });
    expect(tries).toBe(3);
    expect(published).toBe(2);
    const log = readFileSync(join(home, ".risa", LOG_FILE), "utf8");
    expect(log.match(/hub is down/g)).toHaveLength(1);
    expect(log).toMatch(/no answer from the fictional hub/);
    expect(log).toMatch(/publishing/);
  });
});
