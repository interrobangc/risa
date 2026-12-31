// The state tender's recorder of every account's limits (provider-usage-scan.ts), with a stand-in for the hub's
// call and for the asking of a program. The machine, its accounts and its sessions are fictional.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { markStalled, usageFolder, writeReading } from "../usage/door.ts";
import { providerUsageScan } from "./provider-usage-scan.ts";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const iso = (/** @type {number} */ ms) => new Date(ms).toISOString();
const NAMES = /** @type {const} */ (["five_hour", "weekly", "weekly:fable"]);

/** An answer with WINDOWS, `{ name: [percent, reset] }`; the rest its problem. */
const answer = (
  /** @type {Record<string, [number, number]>} */ windows = {},
  cost = /** @type {any} */ (0),
) => ({
  windows: Object.fromEntries(
    Object.entries(windows).map(([name, [percent, resetsAt]]) => [name, { percent, resetsAt }]),
  ),
  problems: Object.fromEntries(NAMES.filter((n) => !windows[n]).map((n) => [n, `no ${n} given`])),
  cost,
});

/** A machine with the repo `bakery`; ACCOUNTS: its listed ones (`~/<name>`; `spare` is logged out, so never asked), PIN: the repo's folder. */
function machine({ accounts = ["crew", "spare"], pin = /** @type {any} */ (undefined) } = {}) {
  const home = testTempDir("provider-usage-scan-");
  const repo = join(home, "bakery");
  mkdirSync(usageFolder(repo), { recursive: true });
  const dir = (/** @type {string} */ name) => {
    mkdirSync(join(home, name), { recursive: true });
    return join(home, name);
  };
  const listed = accounts.map((name) => ({ name, dir: dir(name) }));
  const config = /** @type {any} */ ({
    repos: [{ path: repo, ...(pin ? { claudeConfigDir: dir(pin) } : {}) }],
    ...(listed.length ? { accounts: listed } : {}),
  });
  const file = join(home, "machine.json");
  writeFileSync(file, JSON.stringify(config));
  const env = { HOME: home, RISA_MACHINE_CONFIG: file, RISA_ACCOUNT_STATE: "" };
  /** @type {{ dir: string | null, at: number, end: (a: any) => Promise<void> }[]} */
  const asks = [];
  /** @type {any[]} */
  const puts = [];
  /** @type {string[]} */
  const logs = [];
  const world = {
    home,
    dir,
    asks,
    puts,
    logs,
    now: NOW,
    logins: /** @type {Record<string, any>} */ ({ spare: { loggedIn: false } }),
    down: false,
    /** What an asking answers at once; null: it is left running. */
    says: /** @type {any} */ (null),
    /** SESSION's reading, written at AT. */
    read: (
      /** @type {string} */ session,
      /** @type {string | null} */ account,
      /** @type {any} */ limits,
      at = NOW,
    ) => writeReading(usageFolder(repo), { session, account, limits, now: at }),
    /** A round of the tender LATER ms on. */
    async round(later = 0) {
      world.now += later;
      await scan({
        machine: "galley",
        config,
        facts: accounts.map((name) => ({
          kind: "account",
          key: name,
          fact: { name, fingerprint: `${name}-1`, loggedIn: true, ...world.logins[name] },
        })),
        now: world.now,
        env,
        log: (line) => logs.push(line),
        call: async (op, args) => {
          expect(op).toBe("provider_usage.put");
          if (world.down) throw new Error("the hub is out");
          puts.push(args);
        },
      });
      // What answered at once is kept before the next round.
      await new Promise((r) => setImmediate(r));
    },
    /** The limits last put of ACCOUNT, by name. */
    limits(/** @type {string} */ account) {
      const found = puts.at(-1).accounts.filter((/** @type {any} */ a) => a.account === account);
      expect(found).toHaveLength(1);
      return Object.fromEntries(found[0].limits.map((/** @type {any} */ l) => [l.name, l]));
    },
  };
  const scan = providerUsageScan({
    askOf: () => (at) =>
      new Promise((resolve) => {
        const end = async (/** @type {any} */ a) => {
          resolve(a);
          await new Promise((r) => setImmediate(r));
        };
        asks.push({ dir: at, at: world.now, end });
        if (world.says) void end(world.says);
      }),
  });
  return world;
}
const percent = (/** @type {any} */ limit) => limit.figure?.percent;

