// The Claude accounts (account.ts): the current account, its state file, and
// `risa account status`. Every machine config, state file, Claude config folder and
// readings folder here is a temp one; none is the machine's own.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../test-support/config-fixture.mjs";
import {
  accountStatePath,
  SWAP_PERCENT,
  accountStatus,
  autoSwapDecision,
  autoSwapState,
  currentAccount,
  handOffLine,
  readAccountState,
  sliceAccount,
  startEnv,
  statusText,
  swapPercent,
  swapTarget,
  usableTarget,
  useState,
  useText,
  writeAccountState,
} from "./account.ts";
import { toolCmd } from "./config.ts";
import { drainSettings } from "../dispatch/drain-core.ts";
import { tempDir, testTempDir } from "../test-support/test-temp.mjs";

const ACCOUNT = new URL("./account.ts", import.meta.url).pathname;
const ACCOUNTS = [
  { name: "main", dir: "~/.claude" },
  { name: "work", dir: "/acct/work" },
];

let tmp = "";
beforeAll(() => {
  tmp = realpathSync(tempDir("account-"));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("the current account", () => {
  it("is the state's when listed, else the first; none without accounts", () => {
    expect(currentAccount(ACCOUNTS, null)?.name).toBe("main");
    expect(currentAccount(ACCOUNTS, { account: "work" })?.name).toBe("work");
    expect(currentAccount(ACCOUNTS, { account: "gone" })?.name).toBe("main");
    expect(currentAccount([], { account: "work" })).toBeNull();
  });

  it("keeps its state in ~/.risa/account.json, or where RISA_ACCOUNT_STATE says; empty means none", () => {
    expect(accountStatePath({ HOME: "/h" })).toBe("/h/.risa/account.json");
    expect(accountStatePath({ HOME: "/h", RISA_ACCOUNT_STATE: "/x/a.json" })).toBe("/x/a.json");
    expect(accountStatePath({ HOME: "/h", RISA_ACCOUNT_STATE: "" })).toBeNull();
  });

  it("writes the state file and reads it back; a missing or bad one is none", () => {
    const file = join(tmp, "state/account.json");
    expect(readAccountState(file)).toBeNull();
    expect(readAccountState(null)).toBeNull();
    const state = { account: "work", from: "main", at: "2026-11-28T10:00:00.000Z", why: "test", auto: false };
    writeAccountState(file, state);
    expect(readAccountState(file)).toEqual(state);
    writeFileSync(file, "{");
    expect(readAccountState(file)).toBeNull();
  });
});

describe("a headless slice's account (RISA-2733)", () => {
  it("is its orchestrator's: the record's account, else the chosen folder's; none unlisted", () => {
    const env = { HOME: "/h" };
    const at = (/** @type {any} */ prd, /** @type {string | undefined} */ dir) =>
      sliceAccount({ accounts: ACCOUNTS, prd, dir, env })?.name ?? null;
    expect(at({ account: "work", configDir: "/h/.claude" }, "/h/.claude")).toBe("work");
    expect(at({ account: "gone" }, "/h/.claude")).toBe("main");
    expect(at(null, "/acct/work/")).toBe("work");
    // The folder given decides: a record's configDir is configDirFor's to read, not this one's.
    expect(at({ configDir: "/acct/work" }, "/h/.claude")).toBe("main");
    expect([at(null, undefined), at(null, "/acct/other")]).toEqual([null, null]);
    expect(sliceAccount({ accounts: [], prd: { account: "work" }, env })).toBeNull();
  });
});

describe("the swap's target", () => {
  const NOW = Date.parse("2026-11-28T10:00:00Z");
  const three = [...ACCOUNTS, { name: "spare", dir: "/acct/spare" }];
  const at = (/** @type {number} */ percent, resetsAt = NOW + 3_600_000) => ({
    fiveHour: { percent, resetsAt, at: NOW },
    sevenDay: null,
  });

  it("takes a named account, refusing the current one and one not listed", () => {
    expect(swapTarget(ACCOUNTS, ACCOUNTS[0], {}, { name: "work", now: NOW })).toEqual({
      account: ACCOUNTS[1],
    });
    expect(swapTarget(ACCOUNTS, ACCOUNTS[0], {}, { name: "main", now: NOW })).toEqual({
      error: "main is already the current account",
    });
    expect(swapTarget(ACCOUNTS, ACCOUNTS[0], {}, { name: "gone", now: NOW })).toEqual({
      error: "no account named gone (main, work)",
    });
    expect(swapTarget([], null, {}, { name: "work", now: NOW })).toHaveProperty("error");
  });

  it("with no name takes the other account with the lowest reading, one with none counting as usable", () => {
    const readings = { main: at(99), work: at(60), spare: null };
    expect(swapTarget(three, three[0], readings, { now: NOW })).toEqual({ account: three[2] });
    // Known readings: the lowest; a window past its reset no longer counts.
    const known = { main: at(99), work: at(60), spare: at(80) };
    expect(swapTarget(three, three[0], known, { now: NOW })).toEqual({ account: three[1] });
    const reset = { main: at(99), work: at(60), spare: at(80, NOW - 1) };
    expect(swapTarget(three, three[0], reset, { now: NOW })).toEqual({ account: three[2] });
    // Never the current one, however low.
    expect(swapTarget(three, three[1], known, { now: NOW })).toEqual({ account: three[2] });
  });
});

describe("the automatic swap", () => {
  const NOW = Date.parse("2026-11-28T10:00:00Z");
  const HOUR = 3_600_000;
  const five = (/** @type {number} */ percent, resetsAt = NOW + HOUR) => ({
    fiveHour: { percent, resetsAt, at: NOW },
    sevenDay: null,
  });
  const facts = (/** @type {any} */ main, /** @type {any} */ work, state = null) => ({
    accounts: ACCOUNTS,
    current: ACCOUNTS[0],
    drains: { main: { usage: main, line: 95 }, work: { usage: work, line: 95 } },
    state,
    now: NOW,
    swapLine: SWAP_PERCENT,
  });

  it("swaps at 99% on the 5-hour or weekly window with a usable backup; not at 98%, or with the backup at its line", () => {
    expect(SWAP_PERCENT).toBe(99);
    expect(swapPercent({})).toBe(99);
    expect(swapPercent({ RISA_USAGE_SWAP: "97" })).toBe(97);
    expect(swapPercent({ RISA_USAGE_SWAP: "x" })).toBe(99);
    expect(autoSwapDecision(facts(five(98), null))).toBeNull();
    // An unknown backup is usable.
    expect(autoSwapDecision(facts(five(99), null))).toEqual({
      swap: ACCOUNTS[1],
      from: "main",
      why: "main's 5h window at 99%, at or over the swap line 99% (automatic)",
      window: "5h",
      percent: 99,
      resetsAt: NOW + HOUR,
    });
    const weekly = { fiveHour: null, sevenDay: { percent: 99.4, resetsAt: NOW + 24 * HOUR, at: NOW } };
    expect(autoSwapDecision(facts(weekly, five(10)))).toMatchObject({ window: "7d", percent: 99 });
    // The backup at its own drain line: not usable.
    expect(autoSwapDecision(facts(five(99), five(95)))).toBeNull();
    expect(autoSwapDecision(facts(five(99), five(94)))).toMatchObject({ swap: ACCOUNTS[1] });
    // A window past its reset no longer counts.
    expect(autoSwapDecision(facts(five(99, NOW - 1), null))).toBeNull();
    // Without two accounts: none.
    expect(autoSwapDecision({ ...facts(five(99), null), accounts: [ACCOUNTS[0]] })).toBeNull();
  });

  it("never moves back to an account an automatic swap left before its reset; past it, it may", () => {
    // work is current: an automatic swap left main, its reset an hour ahead.
    const left = { account: "work", from: "main", auto: true, resetsAt: new Date(NOW + HOUR).toISOString() };
    const onWork = (/** @type {any} */ state) => ({
      ...facts(null, five(99), state),
      current: ACCOUNTS[1],
    });
    expect(autoSwapDecision(onWork(left))).toBeNull();
    expect(usableTarget(onWork(left))).toBeNull();
    const past = { ...left, resetsAt: new Date(NOW - 1).toISOString() };
    expect(autoSwapDecision(onWork(past))).toMatchObject({ swap: ACCOUNTS[0] });
    // A swap by hand holds nothing back.
    expect(autoSwapDecision(onWork({ ...left, auto: false }))).toMatchObject({ swap: ACCOUNTS[0] });
  });

  it("never moves to a backup with a rate-limit stall holding, whatever its percent (RISA-1153)", () => {
    const stalled = (/** @type {string} */ error) => ({
      ...five(10),
      stalled: [{ session: "prd-w", at: NOW, error, resetsAt: NOW + HOUR }],
    });
    expect(usableTarget(facts(five(99), stalled("rate_limit")))).toBeNull();
    expect(autoSwapDecision(facts(five(99), stalled("rate_limit")))).toBeNull();
    // A swap's own mark is no limit.
    expect(usableTarget(facts(five(99), stalled("swap")))).toEqual(ACCOUNTS[1]);
  });

  it("keeps every unexpired exclusion in `left`, dropping an expired one and the new account (RISA-1154)", () => {
    const d = /** @type {NonNullable<ReturnType<typeof autoSwapDecision>>} */ (
      autoSwapDecision(facts(five(99), null))
    );
    const iso = (/** @type {number} */ t) => new Date(t).toISOString();
    expect(autoSwapState(null, d, NOW)).toEqual({
      account: "work",
      from: "main",
      at: iso(NOW),
      why: d.why,
      auto: true,
      resetsAt: iso(NOW + HOUR),
      left: { main: iso(NOW + HOUR) },
    });
    const prior = {
      account: "main",
      left: { spare: iso(NOW + 2 * HOUR), gone: iso(NOW - 1), work: iso(NOW + HOUR) },
      // The older form: from and resetsAt with auto, still read.
      from: "old",
      auto: true,
      resetsAt: iso(NOW + 3 * HOUR),
    };
    expect(autoSwapState(prior, d, NOW).left).toEqual({
      spare: iso(NOW + 2 * HOUR),
      old: iso(NOW + 3 * HOUR),
      main: iso(NOW + HOUR),
    });
    // No reset known: nothing held back for the old account.
    expect(autoSwapState(null, { ...d, resetsAt: null }, NOW)).toMatchObject({ resetsAt: null, left: {} });
  });

  it("three accounts A to B to C, A's reading stale: no swap back to A before its reset", () => {
    const A = { name: "a", dir: "/acct/a" };
    const B = { name: "b", dir: "/acct/b" };
    const C = { name: "c", dir: "/acct/c" };
    const abc = [A, B, C];
    const at99 = five(99);
    const drains = (/** @type {Record<string, any>} */ u) =>
      Object.fromEntries(abc.map((x) => [x.name, { usage: u[x.name] ?? null, line: 95 }]));
    // A at 99%: to B (C full), A left until its reset.
    const first = /** @type {any} */ (
      autoSwapDecision({
        accounts: abc,
        current: A,
        drains: drains({ a: at99, c: five(96) }),
        state: null,
        now: NOW,
        swapLine: 99,
      })
    );
    expect(first.swap).toEqual(B);
    const onB = autoSwapState(null, first, NOW);
    // B at 99%, A's reading stale (unknown), C now low: to C; A still held back.
    const later = NOW + 10 * 60_000;
    const second = /** @type {any} */ (
      autoSwapDecision({
        accounts: abc,
        current: B,
        drains: drains({ b: five(99), c: five(10) }),
        state: onB,
        now: later,
        swapLine: 99,
      })
    );
    expect(second.swap).toEqual(C);
    const onC = autoSwapState(onB, second, later);
    expect(Object.keys(onC.left ?? {}).sort()).toEqual(["a", "b"]);
    // C at 99%, A unknown: no swap back to A (nor B) before their resets.
    const third = { accounts: abc, current: C, drains: drains({ c: five(99) }), state: onC, swapLine: 99 };
    expect(autoSwapDecision({ ...third, now: later + 60_000 })).toBeNull();
    // Past A's reset (and B's): it may.
    expect(
      autoSwapDecision({ ...third, now: NOW + HOUR + 1, drains: drains({ c: five(99, NOW + 2 * HOUR) }) }),
    ).toMatchObject({
      swap: A,
    });
  });
});

describe("the hand-off line", () => {
  it("names the move and each kind's own hand-off; none for another kind", () => {
    const p = toolCmd.prd;
    const prd = handOffLine("prd", "x", "main", "work");
    expect(prd).toContain("moved from main to work");
    expect(prd).toContain("Commit _Status_");
    expect(prd).toContain(`\`${p} rotate --mid-wave --reason swap\``);
    const plan = handOffLine("plan", "x", "main", "work");
    expect(plan).toMatch(/on plan\/x .*push the branch, then run `[^`]+ end`/);
    expect(handOffLine("backlog", "", "main", "work")).toContain(
      `\`${p} rotate --self --brief <that file>\``,
    );
    expect(handOffLine("inbox", "", "main", "work")).toContain(`\`${p} rotate --self\``);
    expect(handOffLine("inbox", "", "main", "work", { inbox: "cd /m && x rotate --self" })).toContain(
      "`cd /m && x rotate --self`",
    );
    expect(handOffLine("loop", "", "main", "work")).toBeNull();
  });
});

describe("a background session's start", () => {
  it("opens on the current account's folder, not the one its env carries (RISA-4379)", () => {
    const machine = join(tmp, "start-machine.json");
    const accounts = [
      { name: "personal", dir: "/acct/personal" },
      { name: "work", dir: "/acct/work" },
    ];
    writeFileSync(machine, JSON.stringify({ repos: [], accounts }));
    const state = join(tmp, "start/account.json");
    writeAccountState(state, { account: "personal" });
    const env = {
      HOME: join(tmp, "start-home"),
      RISA_MACHINE_CONFIG: machine,
      RISA_ACCOUNT_STATE: state,
      RISA_SESSIONS_DIR: join(testTempDir("risa-account-start-"), ".loops", ".sessions"),
      CLAUDE_CONFIG_DIR: "/acct/work",
    };
    const at = (/** @type {Record<string, string>} */ e) =>
      startEnv(e, { main: join(tmp, "fictional-repo"), role: "orchestrator", session: "prd-flags" });
    expect(at(env).CLAUDE_CONFIG_DIR).toBe("/acct/personal");
    // The env it was given is left as it was.
    expect(env.CLAUDE_CONFIG_DIR).toBe("/acct/work");
    // The current account at Claude Code's default folder: the inherited folder unset.
    writeFileSync(
      machine,
      JSON.stringify({ repos: [], accounts: [{ name: "personal", dir: "~/.claude" }, accounts[1]] }),
    );
    expect("CLAUDE_CONFIG_DIR" in at(env)).toBe(false);
    // No accounts: the env's folder as it is.
    expect(at({ ...env, RISA_MACHINE_CONFIG: "" }).CLAUDE_CONFIG_DIR).toBe("/acct/work");
  });

  it("takes RISA_MAIN's repo pin when the launch's cwd is outside every repo", () => {
    const machine = join(tmp, "start-pin-machine.json");
    const repo = join(tmp, "fictional-pinned");
    const accounts = [
      { name: "personal", dir: "/acct/personal" },
      { name: "work", dir: "/acct/work" },
    ];
    writeFileSync(
      machine,
      JSON.stringify({ repos: [{ path: repo, claudeConfigDir: "/acct/pinned" }], accounts }),
    );
    const state = join(tmp, "start-pin/account.json");
    writeAccountState(state, { account: "personal" });
    const env = {
      HOME: join(tmp, "start-pin-home"),
      RISA_MACHINE_CONFIG: machine,
      RISA_ACCOUNT_STATE: state,
      RISA_SESSIONS_DIR: join(testTempDir("risa-account-pin-"), ".loops", ".sessions"),
      CLAUDE_CONFIG_DIR: "/acct/work",
      RISA_MAIN: repo,
    };
    expect(startEnv(env, { main: null, role: "inbox", session: "inbox" }).CLAUDE_CONFIG_DIR).toBe(
      "/acct/pinned",
    );
  });
});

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
      spawnSync(process.execPath, [ACCOUNT, ...args], { encoding: "utf8", env });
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
    const r = spawnSync(process.execPath, [ACCOUNT, "swap", "work"], {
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
      spawnSync(process.execPath, [ACCOUNT, ...args], { encoding: "utf8", env });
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
    const r = spawnSync(process.execPath, [ACCOUNT, "use", "work"], {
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
    const refused = spawnSync(process.execPath, [ACCOUNT, "use", "main"], {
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
      spawnSync(process.execPath, [ACCOUNT, ...args], { encoding: "utf8", env });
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

  it("is routed from risa account, with a usage line", () => {
    const front = new URL("../commands/cli.ts", import.meta.url).pathname;
    const help = spawnSync(process.execPath, [front, "account", "--help"], { encoding: "utf8" });
    expect(help.stdout).toMatch(/^ {4}account \[status\] \[--json\] /m);
  });

  it("says there are no accounts when the machine config names none", () => {
    const r = spawnSync(process.execPath, [ACCOUNT], {
      encoding: "utf8",
      env: { ...process.env, RISA_MACHINE_CONFIG: "", RISA_ACCOUNT_STATE: "" },
    });
    expect([r.status, r.stdout]).toEqual([0, expect.stringMatching(/^No accounts/)]);
  });
});
