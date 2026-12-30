// Every account's limits on the hub (loops/usage/hub-provider-usage.ts and the views of its migration), on one
// hub of its own (freshHub). Each test has a machine of its own. Machines, accounts and logins are fictional.
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HubOld, MIGRATIONS_DIR, connect, migrate, migrationFiles } from "../store/hub-db.ts";
import { OPS } from "../store/hub-ops.ts";
import { freshHub } from "../test-support/test-hub.ts";
import { removeTemp, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { createReader } from "../../types/hub-read.mjs";
import { LIMIT_MINUTES, providerUsageSchema } from "./hub-provider-usage.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// The views compare a reset with the hub's own clock.
const NOW = Date.now();
const iso = (/** @type {number} */ ms) => new Date(ms).toISOString();

/** @type {any} */
let db;
/** @type {() => Promise<void>} */
let drop;
/** @type {string} */
let folder;
beforeAll(async () => {
  folder = tempDir("hub-provider-usage-");
  const hub = await freshHub(folder);
  drop = hub.drop;
  db = await connect(hub.url);
});
afterAll(async () => {
  await db?.end();
  await drop?.();
  if (folder) removeTemp(folder);
});

/** A figure of PERCENT that changed at AT, read then too unless READ says when, resetting at RESET. */
const fig = (/** @type {any} */ percent, at = NOW, { read = at, reset = NOW + 3 * DAY } = {}) => ({
  percent,
  resetsAt: reset === null ? null : iso(reset),
  changedAt: iso(at),
  readAt: iso(read),
});
/** Puts MACHINE's one limit NAME of the account `crew`. */
const put = (
  /** @type {string} */ machine,
  /** @type {any} */ figure,
  {
    name = "weekly",
    login = "crumb",
    problem = null,
    now = NOW,
    account = "crew",
    loginAt = null,
  } = /** @type {any} */ ({}),
) =>
  OPS["provider_usage.put"](db, {
    machine,
    accounts: [
      {
        provider: "claude",
        account,
        login,
        loginAt,
        limits: [{ name, minutes: LIMIT_MINUTES[name] ?? 300, problem, figure }],
      },
    ],
    now: iso(now),
  });
const reader = () => createReader((text) => db.query(text));
/** MACHINE's current limits, and every figure they had. */
const current = async (/** @type {string} */ machine) =>
  (await reader().provider_usage()).filter((r) => r.machine === machine);
const history = async (/** @type {string} */ machine) =>
  (await reader().provider_usage_history()).filter((r) => r.machine === machine);
const percents = async (/** @type {string} */ machine) => (await history(machine)).map((r) => r.percent);
const at = (/** @type {any} */ v) => (v == null ? null : new Date(v).getTime());

describe("provider_usage.put", () => {
  it("keeps one row for a figure read twice, its read time moved and never back", async () => {
    expect(await put("oven", fig(20, NOW - HOUR))).toEqual({ added: 1 });
    expect(await put("oven", fig(20, NOW - HOUR, { read: NOW }))).toEqual({ added: 0 });
    await put("oven", fig(20, NOW - HOUR, { read: NOW - MIN }));
    const rows = await history("oven");
    expect(rows.map((r) => [r.percent, at(r.changed_at), at(r.read_at)])).toEqual([[20, NOW - HOUR, NOW]]);
  });

  it("adds a row for another percent and for a reset moved past a minute, not for one 30 seconds off", async () => {
    const reset = NOW + DAY;
    await put("whisk", fig(20, NOW - 3 * HOUR, { reset }));
    await put("whisk", fig(20, NOW - 2 * HOUR, { reset: reset + 30_000 }));
    expect(await percents("whisk")).toEqual([20]);
    await put("whisk", fig(21, NOW - HOUR, { reset }));
    await put("whisk", fig(21, NOW, { reset: reset + 2 * MIN }));
    expect(await percents("whisk")).toEqual([20, 21, 21]);
  });

  it("takes the figure that changed last, however late an older one was read", async () => {
    await put("sieve", fig(45, NOW - HOUR, { read: NOW - HOUR }));
    await put("sieve", fig(40, NOW - 2 * HOUR, { read: NOW }));
    expect(await percents("sieve")).toEqual([45]);
    await put("sieve", fig(50, NOW - 30 * MIN, { read: NOW - 30 * MIN }));
    expect((await current("sieve"))[0].percent).toBe(50);
  });

  it("gives a limit never read its row and its problem, and keeps the figure under a later one", async () => {
    await put("ladle", null, { problem: "not read yet" });
    expect((await current("ladle"))[0]).toMatchObject({
      percent: null,
      read_at: null,
      problem: "not read yet",
    });
    await put("ladle", fig(30));
    expect((await current("ladle"))[0]).toMatchObject({ percent: 30, problem: null });
    await put("ladle", null, { problem: "the asking failed" });
    expect((await current("ladle"))[0]).toMatchObject({ percent: 30, problem: "the asking failed" });
    await put("ladle", fig(30));
    expect((await current("ladle"))[0]).toMatchObject({ percent: 30, problem: null });
  });

  it("starts another login's own series, and refuses the former one's figure restated", async () => {
    await put("tray", fig(60, NOW - 3 * HOUR), { now: NOW - 3 * HOUR });
    // The first put under the new login carries what a session still says of the former one.
    await put("tray", fig(60, NOW - 3 * HOUR, { read: NOW - HOUR }), { login: "rye", now: NOW - HOUR });
    expect((await current("tray"))[0]).toMatchObject({
      login: "rye",
      percent: null,
      problem: /** @type {any} */ (expect.any(String)),
    });
    await put("tray", fig(5, NOW - 30 * MIN), { login: "rye" });
    expect((await current("tray"))[0]).toMatchObject({ login: "rye", percent: 5 });
    await put("tray", fig(6, NOW), { login: null });
    expect((await history("tray")).map((r) => [r.login, r.percent])).toEqual([
      ["crumb", 60],
      ["rye", 5],
      ["rye", 6],
    ]);
  });

  it("takes a new login's figure read before a put that was late, by when its machine saw the login", async () => {
    await put("mitt", fig(60, NOW - 3 * HOUR), { now: NOW - 3 * HOUR });
    await put("mitt", fig(5, NOW - HOUR), { login: "rye", loginAt: iso(NOW - HOUR) });
    expect((await current("mitt"))[0]).toMatchObject({ login: "rye", percent: 5, problem: null });
  });

  it("gives the figures stored while the login was unknown to the first one known", async () => {
    await put("jar", fig(10, NOW - HOUR), { login: null });
    await put("jar", fig(11, NOW));
    expect((await history("jar")).map((r) => [r.login, r.percent])).toEqual([
      ["crumb", 10],
      ["crumb", 11],
    ]);
  });

  it("drops figures and limits past 90 days, and leaves what is newer and an account not named", async () => {
    const old = NOW - 91 * DAY;
    await put("crate", fig(1, old), { now: old, account: "gone" });
    await put("crate", fig(2, old), { now: old });
    await put("crate", fig(3, NOW - 89 * DAY), { now: NOW - 89 * DAY, account: "quiet" });
    await put("crate", fig(4));
    expect((await current("crate")).map((r) => [r.account, r.percent])).toEqual([
      ["crew", 4],
      ["quiet", 3],
    ]);
    expect(await percents("crate")).toEqual([3, 4]);
    // A figure already past them isn't stored to be dropped again; its limit is still told of.
    expect(await put("crate", fig(1, old), { account: "gone" })).toEqual({ added: 0 });
    expect((await current("crate")).map((r) => [r.account, r.percent])).toContainEqual(["gone", null]);
  });

  it("refuses what it can't take, and stores nothing of that put", async () => {
    const good = { name: "weekly", minutes: 10_080, problem: null, figure: fig(9) };
    const bad = [
      { ...good, figure: fig("31") },
      { ...good, figure: fig(NaN) },
      { ...good, figure: fig(-1) },
      { ...good, figure: { ...fig(9), readAt: "soon" } },
      { ...good, figure: null },
      { ...good, name: "monthly" },
      { ...good, minutes: 300 },
    ];
    for (const limit of bad)
      await expect(
        OPS["provider_usage.put"](db, {
          machine: "scale",
          accounts: [{ provider: "claude", account: "crew", login: null, limits: [good, limit] }],
        }),
      ).rejects.toThrow(/provider_usage\.put/);
    const fable = { ...good, name: "weekly:fable" };
    for (const [provider, limit] of /** @type {[string, any][]} */ ([
      ["codex", fable],
      ["abacus", good],
    ]))
      // prettier-ignore
      await expect(
        OPS["provider_usage.put"](db, {
          machine: "scale",
          accounts: [{ provider, account: "crew", login: null, limits: [limit] }],
        }),
      ).rejects.toThrow(/provider_usage\.put/);
    expect(await current("scale")).toEqual([]);
  });

  it("is HubOld on a hub below its migration", async () => {
    const dir = testTempDir("hub-provider-usage-");
    for (const f of migrationFiles())
      if (f.n < providerUsageSchema()) copyFileSync(join(MIGRATIONS_DIR, f.file), join(dir, f.file));
    const hub = await freshHub(testTempDir("hub-provider-usage-old-"), undefined, { migrate: false });
    const old = await connect(hub.url);
    try {
      await migrate(old, { dir });
      await expect(OPS["provider_usage.put"](old, { machine: "m", accounts: [] })).rejects.toThrow(HubOld);
    } finally {
      await old.end();
      await hub.drop();
    }
  });
});

describe("the burn rate", () => {
  /** The one limit of MACHINE after a figure of PERCENT, read now, AGO into its window. */
  const after = async (
    /** @type {string} */ machine,
    /** @type {number} */ percent,
    /** @type {number} */ ago,
    name = "weekly",
  ) => {
    const reset = NOW - ago + LIMIT_MINUTES[name] * MIN;
    await put(machine, fig(percent, NOW, { reset }), { name });
    return { reset, row: (await current(machine))[0] };
  };

  it("lasts at a rate that runs out after the reset, and not at one that runs out before", async () => {
    const slow = await after("rolls", 20, 2 * DAY);
    expect(slow.row.burn_per_hour * 24).toBeCloseTo(10, 6);
    expect(at(slow.row.runs_out_at)).toBeCloseTo(NOW + 8 * DAY, -3);
    expect(slow.row.lasts).toBe(true);
    const fast = await after("buns", 40, 2 * DAY);
    expect(at(fast.row.runs_out_at)).toBeCloseTo(NOW + 3 * DAY, -3);
    expect(fast.row.lasts).toBe(false);
  });

  it("says nothing a minute in, but that 100% doesn't last, and gives a rate of 0 for nothing used", async () => {
    const none = { burn_per_hour: null, runs_out_at: null };
    expect((await after("early", 1, MIN)).row).toMatchObject({ ...none, lasts: null });
    expect((await after("spent", 100, MIN)).row).toMatchObject({ ...none, lasts: false });
    expect((await after("idle", 0, 3.5 * DAY)).row).toMatchObject({
      burn_per_hour: 0,
      runs_out_at: null,
      lasts: true,
    });
    // The 5-hour window: 7 minutes in is past its 2%.
    expect((await after("quick", 7, 7 * MIN, "five_hour")).row.burn_per_hour).toBeCloseTo(60, 6);
    // A share so small that its end is past any date a reader holds has none, and lasts; a small one has its own.
    expect((await after("speck", 1e-9, 2 * DAY)).row).toMatchObject({ runs_out_at: null, lasts: true });
    expect(at((await after("grain", 0.001, 2 * DAY)).row.runs_out_at)).toBeCloseTo(
      NOW + 99_999 * 2 * DAY,
      -4,
    );
    // The last years a reader's dates hold are still told.
    const spans = (Date.parse("9986-01-01T00:00:00Z") - NOW) / (2 * DAY);
    const late = (await after("mote", 100 / (spans + 1), 2 * DAY)).row.runs_out_at;
    expect(new Date(late).getUTCFullYear()).toBeGreaterThan(9984);
  });

  it("counts from the reading before an early reset, and not from a fall of a point", async () => {
    const reset = NOW + 3 * DAY;
    await put("loaf", fig(60, NOW - 2 * DAY, { read: NOW - DAY, reset }));
    await put("loaf", fig(2, NOW, { reset: reset + 20_000 }));
    const [row] = await current("loaf");
    expect(at(row.window_started_at)).toBe(NOW - DAY);
    expect(row.burn_per_hour * 24).toBeCloseTo(2, 6);
    await put("crust", fig(49, NOW - DAY, { reset }));
    await put("crust", fig(48, NOW, { reset }));
    expect(at((await current("crust"))[0].window_started_at)).toBe(reset - 7 * DAY);
  });

  it("gives no rate once the reset has passed or with none known, and still the figure", async () => {
    await put("stale", fig(70, NOW - 2 * DAY, { reset: NOW - DAY }));
    await put("open", fig(70, NOW, { reset: null }));
    for (const machine of ["stale", "open"])
      expect((await current(machine))[0]).toMatchObject({ percent: 70, burn_per_hour: null, lasts: null });
  });

  it("is the new login's alone after a change of login", async () => {
    const reset = NOW + 5 * DAY;
    await put("swap", fig(80, NOW - DAY, { reset }), { now: NOW - DAY });
    await put("swap", fig(4, NOW, { reset }), { login: "rye", now: NOW - MIN });
    const [row] = await current("swap");
    expect(row).toMatchObject({ login: "rye", percent: 4 });
    expect(row.burn_per_hour * 24).toBeCloseTo(2, 6);
    expect(await percents("swap")).toEqual([80, 4]);
  });
});
