// The state tender's part in a hub password rotation (fleet-state-3-3 slice 2): it reads the
// hub's `hub-next` row each scan, stages the password beside `hub.url`, promotes it once the
// row says `rotated`, and puts its lasting `tender` row at each connect. One migrated
// in-memory PGlite stands in for the hub: run's connect is hub-db's own, its opener mapping
// fictional `postgres://` URLs onto the PGlite or refusing them for their password. Homes,
// machines and passwords are fictional; no real hub or tender is reached.
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, migrate } from "../store/hub-db.ts";
import { OPS, RECORD_KINDS } from "../store/hub-ops.ts";
import {
  NEXT_KEY,
  NEXT_KIND,
  NEXT_URL_FILE,
  TENDER_KIND,
  fingerprintOf,
  stage,
  stageFromHub,
  stagedBase,
  stagedFingerprint,
  stagedUrl,
  withPassword,
} from "../store/hub-rotate.ts";
import { hubUrlOf, loadMachineConfig } from "../config/machine.ts";
import { listFacts } from "./state-facts.ts";
import { releaseOf } from "../shared/this-release.ts";
import { LOG_FILE, run } from "./state-tender.ts";
import { stubScanners } from "../test-support/stub-scanners.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const T0 = Date.parse("2026-12-01T09:00:00.000Z");
const FIRST_PASS = "first-pass-4K";
const SECOND_PASS = "second-pass-7Q";
const THIRD_PASS = "third-pass-9Z";
const URL1 = `postgres://fleet:${FIRST_PASS}@100.64.7.7:5432/fleet`;
const URL2 = withPassword(URL1, SECOND_PASS);
const URL3 = withPassword(URL2, THIRD_PASS);
const FP1 = fingerprintOf(FIRST_PASS);
const FP2 = fingerprintOf(SECOND_PASS);
const FP3 = fingerprintOf(THIRD_PASS);
const PASSWORDS = [FIRST_PASS, SECOND_PASS, THIRD_PASS];

const FACTS = [
  { kind: "tender", key: "tender", fact: { release: "0.9.0", pid: 4101, startedAt: null, scanSec: 5 } },
];

/** Stub scanners, the hub's operations the real ones. */
const HUB_CALLS = stubScanners({ call: (conn, op, args) => OPS[op](conn, args) });

/** @type {any} */
let db;
beforeAll(async () => {
  db = await connect("pglite:", { cache: true });
  await migrate(db);
});
afterAll(async () => {
  await db?.end();
});

/** Put the hub's `hub-next` row as RECORD; null deletes it. */
async function putNext(record) {
  if (record === null) await db.query("delete from records where kind = $1", [NEXT_KIND]);
  else await OPS["records.put"](db, { kind: NEXT_KIND, key: NEXT_KEY, record });
}

/**
 * A fictional machine NAME's home, its machine.json holding hub.url URL (none: no hub key);
 * EXTRA env added (RISA_HUB_URL, for one).
 */
function machineHome(name, url = URL1, extra = {}) {
  const home = testTempDir("state-tender-rotate-");
  mkdirSync(join(home, ".risa"));
  const path = join(home, ".risa", "machine.json");
  writeFileSync(path, JSON.stringify({ repos: [], tags: ["harbor"], ...(url ? { hub: { url } } : {}) }));
  return { home, path, env: { HOME: home, RISA_MACHINE_NAME: name, ...extra } };
}

/** hub.url as a release without RISA_HUB_URL reads it. */
const hubUrlIn = (env) => hubUrlOf(loadMachineConfig({ env: { HOME: env.HOME } }), {});

/**
 * An opener over the shared PGlite: a URL in ACCEPT opens a connection, any other is refused
 * for its password (28P01). Its calls and connections; a connection's `lost` set drops it.
 */
