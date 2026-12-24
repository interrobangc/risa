// The account reader (state-accounts.ts): logins, fingerprints, usage and headroom.
// Every home, machine config, account folder, login and reading here is a temp,
// fictional one; `claude` is a stub.
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { drainLineFor } from "../scheduling/drain-facts.ts";
import { adapterFor } from "../providers/door.ts";
import { scanners } from "../commands/state-tender.ts";
import { stubScanners } from "../test-support/stub-scanners.ts";
import { scanAccounts as scan } from "./state-accounts.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const NOW = Date.parse("2026-03-04T12:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const EMAIL = "quill@example.test";

/** The account facts on the real readings and plans, or on the scanners given. */
const scanAccounts = (/** @type {any} */ o) => scan({ scanners: scanners(), ...o });

/** A temp home with two accounts (the default ~/.claude and one folder) and two repos. */
function world() {
  const home = testTempDir("state-accounts-");
  const other = join(home, ".claude-ember");
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(other, { recursive: true });
  const repos = ["harbor", "lantern"].map((r) => {
    const path = join(home, "git", r);
    mkdirSync(join(path, ".loops", ".usage"), { recursive: true });
    return path;
  });
  const machine = {
    repos: repos.map((path) => ({ path, work: true })),
    accounts: [
      { name: "main", dir: "~/.claude" },
      { name: "ember", dir: other },
    ],
  };
  const env = { HOME: home };
  return { home, other, repos, machine, env };
}

/** A stub `claude auth status --json` answering ANSWERS by config folder (unset: "default"); counts its calls. */
function stub(/** @type {Record<string, any>} */ answers) {
  const calls = /** @type {string[]} */ ([]);
  const run = (/** @type {{ env: Record<string, string | undefined> }} */ { env }) => {
    const id = env.CLAUDE_CONFIG_DIR ?? "default";
    calls.push(id);
    const a = answers[id];
    if (a instanceof Error) throw a;
    return { status: 0, out: JSON.stringify(a) };
  };
  return { run, calls };
}

/** ACCOUNT's login, less when it was asked. */
const loginOf = (/** @type {{ dir: string }} */ { dir }, /** @type {any} */ ask) => {
  const { at: _, ...login } = adapterFor(null).account.login(dir, ask);
  return login;
};

const login = (email, orgId, extra = {}) => ({
  loggedIn: true,
  email,
  orgId,
  subscriptionType: "max",
  planTier: "default_claude_max_5x",
  ...extra,
});

/** Write one reading into REPO's usage folder. */
function writeReading(repo, session, { account, at, five = null, seven = null, stalled = undefined }) {
  const win = (p, reset) =>
    p === null ? undefined : { percent: p, resetsAt: new Date(reset).toISOString(), at };
  const r = {
    session,
    pid: 4242,
    at,
    account,
    windows: { fiveHour: win(five, NOW + HOUR), sevenDay: win(seven, NOW + 48 * HOUR) },
    ...(stalled ? { stalled } : {}),
  };
  writeFileSync(join(repo, ".loops", ".usage", `${session}.json`), JSON.stringify(r));
}