it("puts a session's readings under their provider, account and limits, with the readings' own times", async () => {
  const m = machine();
  const reset = NOW + HOUR;
  m.read("s1", m.dir("crew"), { fiveHour: { percent: 30, resetsAt: reset } }, NOW - 5 * MIN);
  m.read("s1", m.dir("crew"), { fiveHour: { percent: 30, resetsAt: reset } }, NOW - MIN);
  m.read("s2", `codex:${m.dir(".codex")}`, { sevenDay: { percent: 9, resetsAt: NOW + DAY } }, NOW - 5 * HOUR);
  m.read(
    "s3",
    `codex:${m.dir(".codex")}`,
    { fiveHour: { percent: 80, resetsAt: NOW - HOUR } },
    NOW - 5 * HOUR,
  );
  await m.round();
  const [{ machine: name, accounts }] = m.puts;
  expect(name).toBe("galley");
  const told = accounts.map((/** @type {any} */ a) => [a.provider, a.account, a.login]);
  expect(told.sort()).toEqual([
    ["claude", "crew", "crew-1"],
    ["claude", "spare", "spare-1"],
    ["codex", "~/.codex", null],
  ]);
  expect(m.limits("crew").five_hour).toEqual({
    name: "five_hour",
    minutes: 300,
    problem: null,
    figure: { percent: 30, resetsAt: iso(reset), changedAt: iso(NOW - 5 * MIN), readAt: iso(NOW - MIN) },
  });
  const codex = m.limits("~/.codex");
  expect(Object.keys(codex)).toEqual(["five_hour", "weekly"]);
  expect(codex.weekly).toMatchObject({ problem: null, figure: { percent: 9, readAt: iso(NOW - 5 * HOUR) } });
  expect(codex.five_hour).toMatchObject({ problem: expect.any(String), figure: { percent: 80 } });
});

it("takes the figure that changed last, a session's or an asked one", async () => {
  const m = machine();
  const reset = NOW + DAY;
  const week = (/** @type {number} */ p, /** @type {number} */ at) =>
    m.read("s1", m.dir("crew"), { sevenDay: { percent: p, resetsAt: reset } }, at);
  week(40, NOW - HOUR);
  m.says = answer({ weekly: [45, reset] });
  await m.round();
  week(40, NOW + 19 * SEC);
  await m.round(20 * SEC);
  expect(percent(m.limits("crew").weekly)).toBe(45);
  week(50, NOW + 30 * SEC);
  await m.round(20 * SEC);
  expect(percent(m.limits("crew").weekly)).toBe(50);
});

it("puts an account a repo pins and one only a reading names once each, and `default` with none listed", async () => {
  const m = machine({ pin: "pinned" });
  m.read("s1", m.dir("seen"), { fiveHour: { percent: 5, resetsAt: NOW + HOUR } });
  m.read("s2", join(m.home, "gone"), { fiveHour: { percent: 5, resetsAt: NOW + HOUR } });
  await m.round();
  const names = m.puts[0].accounts.map((/** @type {any} */ a) => a.account).sort();
  expect(names).toEqual(["crew", "spare", "~/gone", "~/pinned", "~/seen"]);
  // One whose folder is gone keeps its figure, and is never asked.
  expect(m.limits("~/gone").five_hour).toMatchObject({ problem: null, figure: { percent: 5 } });
  m.says = answer();
  await m.asks[0].end(answer());
  for (let i = 0; i < 5; i++) await m.round(20 * SEC);
  expect(m.asks.map((a) => a.dir).sort()).toEqual(["crew", "pinned", "seen"].map(m.dir));
  const bare = machine({ accounts: [] });
  await bare.round();
  expect(bare.puts[0].accounts.map((/** @type {any} */ a) => a.account)).toEqual(["default"]);
});

