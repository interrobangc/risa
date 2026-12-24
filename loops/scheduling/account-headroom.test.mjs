// The account a start opens on (account-choice.ts headroomAccount). Every machine config, state file,
// session record and account here is a temp, fictional one.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../test-support/config-fixture.mjs";
import { autoSwapDecision, autoSwapState, headroomAccount, leftAccounts } from "./account-choice.ts";
import { CONFIG_DIR_VAR } from "../providers/door.ts";
import { accountReading, markStalled, writeReading } from "../usage/door.ts";
import { tempDir } from "../test-support/test-temp.mjs";
import { childEnv } from "../test-support/test-env.mjs";

/** The default account's READINGS merged. */
const mergeReadings = (readings, opts) => accountReading(readings, null, opts).usage;
const NOW = Date.parse("2026-03-04T12:00:00Z");
const HOUR = 3_600_000;
const ACCOUNTS = [
  { name: "harbor", dir: "/acct/harbor" },
  { name: "lantern", dir: "/acct/lantern" },
];
/** A merged reading (usage's accountReading's shape), read AGO ms before NOW. */
const reading = (five, seven = null, { ago = 60_000, stalled = [] } = {}) => ({
  known: five !== null || seven !== null,
  at: five === null && seven === null ? null : NOW - ago,
  fiveHour: five === null ? null : { percent: five, resetsAt: NOW + HOUR },
  sevenDay: seven === null ? null : { percent: seven, resetsAt: NOW + 48 * HOUR },
  stalled,
});
/** An account's last use: one window at PERCENT, an hour from its reset unless RESETSAT says. */
const last = (/** @type {number} */ percent, resetsAt = NOW + HOUR) => ({
  windows: [{ percent, resetsAt }],
  limitedUntil: null,
});
/** A machine record (fleet-machine.ts) written AGO ms before NOW, with ACCOUNTS' entries. */
const record = (machine, ago, accounts) => ({
  v: 1,
  machine,
  at: new Date(NOW - ago).toISOString(),
  accounts: accounts.map((a) => ({ resetsAt: null, stalled: false, fiveHour: null, sevenDay: null, ...a })),
});

describe("autoSwapDecision on a stalled current account (RISA-4655)", () => {
  /** The swap's facts: harbor current, its one session stopped an hour ago on ERROR, its percent stale. */
  const facts = (/** @type {string} */ error, /** @type {number} */ resetsAt) => {
    const iso = (/** @type {number} */ t) => new Date(t).toISOString();
    const usage = mergeReadings(
      [
        {
          session: "prd-x",
          windows: { fiveHour: { percent: 97, at: iso(NOW - HOUR), resetsAt: iso(NOW + HOUR) } },
          stalled: { at: iso(NOW - HOUR), error, resetsAt: iso(resetsAt), pid: 1 },
        },
      ],
      { now: NOW, staleMs: 15 * 60_000 },
    );
    expect(usage.known).toBe(false);
    const drains = { harbor: { usage, line: 95 }, lantern: { usage: null, line: 95 } };
    return { accounts: ACCOUNTS, current: ACCOUNTS[0], drains, state: null, now: NOW, swapLine: 99 };
  };

  it("swaps with its percent unknown, and holds it back until the stall's reset", () => {
    const reset = NOW + 2 * HOUR;
    const d = autoSwapDecision(facts("rate_limit", reset));
    expect(d).toMatchObject({ swap: ACCOUNTS[1], from: "harbor", resetsAt: reset });
    const state = autoSwapState(null, /** @type {NonNullable<typeof d>} */ (d), NOW);
    expect(leftAccounts(state, reset - 1)).toEqual({ harbor: reset });
    expect(leftAccounts(state, reset)).toEqual({});
  });

  it("gives no swap on a stall past its reset, or a swap's own", () => {
    expect(autoSwapDecision(facts("rate_limit", NOW - 1))).toBeNull();
    expect(autoSwapDecision(facts("swap", NOW + HOUR))).toBeNull();
  });
});

