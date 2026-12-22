// The accounts (accounts.ts, claude/home.ts): the current one and its state file, the folder a session
// gets and the environment it starts under. Every machine config, state file, session record and
// folder here is a temp one; none is the machine's own.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { acceptingInbox, settingsFile } from "../config/host.ts";
import { readUsage, runStatusLine } from "../cost/usage.ts";
import { recordedAccount } from "../sessions/sessions.ts";
import { clearLaneAccounts } from "../scheduling/account-choice.ts";
import { stampAccount } from "../sessions/slice-session.ts";
import "../test-support/config-fixture.mjs";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { childEnv } from "../test-support/test-env.mjs";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";
import {
  CONFIG_DIR_VAR,
  accountStatePath,
  claudeChoiceFor,
  claudeConfigDir,
  currentAccount,
  readAccountState,
  startEnv,
  writeAccountState,
} from "./accounts.ts";
import {
  accountKey,
  claudeAccount,
  claudeBin,
  claudeEnv,
  claudeEnvPrefix,
  claudeName,
  claudeState,
  trustFolder,
} from "./claude/home.ts";
import { refusalOf } from "./login-refusals.ts";

const START = new URL("../sessions/session-settings.ts", import.meta.url).pathname;

const ACCOUNTS = [
  { name: "main", dir: "~/.claude" },
  { name: "work", dir: "/acct/work" },
];

let tmp = "";
beforeAll(() => {
  tmp = realpathSync(tempDir("accounts-"));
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
      CLAUDE_CONFIG_DIR: "/acct/work",
    };
    const at = (/** @type {Record<string, string>} */ e) =>
      startEnv(e, { main: join(tmp, "fictional-repo"), role: "orchestrator" });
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
      CLAUDE_CONFIG_DIR: "/acct/work",
      RISA_MAIN: repo,
    };
    expect(startEnv(env, { main: null, role: "inbox" }).CLAUDE_CONFIG_DIR).toBe("/acct/pinned");
  });
});

describe("claudeChoiceFor with a session's account", () => {
  /** @type {string} */
  let root;
  /** @type {Record<string, string | undefined>} */
  let env;
  beforeAll(() => {
    root = tempDir("headroom-test-");
    const home = join(root, "home");
    const sessions = join(root, "sessions");
    for (const d of [home, sessions, join(root, "pinned"), join(root, "free")])
      mkdirSync(d, { recursive: true });
    const machine = join(root, "machine.json");
    const state = join(root, "account.json");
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
    const rec = (/** @type {string} */ name, /** @type {any} */ fields) =>
      writeFileSync(join(sessions, `${name}.json`), JSON.stringify(fields));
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

  const at = (/** @type {string} */ repo, /** @type {string | undefined} */ session, extra = {}) => {
    const main = join(root, repo);
    const e = { ...env, ...extra };
    return claudeChoiceFor({
      main,
      role: "orchestrator",
      account: recordedAccount(main, session, e),
      env: e,
    });
  };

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
    const r = runGroup(process.execPath, [START, "prd", join(root, "free"), "prd-dawn"], {
      encoding: "utf8",
      env,
    });
    expect([r.stderr, r.stdout.split("\n")[0]]).toEqual(["", "CLAUDE_CONFIG_DIR=/acct/lantern"]);
    const bare = runGroup(process.execPath, [START, "prd", join(root, "free")], {
      encoding: "utf8",
      env,
    });
    expect(bare.stdout.split("\n")[0]).toBe("CLAUDE_CONFIG_DIR=/acct/harbor");
  });
});