it("puts the folder each repo's own project config names, with no account listed", async () => {
  const m = machine({ accounts: [] });
  writeFileSync(
    join(m.home, "bakery", "risa.json"),
    JSON.stringify({
      ...JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")),
      claude: { configDir: m.dir("ember") },
    }),
  );
  await m.round();
  expect(m.puts[0].accounts.map((/** @type {any} */ a) => a.account)).toEqual(["~/ember"]);
});

it("keeps the name `default` for the default folder, whatever the config lists", async () => {
  const m = machine({ accounts: ["default", "spare"] });
  m.dir(".claude");
  m.read("s1", null, { fiveHour: { percent: 5, resetsAt: NOW + HOUR } });
  await m.round();
  const names = m.puts[0].accounts.map((/** @type {any} */ a) => [a.account, a.login]);
  expect(names.sort()).toEqual([["default", null], ["spare", "spare-1"], ["~/default", "default-1"]]); // prettier-ignore
  expect(percent(m.limits("default").five_hour)).toBe(5);
});

it("puts the default folder once when a project config names it", async () => {
  const m = machine({ accounts: [] });
  const config = {
    ...JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8")),
    claude: { configDir: m.dir(".claude") },
  };
  writeFileSync(join(m.home, "bakery", "risa.json"), JSON.stringify(config));
  await m.round();
  expect(m.puts[0].accounts.map((/** @type {any} */ a) => a.account)).toEqual(["default"]);
});

it("tells of and asks an account that met its limit before any figure of it was read", async () => {
  const m = machine();
  m.logins.crew = { loggedIn: false };
  markStalled(usageFolder(join(m.home, "bakery")), "s1", { account: m.dir("ember"), now: NOW });
  await m.round();
  expect(m.limits("~/ember").weekly).toMatchObject({ figure: null, problem: expect.any(String) });
  expect(m.asks.map((a) => a.dir)).toEqual([m.dir("ember")]);
});

it("puts both limits of a Codex home with no reading, each with its problem", async () => {
  const m = machine();
  m.dir(".codex");
  await m.round();
  for (const limit of Object.values(m.limits("~/.codex")))
    expect(limit).toMatchObject({ figure: null, problem: expect.any(String) });
});

it("asks an idle Codex every 30 minutes, and its answer takes the place of a session's old figure", async () => {
  // Every Claude account is logged out: only Codex is asked.
  const m = machine({ accounts: ["larder", "spare"], pin: "spare" });
  m.logins.larder = { loggedIn: false };
  const home = m.dir(".codex");
  const reset = NOW + 5 * DAY;
  m.read("s1", `codex:${home}`, { sevenDay: { percent: 56, resetsAt: reset } }, NOW - DAY);
  await m.round();
  expect(m.asks.map((a) => a.dir)).toEqual([home]);
  await m.asks[0].end({ windows: { weekly: { percent: 85, resetsAt: reset } }, problems: { five_hour: "not given" }, cost: null }); // prettier-ignore
  await m.round(20 * SEC);
  const codex = m.limits("~/.codex");
  expect(Object.keys(codex)).toEqual(["five_hour", "weekly"]);
  expect(codex.weekly).toMatchObject({ problem: null, figure: { percent: 85, changedAt: iso(NOW) } });
  expect(codex.five_hour).toMatchObject({ problem: "not given", figure: null });
  await m.round(29 * MIN);
  expect(m.asks).toHaveLength(1);
  await m.round(MIN);
  expect(m.asks).toHaveLength(2);
});

it("goes on asking Codex after an asking of Claude cost something", async () => {
  const m = machine();
  const home = m.dir(".codex");
  m.says = answer({ weekly: [31, NOW + DAY] }, 0.02);
  await m.round();
  m.says = answer({ weekly: [9, NOW + DAY] });
  await m.round(20 * SEC);
  await m.round(HOUR);
  expect(m.asks.map((a) => a.dir)).toEqual([m.dir("crew"), home, home]);
});

