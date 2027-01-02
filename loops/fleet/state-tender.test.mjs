// The state tender (state-tender.ts): its step as a pure function, and its loop on stub scanners, with
// an injected connect on one migrated in-memory PGlite for the file, and once in a process of its own
// on a test hub. The machine, its home and its facts are fictional; no real hub or tender is reached.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HubDown, connect, migrate } from "../store/hub-db.ts";
import { FACTS_SCHEMA, TTL_SEC, listFacts } from "./state-facts.ts";
import { SCAN_SEC } from "./tender-facts.ts";
import { LOCK_FILE } from "./seat-beat-mark.ts";
import { BACKOFF_MAX_SEC, LOG_FILE, PUBLISH_SEC, run, tenderStep } from "./state-tender.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { stubScanners } from "../test-support/stub-scanners.ts";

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

describe("run", () => {
  /** @type {any} */
  let db;
  beforeAll(async () => {
    db = await connect("pglite:", { cache: true });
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
    const code = await run(stubScanners(), {
      env: envFor(home, ""),
      once: true,
      collect: () => (collected++, FACTS),
    });
    expect(code).toBe(0);
    expect(collected).toBe(0);
    expect(existsSync(join(home, ".risa", LOCK_FILE))).toBe(false);
    expect(readFileSync(join(home, ".risa", LOG_FILE), "utf8")).toMatch(/no hub URL/);
  });

  it("once, leaves the collected facts in facts.list under the machine's name, expiring TTL_SEC after seen", async () => {
    const home = testTempDir("state-tender-run-");
    const code = await run(stubScanners(), {
      env: envFor(home),
      connect: shared,
      once: true,
      collect: () => FACTS,
    });
    expect(code).toBe(0);
    const { ready, rows } = await listFacts(db, { machine: "galley" });
    expect(ready).toBe(true);
    expect(rows.map((r) => [r.kind, r.key, r.fact])).toEqual([
      ["session", "4207", SESSION("busy").fact],
      ["tender", "tender", { ...TENDER.fact, scanAgeMs: expect.any(Number) }],
    ]);
    for (const r of rows) expect(Date.parse(r.expiresAt) - Date.parse(r.seenAt)).toBe(TTL_SEC * 1000);
    expect(existsSync(join(home, ".risa", LOCK_FILE))).toBe(false);
  });

  it("facts kept over a failed scan are published again with the age of the scan that made them", async () => {
    let clock = Date.parse("2026-12-29T20:00:00.000Z");
    let round = 0;
    /** @type {number[]} */
    const ages = [];
    await run(stubScanners(), {
      env: envFor(testTempDir("state-tender-run-")),
      connect: shared,
      now: () => clock,
      rounds: 3,
      collect: () => {
        // The third scan works again.
        if (++round === 2) throw new Error("no process table");
        return FACTS;
      },
      sleep: async () => {
        clock += PUBLISH_SEC * 1000;
        ages.push((await listFacts(db, { machine: "galley", kind: "tender" })).rows[0].fact.scanAgeMs);
      },
    });
    ages.push((await listFacts(db, { machine: "galley", kind: "tender" })).rows[0].fact.scanAgeMs);
    expect(ages).toEqual([0, PUBLISH_SEC * 1000, 0]);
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
    await run(stubScanners(), {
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

  it("publishes what its scanners give, in a process that loaded no module of sessions, dispatch, usage or messaging", async () => {
    const home = testTempDir("state-tender-alone-");
    const repo = join(home, "bakery");
    mkdirSync(repo);
    const machine = join(home, "machine.json");
    const accounts = [
      { name: "pastry", dir: "~/.claude" },
      { name: "larder", dir: "~/.claude-larder" },
    ];
    writeFileSync(machine, JSON.stringify({ repos: [{ path: repo }], accounts }));
    const { url, drop } = await freshHub(testTempDir("state-tender-alone-hub-"));
    const hub = await connect(url);
    try {
      const code = `const { registerHooks } = require("node:module");
        const seen = [];
        registerHooks({ load: (url, context, next) => (seen.push(url), next(url, context)) });
        const { runTender } = require(${JSON.stringify(join(import.meta.dirname, "door.ts"))});
        const row = { name: "ovens", state: "working", since: null, commands: [], subagents: [], jobs: [] };
        runTender({
          sessions: () => [${JSON.stringify(SESSION("busy").fact)}],
          activity: () => [row],
          presence: (rows, project) =>
            rows.map((r) => ({ kind: "presence", key: project + "/" + r.name, fact: { session: r.name } })),
          sessionRecords: () => [{ name: "ovens", record: { kind: "loop", command: "a prompt" }, pending: null }],
          readings: ({ accounts }) =>
            new Map(accounts.map((a) => [a, { usage: { fiveHour: null, sevenDay: null }, readAt: null, stalledUntil: null }])),
          planOf: () => ({ key: "plan-of-the-baker", drainLine: 90 }),
          turns: async () => {},
          ranked: async () => [],
          call: async () => [],
          nightly: async () => {},
        }, { rounds: 1 }).then((code) => console.log(JSON.stringify({ code, seen })));`;
      const r = runGroup(process.execPath, ["-e", code], {
        encoding: "utf8",
        limit: 30,
        env: {
          ...process.env,
          ...envFor(home, url),
          RISA_MACHINE_CONFIG: machine,
          RISA_CLAUDE_BIN: "no-such-claude-for-the-test",
        },
      });
      const out = JSON.parse(String(r.stdout) || JSON.stringify({ stderr: String(r.stderr) }));
      expect(out.code, JSON.stringify(out).slice(0, 2000)).toBe(0);
      const others = /loops\/(?:sessions|dispatch|usage|messaging|asks|landing|scheduling)\/|dispatch\.mjs/;
      expect(out.seen.filter((/** @type {string} */ u) => others.test(u))).toEqual([]);
      expect(out.seen.some((/** @type {string} */ u) => u.endsWith("/fleet/tender-facts.ts"))).toBe(true);
      const { rows } = await listFacts(hub, { machine: "galley" });
      const facts = Object.fromEntries(rows.map((r) => [`${r.kind} ${r.key}`, r.fact]));
      expect(facts["session 4207"]).toEqual(SESSION("busy").fact);
      expect(facts["activity bakery/ovens"]).toMatchObject({ session: "ovens", state: "working" });
      expect(facts["presence bakery/ovens"]).toEqual({ session: "ovens" });
      expect(facts["session-record bakery/ovens"]).toEqual({
        kind: "loop",
        project: "bakery",
        name: "ovens",
        pending: null,
      });
      expect(rows.filter((r) => r.kind === "account").map((r) => r.fact.plan)).toContain("plan-of-the-baker");
      expect(facts["tender tender"]).toMatchObject({ scanSec: SCAN_SEC });
    } finally {
      await hub.end();
      await drop();
    }
  });
});