function hub(accept = [URL1]) {
  const calls = [];
  const conns = [];
  const open = async (url) => {
    calls.push(url);
    if (!hubState.accept.includes(url))
      throw Object.assign(new Error('password authentication failed for user "fleet"'), { code: "28P01" });
    /** @type {any} */
    const conn = {
      lost: null,
      query: async (text, params) => {
        if (conn.lost) throw conn.lost;
        // A put of a tender row fails while failTender counts down (RISA-1621).
        if (hubState.failTender > 0 && params?.[0] === TENDER_KIND && params.length > 1) {
          hubState.failTender--;
          throw new Error(`relation "records" does not exist (via ${URL1})`);
        }
        return db.query(text, params);
      },
      exec: (s) => db.exec(s),
      tx: async (fn) => {
        if (conn.lost) throw conn.lost;
        return db.tx(fn);
      },
      end: async () => {},
    };
    conns.push(conn);
    return conn;
  };
  const hubState = {
    accept,
    calls,
    conns,
    failTender: 0,
    connect: (url, opts) => connect(url, { open, env: opts?.env }),
  };
  return hubState;
}

/**
 * Run ENV's tender ROUNDS scans on HUB, BETWEEN[i] run after scan i. Returns the tender
 * fact last published.
 */
async function tend(env, h, rounds, between = []) {
  let clock = T0;
  let i = 0;
  await run(HUB_CALLS, {
    env,
    connect: h.connect,
    now: () => clock,
    collect: () => FACTS,
    rounds,
    hubHost: async () => false,
    start: () => 0,
    sleep: async (ms) => {
      clock += ms;
      await between[i++]?.();
    },
  });
  return tenderFact(env.RISA_MACHINE_NAME);
}

const tenderFact = async (machine) =>
  (await listFacts(db, { machine })).rows.find((r) => r.kind === "tender")?.fact ?? null;

/** The tender's log, checked to hold no password. */
function logOf(home) {
  const log = readFileSync(join(home, ".risa", LOG_FILE), "utf8");
  for (const p of PASSWORDS) {
    expect(log).not.toContain(p);
    expect(log).not.toContain(encodeURIComponent(p));
  }
  return log;
}

