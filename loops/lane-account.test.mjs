// The lane's account (fleet-placement, RISA-1194): a lane whose record account runs dry moves
// to the best other (account-choice.ts laneAccountStep), the dispatcher writes the move to its record
// (dispatch.mjs laneAccountsTick), and the context hook tells it once per move to hand off
// (context.ts swapNotice). Every machine config, state file, session record and account here
// is a temp, fictional one.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, runGroup, tempDir, testTempDir } from "./test-support/test-temp.mjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "./test-support/config-fixture.mjs";
import { unpinFolders } from "./commands/account-front.ts";
import { clearLaneAccounts, laneAccountStep } from "./scheduling/account-choice.ts";
import { handOffLine } from "./sessions/handoff-line.ts";
import { hookDecision } from "./sessions/context-reminder.ts";
import { swapNotice } from "./sessions/context-hook.ts";
import { recordedAccount } from "./sessions/record.ts";
import { accountChoice } from "./providers/door.ts";
import { processOf } from "./shared/processes.ts";
import { childEnv } from "./test-support/test-env.mjs";

const NOW = Date.parse("2026-03-04T12:00:00Z");
const HOUR = 3_600_000;
const ACCOUNTS = [
  { name: "harbor", dir: "/acct/harbor" },
  { name: "lantern", dir: "/acct/lantern" },
  { name: "quarry", dir: "/acct/quarry" },
];
/** A merged reading (usage's accountReading's shape) at FIVE percent. */
const reading = (five, { stalled = [] } = {}) => ({
  known: five !== null,
  at: five === null ? null : NOW - 60_000,
  fiveHour: five === null ? null : { percent: five, resetsAt: NOW + HOUR },
  sevenDay: null,
  stalled,
});
const step = (/** @type {any} */ facts) =>
  laneAccountStep({ accounts: ACCOUNTS, swapLine: 99, now: NOW, ...facts });

