// The account a start opens on (account.ts headroomAccount) and the host layer's folder
// choice for a session whose record names one (host.ts claudeChoiceFor). Every machine
// config, state file, session record and account here is a temp, fictional one.
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../test-support/config-fixture.mjs";
import { autoSwapDecision, autoSwapState, headroomAccount, leftAccounts } from "./account.ts";
import { CONFIG_DIR_VAR, claudeChoiceFor } from "./host.ts";
import { mergeReadings } from "../cost/usage.ts";
import { tempDir } from "../test-support/test-temp.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";

const NOW = Date.parse("2026-03-04T12:00:00Z");
const HOUR = 3_600_000;
const ACCOUNTS = [
  { name: "harbor", dir: "/acct/harbor" },
  { name: "lantern", dir: "/acct/lantern" },
];
/** A merged reading (usage.mjs mergeReadings's shape), read AGO ms before NOW. */
const reading = (five, seven = null, { ago = 60_000, stalled = [] } = {}) => ({
  known: five !== null || seven !== null,
  at: five === null && seven === null ? null : NOW - ago,
  fiveHour: five === null ? null : { percent: five, resetsAt: NOW + HOUR },
  sevenDay: seven === null ? null : { percent: seven, resetsAt: NOW + 48 * HOUR },
  stalled,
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

  it("sorts an account with no reading after every known one, and ties to the config's order", () => {
    expect(
      headroomAccount({
        accounts: ACCOUNTS,
        readings: { harbor: reading(null), lantern: reading(90) },
        now: NOW,
      })?.account.name,
    ).toBe("lantern");
    expect(headroomAccount({ accounts: ACCOUNTS, readings: {}, now: NOW })).toMatchObject({
      account: { name: "harbor" },
      why: "the most headroom, no reading",
    });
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

describe("claudeChoiceFor with a session's account", () => {
  let root, home, machine, sessions, state, env;
  beforeAll(() => {
    root = tempDir("headroom-test-");
    home = join(root, "home");
    sessions = join(root, "sessions");
    for (const d of [home, sessions, join(root, "pinned"), join(root, "free")])
      mkdirSync(d, { recursive: true });
    machine = join(root, "machine.json");
    state = join(root, "account.json");
    writeFileSync(
      machine,
      JSON.stringify({
        repos: [
          { path: join(root, "pinned"), claudeConfigDir: "/acct/pinned" },
          { path: join(root, "free") },
        ],
        accounts: [
          { name: "harbor", dir: "/acct/harbor" },
          { name: "lantern", dir: "/acct/lantern" },
        ],
      }),
    );
    writeFileSync(state, JSON.stringify({ account: "harbor" }));
    const rec = (name, fields) => writeFileSync(join(sessions, `${name}.json`), JSON.stringify(fields));
    rec("prd-dawn", { kind: "prd", topic: "dawn", account: "lantern" });
    rec("prd-dusk", { kind: "prd", topic: "dusk", account: "nowhere" });
    rec("prd-noon", { kind: "prd", topic: "noon" });
    env = childEnv({
      PATH: process.env.PATH,
      HOME: home,
      RISA_MACHINE_CONFIG: machine,
      RISA_ACCOUNT_STATE: state,
      RISA_CONFIG: FIXTURE_CONFIG,
      RISA_SESSIONS_DIR: sessions,
    });
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const at = (repo, session, extra = {}) =>
    claudeChoiceFor({ main: join(root, repo), role: "orchestrator", session, env: { ...env, ...extra } });

  it("opens on the record's account, after a pin and RISA_CLAUDE_CONFIG_DIR", () => {
    expect(at("free", "prd-dawn")).toEqual({ dir: "/acct/lantern", from: "the session's account (lantern)" });
    expect(at("pinned", "prd-dawn")?.dir).toBe("/acct/pinned");
    expect(at("free", "prd-dawn", { [CONFIG_DIR_VAR]: "/acct/forced" })?.dir).toBe("/acct/forced");
  });

  it("falls back to the current account for an unlisted name, no account or no session", () => {
    const current = { dir: "/acct/harbor", from: "the current account (harbor)" };
    expect(at("free", "prd-dusk")).toEqual(current);
    expect(at("free", "prd-noon")).toEqual(current);
    expect(at("free", "prd-gone")).toEqual(current);
    expect(at("free", undefined)).toEqual(current);
  });

  it("gives session.sh the record's account through the CLI's third argument", () => {
    const start = new URL("../sessions/session-settings.ts", import.meta.url).pathname;
    const r = spawnSync(process.execPath, [start, "prd", join(root, "free"), "prd-dawn"], {
      encoding: "utf8",
      env,
    });
    expect([r.stderr, r.stdout.split("\n")[0]]).toEqual(["", "CLAUDE_CONFIG_DIR=/acct/lantern"]);
    const bare = spawnSync(process.execPath, [start, "prd", join(root, "free")], {
      encoding: "utf8",
      env,
    });
    expect(bare.stdout.split("\n")[0]).toBe("CLAUDE_CONFIG_DIR=/acct/harbor");
  });
});

describe("the dispatcher's start account (dispatch.mjs startAccountOf)", () => {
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
    const { startAccountOf } = await import("../dispatch.mjs");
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

  it("machine-locked opens on the default account whatever the headroom, and follows a switch", async () => {
    const { startAccountOf } = await import("../dispatch.mjs");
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