describe("the tender stages and promotes the hub's next password", () => {
  it("stages a row's password against hub.url in one scan, and publishes its fingerprint", async () => {
    await putNext({ password: SECOND_PASS, fingerprint: FP2 });
    const m = machineHome("galley");
    const fact = await tend(m.env, hub(), 1);
    expect(stagedUrl({ env: m.env })).toBe(URL2);
    expect(stagedBase({ env: m.env })).toBe(URL1);
    expect(statSync(join(m.home, NEXT_URL_FILE)).mode & 0o777).toBe(0o600);
    expect(fact).toMatchObject({ hubNext: FP2, hubNow: FP1 });
    expect(hubUrlIn(m.env)).toBe(URL1);
    expect(logOf(m.home)).toMatch(/staged the hub's next password/);
  });

  it("promotes on `rotated` naming the staged fingerprint, and not on another", async () => {
    await putNext({ password: SECOND_PASS, fingerprint: FP2 });
    const m = machineHome("pantry");
    const other = await tend(m.env, hub(), 2, [() => putNext({ rotated: FP3 })]);
    expect(hubUrlIn(m.env)).toBe(URL1);
    expect(other).toMatchObject({ hubNext: FP2, hubNow: FP1 });
    await putNext({ rotated: FP2 });
    const fact = await tend(m.env, hub(), 1);
    expect(hubUrlIn(m.env)).toBe(URL2);
    expect(fact).toMatchObject({ hubNext: FP2, hubNow: FP2 });
    // Every other key kept.
    expect(JSON.parse(readFileSync(m.path, "utf8")).tags).toEqual(["harbor"]);
    logOf(m.home);
  });

  it("a second rotation on a connection kept open stages against the promoted URL and promotes to the third", async () => {
    await putNext({ password: SECOND_PASS, fingerprint: FP2 });
    const m = machineHome("larder");
    const h = hub([URL1]);
    /** @type {any[]} */
    const seen = [];
    const fact = await tend(m.env, h, 4, [
      () => putNext({ rotated: FP2 }),
      async () => {
        seen.push([hubUrlIn(m.env), stagedBase({ env: m.env })]);
        await putNext({ password: THIRD_PASS, fingerprint: FP3 });
      },
      async () => {
        seen.push([stagedUrl({ env: m.env }), stagedBase({ env: m.env })]);
        await putNext({ rotated: FP3 });
      },
    ]);
    expect(seen).toEqual([
      [URL2, URL1],
      [URL3, URL2],
    ]);
    expect(hubUrlIn(m.env)).toBe(URL3);
    expect(fact).toMatchObject({ hubNext: FP3, hubNow: FP3 });
    // One connection, on the first URL, kept throughout.
    expect(h.calls).toEqual([URL1]);
    logOf(m.home);
  });

  it("leaves a hub.url set by hand after a switch as set, the rotated row and staged file still there", async () => {
    await putNext({ password: SECOND_PASS, fingerprint: FP2 });
    const m = machineHome("buttery");
    await tend(m.env, hub(), 2, [() => putNext({ rotated: FP2 })]);
    expect(hubUrlIn(m.env)).toBe(URL2);
    const moved = `postgres://fleet:${SECOND_PASS}@100.64.8.8:5432/fleet`;
    writeFileSync(m.path, JSON.stringify({ repos: [], hub: { url: moved } }));
    await tend(m.env, hub([URL1, moved]), 3);
    expect(hubUrlIn(m.env)).toBe(moved);
    expect(stagedUrl({ env: m.env })).toBe(URL2);
  });

  it("with RISA_HUB_URL set at start-up stages and promotes nothing, with or without hub.url", async () => {
    for (const url of [URL1, null]) {
      await putNext({ password: SECOND_PASS, fingerprint: FP2 });
      const m = machineHome(url ? "cellar" : "attic", url, { RISA_HUB_URL: URL1 });
      const before = readFileSync(m.path, "utf8");
      const fact = await tend(m.env, hub(), 2, [() => putNext({ rotated: FP2 })]);
      expect(stagedUrl({ env: m.env })).toBeNull();
      expect(readFileSync(m.path, "utf8")).toBe(before);
      expect(fact).not.toBeNull();
      expect(fact).not.toHaveProperty("hubNext");
      expect(fact).not.toHaveProperty("hubNow");
    }
  });

  it("reconnects on the promoted hub.url after its connection drops, never the first again", async () => {
    await putNext({ password: SECOND_PASS, fingerprint: FP2 });
    const m = machineHome("scullery");
    const h = hub([URL1]);
    await tend(m.env, h, 10, [
      () => putNext({ rotated: FP2 }),
      async () => {
        expect(hubUrlIn(m.env)).toBe(URL2);
        // The hub's password changes: the first URL is refused from now on.
        h.accept = [URL2];
        await putNext({ password: THIRD_PASS, fingerprint: FP3 });
      },
      () => {
        expect(stagedUrl({ env: m.env })).toBe(URL3);
        // The hub never takes the third; the open connection drops, naming its URL.
        h.conns[0].lost = new Error(`connection to ${URL3} lost`);
      },
    ]);
    expect(h.calls).toEqual([URL1, URL2]);
    expect(hubUrlIn(m.env)).toBe(URL2);
    expect(await tenderFact("scullery")).toMatchObject({ hubNext: FP3, hubNow: FP2 });
    expect(logOf(m.home)).toMatch(/fleet:\*\*\*@/);
  });

  it("a second scan with the same row rewrites nothing; a new password restages", async () => {
    await putNext({ password: SECOND_PASS, fingerprint: FP2 });
    const m = machineHome("bakehouse");
    const file = join(m.home, NEXT_URL_FILE);
    /** @type {any[]} */
    const stats = [];
    const look = () => {
      const s = statSync(file);
      stats.push([s.mtimeMs, s.ino]);
    };
    await tend(m.env, hub(), 3, [look, look]);
    look();
    expect(new Set(stats.map((s) => s.join())).size).toBe(1);
    await putNext({ password: THIRD_PASS, fingerprint: FP3 });
    await tend(m.env, hub(), 1);
    expect(stagedUrl({ env: m.env })).toBe(URL3);
    expect(stagedBase({ env: m.env })).toBe(URL1);
    expect(stagedFingerprint({ env: m.env })).toBe(FP3);
  });

  it("a row of {}, no row, or a password that isn't a string writes nothing and keeps a staged file", async () => {
    for (const record of [{}, null, { password: 42 }, { password: { text: SECOND_PASS } }, [SECOND_PASS]]) {
      await putNext(record);
      const m = machineHome("springhouse");
      const fact = await tend(m.env, hub(), 1);
      expect(stagedUrl({ env: m.env })).toBeNull();
      expect(fact).not.toHaveProperty("hubNext");
      expect(fact).toMatchObject({ hubNow: FP1 });
      stage({ password: SECOND_PASS, env: m.env });
      await tend(m.env, hub(), 1);
      expect(stagedUrl({ env: m.env })).toBe(URL2);
      expect(hubUrlIn(m.env)).toBe(URL1);
    }
  });

  it("stageFromHub stages no pglite URL, and returns nulls with no hub.url", () => {
    const m = machineHome("well", "pglite:/tmp/fleet");
    const rows = [{ key: NEXT_KEY, record: { password: SECOND_PASS } }];
    expect(stageFromHub({ rows, url: "pglite:/tmp/fleet", env: m.env })).toEqual({
      hubNext: null,
      hubNow: null,
    });
    expect(stagedUrl({ env: m.env })).toBeNull();
    const none = machineHome("mill", null);
    expect(stageFromHub({ rows, env: none.env })).toEqual({ hubNext: null, hubNow: null });
    expect(stagedUrl({ env: none.env })).toBeNull();
  });
});

describe("the hub's rows", () => {
  it("the read views show nothing of the hub-next kind, and no view holds the password", async () => {
    await putNext({ password: SECOND_PASS, fingerprint: FP2 });
    for (const view of ["digests", "machines"]) {
      const rows = await db.query(`select * from fleet_read.${view}`);
      expect(rows.map((r) => JSON.stringify(r)).join("\n")).not.toContain(NEXT_KIND);
      expect(rows.filter((r) => r.project === NEXT_KEY || r.machine === NEXT_KEY)).toEqual([]);
    }
    const views = await db.query(
      "select table_name as name from information_schema.views where table_schema = 'fleet_read'",
    );
    expect(views.length).toBeGreaterThan(0);
    for (const { name } of views) {
      const text = JSON.stringify(await db.query(`select * from fleet_read.${name}`));
      expect(text).not.toContain(SECOND_PASS);
    }
  });

  it("each connect puts the tender's lasting row with its release, a reconnect rewrites it, a stop leaves it", async () => {
    await putNext(null);
    const m = machineHome("dairy");
    const row = async () =>
      (await OPS["records.list"](db, { kind: TENDER_KIND })).find((r) => r.key === "dairy")?.record;
    await tend(m.env, hub(), 1);
    expect(await row()).toEqual({ release: releaseOf() });
    await OPS["records.put"](db, { kind: TENDER_KIND, key: "dairy", record: { release: "0.0.1" } });
    await tend(m.env, hub(), 1);
    expect(await row()).toEqual({ release: releaseOf() });
  });

  it("a tender row whose put fails at connect is put on a later scan, the fault logged once and redacted (RISA-1621)", async () => {
    await putNext(null);
    const m = machineHome("creamery");
    const row = async () =>
      (await OPS["records.list"](db, { kind: TENDER_KIND })).find((r) => r.key === "creamery")?.record;
    const h = hub();
    h.failTender = 2;
    /** @type {any[]} */
    const seen = [];
    const fact = await tend(m.env, h, 4, [
      async () => seen.push(await row()),
      async () => seen.push(await row()),
    ]);
    expect(seen).toEqual([undefined, undefined]);
    expect(await row()).toEqual({ release: releaseOf() });
    expect(h.failTender).toBe(0);
    // The tender kept going: one connection, its facts published.
    expect(h.calls).toEqual([URL1]);
    expect(fact).not.toBeNull();
    const log = logOf(m.home);
    expect(log.match(/the tender's row couldn't be put/g)).toHaveLength(1);
    expect(log).toMatch(/fleet:\*\*\*@/);
  });

  it("records.put refuses a kind outside RECORD_KINDS, and takes the two new ones", async () => {
    expect(RECORD_KINDS).toEqual(expect.arrayContaining([NEXT_KIND, TENDER_KIND]));
    await expect(OPS["records.put"](db, { kind: "hub-secret", key: NEXT_KEY, record: {} })).rejects.toThrow(
      /no record kind/,
    );
  });
});