describe("laneAccountStep", () => {
  it("keeps a lane under the swap line on its account", () => {
    const r = step({
      lanes: [{ name: "prd-dawn", account: "harbor" }],
      readings: { harbor: reading(80), lantern: reading(10), quarry: reading(20) },
    });
    expect(r).toEqual({ changes: [], lines: [] });
  });

  it("moves a lane at or over the swap line to the best other", () => {
    const r = step({
      lanes: [{ name: "prd-dawn", account: "harbor" }],
      readings: { harbor: reading(99), lantern: reading(30), quarry: reading(20) },
    });
    expect(r.changes).toEqual([
      { name: "prd-dawn", from: "harbor", account: "quarry", accountAt: new Date(NOW).toISOString() },
    ]);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatch(
      /^prd-dawn: account harbor -> quarry \(harbor at 99%, at or over the swap line 99%/,
    );
  });

  it("moves a stalled lane, whatever its percent, but not on a swap's own mark", () => {
    const stall = [{ session: "prd-dawn", at: NOW - 1000, error: "rate_limit", resetsAt: NOW + HOUR }];
    const r = step({
      lanes: [{ name: "prd-dawn", account: "harbor" }],
      readings: { harbor: reading(40, { stalled: stall }), lantern: reading(30), quarry: reading(50) },
    });
    expect(r.changes.map((c) => c.account)).toEqual(["lantern"]);
    expect(r.lines[0]).toContain("harbor stalled");
    const swapMark = [{ ...stall[0], error: "swap" }];
    expect(
      step({
        lanes: [{ name: "prd-dawn", account: "harbor" }],
        readings: { harbor: reading(40, { stalled: swapMark }), lantern: reading(30) },
      }).changes,
    ).toEqual([]);
  });

  it("with onto, moves only onto that account, whatever the headroom elsewhere", () => {
    const lanes = [{ name: "prd-dawn", account: "harbor" }];
    const readings = { harbor: reading(99), lantern: reading(50), quarry: reading(10) };
    expect(step({ lanes, readings, onto: "lantern" }).changes.map((c) => c.account)).toEqual(["lantern"]);
    expect(step({ lanes, readings }).changes.map((c) => c.account)).toEqual(["quarry"]);
    // already on onto: stays
    expect(
      step({
        lanes: [{ name: "prd-dawn", account: "lantern" }],
        readings: { ...readings, lantern: reading(99) },
        onto: "lantern",
      }).changes,
    ).toEqual([]);
    // onto unusable (stalled): stays
    const stall = [{ session: "prd-x", at: NOW - 1000, error: "rate_limit", resetsAt: NOW + HOUR }];
    expect(
      step({ lanes, readings: { ...readings, lantern: reading(50, { stalled: stall }) }, onto: "lantern" })
        .changes,
    ).toEqual([]);
  });

  it("moves none with no usable other", () => {
    const stall = [{ session: "prd-x", at: NOW - 1000, error: "rate_limit", resetsAt: NOW + HOUR }];
    const r = step({
      lanes: [{ name: "prd-dawn", account: "harbor" }],
      readings: { harbor: reading(100), lantern: reading(95), quarry: reading(10, { stalled: stall }) },
      drains: { lantern: 90, quarry: 90 },
    });
    expect(r).toEqual({ changes: [], lines: [] });
  });

  it("counts each move against the budgets, and leaves a lane with no listed account", () => {
    const r = step({
      lanes: [
        { name: "prd-dawn", account: "harbor" },
        { name: "prd-dusk", account: "harbor" },
        { name: "prd-noon" },
        { name: "prd-gone", account: "nowhere" },
      ],
      readings: { harbor: reading(99), lantern: reading(10), quarry: reading(60) },
      budgets: { budgets: [{ account: "lantern", lanes: 1 }] },
    });
    expect(r.changes.map((c) => [c.name, c.account])).toEqual([
      ["prd-dawn", "lantern"],
      ["prd-dusk", "quarry"],
    ]);
  });

  it("reads another machine's newer record for the lane's own account", () => {
    const fleet = {
      ridge: {
        v: 1,
        machine: "ridge",
        at: new Date(NOW - 1000).toISOString(),
        accounts: [{ name: "harbor", fiveHour: 99, sevenDay: null, resetsAt: null, stalled: false }],
      },
    };
    const r = step({
      lanes: [{ name: "prd-dawn", account: "harbor" }],
      readings: { harbor: reading(50), lantern: reading(10) },
      fleet,
    });
    expect(r.changes.map((c) => c.account)).toEqual(["lantern"]);
  });
});

describe("swapNotice with a record's account", () => {
  let root, sessions, env;
  beforeAll(() => {
    root = tempDir("lane-account-");
    sessions = join(root, "repo", ".loops", ".sessions");
    mkdirSync(sessions, { recursive: true });
    mkdirSync(join(root, "home"), { recursive: true });
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: join(root, "repo") }], accounts: ACCOUNTS }));
    const state = join(root, "account.json");
    writeFileSync(
      state,
      JSON.stringify({ account: "harbor", from: "lantern", at: "2026-03-04T10:00:00.000Z" }),
    );
    env = childEnv({
      PATH: process.env.PATH,
      HOME: join(root, "home"),
      RISA_MACHINE_CONFIG: machine,
      RISA_ACCOUNT_STATE: state,
      RISA_SESSIONS_DIR: sessions,
    });
  });
  afterAll(() => removeTemp(root));

  const record = (/** @type {string} */ name, /** @type {any} */ fields) => {
    writeFileSync(join(sessions, `${name}.json`), JSON.stringify(fields));
    return fields;
  };
  const notice = (/** @type {string} */ name, /** @type {any} */ rec, /** @type {string} */ own) =>
    swapNotice(rec, name, sessions, { ...env, CLAUDE_CONFIG_DIR: own });

  it("compares with the record's account, not the machine's current", () => {
    const at = "2026-03-04T11:00:00.000Z";
    const rec = record("prd-dawn", {
      kind: "prd",
      topic: "dawn",
      managed: true,
      account: "quarry",
      accountAt: at,
    });
    // On harbor, the machine's current: still told, the lane's account is quarry.
    expect(notice("prd-dawn", rec, "/acct/harbor")).toEqual({
      at,
      line: handOffLine("prd", "dawn", "harbor", "quarry", { lane: true }),
    });
    expect(notice("prd-dawn", rec, "/acct/harbor")?.line).toContain("this lane's Claude account moved");
    // Already on quarry: nothing, though the machine's current is harbor.
    expect(notice("prd-dawn", rec, "/acct/quarry")).toBeNull();
  });

  it("tells once per accountAt", () => {
    const first = "2026-03-04T11:00:00.000Z";
    const rec = record("prd-dawn", {
      kind: "prd",
      topic: "dawn",
      managed: true,
      account: "quarry",
      accountAt: first,
    });
    const decide = (/** @type {any} */ current, /** @type {any} */ swap) =>
      hookDecision(current, { pid: 1, size: 10_000, now: NOW, limit: 175_000, remindMs: 600_000, swap });
    const one = decide(null, notice("prd-dawn", rec, "/acct/harbor"));
    expect(one.message).toContain("moved from harbor to quarry");
    expect(one.record.swapToldAt).toBe(first);
    const again = decide(one.record, notice("prd-dawn", rec, "/acct/harbor"));
    expect(again.message).toBeNull();
    // The lane moves again: told again.
    const moved = record("prd-dawn", { ...rec, account: "lantern", accountAt: "2026-03-04T11:30:00.000Z" });
    const two = decide(again.record, notice("prd-dawn", moved, "/acct/harbor"));
    expect(two.message).toContain("moved from harbor to lantern");
  });

  it("tells a session with no record account as today", () => {
    const rec = record("prd-noon", { kind: "prd", topic: "noon", managed: true });
    expect(notice("prd-noon", rec, "/acct/lantern")).toEqual({
      at: "2026-03-04T10:00:00.000Z",
      line: handOffLine("prd", "noon", "lantern", "harbor"),
    });
    expect(notice("prd-noon", rec, "/acct/harbor")).toBeNull();
  });
});

