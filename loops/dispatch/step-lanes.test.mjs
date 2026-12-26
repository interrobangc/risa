// The lane's account (fleet-placement, RISA-1194): a lane whose record account runs dry moves
// to the best other (account-choice.ts laneAccountStep), the dispatcher writes the move to its record
// (step-lanes.ts laneAccountsStep), and the context hook tells it once per move to hand off
// (context.ts swapNotice). Every machine config, state file, session record and account here
// is a temp, fictional one.
import { mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, runGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { unpinFolders } from "../commands/account-front.ts";
import { laneAccountStep } from "../scheduling/account-choice.ts";
import { handOffLine } from "../sessions/handoff-line.ts";
import { hookDecision } from "../sessions/context-reminder.ts";
import { swapNotice } from "../sessions/context-hook.ts";
import { processOf } from "../shared/processes.ts";
import { runOf } from "../sessions/door.ts";
import { childEnv } from "../test-support/test-env.mjs";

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

  it("a step's own moves don't make an idle account look busy to the same step (RISA-5157)", () => {
    // The item's run: harbor at 99%, lantern at 90%, quarry idle and unread, the drain line 95.
    const r = step({
      lanes: ["dawn", "noon", "dusk"].map((t) => ({ name: `prd-${t}`, account: "harbor" })),
      readings: { harbor: reading(99), lantern: reading(90), quarry: reading(null) },
      drains: { harbor: 95, lantern: 95, quarry: 95 },
    });
    expect(r.changes.map((c) => c.account)).toEqual(["quarry", "quarry", "quarry"]);
    // Lanes that were on it before the step still make an unread account unsure.
    const busy = step({
      lanes: [{ name: "prd-dawn", account: "harbor" }],
      lanesByAccount: { harbor: 1, quarry: 2 },
      readings: { harbor: reading(99), lantern: reading(90), quarry: reading(null) },
      drains: { harbor: 95, lantern: 95, quarry: 95 },
    });
    expect(busy.changes.map((c) => c.account)).toEqual(["lantern"]);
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
      readings: { harbor: reading(50), lantern: reading(10), quarry: reading(20) },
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

  it("tells a pinned repo's lane only when the fleet's lock moved it (RISA-2660)", () => {
    // The repo pins harbor; the lock moved this lane to quarry, where its next launch opens.
    const pinned = join(root, "pinned.json");
    const repos = [{ path: join(root, "repo"), claudeConfigDir: "/acct/harbor" }];
    writeFileSync(pinned, JSON.stringify({ repos, accounts: ACCOUNTS }));
    const at = "2026-03-04T11:00:00.000Z";
    const fields = { kind: "prd", topic: "dawn", managed: true, account: "quarry", accountAt: at };
    const told = (/** @type {any} */ rec) =>
      swapNotice(rec, "prd-dawn", sessions, {
        ...env,
        RISA_MACHINE_CONFIG: pinned,
        CLAUDE_CONFIG_DIR: "/acct/harbor",
      });
    expect(told(record("prd-dawn", { ...fields, accountLock: true }))).toEqual({
      at,
      line: handOffLine("prd", "dawn", "harbor", "quarry", { lane: true }),
    });
    // With no lock's move the pin chooses the folder: never a swap.
    expect(told(record("prd-dawn", fields))).toBeNull();
  });

  it("tells a session with no record account as today", () => {
    const rec = record("prd-noon", { kind: "prd", topic: "noon", managed: true });
    expect(notice("prd-noon", rec, "/acct/lantern")).toEqual({
      at: "2026-03-04T10:00:00.000Z",
      line: handOffLine("prd", "noon", "lantern", "harbor"),
    });
    expect(notice("prd-noon", rec, "/acct/harbor")).toBeNull();
  });

  it("tells a session with no record account by the fleet's lock, and nothing while that isn't known (RISA-5571)", () => {
    // The machine's current account is harbor.
    const hub = { RISA_HUB_URL: "postgres://nobody@127.0.0.1:1/none" };
    const told = (/** @type {any} */ fields, /** @type {string} */ own, more = {}) =>
      swapNotice(record("backlog-a", { kind: "backlog", managed: true, ...fields }), "backlog-a", sessions, {
        ...env,
        ...more,
        CLAUDE_CONFIG_DIR: own,
      });
    const run = { pid: 71, started: "2026-12-26T10:00:00Z" };
    const lock = (/** @type {string | false} */ account) => ({
      ...run,
      fleetLock: { account, run: runOf(run) },
    });
    // Locked to quarry: no order to harbor, from quarry or from anywhere.
    expect(told(lock("quarry"), "/acct/quarry", hub)).toBeNull();
    expect(told(lock("quarry"), "/acct/lantern", hub)).toBeNull();
    // Locked to one this machine doesn't list: no session could be opened after it.
    expect(told(lock("elsewhere"), "/acct/quarry", hub)).toBeNull();
    // Locked to the current one, or known to be under no lock: told as ever.
    for (const account of /** @type {const} */ (["harbor", false]))
      expect(told(lock(account), "/acct/quarry", hub)?.line).toContain("from quarry to harbor");
    // Not known: nothing where a hub may hold a lock.
    expect(told({}, "/acct/quarry", hub)).toBeNull();
    // What an earlier run was told, or one that names no process: as not known.
    for (const other of [
      { pid: 72 },
      { started: "2026-12-26T11:00:00Z" },
      { launchId: "b" },
      { reopened: "2026-12-26T11:00:00Z" },
      { pid: undefined },
    ])
      expect(told({ ...lock(false), ...other }, "/acct/quarry", hub)).toBeNull();
    expect(told({}, "/acct/quarry")?.line).toContain("from quarry to harbor");
  });
});

describe("the dispatcher's lane step (step-lanes.ts laneAccountsStep)", () => {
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
    const { laneAccountsTick } = await import("./step-calls-fixture.ts");
    const acct = /** @type {any} */ ({ account: "/acct/harbor" });
    const at = (extra = {}, dryRun = false) =>
      laneAccountsTick(/** @type {any} */ (p), {
        fleet: null,
        env: { ...env, ...extra },
        now: Date.now(),
        acct,
        dryRun,
      });
    // One long ended, which a listing would keep in its index.
    const past = join(p.sessions, "prd-past.json");
    writeFileSync(past, JSON.stringify({ pid: 1, ended: "2026-12-01T12:00:00Z" }));
    utimesSync(past, 1_700_000_000, 1_700_000_000);
    const files = readdirSync(p.sessions);
    expect(at({}, true)[0]).toMatch(/^would move prd-dawn: account harbor -> lantern/);
    expect(readdirSync(p.sessions)).toEqual(files);
    expect(recordOf("prd-dusk")).not.toHaveProperty("fleetLock");
    // Off, no lane moves; what the lock says is told all the same.
    expect(at({ RISA_FLEET_PLACEMENT: "off" })).toEqual([]);
    expect(recordOf("prd-dawn")).toMatchObject({ account: "harbor", fleetLock: { account: false } });
    expect(recordOf("prd-dawn").account).toBe("harbor");
    const lines = at();
    expect(lines).toHaveLength(1);
    expect(recordOf("prd-dawn")).toMatchObject({ account: "lantern", topic: "dawn" });
    expect(Date.parse(recordOf("prd-dawn").accountAt)).toBeGreaterThan(0);
    expect(recordOf("prd-dusk").account).toBe("lantern");
    // What the fleet's lock says goes to each record, for the context hook (RISA-5571).
    for (const name of ["prd-dawn", "prd-dusk"])
      expect(recordOf(name).fleetLock).toEqual({ account: false, run: runOf(recordOf(name)) });
  });

  it("a lane moved this tick has its claim renewed onto the new account in the same tick (RISA-1782)", async () => {
    const { laneAccountsTick, laneTick } = await import("./step-calls-fixture.ts");
    const { laneStep } = await import("../scheduling/claim-steps.ts");
    writeFileSync(
      join(p.sessions, "prd-dawn.json"),
      JSON.stringify({ ...recordOf("prd-dawn"), account: "harbor" }),
    );
    const loops = join(root, "loops");
    for (const t of ["dawn", "dusk"]) mkdirSync(join(loops, t), { recursive: true });
    const now = Date.now();
    const at = new Date(now - 60_000).toISOString();
    const claim = (/** @type {string} */ topic, /** @type {string} */ account) => ({ project: "fixture", topic, machine: "mac-a", account, at, renewedAt: at, state: "running" }); // prettier-ignore
    const claims = /** @type {any} */ ({ v: 1, claims: [claim("dawn", "harbor"), claim("dusk", "lantern")] });
    /** @type {any[]} */
    const renewed = [];
    const none = () => ({ holder: null, written: null });
    const fleet = /** @type {any} */ ({
      laneStep,
      renewIn: (/** @type {unknown} */ _store, /** @type {any} */ args) => (renewed.push(args), none()),
      landIn: none,
      dropIn: none,
    });
    const tickEnv = { ...env, RISA_CONFIG: FIXTURE_CONFIG };
    const paths = /** @type {any} */ ({ ...p, loops, main: root });
    const acct = /** @type {any} */ ({ account: "/acct/harbor" });
    // The tick's order: the lanes' accounts, then their claims.
    laneAccountsTick(paths, { fleet: null, env: tickEnv, now, acct, dryRun: false });
    expect(recordOf("prd-dawn").account).toBe("lantern");
    const lines = laneTick(paths, {
      fleet,
      target: { project: "fixture", store: {} },
      claims,
      machine: "mac-a",
      home: false,
      rows: [],
      claimed: null,
      env: tickEnv,
      now,
      dryRun: false,
    });
    // Dusk's claim is neither due nor on another account: left alone.
    expect(renewed).toMatchObject([
      { project: "fixture", topic: "dawn", machine: "mac-a", account: "lantern" },
    ]);
    expect(renewed).toHaveLength(1);
    expect(lines).toHaveLength(1);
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
      const { laneAccountsTick } = await import("./step-calls-fixture.ts");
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

describe("a swap unpins the lanes of every repo on the machine (unpinFolders, RISA-1639)", () => {
  const PEOPLE = [
    { name: "personal", dir: "/acct/personal" },
    { name: "work", dir: "/acct/work" },
  ];
  const ACCOUNT = new URL("../commands/account-front.ts", import.meta.url).pathname;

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