describe("scanAccounts: logins", () => {
  it("gives two folders holding one login equal fingerprints, and never carries the email", () => {
    const w = world();
    const { run } = stub({ default: login(EMAIL, "org-1"), [w.other]: login("QUILL@example.TEST", "org-1") });
    const facts = scanAccounts({ machine: w.machine, now: NOW, run, env: w.env });
    expect(facts.map((f) => f.name)).toEqual(["main", "ember"]);
    expect(facts[0].fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(facts[1].fingerprint).toBe(facts[0].fingerprint);
    expect(facts[0].loggedIn).toBe(true);
    expect(JSON.stringify(facts).toLowerCase()).not.toContain("quill");

    const other = stub({ default: login(EMAIL, "org-1"), [w.other]: login(EMAIL, "org-2") });
    const [a, b] = scanAccounts({ machine: w.machine, now: NOW, run: other.run, env: w.env });
    expect(b.fingerprint).not.toBe(a.fingerprint);
  });

  it("reads a logged-out folder as logged out with no fingerprint", () => {
    const w = world();
    const { run } = stub({ default: login(EMAIL, "org-1"), [w.other]: { loggedIn: false } });
    const [, ember] = scanAccounts({ machine: w.machine, now: NOW, run, env: w.env });
    expect(ember).toMatchObject({ loggedIn: false, fingerprint: null });
  });

  it("asks once within a few minutes, again when .claude.json changes or the answer is old, and keeps the answer when the call fails", () => {
    const w = world();
    const state = join(w.other, ".claude.json");
    writeFileSync(state, "{}");
    utimesSync(state, new Date(NOW - HOUR), new Date(NOW - HOUR));
    const account = w.machine.accounts[1];
    const answers = { [w.other]: login(EMAIL, "org-1") };
    const { run, calls } = stub(answers);
    const cache = new Map();
    const first = loginOf(account, { run, cache, now: NOW, env: w.env });
    expect(loginOf(account, { run, cache, now: NOW + 4 * MIN, env: w.env })).toEqual(first);
    expect(calls).toHaveLength(1);

    utimesSync(state, new Date(NOW), new Date(NOW));
    loginOf(account, { run, cache, now: NOW + 4 * MIN, env: w.env });
    expect(calls).toHaveLength(2);

    loginOf(account, { run, cache, now: NOW + 4 * MIN + HOUR, env: w.env });
    expect(calls).toHaveLength(3);

    answers[w.other] = new Error("claude: timed out");
    const kept = loginOf(account, { run, cache, now: NOW + 4 * MIN + 2 * HOUR, env: w.env });
    expect(calls).toHaveLength(4);
    expect(kept).toEqual(first);
  });

  it("asks the default account's login again when ~/.claude.json in the given HOME changes, with no RISA_CLAUDE_CONFIG", () => {
    const w = world();
    const state = join(w.home, ".claude.json");
    writeFileSync(state, "{}");
    utimesSync(state, new Date(NOW - HOUR), new Date(NOW - HOUR));
    const account = w.machine.accounts[0];
    const { run, calls } = stub({ default: login(EMAIL, "org-1") });
    const cache = new Map();
    loginOf(account, { run, cache, now: NOW, env: w.env });
    loginOf(account, { run, cache, now: NOW + 4 * MIN, env: w.env });
    expect(calls).toHaveLength(1);

    utimesSync(state, new Date(NOW), new Date(NOW));
    loginOf(account, { run, cache, now: NOW + 4 * MIN, env: w.env });
    expect(calls).toHaveLength(2);
  });

  it("reads the default account's plan from ~/.claude.json in the given HOME", () => {
    const w = world();
    writeFileSync(
      join(w.home, ".claude.json"),
      JSON.stringify({ oauthAccount: { organizationRateLimitTier: "default_claude_max_5x" } }),
    );
    const { run } = stub({ default: login(EMAIL, "org-1"), [w.other]: login(EMAIL, "org-2") });
    const [main] = scanAccounts({ machine: w.machine, now: NOW, run, env: w.env });
    expect(main.plan).toBe("default_claude_max_5x");
  });

  it("gives all nulls for a failed or unparsable first call", () => {
    const w = world();
    const failed = loginOf(w.machine.accounts[1], {
      run: () => {
        throw new Error("no claude");
      },
      now: NOW,
      env: w.env,
    });
    expect(failed).toEqual({ loggedIn: null, fingerprint: null, plan: null });
    expect(
      loginOf(w.machine.accounts[1], { run: () => ({ status: 0, out: "not json" }), now: NOW, env: w.env }),
    ).toEqual(failed);
  });

  it("runs claude with CLAUDE_CONFIG_DIR unset for ~/.claude and set for another folder", () => {
    const w = world();
    const { run, calls } = stub({ default: login(EMAIL, "org-1"), [w.other]: login(EMAIL, "org-1") });
    scanAccounts({ machine: w.machine, now: NOW, run, env: { ...w.env, CLAUDE_CONFIG_DIR: "/elsewhere" } });
    expect(calls).toEqual(["default", w.other]);
  });
});

describe("scanAccounts: usage and headroom", () => {
  const keys = (/** @type {ReturnType<typeof world>} */ w) => ({ main: null, ember: w.other });
  const logins = (/** @type {ReturnType<typeof world>} */ w) =>
    stub({ default: login(EMAIL, "org-1"), [w.other]: login("ember@example.test", "org-9") }).run;

  it("merges every repo's readings for the account: the fuller window wins, another account's doesn't count", () => {
    const w = world();
    const k = keys(w);
    const fresh = new Date(NOW - MIN).toISOString();
    const older = new Date(NOW - 5 * MIN).toISOString();
    writeReading(w.repos[0], "orch-a", { account: k.ember, at: fresh, five: 30, seven: 10 });
    writeReading(w.repos[1], "orch-b", { account: k.ember, at: older, five: 55, seven: 12 });
    writeReading(w.repos[1], "orch-c", { account: k.main, at: fresh, five: 90, seven: 80 });
    const [, ember] = scanAccounts({ machine: w.machine, now: NOW, run: logins(w), env: w.env });
    expect(ember.fiveHour).toEqual({ percent: 55, resetsAt: new Date(NOW + HOUR).toISOString() });
    expect(ember.sevenDay).toEqual({ percent: 12, resetsAt: new Date(NOW + 48 * HOUR).toISOString() });
    expect(ember.readAt).toBe(fresh);
  });

  it("reads an account whose only reading is stale as unknown, with that reading's time", () => {
    const w = world();
    const stale = new Date(NOW - 40 * MIN).toISOString();
    writeReading(w.repos[0], "orch-a", { account: w.other, at: stale, five: 70, seven: 20 });
    const [main, ember] = scanAccounts({ machine: w.machine, now: NOW, run: logins(w), env: w.env });
    expect(ember).toMatchObject({ fiveHour: null, sevenDay: null, headroom: null, readAt: stale });
    expect(main).toMatchObject({ fiveHour: null, sevenDay: null, headroom: null, readAt: null });
  });

  it("takes headroom as the plan's drain line less the fuller window, a stall's reset, and counts only its sessions", () => {
    const w = world();
    writeFileSync(
      join(w.other, ".claude.json"),
      JSON.stringify({ oauthAccount: { organizationRateLimitTier: "default_claude_max_5x" } }),
    );
    const at = new Date(NOW - MIN).toISOString();
    const reset = new Date(NOW + 30 * MIN).toISOString();
    writeReading(w.repos[0], "orch-a", {
      account: w.other,
      at,
      five: 40,
      seven: 72,
      stalled: { at, error: "rate_limit", resetsAt: reset, pid: 4242 },
    });
    writeReading(w.repos[1], "orch-b", { account: null, at, five: 20, seven: 30 });
    const sessions = [
      { pid: 1, account: "ember" },
      { fact: { pid: 2, account: "ember" } },
      { pid: 3, account: "main" },
      { pid: 4, account: "/some/other/folder" },
    ];
    const [main, ember] = scanAccounts({
      machine: w.machine,
      sessions,
      now: NOW,
      run: logins(w),
      env: w.env,
    });
    expect(ember.plan).toBe("default_claude_max_5x");
    expect(ember.headroom).toBe(drainLineFor(null) - 72);
    expect(ember.stalledUntil).toBe(reset);
    expect(ember.sessions).toBe(2);
    expect(main).toMatchObject({
      plan: "max",
      headroom: drainLineFor(null) - 30,
      stalledUntil: null,
      sessions: 1,
    });
    expect(Object.keys(ember).sort()).toEqual(
      [
        "fiveHour",
        "fingerprint",
        "headroom",
        "loggedIn",
        "name",
        "plan",
        "readAt",
        "sessions",
        "sevenDay",
        "stalledUntil",
      ].sort(),
    );
  });

  it("takes its usage and plan from what it is handed alone: unknown windows null, the headroom from the plan's line", () => {
    const w = world();
    const asked = [];
    const handed = stubScanners({
      readings: (o) => {
        asked.push(o);
        const none = { fiveHour: null, sevenDay: null };
        return new Map([
          [null, { usage: none, readAt: null, stalledUntil: null }],
          [
            w.other,
            {
              usage: { ...none, fiveHour: { percent: 25, resetsAt: null } },
              readAt: NOW,
              stalledUntil: NOW + HOUR,
            },
          ],
        ]);
      },
      planOf: (dir) =>
        dir === w.other ? { key: "ember-plan", drainLine: 60 } : { key: null, drainLine: 60 },
    });
    const [main, ember] = scan({
      machine: w.machine,
      now: NOW,
      run: logins(w),
      env: w.env,
      scanners: handed,
    });
    expect(asked).toEqual([{ repos: w.repos, accounts: [null, w.other], now: NOW, env: w.env }]);
    expect(main).toMatchObject({ plan: "max", fiveHour: null, sevenDay: null, headroom: null, readAt: null });
    expect(ember).toMatchObject({
      plan: "ember-plan",
      fiveHour: { percent: 25, resetsAt: null },
      headroom: 35,
    });
    expect(ember.stalledUntil).toBe(new Date(NOW + HOUR).toISOString());
  });
});