describe("the dispatcher's lane step (dispatch.mjs laneAccountsTick)", () => {
  let root, env, p;
  beforeAll(() => {
    root = tempDir("lane-account-tick-");
    const usage = join(root, "usage");
    const sessions = join(root, "sessions");
    for (const d of [usage, sessions, join(root, "home")]) mkdirSync(d, { recursive: true });
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [], accounts: ACCOUNTS.slice(0, 2) }));
    const now = Date.now();
    const use = (session, account, percent) =>
      writeFileSync(
        join(usage, `${session}.json`),
        JSON.stringify({
          session,
          account,
          windows: { fiveHour: { percent, at: now - 60_000, resetsAt: now + HOUR } },
        }),
      );
    use("prd-dawn", "/acct/harbor", 99);
    use("prd-dusk", "/acct/lantern", 20);
    const started = new Date(/** @type {any} */ (processOf(process.pid)).startedMs).toISOString();
    const live = { pid: process.pid, started, kind: "prd", managed: true };
    writeFileSync(
      join(sessions, "prd-dawn.json"),
      JSON.stringify({ ...live, topic: "dawn", account: "harbor" }),
    );
    writeFileSync(
      join(sessions, "prd-dusk.json"),
      JSON.stringify({ ...live, topic: "dusk", account: "lantern" }),
    );
    env = childEnv({
      PATH: process.env.PATH,
      HOME: join(root, "home"),
      RISA_MACHINE_CONFIG: machine,
      RISA_ACCOUNT_STATE: join(root, "account.json"),
    });
    p = { usage, sessions };
  });
  afterAll(() => removeTemp(root));

  const recordOf = (/** @type {string} */ name) =>
    JSON.parse(readFileSync(join(p.sessions, `${name}.json`), "utf8"));

  it("writes each move to the lane's record, and nothing with the switch off or on a dry run", async () => {
    const { laneAccountsTick } = await import("./dispatch.mjs");
    const acct = /** @type {any} */ ({ account: "/acct/harbor" });
    const at = (extra = {}, dryRun = false) =>
      laneAccountsTick(/** @type {any} */ (p), {
        fleet: null,
        env: { ...env, ...extra },
        now: Date.now(),
        acct,
        dryRun,
      });
    expect(at({ RISA_FLEET_PLACEMENT: "off" })).toEqual([]);
    expect(at({}, true)[0]).toMatch(/^would move prd-dawn: account harbor -> lantern/);
    expect(recordOf("prd-dawn").account).toBe("harbor");
    const lines = at();
    expect(lines).toHaveLength(1);
    expect(recordOf("prd-dawn")).toMatchObject({ account: "lantern", topic: "dawn" });
    expect(Date.parse(recordOf("prd-dawn").accountAt)).toBeGreaterThan(0);
    expect(recordOf("prd-dusk").account).toBe("lantern");
  });
});

