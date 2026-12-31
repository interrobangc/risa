// The hub outage check and its notice (loops/store/hub-outage.ts, loops/attention/notice.ts): a temp HOME
// per test, a dead hub URL (nothing listens on port 1) or none, probes and clocks injected.
// The sessions (prd-bakery, prd-orchard) are fictional.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { HubDown, HubOld } from "./hub-db.ts";
import { heldHub } from "./hub-worker.ts";
import { hubOutage, runLoop } from "../dispatch/loop.ts";
import { OUTAGE_FILE, SEEN_DIR, check, gateLine, hubReading, line } from "./hub-outage.ts";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";

const CLI = fileURLToPath(new URL("../attention/notice.ts", import.meta.url));
const DEAD = "postgres://fleet:secret@127.0.0.1:1/fleet";
const T0 = Date.parse("2026-12-01T10:00:00Z");
const S = 1000;
const MIN = 60 * S;

const down = () => {
  throw new HubDown("the hub doesn't answer");
};
const up = () => ({ v: 1, claims: [] });

/** A temp home and its env, a hub configured unless HUB is given. */
function setup({ hub = DEAD } = {}) {
  const home = testTempDir("hub-outage-");
  const env = {
    HOME: home,
    RISA_HUB_URL: hub,
    RISA_MACHINE_CONFIG: join(home, "no-machine.json"),
    RISA_MACHINE_NAME: "mac-a",
  };
  return { home, env, file: join(home, ".risa", OUTAGE_FILE), seen: join(home, ".risa", SEEN_DIR) };
}

/** A probe that counts its calls. */
const counted = (fn) => {
  const p = () => {
    p.calls++;
    return fn();
  };
  p.calls = 0;
  return p;
};

describe("hubReading", () => {
  it("is down once the outage is shown, up after an answer, and unknown between and with no late check", () => {
    const { env } = setup();
    const at = (/** @type {number} */ now) => hubReading({ env, now });
    expect(at(T0)).toEqual({ state: "unknown" });
    check({ env, now: T0, probe: up });
    expect(at(T0)).toEqual({ state: "up" });
    check({ env, now: T0 + 5 * MIN, probe: down });
    expect(at(T0 + 5 * MIN)).toEqual({ state: "unknown" });
    check({ env, now: T0 + 10 * MIN, probe: down });
    expect(at(T0 + 10 * MIN)).toEqual({ state: "down", since: T0 + 5 * MIN });
    expect(at(T0 + 26 * MIN)).toEqual({ state: "unknown" });
    expect(hubReading({ env: setup({ hub: "" }).env, now: T0 })).toEqual({ state: "up" });
  });
});