it("asks one account at a time without waiting for it, and none again within 30 minutes", async () => {
  const m = machine({ accounts: ["crew", "larder", "attic"] });
  m.logins.attic = { loggedIn: false };
  await m.round();
  expect(m.limits("crew").weekly).toMatchObject({ figure: null, problem: expect.any(String) });
  await m.round(20 * SEC);
  expect(m.asks.map((a) => a.dir)).toEqual([m.dir("crew")]);
  const full = answer({ five_hour: [1, NOW + 5 * HOUR], weekly: [2, NOW + DAY], "weekly:fable": [43, NOW + DAY] }); // prettier-ignore
  await m.asks[0].end(full);
  await m.round(20 * SEC);
  expect(m.limits("crew")["weekly:fable"]).toMatchObject({ problem: null, figure: { percent: 43 } });
  await m.asks[1].end(full);
  m.says = full;
  for (let i = 0; i < 28; i++) await m.round(MIN);
  expect(m.asks.map((a) => a.dir)).toEqual([m.dir("crew"), m.dir("larder")]);
  await m.round(2 * MIN);
  await m.round(MIN);
  expect(m.asks.slice(2).map((a) => a.dir)).toEqual([m.dir("crew"), m.dir("larder")]);
  expect(m.limits("attic").weekly.problem).toMatch(/logged out/);
});

it("asks an account at its limit after 60 minutes, and one with Fable's alone spent after 30", async () => {
  const spent = {
    five_hour: [10, NOW + 5 * HOUR],
    weekly: [100, NOW + DAY],
    "weekly:fable": [10, NOW + DAY],
  };
  const fable = { ...spent, weekly: [10, NOW + DAY], "weekly:fable": [100, NOW + DAY] };
  for (const [windows, minutes] of /** @type {[any, number][]} */ ([
    [spent, 60],
    [fable, 30],
  ])) {
    // prettier-ignore
    const m = machine();
    m.says = answer(windows);
    await m.round();
    await m.round((minutes - 1) * MIN);
    expect(m.asks).toHaveLength(1);
    await m.round(MIN);
    expect(m.asks).toHaveLength(2);
  }
});

it("asks an account a session is stalled on after 60 minutes, and still asks it", async () => {
  const m = machine();
  m.says = answer({ weekly: [10, NOW + DAY] });
  markStalled(usageFolder(join(m.home, "bakery")), "s1", { account: m.dir("crew"), resetsAt: NOW + DAY, now: NOW }); // prettier-ignore
  await m.round();
  await m.round(59 * MIN);
  expect(m.asks).toHaveLength(1);
  await m.round(MIN);
  expect(m.asks).toHaveLength(2);
});

it("asks a minute after a known reset, once, though the answer still shows the old figure", async () => {
  const m = machine();
  const reset = NOW + 10 * MIN;
  m.says = answer({ weekly: [100, reset] });
  await m.round();
  await m.round(10 * MIN + 30 * SEC);
  expect(m.asks).toHaveLength(1);
  await m.round(30 * SEC);
  expect(m.asks).toHaveLength(2);
  await m.round(MIN);
  await m.round(5 * MIN);
  expect(m.asks).toHaveLength(2);
  expect(m.limits("crew").weekly).toMatchObject({ figure: { percent: 100 }, problem: expect.any(String) });
});

it("keeps a reset that a new figure replaced, and asks after it", async () => {
  const m = machine();
  m.says = answer({ weekly: [10, NOW + DAY] });
  const read = (/** @type {number} */ reset, /** @type {number} */ at) =>
    m.read("s1", m.dir("crew"), { fiveHour: { percent: 20, resetsAt: reset } }, at);
  read(NOW + 10 * MIN, NOW - MIN);
  await m.round();
  read(NOW + 5 * HOUR, NOW + 10 * MIN);
  await m.round(11 * MIN);
  expect(m.asks).toHaveLength(2);
});