describe("the lane step under accountMode (laneAccountsTick)", () => {
  const run = async (/** @type {Record<string, unknown>} */ config) => {
    const root = tempDir("lane-account-mode-");
    try {
      const usage = join(root, "usage");
      const sessions = join(root, "sessions");
      for (const d of [usage, sessions, join(root, "home")]) mkdirSync(d, { recursive: true });
      const machine = join(root, "machine.json");
      writeFileSync(machine, JSON.stringify({ repos: [], accounts: ACCOUNTS, ...config }));
      const now = Date.now();
      const use = (
        /** @type {string} */ session,
        /** @type {string} */ account,
        /** @type {number} */ percent,
      ) =>
        writeFileSync(
          join(usage, `${session}.json`),
          JSON.stringify({
            session,
            account,
            windows: { fiveHour: { percent, at: now - 60_000, resetsAt: now + HOUR } },
          }),
        );
      use("prd-dawn", "/acct/harbor", 99);
      use("prd-dusk", "/acct/lantern", 50);
      use("prd-dune", "/acct/quarry", 10);
      const started = new Date(/** @type {any} */ (processOf(process.pid)).startedMs).toISOString();
      writeFileSync(
        join(sessions, "prd-dawn.json"),
        JSON.stringify({
          pid: process.pid,
          started,
          kind: "prd",
          managed: true,
          topic: "dawn",
          account: "harbor",
        }),
      );
      const env = childEnv({
        PATH: process.env.PATH,
        HOME: join(root, "home"),
        RISA_MACHINE_CONFIG: machine,
        RISA_ACCOUNT_STATE: join(root, "account.json"),
      });
      const { laneAccountsTick } = await import("./dispatch.mjs");
      laneAccountsTick(/** @type {any} */ ({ usage, sessions }), {
        fleet: null,
        env,
        now,
        acct: /** @type {any} */ ({ account: "/acct/lantern" }),
        dryRun: false,
      });
      return JSON.parse(readFileSync(join(sessions, "prd-dawn.json"), "utf8")).account;
    } finally {
      removeTemp(root);
    }
  };

  it("machine-locked moves a lane to the default though another account has more headroom", async () => {
    expect(await run({ accountMode: "machine-locked" })).toBe("lantern");
  });

  it("unset moves it by headroom as today", async () => {
    expect(await run({})).toBe("quarry");
  });
});