describe("check", () => {
  it("raises on the second spaced failure, naming the first failure's time", () => {
    const { env } = setup();
    const a = check({ env, now: T0, probe: down });
    expect(a).toMatchObject({ raised: false, state: { failures: 1 } });
    expect(line({ env, now: T0 })).toBeNull();
    const b = check({ env, now: T0 + 45 * S, probe: down });
    expect(b).toMatchObject({ raised: true, state: { failures: 2 } });
    expect(line({ env, now: T0 + 45 * S })).toContain("HUB DOWN since 2026-12-01T10:00:00Z:");
  });

  it("probes nothing and changes nothing inside 45 s of the last check", () => {
    const { env, file } = setup();
    check({ env, now: T0, probe: down });
    const before = readFileSync(file, "utf8");
    const p = counted(down);
    expect(check({ env, now: T0 + 44 * S, probe: p })).toMatchObject({ raised: false, cleared: false });
    expect(p.calls).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("reports raised once and cleared once; an answer, HubOld too, clears", () => {
    const { env } = setup();
    const old = () => {
      throw new HubOld(3);
    };
    const run = (i, probe) => check({ env, now: T0 + i * 45 * S, probe });
    expect([down, down, down].map((p, i) => run(i, p).raised)).toEqual([false, true, false]);
    expect(run(3, up).cleared).toBe(true);
    expect(line({ env, now: T0 + 3 * 45 * S })).toBeNull();
    expect(run(4, up).cleared).toBe(false);
    run(5, down);
    expect(run(6, down).raised).toBe(true);
    expect(run(7, old).cleared).toBe(true);
    expect(line({ env, now: T0 + 7 * 45 * S })).toBeNull();
  });

  it("a probe error that is neither HubDown nor an answer keeps the count and the notice", () => {
    const { env, seen } = setup();
    const crash = () => {
      throw new Error("the hub child crashed");
    };
    const run = (i, probe) => check({ env, now: T0 + i * 45 * S, probe });
    // No prior failure: nothing raised, the count stays empty.
    expect(run(0, crash)).toMatchObject({ raised: false, cleared: false, state: { failures: 0 } });
    // One failure, then a crash: the count stays at 1, and the next HubDown raises.
    expect(run(1, down).state.failures).toBe(1);
    const c = run(2, crash);
    expect(c).toMatchObject({ raised: false, cleared: false, state: { failures: 1 } });
    expect(c.state.lastCheck).toBe(new Date(T0 + 90 * S).toISOString().replace(/\.\d+Z$/, "Z"));
    const p = counted(down);
    expect(check({ env, now: T0 + 90 * S + 44 * S, probe: p }).raised).toBe(false);
    expect(p.calls).toBe(0);
    expect(run(3, down)).toMatchObject({ raised: true, state: { failures: 2 } });
    // Raised: a crash neither clears the notice nor drops the marks.
    expect(gateLine({ env, now: T0 + 3 * 45 * S, session: "prd-bakery" })).toContain("HUB DOWN");
    expect(existsSync(seen)).toBe(true);
    expect(run(4, crash)).toMatchObject({ cleared: false, state: { failures: 2 } });
    expect(line({ env, now: T0 + 4 * 45 * S })).toContain("HUB DOWN");
    expect(existsSync(seen)).toBe(true);
    expect(run(5, up).cleared).toBe(true);
    expect(line({ env, now: T0 + 5 * 45 * S })).toBeNull();
  });

  it("the default probe counts a dead hub as a failure", () => {
    const { env } = setup();
    expect(check({ env, now: T0 }).state).toMatchObject({ failures: 1 });
  });

  it("with no hub configured writes no file and probes nothing", () => {
    const { env, file } = setup({ hub: "" });
    const p = counted(down);
    expect(check({ env, now: T0, probe: p })).toEqual({ state: null, raised: false, cleared: false });
    expect(p.calls).toBe(0);
    expect(existsSync(file)).toBe(false);
  });

  it("a state over 15 minutes old is not shown, and a failure after it starts the count over", () => {
    const { env } = setup();
    check({ env, now: T0, probe: down });
    check({ env, now: T0 + 45 * S, probe: down });
    const later = T0 + 45 * S + 15 * MIN + S;
    expect(line({ env, now: later })).toBeNull();
    const a = check({ env, now: later, probe: down });
    expect(a.raised).toBe(false);
    expect(a.state).toMatchObject({
      failures: 1,
      since: new Date(later).toISOString().replace(/\.\d+Z$/, "Z"),
    });
    expect(line({ env, now: later })).toBeNull();
    expect(check({ env, now: later + 45 * S, probe: down }).raised).toBe(true);
  });

  it("with no hub configured, a raised file gives no line", () => {
    const { env } = setup();
    check({ env, now: T0, probe: down });
    check({ env, now: T0 + 45 * S, probe: down });
    const off = { ...env, RISA_HUB_URL: "" };
    expect(line({ env: off, now: T0 + 50 * S })).toBeNull();
    expect(gateLine({ env: off, now: T0 + 50 * S, session: "prd-bakery" })).toBeNull();
  });
});

describe("gateLine with an unusable marks folder", () => {
  it("still returns the notice and leaves a hub-outage: line on stderr", () => {
    const { env, home, seen } = setup();
    check({ env, now: T0, probe: down });
    check({ env, now: T0 + 45 * S, probe: down });
    writeFileSync(seen, "not a folder");
    const lines = [];
    const spy = vi.spyOn(console, "error").mockImplementation((m) => lines.push(String(m)));
    try {
      expect(gateLine({ env, now: T0 + 50 * S, session: "prd-bakery" })).toContain("HUB DOWN");
    } finally {
      spy.mockRestore();
    }
    expect(home).toBeTruthy();
    expect(lines.some((l) => l.startsWith("hub-outage: "))).toBe(true);
  });
});

describe("a hub that accepts a connection and never answers (RISA-4565)", () => {
  it("has the tick's hub call rejected within its bound, and the next tick runs", async () => {
    const server = createServer(() => {});
    await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
    const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
    const { env } = setup({ hub: `postgres://fleet:secret@127.0.0.1:${port}/fleet` });
    // The tick's own way to the hub (backlog/tick-read.ts).
    const held = heldHub();
    const failed = [];
    let ticks = 0;
    try {
      const loop = runLoop({
        every: 1,
        started: null,
        current: () => null,
        sleep: async () => {},
        onError: (e) => {
          failed.push(/** @type {any} */ (e).name);
          return hubOutage(() => {}).onError(e);
        },
        step: () => {
          if (++ticks === 2) throw new Error("the next tick ran");
          held.call("claims.list", { project: "orchard" }, { env, timeoutMs: 500 });
        },
      });
      await expect(loop).rejects.toThrow("the next tick ran");
    } finally {
      held.drop();
      await new Promise((r) => server.close(() => r(undefined)));
    }
    expect(failed).toEqual(["HubDown", "Error"]);
  });
});

describe("the notice through attention/notice.ts", () => {
  /** Raise an outage on the real clock: its start time is returned. */
  const raise = (env, t = Date.now()) => {
    check({ env, now: t - 50 * S, probe: down });
    check({ env, now: t, probe: down });
    return new Date(t - 50 * S).toISOString().replace(/\.\d+Z$/, "Z");
  };

  it("status, the gate once per session per outage, and the list", () => {
    const { home, env, seen } = setup();
    const board = join(home, "notices");
    mkdirSync(board);
    const cli = (...args) => {
      const r = runGroup(process.execPath, [CLI, ...args], {
        cwd: home,
        encoding: "utf8",
        env: { ...process.env, ...env, RISA_NOTICES_DIR: board },
        limit: 30,
      });
      expect(r.status, r.stderr).toBe(0);
      return r.stdout;
    };
    const since = raise(env);
    const text = cli("status");
    expect(text.startsWith(`HUB DOWN since ${since}: `)).toBe(true);
    expect(text).toMatch(/\(risa db status\)\n$/);
    expect(cli("gate", "--self", "prd-bakery")).toBe(text);
    expect(cli("gate", "--self", "prd-bakery")).toBe("");
    expect(cli("gate", "--self", "prd-orchard")).toBe(text);
    expect(cli("notices").startsWith(text)).toBe(true);
    expect(readdirSync(seen).sort()).toEqual(["prd-bakery", "prd-orchard"]);
    expect(existsSync(join(board, ".seen"))).toBe(false);

    // A new outage (a new start time, the marks kept): shown again, once.
    writeFileSync(join(home, ".risa", OUTAGE_FILE), "{}");
    const again = raise(env, Date.now() + 60 * S);
    expect(again).not.toBe(since);
    // The raise is a minute ahead of the child's clock: still under 15 minutes old.
    expect(cli("gate", "--self", "prd-bakery")).toBe(text.replace(since, again));
    expect(cli("gate", "--self", "prd-bakery")).toBe("");

    // Back: the marks go, and nothing is shown.
    check({ env, now: Date.now() + 120 * S, probe: up });
    expect(existsSync(seen)).toBe(false);
    expect(cli("gate", "--self", "prd-bakery")).toBe("");
  });
});