describe("headroomAccount", () => {
  it("picks the account with the lower of its highest window", () => {
    const r = headroomAccount({
      accounts: ACCOUNTS,
      readings: { harbor: reading(40, 70), lantern: reading(60, 20) },
      now: NOW,
    });
    expect(r?.account.name).toBe("lantern");
    expect(r?.why).toMatch(/the most headroom, 60% used/);
  });

  it("passes over a stalled, a drained and a budget-full account", () => {
    const three = [...ACCOUNTS, { name: "quarry", dir: "/acct/quarry" }];
    const base = { harbor: reading(10), lantern: reading(20), quarry: reading(30) };
    const stall = [{ session: "prd-x", at: NOW - 1000, error: "rate_limit", resetsAt: NOW + HOUR }];
    const stalled = headroomAccount({
      accounts: three,
      readings: { ...base, harbor: reading(10, null, { stalled: stall }) },
      now: NOW,
    });
    expect(stalled?.account.name).toBe("lantern");
    expect(stalled?.why).toMatch(/passed over harbor stalled/);
    // A swap's own stall mark is no rate limit.
    const swapMark = [{ ...stall[0], error: "swap" }];
    expect(
      headroomAccount({
        accounts: three,
        readings: { ...base, harbor: reading(10, null, { stalled: swapMark }) },
        now: NOW,
      })?.account.name,
    ).toBe("harbor");
    const drained = headroomAccount({
      accounts: three,
      readings: { ...base, harbor: reading(10, 96) },
      drains: { harbor: 95, lantern: { usage: null, line: 95 } },
      now: NOW,
    });
    expect(drained?.account.name).toBe("lantern");
    expect(drained?.why).toMatch(/harbor at 96%, at or over its drain line 95%/);
    const budgets = /** @type {any} */ ({
      v: 1,
      seq: 2,
      budgets: [
        { id: "b1", account: "harbor", lanes: 2 },
        { id: "b2", account: "lantern", lanes: 3 },
      ],
    });
    const full = headroomAccount({
      accounts: three,
      readings: base,
      budgets,
      lanesByAccount: { harbor: 2, lantern: 2 },
      now: NOW,
    });
    expect(full?.account.name).toBe("lantern");
    expect(full?.why).toMatch(/harbor at its budget's 2 lanes/);
    // Every one passed over: none.
    expect(
      headroomAccount({
        accounts: ACCOUNTS,
        readings: base,
        budgets,
        lanesByAccount: { harbor: 2, lantern: 3 },
        now: NOW,
      }),
    ).toBeNull();
  });

  it("takes a newer reading from another machine's record over an older local one", () => {
    const readings = { harbor: reading(30, null, { ago: 20 * 60_000 }), lantern: reading(50) };
    const fleet = {
      "mill-b": record("mill-b", 5 * 60_000, [{ name: "harbor", fiveHour: 80, sevenDay: 10 }]),
    };
    const r = headroomAccount({ accounts: ACCOUNTS, readings, fleet, now: NOW });
    expect(r?.account.name).toBe("lantern");
    // An older record leaves the local reading standing.
    const old = { "mill-b": record("mill-b", 30 * 60_000, [{ name: "harbor", fiveHour: 80 }]) };
    expect(headroomAccount({ accounts: ACCOUNTS, readings, fleet: old, now: NOW })?.account.name).toBe(
      "harbor",
    );
    // A record names it when the local one knows nothing; a stall there counts.
    const only = headroomAccount({
      accounts: ACCOUNTS,
      readings: { harbor: reading(null), lantern: reading(50) },
      fleet: { "mill-b": record("mill-b", 5 * 60_000, [{ name: "harbor", fiveHour: 12 }]) },
      now: NOW,
    });
    expect(only?.account.name).toBe("harbor");
    expect(only?.why).toMatch(/12% used \(mill-b's record, newer\)/);
    const stalledThere = headroomAccount({
      accounts: ACCOUNTS,
      readings: { harbor: reading(5), lantern: reading(50) },
      fleet: {
        "mill-b": record("mill-b", 0, [
          { name: "harbor", fiveHour: 6, stalled: true, resetsAt: new Date(NOW + HOUR).toISOString() },
        ]),
      },
      now: NOW,
    });
    expect(stalledThere?.account.name).toBe("lantern");
  });

  it("takes an account never read as unused, ahead of a busy one (RISA-4771)", () => {
    const readings = { harbor: reading(28), lantern: reading(null) };
    expect(headroomAccount({ accounts: ACCOUNTS, readings, now: NOW })?.account.name).toBe("lantern");
  });

  it("counts an idle account at its last figure, for the pick and the drain line", () => {
    const pick = (/** @type {number} */ percent) =>
      headroomAccount({
        accounts: ACCOUNTS,
        readings: { harbor: reading(50), lantern: reading(null) },
        lasts: { harbor: last(50), lantern: last(percent) },
        drains: { harbor: 95, lantern: 95 },
        now: NOW,
      });
    expect(pick(20)?.account.name).toBe("lantern");
    expect(pick(70)?.account.name).toBe("harbor");
    expect(pick(96)?.why).toMatch(/passed over lantern at 96%/);
  });

  it("keeps a local stall or last figure under another machine's newer record that knows nothing", () => {
    const stall = [{ session: "prd-x", at: NOW - 1000, error: "rate_limit", resetsAt: NOW + HOUR }];
    const facts = {
      accounts: ACCOUNTS,
      fleet: {
        "mill-b": record("mill-b", 0, [{ name: "lantern", last: { windows: [], limitedUntil: null } }]),
      },
      now: NOW,
    };
    const stalled = { harbor: reading(50), lantern: reading(null, null, { stalled: stall }) };
    expect(headroomAccount({ ...facts, readings: stalled })?.account.name).toBe("harbor");
    const idle = { harbor: reading(50), lantern: reading(null) };
    expect(headroomAccount({ ...facts, readings: idle, lasts: { lantern: last(70) } })?.account.name).toBe(
      "harbor",
    );
  });

  it("counts an account idle here by what another machine says of it", () => {
    const pick = (/** @type {Record<string, any>} */ entry) =>
      headroomAccount({
        accounts: ACCOUNTS,
        readings: { harbor: reading(62), lantern: reading(null) },
        lasts: { lantern: last(59) },
        fleet: { "mill-b": record("mill-b", 0, [{ name: "lantern", ...entry }]) },
        now: NOW,
      })?.account.name;
    const ahead = new Date(NOW + HOUR).toISOString();
    expect(pick({ sevenDay: 77, resetsAt: ahead })).toBe("harbor");
    // Idle there too: each window's last figure counts until its own reset, and a limit left there until it ends.
    const lastThere = (/** @type {any[]} */ windows, limitedUntil = null) => ({
      last: { windows, limitedUntil },
    });
    const past = new Date(NOW - 1).toISOString();
    const week = { percent: 77, resetsAt: ahead };
    expect(pick(lastThere([{ percent: 90, resetsAt: past }, week]))).toBe("harbor");
    expect(pick(lastThere([{ ...week, resetsAt: past }]))).toBe("lantern");
    expect(pick(lastThere([]))).toBe("lantern");
    expect(pick(lastThere([], ahead))).toBe("harbor");
    // An older release's record doesn't say its last figure: the account is no first choice.
    expect(pick({})).toBe("harbor");
  });

  it("takes no account with lanes on it for unused when its reading fails", () => {
    const readings = { harbor: reading(62), lantern: reading(null) };
    const pick = (/** @type {number} */ lanes) =>
      headroomAccount({ accounts: ACCOUNTS, readings, lanesByAccount: { lantern: lanes }, now: NOW })?.account
        .name;
    expect([pick(0), pick(2)]).toEqual(["lantern", "harbor"]);
  });

  it("breaks ties by the config's order", () => {
    expect(headroomAccount({ accounts: ACCOUNTS, readings: {}, now: NOW })?.account.name).toBe("harbor");
    expect(
      headroomAccount({
        accounts: ACCOUNTS,
        readings: { harbor: reading(25), lantern: reading(25) },
        now: NOW,
      })?.account.name,
    ).toBe("harbor");
  });

  it("gives null with no accounts", () => {
    expect(headroomAccount({ accounts: [], readings: {}, now: NOW })).toBeNull();
  });
});

describe("the dispatcher's start account (startAccountOf)", () => {
  let root, env, p;
  beforeAll(() => {
    root = tempDir("headroom-start-");
    const usage = join(root, "usage");
    const sessions = join(root, "sessions");
    for (const d of [usage, sessions, join(root, "home")]) mkdirSync(d, { recursive: true });
    const machine = join(root, "machine.json");
    writeFileSync(
      machine,
      JSON.stringify({
        repos: [],
        accounts: [
          { name: "harbor", dir: "/acct/harbor" },
          { name: "lantern", dir: "/acct/lantern" },
        ],
      }),
    );
    const now = Date.now();
    const write = (session, account, percent) =>
      writeFileSync(
        join(usage, `${session}.json`),
        JSON.stringify({
          session,
          account,
          windows: { fiveHour: { percent, at: now - 60_000, resetsAt: now + HOUR } },
        }),
      );
    write("prd-a", "/acct/harbor", 70);
    write("prd-b", "/acct/lantern", 20);
    env = childEnv({
      PATH: process.env.PATH,
      HOME: join(root, "home"),
      RISA_MACHINE_CONFIG: machine,
      RISA_ACCOUNT_STATE: join(root, "account.json"),
    });
    p = { usage, sessions };
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("picks by the local readings, and nothing with the switch off or the folder forced", async () => {
    const { startAccountOf } = await import("./lanes.ts");
    const acct = /** @type {any} */ ({ account: "/acct/harbor" });
    const at = (extra = {}) =>
      startAccountOf(/** @type {any} */ (p), {
        fleet: null,
        env: { ...env, ...extra },
        now: Date.now(),
        acct,
      });
    expect(at()?.account.name).toBe("lantern");
    expect(at({ RISA_FLEET_PLACEMENT: "off" })).toBeNull();
    expect(at({ [CONFIG_DIR_VAR]: "/acct/forced" })).toBeNull();
  });

  it("keeps the figure of the account a session moved off, over its reopen under the same name (RISA-4771)", async () => {
    const { startAccountOf } = await import("./lanes.ts");
    const now = Date.now();
    const usage = join(root, "usage-moved");
    mkdirSync(usage, { recursive: true });
    const reads = (account, percent, at, resetsAt = now + HOUR) =>
      writeReading(usage, {
        session: "prd-x",
        account,
        now: at,
        limits: { fiveHour: { percent, resetsAt } },
      });
    const pick = (at = now) =>
      startAccountOf(/** @type {any} */ ({ ...p, usage }), {
        fleet: null,
        env,
        now: at,
        acct: /** @type {any} */ ({ account: "/acct/lantern" }),
      });
    reads("/acct/harbor", 99, now - 120_000);
    reads("/acct/lantern", 10, now - 60_000, now + 3 * HOUR);
    reads("/acct/lantern", 11, now, now + 3 * HOUR);
    expect(pick()?.account.name).toBe("lantern");
    expect(pick()?.why).toMatch(/passed over harbor at 99%/);
    // Its window reset: harbor is unused again.
    expect(pick(now + 2 * HOUR)?.account.name).toBe("harbor");
  });

  it("passes over an account a swap left at its rate limit, until it resets or works again (RISA-4771)", async () => {
    const { startAccountOf } = await import("./lanes.ts");
    const now = Date.now();
    const usage = join(root, "usage-swapped");
    mkdirSync(usage, { recursive: true });
    const reads = (session, account, percent, at) =>
      writeReading(usage, {
        session,
        account,
        now: at,
        limits: { fiveHour: { percent, resetsAt: now + 3 * HOUR } },
      });
    const pick = (at = now) =>
      startAccountOf(/** @type {any} */ ({ ...p, usage }), {
        fleet: null,
        env,
        now: at,
        acct: /** @type {any} */ ({ account: "/acct/lantern" }),
      });
    const harbor = { account: "/acct/harbor" };
    reads("prd-x", "/acct/harbor", 60, now - 300_000);
    markStalled(usage, "prd-x", { ...harbor, resetsAt: now + HOUR, now: now - 240_000 });
    // The dispatcher's swap marks the same session on the same account, then it reopens on the other.
    markStalled(usage, "prd-x", { ...harbor, error: "swap", resetsAt: now - 180_000, now: now - 180_000 });
    expect(pick()?.why).toMatch(/passed over harbor stalled/);
    reads("prd-x", "/acct/lantern", 70, now - 60_000);
    expect(pick()?.account.name).toBe("lantern");
    expect(pick()?.why).toMatch(/passed over harbor stalled/);
    expect(pick(now + 2 * HOUR)?.account.name).toBe("harbor");
    // Another session's call on harbor was answered since: the limit no longer holds.
    reads("prd-y", "/acct/harbor", 5, now - 30_000);
    expect(pick()?.account.name).toBe("harbor");
  });

  it("picks right for a missing, an old and a normal reading of both accounts", async () => {
    const { startAccountOf } = await import("./lanes.ts");
    const now = Date.now();
    /** Each kind of reading: its percent, its age and its reset; null: no file. @type {Record<string, [number, number, number] | null>} */
    const kinds = {
      missing: null,
      old: [60, 2 * HOUR, now + HOUR],
      reset: [60, 6 * HOUR, now - HOUR],
      normal: [30, 60_000, now + HOUR],
    };
    // What each counts at: missing and reset 0, normal 30, old 60; a tie is the first account's.
    const counts = { missing: 0, old: 60, reset: 0, normal: 30 };
    for (const [h, harbor] of Object.entries(kinds))
      for (const [l, lantern] of Object.entries(kinds)) {
        const usage = join(root, `usage-${h}-${l}`);
        mkdirSync(usage, { recursive: true });
        for (const [name, r] of /** @type {const} */ ([
          ["harbor", harbor],
          ["lantern", lantern],
        ]))
          if (r)
            writeFileSync(
              join(usage, `prd-${name}.json`),
              JSON.stringify({
                session: `prd-${name}`,
                account: `/acct/${name}`,
                windows: { fiveHour: { percent: r[0], at: now - r[1], resetsAt: r[2] } },
              }),
            );
        for (const current of ["harbor", "lantern"]) {
          const got = startAccountOf(/** @type {any} */ ({ ...p, usage }), {
            fleet: null,
            env,
            now,
            acct: /** @type {any} */ ({ account: `/acct/${current}` }),
          });
          expect(got?.account.name, `harbor ${h}, lantern ${l}, on ${current}`).toBe(
            counts[/** @type {keyof typeof counts} */ (l)] < counts[/** @type {keyof typeof counts} */ (h)]
              ? "lantern"
              : "harbor",
          );
        }
      }
  });

  it("machine-locked opens on the default account whatever the headroom, and follows a switch", async () => {
    const { startAccountOf } = await import("./lanes.ts");
    const at = (mode, account) => {
      const machine = join(root, `machine-${mode}.json`);
      writeFileSync(
        machine,
        JSON.stringify({
          repos: [],
          ...(mode ? { accountMode: mode } : {}),
          accounts: [
            { name: "harbor", dir: "/acct/harbor" },
            { name: "lantern", dir: "/acct/lantern" },
          ],
        }),
      );
      return startAccountOf(/** @type {any} */ (p), {
        fleet: null,
        env: { ...env, RISA_MACHINE_CONFIG: machine },
        now: Date.now(),
        acct: /** @type {any} */ ({ account }),
      });
    };
    // harbor is at 70%, lantern at 20%: headroom picks lantern, the lock keeps the default.
    expect(at("machine-locked", "/acct/harbor")?.account.name).toBe("harbor");
    expect(at("machine-locked", "/acct/lantern")?.account.name).toBe("lantern");
    expect(at("balanced", "/acct/harbor")?.account.name).toBe("lantern");
    expect(at(undefined, "/acct/harbor")?.account.name).toBe("lantern");
  });
});