describe("a swap unpins the lanes stamped before it (clearLaneAccounts, RISA-1508)", () => {
  const PEOPLE = [
    { name: "personal", dir: "/acct/personal" },
    { name: "work", dir: "/acct/work" },
  ];
  let root, sessions, env;
  beforeAll(() => {
    root = tempDir("lane-account-swap-");
    const repo = join(root, "repo");
    sessions = join(repo, ".loops", ".sessions");
    mkdirSync(sessions, { recursive: true });
    mkdirSync(join(root, "home"), { recursive: true });
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: repo }], accounts: PEOPLE }));
    env = childEnv({
      PATH: process.env.PATH,
      HOME: join(root, "home"),
      RISA_MACHINE_CONFIG: machine,
      RISA_ACCOUNT_STATE: join(root, "account.json"),
      RISA_SESSIONS_DIR: sessions,
    });
  });
  afterAll(() => removeTemp(root));

  const recordOf = (/** @type {string} */ name) =>
    JSON.parse(readFileSync(join(sessions, `${name}.json`), "utf8"));

  it("clears a lane stamped with the old account before the swap, and keeps one stamped after", () => {
    const swapAt = "2026-03-04T12:00:00.000Z";
    const lane = { kind: "prd", topic: "dawn", managed: true, pid: 1 };
    writeFileSync(
      join(sessions, "prd-dawn.json"),
      JSON.stringify({ ...lane, account: "personal", accountAt: "2026-03-04T11:00:00.000Z" }),
    );
    writeFileSync(
      join(sessions, "prd-dusk.json"),
      JSON.stringify({ ...lane, topic: "dusk", account: "personal", accountAt: "2026-03-04T12:30:00.000Z" }),
    );
    writeFileSync(
      join(sessions, "prd-noon.json"),
      JSON.stringify({ ...lane, topic: "noon", account: "work" }),
    );
    const choice = (/** @type {string} */ session) =>
      accountChoice({
        main: join(root, "repo"),
        pin: "orchestrator",
        account: recordedAccount(join(root, "repo"), session, env),
        env,
      });
    // Before the swap the stamp wins: the reopen would take personal's folder.
    writeFileSync(
      env.RISA_ACCOUNT_STATE,
      JSON.stringify({ account: "personal", at: "2026-03-04T09:00:00.000Z" }),
    );
    expect(choice("prd-dawn")?.dir).toBe("/acct/personal");
    // The swap to work (`account swap`'s state, then its unpinning).
    writeFileSync(
      env.RISA_ACCOUNT_STATE,
      JSON.stringify({ account: "work", from: "personal", at: swapAt, why: "by hand", auto: false }),
    );
    expect(clearLaneAccounts(sessions, "work", swapAt)).toEqual(["prd-dawn"]);
    const dawn = recordOf("prd-dawn");
    expect(dawn).toMatchObject({ kind: "prd", topic: "dawn", managed: true });
    expect(dawn).not.toHaveProperty("account");
    expect(dawn).not.toHaveProperty("accountAt");
    expect(choice("prd-dawn")).toEqual({ dir: "/acct/work", from: "the current account (work)" });
    // Moved after the swap: its own account still holds.
    expect(recordOf("prd-dusk").account).toBe("personal");
    expect(choice("prd-dusk")?.dir).toBe("/acct/personal");
    // Already on the new account: left as it is.
    expect(recordOf("prd-noon").account).toBe("work");
  });

  it("does nothing without a records' folder", () => {
    expect(clearLaneAccounts(join(root, "nowhere"), "work", "2026-03-04T12:00:00.000Z")).toEqual([]);
    expect(clearLaneAccounts(null, "work", "2026-03-04T12:00:00.000Z")).toEqual([]);
  });
});