describe("Claude Code's files", () => {
  const env = { ...process.env, PATH: "/usr/bin:/bin" };
  const START_CLI = (
    /** @type {string[]} */ args,
    /** @type {Record<string, string | undefined>} */ extra = {},
  ) => runGroup(process.execPath, [START, ...args], { encoding: "utf8", env: { ...env, ...extra } });
  /** @type {string} */
  let root;
  /** @type {string} */
  let machine;
  beforeAll(() => {
    root = tempDir("accounts-files-");
    machine = join(root, "machine.json");
    writeFileSync(
      machine,
      JSON.stringify({
        repos: [
          { path: join(root, "per-role"), claudeConfigDir: { orchestrator: "/acct/work" } },
          { path: join(root, "one"), claudeConfigDir: "/acct/one" },
        ],
      }),
    );
    for (const d of ["per-role", "one"]) mkdirSync(join(root, d));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("runs the claude RISA_CLAUDE_BIN gives, its processes under that name", () => {
    expect(claudeBin({})).toBe("claude");
    expect(claudeBin({ RISA_CLAUDE_BIN: "/x/claude-stub" })).toBe("/x/claude-stub");
    expect(claudeName({ RISA_CLAUDE_BIN: "/x/claude-stub" })).toBe("claude-stub");
    expect(claudeName({})).toBe("claude");
  });

  it("chooses the folder: the variable, then the machine config's, then risa.json's, else none", () => {
    expect(claudeConfigDir({ env: { [CONFIG_DIR_VAR]: "/a" }, machine: "/b", project: "/c" })).toEqual({
      dir: "/a",
      from: CONFIG_DIR_VAR,
    });
    expect(claudeConfigDir({ env: {}, machine: "/b", project: "/c" })?.dir).toBe("/b");
    // Folders for other roles only: Claude Code's default for this one, not risa.json's.
    expect(claudeConfigDir({ env: {}, machine: null, project: "/c" })?.dir).toBeNull();
    expect(claudeConfigDir({ env: { HOME: "/h" }, project: "~/.claude-x" })?.dir).toBe("/h/.claude-x");
    expect(claudeConfigDir({ env: {}, project: "relative" })).toBeNull();
    expect(claudeConfigDir({ env: {} })).toBeNull();
    expect(() => claudeConfigDir({ env: { [CONFIG_DIR_VAR]: "rel" } })).toThrow(/absolute/);
  });

  it("takes RISA_CLAUDE_CONFIG_DIR naming Claude Code's default folder as the default: the variable unset", () => {
    const home = join(root, "home-var");
    for (const set of ["~/.claude", join(home, ".claude"), `${home}/.claude/`]) {
      const e = { HOME: home, [CONFIG_DIR_VAR]: set };
      const choice = claudeConfigDir({ env: e, machine: "/b" });
      expect(choice).toEqual({ dir: null, from: CONFIG_DIR_VAR });
      expect(claudeChoiceFor({ main: join(root, "one"), env: e })).toEqual(choice);
      expect(claudeEnv({ CLAUDE_CONFIG_DIR: "/inherited", X: "1" }, choice)).toEqual({ X: "1" });
      expect(claudeEnvPrefix(choice)).toBe("env -u CLAUDE_CONFIG_DIR ");
    }
    const other = claudeConfigDir({ env: { HOME: home, [CONFIG_DIR_VAR]: "~/.claude-work" } });
    expect(other).toEqual({ dir: join(home, ".claude-work"), from: CONFIG_DIR_VAR });
    expect(claudeEnv({}, other)).toEqual({ CLAUDE_CONFIG_DIR: join(home, ".claude-work") });
    expect(() => claudeConfigDir({ env: { HOME: home, [CONFIG_DIR_VAR]: ".claude" } })).toThrow(/absolute/);
  });

  it("reads the machine config's entry for the repo, per role", () => {
    const e = { ...env, RISA_MACHINE_CONFIG: machine };
    const at = (/** @type {string} */ repo, /** @type {string} */ role) =>
      claudeChoiceFor({ main: join(root, repo), role, env: e });
    expect(at("per-role", "orchestrator")?.dir).toBe("/acct/work");
    expect(at("per-role", "backlog")).toEqual({ dir: null, from: "the machine config" });
    expect(at("one", "backlog")?.dir).toBe("/acct/one");
    expect(at("elsewhere", "orchestrator")).toBeNull();
    expect(claudeChoiceFor({ main: join(root, "one"), env: { ...e, [CONFIG_DIR_VAR]: "/v" } })?.dir).toBe(
      "/v",
    );
  });

  it("takes the current account's folder after the repo's pin, the default folder as none", () => {
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const state = join(root, "account.json");
    const accounts = join(root, "machine-accounts.json");
    const write = (/** @type {unknown[]} */ list) =>
      writeFileSync(
        accounts,
        JSON.stringify({
          repos: [
            { path: join(root, "one"), claudeConfigDir: "/acct/one" },
            { path: join(root, "per-role") },
          ],
          accounts: list,
        }),
      );
    write([
      { name: "main", dir: "~/.claude" },
      { name: "work", dir: "/acct/work2" },
    ]);
    const e = { ...env, HOME: home, RISA_MACHINE_CONFIG: accounts, RISA_ACCOUNT_STATE: state };
    const at = (/** @type {string} */ repo, extra = {}) =>
      claudeChoiceFor({ main: join(root, repo), role: "orchestrator", env: { ...e, ...extra } });
    writeFileSync(state, JSON.stringify({ account: "work" }));
    expect(at("per-role")).toEqual({ dir: "/acct/work2", from: "the current account (work)" });
    expect(at("one")?.dir).toBe("/acct/one");
    expect(at("one", { [CONFIG_DIR_VAR]: "/v" })?.dir).toBe("/v");
    expect(at("per-role", { [CONFIG_DIR_VAR]: "/v" })?.dir).toBe("/v");
    // session.sh's lines too.
    const lines = START_CLI(["prd", join(root, "per-role")], e);
    expect([lines.stderr, lines.stdout.split("\n")[0]]).toEqual(["", "CLAUDE_CONFIG_DIR=/acct/work2"]);
    // The main account, at Claude Code's default folder: the variable unset.
    writeFileSync(state, JSON.stringify({ account: "main" }));
    const main = at("per-role");
    expect(main).toEqual({ dir: null, from: "the current account (main)" });
    expect(claudeEnv({ CLAUDE_CONFIG_DIR: "/inherited" }, main)).toEqual({});
    // No accounts: today's choice.
    expect(at("elsewhere", { RISA_MACHINE_CONFIG: machine })).toBeNull();
    expect(at("per-role", { RISA_MACHINE_CONFIG: machine })?.dir).toBe("/acct/work");
    expect(at("elsewhere")?.from).toBe("the current account (main)");
    expect(accountKey("~/.claude", { HOME: home })).toBeNull();
    expect(accountKey(join(home, ".claude/"), { HOME: home })).toBeNull();
    expect(accountKey("~/.claude-work", { HOME: home })).toBe(join(home, ".claude-work"));
    expect(accountKey(null)).toBeNull();
    expect(claudeAccount({ HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude") })).toBeNull();
  });

  it("opens a headless slice on its orchestrator's account, not the current one (RISA-2733)", () => {
    const home = join(root, "home-slice");
    const personal = join(root, "claude-personal");
    const sessions = join(root, "sessions-slice");
    for (const d of [home, personal, sessions]) mkdirSync(d, { recursive: true });
    const config = join(root, "machine-slice.json");
    writeFileSync(
      config,
      JSON.stringify({
        repos: [{ path: join(root, "per-role") }],
        accounts: [
          { name: "work", dir: "~/.claude" },
          { name: "personal", dir: personal },
        ],
      }),
    );
    const state = join(root, "account-slice.json");
    writeFileSync(state, JSON.stringify({ account: "work" }));
    /** @type {Record<string, string | undefined>} */
    const e = {
      ...env,
      HOME: home,
      RISA_MACHINE_CONFIG: config,
      RISA_ACCOUNT_STATE: state,
      RISA_SESSIONS_DIR: sessions,
    };
    for (const k of ["CLAUDE_CONFIG_DIR", CONFIG_DIR_VAR]) delete e[k];
    const launch = (/** @type {string} */ name) =>
      START_CLI(["slice", join(root, "per-role"), name], e).stdout.split("\n")[0];
    const record = (/** @type {string} */ name) => join(sessions, `${name}.json`);
    // The orchestrator runs on personal: its slice's record and launch carry that folder.
    const orchestrator = { ...e, CLAUDE_CONFIG_DIR: personal };
    expect(stampAccount(sessions, "t", 1, { continuing: false, env: orchestrator })).toEqual({
      dir: personal,
      made: true,
    });
    expect(JSON.parse(readFileSync(record("slice-t-1"), "utf8")).account).toBe("personal");
    expect(launch("slice-t-1")).toBe(`CLAUDE_CONFIG_DIR=${personal}`);
    // A --continue from a caller naming none keeps it.
    expect(stampAccount(sessions, "t", 1, { continuing: true, env: e }).dir).toBeUndefined();
    expect(launch("slice-t-1")).toBe(`CLAUDE_CONFIG_DIR=${personal}`);
    // No account on the caller: today's default, the current account (work, the variable unset).
    expect(stampAccount(sessions, "t", 2, { continuing: false, env: e })).toEqual({
      dir: undefined,
      made: false,
    });
    expect(existsSync(record("slice-t-2"))).toBe(false);
    expect(launch("slice-t-2")).toBe("CLAUDE_CONFIG_DIR");
  });

  it("takes a repo pin of Claude Code's default folder as the default: the variable unset", () => {
    const home = join(root, "home-pin");
    mkdirSync(home, { recursive: true });
    const pins = join(root, "machine-pins.json");
    writeFileSync(
      pins,
      JSON.stringify({
        repos: [
          { path: join(root, "one"), claudeConfigDir: join(home, ".claude") },
          { path: join(root, "per-role"), claudeConfigDir: { orchestrator: `${home}/.claude/` } },
          { path: join(root, "other"), claudeConfigDir: join(home, ".claude-pin") },
        ],
      }),
    );
    mkdirSync(join(root, "other"), { recursive: true });
    const e = { ...env, HOME: home, RISA_MACHINE_CONFIG: pins };
    const at = (/** @type {string} */ repo) =>
      claudeChoiceFor({ main: join(root, repo), role: "orchestrator", env: e });
    for (const repo of ["one", "per-role"]) {
      expect(at(repo)).toEqual({ dir: null, from: "the machine config" });
      expect(claudeEnv({ CLAUDE_CONFIG_DIR: join(home, ".claude"), X: "1" }, at(repo))).toEqual({ X: "1" });
    }
    expect(at("other")?.dir).toBe(join(home, ".claude-pin"));
    expect(claudeEnv({}, at("other"))).toEqual({ CLAUDE_CONFIG_DIR: join(home, ".claude-pin") });
    // session.sh's lines: the variable unset, not exported.
    const lines = START_CLI(["prd", join(root, "one")], e);
    expect([lines.stderr, lines.stdout.split("\n")[0]]).toEqual(["", "CLAUDE_CONFIG_DIR"]);
  });

  it("sets CLAUDE_CONFIG_DIR, unsets it for the default, and leaves it alone with nothing set", () => {
    const base = { CLAUDE_CONFIG_DIR: "/inherited", X: "1" };
    expect(claudeEnv(base, { dir: "/acct", from: "" })).toEqual({ CLAUDE_CONFIG_DIR: "/acct", X: "1" });
    expect(claudeEnv(base, { dir: null, from: "" })).toEqual({ X: "1" });
    expect(claudeEnv(base, null)).toEqual(base);
    expect(claudeEnvPrefix({ dir: "/my acct", from: "" })).toBe("CLAUDE_CONFIG_DIR='/my acct' ");
    expect(claudeEnvPrefix({ dir: null, from: "" })).toBe("env -u CLAUDE_CONFIG_DIR ");
    expect(claudeEnvPrefix(null)).toBe("");
  });

  it("gives a session the folder in session.sh's lines", () => {
    const lines = (/** @type {string} */ kind, extra = {}) =>
      START_CLI([kind, join(root, "per-role")], { RISA_MACHINE_CONFIG: machine, ...extra });
    const prd = lines("prd").stdout.split("\n");
    expect([prd[0], prd[2], prd[3]]).toEqual(["CLAUDE_CONFIG_DIR=/acct/work", "hooks", ""]);
    expect(JSON.parse(prd[1] ?? "").hooks).toEqual(
      JSON.parse(readFileSync(settingsFile("context"), "utf8")).hooks,
    );
    // No settings file: the inbox keys alone (offload-last-hop-4), and no hooks line.
    const hotfix = lines("hotfix").stdout.split("\n");
    expect([hotfix[0], hotfix[2], hotfix[3]]).toEqual(["CLAUDE_CONFIG_DIR", "", ""]);
    expect(JSON.parse(hotfix[1] ?? "")).toEqual(acceptingInbox({}));
    const inbox = lines("inbox", {
      RISA_MACHINE_CONFIG: "",
      CLAUDE_CONFIG_DIR: join(root, "one"),
    }).stdout.split("\n");
    expect([inbox[0], inbox[2]]).toEqual(["", "hooks"]);
    expect(JSON.parse(inbox[1] ?? "").effortLevel).toBe("low");
    const bad = lines("prd", { [CONFIG_DIR_VAR]: "rel" });
    expect([bad.status, bad.stderr]).toEqual([2, expect.stringMatching(/absolute/)]);
  });

  it("says why it couldn't record a folder trusted when the project's config is at fault (RISA-2675)", () => {
    const main = join(root, "two-configs");
    mkdirSync(join(main, ".risa"), { recursive: true });
    writeFileSync(join(main, ".risa", "config.json"), "{}");
    writeFileSync(join(main, "risa.json"), "{}");
    const state = join(root, "two-configs.claude.json");
    writeFileSync(state, JSON.stringify({ userID: "u-1" }));
    expect(trustFolder(main, { main, state })).toMatch(
      new RegExp(
        `^couldn't record .*two-configs trusted in .*two-configs\\.claude\\.json: .*two project configs`,
      ),
    );
    expect(JSON.parse(readFileSync(state, "utf8"))).toEqual({ userID: "u-1" });
  });

  it("reads the trusted folders from the folder in use", () => {
    expect(claudeState({ CLAUDE_CONFIG_DIR: "/acct" })).toBe("/acct/.claude.json");
    expect(claudeState({ HOME: "/home/sam" })).toBe("/home/sam/.claude.json");
    expect(claudeState({ HOME: "/home/sam", CLAUDE_CONFIG_DIR: "/acct" })).toBe("/acct/.claude.json");
    expect(claudeState({ HOME: "/home/sam", RISA_CLAUDE_CONFIG: "/c.json" })).toBe("/c.json");
    expect(claudeState({})).toBe(join(homedir(), ".claude.json"));
  });

  it("keeps each account's usage apart; with no folder set, one usage as before", () => {
    const usage = join(root, "usage");
    const now = Date.parse("2026-11-26T12:00:00Z");
    const input = (/** @type {number} */ p) =>
      JSON.stringify({ rate_limits: { five_hour: { used_percentage: p, resets_at: now / 1000 + 3600 } } });
    const at = (/** @type {Record<string, string>} */ e) => ({ RISA_USAGE_DIR: usage, ...e });
    runStatusLine(input(90), at({ RISA_SESSION_NAME: "prd-w", CLAUDE_CONFIG_DIR: "/acct/work" }), now);
    runStatusLine(input(20), at({ RISA_SESSION_NAME: "backlog" }), now);
    expect(claudeAccount({ CLAUDE_CONFIG_DIR: "/acct/work" })).toBe("/acct/work");
    expect(claudeAccount({})).toBeNull();
    const pct = (/** @type {Record<string, string>} */ e) =>
      readUsage(usage, { now, env: at(e) }).fiveHour?.percent;
    expect(pct({ CLAUDE_CONFIG_DIR: "/acct/work" })).toBe(90);
    expect(pct({})).toBe(20);
    expect(readUsage(usage, { now, env: at({}), account: "/acct/work" }).fiveHour?.percent).toBe(90);
  });
});

describe("what the release before wrote", () => {
  const OLD = {
    account: "lantern",
    from: "harbor",
    at: "2026-03-04T10:00:00.000Z",
    why: "harbor's 5h window at 99%",
    auto: true,
    resetsAt: "2026-03-04T12:00:00.000Z",
    left: { harbor: "2026-03-04T12:00:00.000Z" },
  };
  const world = () => {
    const root = join(tmp, "older");
    const sessions = join(root, ".loops", ".sessions");
    mkdirSync(sessions, { recursive: true });
    mkdirSync(join(root, "login-refusals"), { recursive: true });
    const accounts = ["harbor", "lantern", "quarry"].map((name) => ({ name, dir: `/acct/${name}` }));
    writeFileSync(join(root, "machine.json"), JSON.stringify({ repos: [{ path: root }], accounts }));
    writeFileSync(join(root, "account.json"), JSON.stringify(OLD, null, 2));
    writeFileSync(
      join(root, "login-refusals", `${encodeURIComponent("/acct/harbor")}.json`),
      JSON.stringify({ refused: { at: 5, lastAt: 9, error: "billing_error" } }),
    );
    writeFileSync(
      join(sessions, "prd-dawn.json"),
      JSON.stringify({
        kind: "prd",
        topic: "dawn",
        account: "quarry",
        accountAt: "2026-03-04T11:00:00.000Z",
      }),
    );
    const env = childEnv({
      HOME: root,
      RISA_MACHINE_CONFIG: join(root, "machine.json"),
      RISA_ACCOUNT_STATE: join(root, "account.json"),
      RISA_LOGIN_CHECK: "",
      CLAUDE_CONFIG_DIR: "/acct/inherited",
    });
    return { root, sessions, env };
  };

  it("gives the same current account, refusal and session's account", () => {
    const { root, env } = world();
    expect(readAccountState(accountStatePath(env))).toEqual(OLD);
    const on = (/** @type {string} */ name) =>
      startEnv(env, { main: root, role: "orchestrator", account: recordedAccount(root, name, env) });
    expect(on("prd-dawn").CLAUDE_CONFIG_DIR).toBe("/acct/quarry");
    expect(on("prd-new").CLAUDE_CONFIG_DIR).toBe("/acct/lantern");
    expect(refusalOf(env, "/acct/harbor")).toEqual({ at: 5, lastAt: 9, error: "billing_error" });
  });

  it("resumes that session on its own folder, not the current account's or the one its starter carries", () => {
    const { root, sessions, env } = world();
    const SID = "0b5e2f6a-1111-4222-8333-444455556666";
    const dead = runGroup("true").pid;
    const older = {
      kind: "prd",
      topic: "dawn",
      account: "quarry",
      accountAt: "2026-03-04T11:00:00.000Z",
      headless: "true",
      pid: dead,
      started: "2026-03-04T11:00:00Z",
      sessionId: SID,
      bgId: "0b5e2f6a",
      configDir: "/acct/quarry",
      model: "opus",
    };
    writeFileSync(join(sessions, "prd-dawn.json"), JSON.stringify(older));
    const calls = join(root, "calls");
    const row = { pid: process.pid, id: "0b5e2f6a", cwd: root, kind: "background", sessionId: SID };
    const rows = JSON.stringify([{ ...row, startedAt: Date.now(), name: "prd-dawn", state: "working" }]);
    const claude = join(root, "claude-stub");
    writeFileSync(
      claude,
      `#!/bin/sh\necho "$CLAUDE_CONFIG_DIR $*" >> "${calls}"\n[ "$1" = agents ] && if grep -q -- --bg "${calls}"; then echo '${rows}'; else echo '[]'; fi\n[ "$1" = --bg ] && echo "backgrounded · 0b5e2f6a · prd-dawn"\nexit 0\n`,
      { mode: 0o755 },
    );
    const headless = new URL("../sessions/headless.ts", import.meta.url).pathname;
    const r = runGroup(process.execPath, [headless, "launch", "prd-dawn", "--resume", "--", "carry on"], {
      encoding: "utf8",
      cwd: root,
      env: {
        ...env,
        PATH: process.env.PATH,
        RISA_CONFIG: FIXTURE_CONFIG,
        RISA_SESSIONS_DIR: sessions,
        RISA_CLAUDE_BIN: claude,
        RISA_LOGIN_CHECK: "off",
      },
    });
    expect([r.status, r.stderr]).toEqual([0, ""]);
    const said = readFileSync(calls, "utf8").trim().split("\n");
    expect(said).toContain(`/acct/quarry --bg --resume ${SID} carry on`);
    expect(said.every((l) => l.startsWith("/acct/quarry "))).toBe(true);
  });

  it("lets a swap made since outrank the account a record was stamped with (RISA-1508)", () => {
    const { root, sessions, env } = world();
    clearLaneAccounts(sessions, "lantern", "2026-03-04T11:30:00.000Z");
    const account = recordedAccount(root, "prd-dawn", env);
    expect(startEnv(env, { main: root, account }).CLAUDE_CONFIG_DIR).toBe("/acct/lantern");
  });
});

describe("command.ts answers", () => {
  const COMMAND = new URL("./command.ts", import.meta.url).pathname;

  it("asks the default program one word on the repo's account, and exits as it does", () => {
    const root = tempDir("accounts-answers-");
    const claude = join(root, "claude-stub");
    writeFileSync(claude, '#!/bin/sh\necho "$* on ${CLAUDE_CONFIG_DIR-unset}"\nexit ${FAIL:-0}\n', {
      mode: 0o755,
    });
    const run = (extra = {}) =>
      runGroup(process.execPath, [COMMAND, "answers", root], {
        encoding: "utf8",
        env: childEnv({ PATH: process.env.PATH, HOME: root, RISA_CLAUDE_BIN: claude, ...extra }),
      });
    const said = run({ [CONFIG_DIR_VAR]: "/acct/lantern" });
    expect([said.status, said.stdout]).toEqual([0, "-p ok on /acct/lantern\n"]);
    expect(run({ FAIL: "4" }).status).toBe(4);
    expect(run({ RISA_CLAUDE_BIN: join(root, "none") }).status).toBe(127);
    expect(run({ [CONFIG_DIR_VAR]: "relative" }).status).toBe(2);
    rmSync(root, { recursive: true, force: true });
  });
});
