// `risa account` (account-front.ts): status, swap and use. Every machine config, state file, Claude
// config folder and readings folder here is a temp one; none is the machine's own.
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { accountStatus, statusText, useState, useText } from "./account-front.ts";
import { toolCmd } from "../config/config.ts";
import { loadMachineConfig } from "../config/machine.ts";
import { fleetLanesOf } from "../scheduling/door.ts";
import { processOf } from "../shared/processes.ts";
import { readAccountState, writeAccountState } from "../providers/door.ts";
import { drainSettings } from "../scheduling/drain-facts.ts";
import { runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";

const ACCOUNT = new URL("./account-front.ts", import.meta.url).pathname;
const ACCOUNTS = [
  { name: "main", dir: "~/.claude" },
  { name: "work", dir: "/acct/work" },
];

let tmp = "";
beforeAll(() => {
  tmp = realpathSync(tempDir("account-"));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("risa account swap", () => {
  it("writes the state with from and why, refuses the current account, and prints what follows", () => {
    const machine = join(tmp, "swap-machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [], accounts: ACCOUNTS }));
    const state = join(tmp, "swap/account.json");
    const usage = join(tmp, "swap-usage");
    mkdirSync(usage, { recursive: true });
    const env = {
      ...process.env,
      HOME: join(tmp, "swap-home"),
      RISA_MACHINE_CONFIG: machine,
      RISA_ACCOUNT_STATE: state,
      RISA_USAGE_DIR: usage,
      RISA_SESSIONS_DIR: join(testTempDir("risa-account-swap-"), ".loops", ".sessions"),
    };
    const run = (/** @type {string[]} */ args) =>
      runGroup(process.execPath, [ACCOUNT, ...args], { encoding: "utf8", env });
    const before = Date.now();
    const r = run(["swap", "work", "--why", "main at 97%"]);
    expect([r.status, r.stderr]).toEqual([0, ""]);
    expect(r.stdout).toMatch(/^Swapped to work \(\/acct\/work\) from main: main at 97%\.$/m);
    expect(r.stdout).toContain("still on main is told");
    const s = readAccountState(state);
    expect(s).toMatchObject({ account: "work", from: "main", why: "main at 97%", auto: false });
    expect(Date.parse(s?.at ?? "")).toBeGreaterThanOrEqual(before - 1000);
    const again = run(["swap", "work"]);
    expect([again.status, again.stderr]).toEqual([1, "account swap: work is already the current account\n"]);
    // No name: the other one (main), back again.
    const back = run(["swap"]);
    expect(back.status).toBe(0);
    expect(readAccountState(state)).toMatchObject({ account: "main", from: "work", why: "by hand" });
  });

  it("refuses with no accounts", () => {
    const r = runGroup(process.execPath, [ACCOUNT, "swap", "work"], {
      encoding: "utf8",
      env: {
        ...process.env,
        RISA_MACHINE_CONFIG: "",
        RISA_ACCOUNT_STATE: join(tmp, "none.json"),
        RISA_SESSIONS_DIR: join(testTempDir("risa-account-none-"), ".loops", ".sessions"),
      },
    });
    expect([r.status, r.stderr]).toEqual([1, expect.stringMatching(/names no accounts/)]);
  });
});

describe("risa account use", () => {
  const NOW = Date.parse("2026-11-28T10:00:00Z");

  it("sets the state with auto: false and no from; refuses the current or an unknown account", () => {
    expect(useState(ACCOUNTS, ACCOUNTS[0], "work", NOW)).toEqual({
      account: ACCOUNTS[1],
      state: { account: "work", at: new Date(NOW).toISOString(), why: "use", auto: false },
    });
    expect(useState(ACCOUNTS, ACCOUNTS[0], "main", NOW)).toEqual({
      error: "main is already the current account",
    });
    expect(useState(ACCOUNTS, ACCOUNTS[0], "gone", NOW)).toEqual({
      error: "no account named gone (main, work)",
    });
    expect(useState([], null, "work", NOW)).toHaveProperty("error");
    const text = useText(ACCOUNTS[0], ACCOUNTS[1]);
    expect(text).toContain(`\`${toolCmd.prd} account status\``);
    expect(text).toContain("/status");
    expect(text).toContain("Running sessions stay where they are, on main");
    expect(text).toContain("can't message each other");
    expect(text).toContain("the backlog session with the inbox");
  });

  it("writes the state file from the CLI, and refuses the current account", () => {
    const machine = join(tmp, "use-machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [], accounts: ACCOUNTS }));
    const state = join(tmp, "use/account.json");
    const env = {
      ...process.env,
      HOME: join(tmp, "use-home"),
      RISA_MACHINE_CONFIG: machine,
      RISA_ACCOUNT_STATE: state,
      RISA_SESSIONS_DIR: join(testTempDir("risa-account-use-"), ".loops", ".sessions"),
    };
    const run = (/** @type {string[]} */ args) =>
      runGroup(process.execPath, [ACCOUNT, ...args], { encoding: "utf8", env });
    const r = run(["use", "work"]);
    expect([r.status, r.stderr]).toEqual([0, ""]);
    expect(r.stdout).toMatch(/^Now using work \(\/acct\/work\) instead of main:/);
    const s = readAccountState(state);
    expect(s).toMatchObject({ account: "work", auto: false });
    expect(s).not.toHaveProperty("from");
    const again = run(["use", "work"]);
    expect([again.status, again.stderr]).toEqual([1, "account use: work is already the current account\n"]);
    expect(run(["use", "gone"]).status).toBe(1);
    expect(run(["use"]).status).toBe(2);
  });

  it("unpins the lanes in RISA_SESSIONS_DIR, and under Vitest refuses a records' folder outside the temp dir", () => {
    const root = testTempDir("risa-account-unpin-");
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [], accounts: ACCOUNTS }));
    const record = (/** @type {string} */ dir, /** @type {string} */ account) => {
      mkdirSync(dir, { recursive: true });
      const f = join(dir, "prd-x.json");
      writeFileSync(f, JSON.stringify({ name: "prd-x", account, accountAt: "2026-01-01T00:00:00.000Z" }));
      return f;
    };
    const env = (/** @type {Record<string, string>} */ more) => ({
      ...process.env,
      HOME: join(root, "home"),
      RISA_MACHINE_CONFIG: machine,
      RISA_ACCOUNT_STATE: join(root, "state", "account.json"),
      ...more,
    });
    // In the temp dir: unpinned.
    const inTemp = join(root, "repo", ".loops", ".sessions");
    const f = record(inTemp, "main");
    const r = runGroup(process.execPath, [ACCOUNT, "use", "work"], {
      encoding: "utf8",
      env: env({ RISA_SESSIONS_DIR: inTemp }),
    });
    expect([r.status, r.stderr]).toEqual([0, ""]);
    expect(r.stdout).toContain("Lanes unpinned from their old account, to reopen on work: prd-x.");
    expect(JSON.parse(readFileSync(f, "utf8"))).toEqual({ name: "prd-x" });
    // A records' folder outside the run's temp dir (RISA_TEST_TEMP and TMPDIR moved off it)
    // stands in for a real checkout's: refused, the record untouched.
    const outside = join(root, "live", ".loops", ".sessions");
    const g = record(outside, "work");
    const before = readFileSync(g, "utf8");
    const refused = runGroup(process.execPath, [ACCOUNT, "use", "main"], {
      encoding: "utf8",
      env: env({
        RISA_SESSIONS_DIR: outside,
        TMPDIR: join(root, "elsewhere"),
        RISA_TEST_TEMP: join(root, "elsewhere"),
      }),
    });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toMatch(/refusing to write session records .* under Vitest/);
    expect(readFileSync(g, "utf8")).toBe(before);
  });
});

describe("risa account status", () => {
  it("lists each account, the current one, its plan and reading, and the pinned repo", () => {
    const home = join(tmp, "home");
    const work = join(tmp, "work");
    mkdirSync(home, { recursive: true });
    mkdirSync(work, { recursive: true });
    writeFileSync(
      join(home, ".claude.json"),
      JSON.stringify({ oauthAccount: { organizationRateLimitTier: "default_claude_max_5x" } }),
    );
    const machine = join(tmp, "machine.json");
    writeFileSync(
      machine,
      JSON.stringify({
        repos: [{ path: "/repos/app", claudeConfigDir: "/acct/app" }, { path: "/repos/other" }],
        accounts: [
          { name: "main", dir: "~/.claude" },
          { name: "work", dir: work },
        ],
      }),
    );
    const state = join(tmp, "status-state.json");
    writeAccountState(state, { account: "work" });
    const usage = join(tmp, "usage");
    mkdirSync(usage);
    const now = Date.now();
    const reading = (/** @type {string} */ session, /** @type {number} */ percent, account = {}) =>
      writeFileSync(
        join(usage, `${session}.json`),
        JSON.stringify({
          session,
          pid: 1,
          at: new Date(now).toISOString(),
          windows: {
            fiveHour: {
              percent,
              resetsAt: new Date(now + 3_600_000).toISOString(),
              at: new Date(now).toISOString(),
            },
          },
          ...account,
        }),
      );
    reading("backlog", 30);
    reading("prd-x", 70, { account: work });
    const env = {
      ...process.env,
      HOME: home,
      RISA_MACHINE_CONFIG: machine,
      RISA_ACCOUNT_STATE: state,
      RISA_USAGE_DIR: usage,
      RISA_SESSIONS_DIR: join(testTempDir("risa-account-swap-"), ".loops", ".sessions"),
    };
    delete env.CLAUDE_CONFIG_DIR;
    // The temp HOME's .claude.json, not the tests' missing one (test-env.mjs).
    delete env.RISA_CLAUDE_CONFIG;
    const run = (/** @type {string[]} */ args) =>
      runGroup(process.execPath, [ACCOUNT, ...args], { encoding: "utf8", env });
    const r = run(["status", "--json"]);
    expect(r.stderr).toBe("");
    const s = JSON.parse(r.stdout);
    expect(s.current).toBe("work");
    expect(s.accounts.map((/** @type {any} */ a) => [a.name, a.account, a.current])).toEqual([
      ["main", null, false],
      ["work", work, true],
    ]);
    expect(s.accounts[0].plan?.key).toMatch(/max_5x|max-5x|5x/i);
    expect(s.accounts[1].plan).toBeNull();
    expect(s.accounts.map((/** @type {any} */ a) => a.usage.fiveHour?.percent)).toEqual([30, 70]);
    expect(s.pinned).toEqual([{ path: "/repos/app", claudeConfigDir: "/acct/app" }]);
    const text = run([]);
    expect(text.status).toBe(0);
    expect(text.stdout).toMatch(/^\* work /m);
    expect(text.stdout).toMatch(/^ {2}\/repos\/app {2}\/acct\/app$/m);
    expect(run(["bogus"]).status).toBe(2);
    expect(run(["swap", "--why"]).status).toBe(2);
  });

  it("shows the drain line the gates enforce: RISA_USAGE_DRAIN over the machine config's, capped at the stop line", () => {
    const machine = {
      path: "/fictional/machine.json",
      repos: [],
      accounts: [{ name: "solo", dir: "/acct/solo" }],
    };
    const pro = { key: "default_claude_pro", label: "Pro" };
    const status = (/** @type {Record<string, string>} */ extra, plan = pro) =>
      accountStatus({
        machine: /** @type {any} */ (machine),
        env: { HOME: "/h", RISA_ACCOUNT_STATE: "", ...extra },
        usage: () => null,
        planOf: () => plan,
        drainSettings,
      });
    const shown = (/** @type {ReturnType<typeof status>} */ s) =>
      statusText(s, () => "no reading")
        .split("\n")[1]
        .replace(/^. solo {2}\/acct\/solo {2}/, "");
    // The lower of the two windows' drain lines (RISA-1402: 98% of the 5-hour, 99% of the weekly), on every plan.
    let s = status({});
    expect([s.accounts[0].drainLine, shown(s)]).toEqual([98, "Pro, drain line 98%"]);
    s = status({ RISA_USAGE_DRAIN: "80" });
    expect([s.accounts[0].drainLine, shown(s)]).toEqual([80, "Pro, RISA_USAGE_DRAIN: drain line 80%"]);
    s = status({ RISA_USAGE_STOP: "85" });
    expect([s.accounts[0].drainLine, shown(s)]).toEqual([85, "Pro, RISA_USAGE_STOP: drain line 85%"]);
    s = status({}, null);
    expect([s.accounts[0].drainLine, shown(s)]).toEqual([98, "plan unknown, drain line 98%"]);
  });

  it("carries the mode in force with its source, and each account's lanes across the fleet (RISA-1782)", () => {
    const root = testTempDir("account-status-fleet-");
    const sessions = join(root, "sessions");
    const usage = join(root, "usage");
    for (const d of [sessions, usage]) mkdirSync(d, { recursive: true });
    const file = join(root, "machine.json");
    const accounts = [
      { name: "personal", dir: "/acct/personal" },
      { name: "work", dir: "/acct/work" },
    ];
    writeFileSync(file, JSON.stringify({ repos: [], accounts, accountMode: "round-robin" }));
    const env = {
      HOME: root,
      RISA_MACHINE_CONFIG: file,
      RISA_ACCOUNT_STATE: "",
      RISA_CONFIG: FIXTURE_CONFIG,
    };
    const machine = loadMachineConfig({ env });
    // One live lane here on work, and running claims on two machines: this one's own isn't counted twice.
    const now = Date.now();
    const started = new Date(/** @type {any} */ (processOf(process.pid, now)).startedMs).toISOString();
    writeFileSync(
      join(sessions, "prd-oven-timer.json"),
      JSON.stringify({
        pid: process.pid,
        started,
        kind: "prd",
        managed: true,
        topic: "oven-timer",
        account: "work",
      }),
    );
    const at = new Date(now - 60_000).toISOString();
    const claim = (/** @type {string} */ topic, /** @type {string} */ on, /** @type {string} */ account) => ({ project: "bakery", topic, machine: on, account, at, renewedAt: at, state: "running" }); // prettier-ignore
    const claims = [
      claim("oven-timer", "mac-a", "work"),
      claim("bread-log", "mac-b", "work"),
      claim("pie-rack", "mac-b", "personal"),
      claim("flour-scale", "mac-c", "personal"),
    ];
    const fleet = /** @type {any} */ ({
      targetOf: () => ({ store: {}, project: "bakery" }),
      claimsNow: () => ({ v: 1, claims }),
    });
    const lanes = fleetLanesOf(
      { usage, sessions },
      { fleet, env, now, acct: /** @type {any} */ ({ account: null }), machine: "mac-a", fleetMode: null },
    );
    const status = (/** @type {any} */ fleetMode) =>
      accountStatus({
        machine,
        env,
        usage: () => null,
        planOf: () => null,
        drainSettings,
        fleetMode,
        fleetLanes: lanes,
      });
    const lanesOf = (/** @type {ReturnType<typeof status>} */ s) =>
      s.accounts.map((a) => [a.name, a.fleetLanes]);
    // The machine's own setting, with no fleet row; then the fleet's lock over it.
    let s = status(null);
    expect(s.mode).toEqual({ mode: "round-robin", account: null, from: "machine", unread: false });
    expect(lanesOf(s)).toEqual([
      ["personal", 2],
      ["work", 2],
    ]);
    s = status({ mode: "fleet-locked", account: "personal", why: "drain it", by: {}, at });
    expect(s.mode).toEqual({ mode: "fleet-locked", account: "personal", from: "fleet", unread: false });
    // The hub unreadable: the machine's setting marked unread, and no lanes.
    s = status("unread");
    expect(s.mode).toMatchObject({ mode: "round-robin", from: "machine", unread: true });
    expect(lanesOf(s)).toEqual([
      ["personal", null],
      ["work", null],
    ]);
    // With none handed in (accounts not chosen here), none is shown.
    const bare = accountStatus({ machine, env, usage: () => null, planOf: () => null, drainSettings });
    expect(bare.accounts.map((a) => a.fleetLanes)).toEqual([null, null]);
    expect(bare.mode.unread).toBe(false);
  });

  it("is routed from risa account, with a usage line", () => {
    const front = new URL("../commands/cli.ts", import.meta.url).pathname;
    const help = runGroup(process.execPath, [front, "account", "--help"], { encoding: "utf8" });
    expect(help.stdout).toMatch(/^ {4}account \[status\] \[--json\] /m);
  });

  it("says there are no accounts when the machine config names none", () => {
    const r = runGroup(process.execPath, [ACCOUNT], {
      encoding: "utf8",
      env: { ...process.env, RISA_MACHINE_CONFIG: "", RISA_ACCOUNT_STATE: "" },
    });
    expect([r.status, r.stdout]).toEqual([0, expect.stringMatching(/^No accounts/)]);
  });
});