describe("a swap unpins the lanes of every repo on the machine (unpinFolders, RISA-1639)", () => {
  const PEOPLE = [
    { name: "personal", dir: "/acct/personal" },
    { name: "work", dir: "/acct/work" },
  ];
  const ACCOUNT = new URL("./commands/account-front.ts", import.meta.url).pathname;

  it("unpins each listed repo's lanes, keeps a pinned repo's stamp, and skips one with no records' folder", () => {
    const root = testTempDir("lane-account-machine-");
    const before = "2026-03-04T11:00:00.000Z";
    /** A repo at NAME with a lane stamped personal before the swap; its record's path. */
    const repo = (/** @type {string} */ name) => {
      const sessions = join(root, name, ".loops", ".sessions");
      mkdirSync(sessions, { recursive: true });
      const f = join(sessions, "prd-dawn.json");
      writeFileSync(
        f,
        JSON.stringify({ kind: "prd", topic: "dawn", managed: true, account: "personal", accountAt: before }),
      );
      return f;
    };
    const here = repo("harbor");
    const other = repo("lantern");
    const pinned = repo("quarry");
    mkdirSync(join(root, "bare"), { recursive: true });
    const machine = join(root, "machine.json");
    writeFileSync(
      machine,
      JSON.stringify({
        repos: [
          { path: join(root, "harbor") },
          { path: join(root, "lantern") },
          { path: join(root, "quarry"), claudeConfigDir: "/acct/quarry-own" },
          { path: join(root, "bare") },
        ],
        accounts: PEOPLE,
      }),
    );
    const state = join(root, "account.json");
    writeFileSync(state, JSON.stringify({ account: "personal", at: "2026-03-04T09:00:00.000Z" }));
    mkdirSync(join(root, "usage"), { recursive: true });
    const env = childEnv({
      PATH: process.env.PATH,
      HOME: join(root, "home"),
      VITEST: "true",
      TMPDIR: process.env.TMPDIR,
      RISA_MACHINE_CONFIG: machine,
      RISA_ACCOUNT_STATE: state,
      RISA_USAGE_DIR: join(root, "usage"),
      RISA_SESSIONS_DIR: join(root, "harbor", ".loops", ".sessions"),
    });
    const r = runGroup(process.execPath, [ACCOUNT, "swap", "work"], { encoding: "utf8", env });
    expect([r.status, r.stderr]).toEqual([0, ""]);
    const read = (/** @type {string} */ f) => JSON.parse(readFileSync(f, "utf8"));
    for (const f of [here, other]) {
      expect(read(f)).toEqual({ kind: "prd", topic: "dawn", managed: true });
    }
    expect(read(pinned)).toMatchObject({ account: "personal", accountAt: before });
    const lines = String(r.stdout)
      .split("\n")
      .filter((l) => l.startsWith("Lanes unpinned"));
    expect(lines).toEqual([
      `Lanes unpinned from their old account, to reopen on work (${join(root, "harbor")}): prd-dawn.`,
      `Lanes unpinned from their old account, to reopen on work (${join(root, "lantern")}): prd-dawn.`,
    ]);
  });

  it("includes a listed repo outside the temp dir with RISA_SESSIONS_DIR set and no test signal", () => {
    const root = testTempDir("lane-account-folders-");
    const here = join(root, "harbor", ".loops", ".sessions");
    const far = join(root, "lantern");
    for (const d of [here, join(far, ".loops", ".sessions")]) mkdirSync(d, { recursive: true });
    const machine = /** @type {any} */ ({ repos: [{ path: far }] });
    const dirOf = (/** @type {string} */ main) => join(main, ".loops", ".sessions");
    // TMP elsewhere: the listed repo stands outside the temp dir, as a real checkout does.
    const tmp = join(root, "elsewhere");
    const facts = { dir: here, machine, dirOf, tmp };
    // A Risa session exports RISA_SESSIONS_DIR (session.sh): the other repo still joins.
    expect(unpinFolders({ ...facts, env: { RISA_SESSIONS_DIR: here } })).toEqual([
      { repo: null, dir: here },
      { repo: far, dir: dirOf(far) },
    ]);
    // Under Vitest only a temp repo joins.
    expect(unpinFolders({ ...facts, env: { RISA_SESSIONS_DIR: here, VITEST: "true" } })).toEqual([
      { repo: null, dir: here },
    ]);
  });
});