it("puts the figure of a limit reset by hand, and asks each 30 minutes again", async () => {
  const m = machine();
  m.says = answer({ weekly: [100, NOW + DAY] });
  await m.round();
  m.says = answer({ weekly: [0, NOW + DAY] });
  await m.round(60 * MIN);
  await m.round(20 * SEC);
  expect(m.limits("crew").weekly).toMatchObject({ problem: null, figure: { percent: 0 } });
  await m.round(30 * MIN);
  expect(m.asks).toHaveLength(3);
});

it("asks no account after an asking that cost something, keeps its figures and logs it once", async () => {
  const m = machine({ accounts: ["crew", "larder"] });
  m.says = answer({ weekly: [31, NOW + DAY] }, 0.02);
  for (let i = 0; i < 5; i++) await m.round(20 * SEC);
  await m.round(3 * HOUR);
  expect(m.asks).toHaveLength(1);
  expect(m.logs).toHaveLength(1);
  expect(m.limits("crew").weekly).toMatchObject({ problem: null, figure: { percent: 31 } });
  for (const account of ["crew", "larder"]) expect(m.limits(account)["weekly:fable"].problem).toMatch(/cost/);
});

it("keeps the earlier figures over a failed asking, with its problem, until a session reads one again", async () => {
  const m = machine();
  m.says = answer({ weekly: [31, NOW + DAY] });
  await m.round();
  m.says = answer();
  await m.round(30 * MIN);
  await m.round(20 * SEC);
  expect(m.limits("crew").weekly).toMatchObject({ problem: "no weekly given", figure: { percent: 31 } });
  m.read("s1", m.dir("crew"), { sevenDay: { percent: 31, resetsAt: NOW + DAY } }, m.now + 10 * SEC);
  await m.round(20 * SEC);
  expect(m.limits("crew").weekly.problem).toBeNull();
});

it("drops what was asked of a login that changed, one still running too, and asks the new one", async () => {
  const m = machine();
  m.says = answer({ "weekly:fable": [70, NOW + DAY] });
  await m.round();
  await m.round(20 * SEC);
  expect(percent(m.limits("crew")["weekly:fable"])).toBe(70);
  m.says = null;
  m.logins.crew = { fingerprint: "crew-2" };
  await m.round(20 * SEC);
  expect(m.limits("crew")["weekly:fable"].figure).toBeNull();
  expect(m.puts.at(-1).accounts[0]).toMatchObject({ login: "crew-2", loginAt: iso(NOW + 40 * SEC) });
  expect(m.asks).toHaveLength(2);
  m.logins.crew = { fingerprint: "crew-3" };
  await m.round(20 * SEC);
  await m.asks[1].end(answer({ "weekly:fable": [71, NOW + DAY] }));
  await m.round(20 * SEC);
  expect(m.limits("crew")["weekly:fable"].figure).toBeNull();
  expect(m.asks).toHaveLength(3);
});

it("puts unchanged figures once a minute, a changed one at the next gathering, and a failed put again", async () => {
  const m = machine();
  const five = (/** @type {number} */ p, /** @type {number} */ at) =>
    m.read("s1", m.dir("crew"), { fiveHour: { percent: p, resetsAt: NOW + 5 * HOUR } }, at);
  five(10, NOW - MIN);
  await m.round();
  await m.round(5 * SEC);
  five(10, NOW + 19 * SEC);
  await m.round(15 * SEC);
  await m.round(20 * SEC);
  expect(m.puts).toHaveLength(1);
  await m.round(20 * SEC);
  expect(m.puts).toHaveLength(2);
  five(11, m.now + SEC);
  m.down = true;
  await expect(m.round(20 * SEC)).rejects.toThrow("the hub is out");
  m.down = false;
  await m.round(20 * SEC);
  expect(m.puts).toHaveLength(3);
  expect(percent(m.limits("crew").five_hour)).toBe(11);
});
