// The Claude accounts (account.mjs): the current account, its state file, and
// `risa account status`. Every machine config, state file, Claude config folder and
// readings folder here is a temp one; none is the machine's own.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "./config-fixture.mjs";
import {
  accountStatePath,
  accountStatus,
  currentAccount,
  readAccountState,
  statusText,
  writeAccountState,
} from "./account.mjs";
import { drainSettings } from "./drain.mjs";

const ACCOUNT = new URL("./account.mjs", import.meta.url).pathname;
const ACCOUNTS = [
  { name: "main", dir: "~/.claude" },
  { name: "work", dir: "/acct/work" },
];

let tmp = "";
beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "account-")));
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
    expect(run(["swap"]).status).toBe(2);
  });

  it("shows the drain line the gates enforce: RISA_USAGE_DRAIN over the plan's, capped at the stop line", () => {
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
    let s = status({});
    expect([s.accounts[0].drainLine, shown(s)]).toEqual([90, "Pro: drain line 90%"]);
    s = status({ RISA_USAGE_DRAIN: "80" });
    expect([s.accounts[0].drainLine, shown(s)]).toEqual([80, "Pro, RISA_USAGE_DRAIN: drain line 80%"]);
    s = status({ RISA_USAGE_STOP: "85" });
    expect([s.accounts[0].drainLine, shown(s)]).toEqual([85, "Pro: drain line 85%"]);
    s = status({}, null);
    expect([s.accounts[0].drainLine, shown(s)]).toEqual([95, "plan unknown, drain line 95%"]);
  });

  it("is routed from risa account, with a usage line", () => {
    const help = spawnSync("bash", [new URL("./prd.sh", import.meta.url).pathname, "help"], {
      encoding: "utf8",
    });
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
