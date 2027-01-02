// The accounts read for a start (scheduling's startAccountOf) and for the machine step's record
// (machineTick): each listed account's merged reading over this repo's folder and every configured
// one's, or with none listed the current account's. The fleet's step is a stand-in that builds the record and keeps it. Fictional accounts,
// repos and sessions.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { launchChoice } from "../providers/door.ts";
import { processOf } from "../shared/processes.ts";
import { laneAccounts, startAccountOf } from "../scheduling/door.ts";
import { pick } from "../scheduling/pick.ts";
import { accountsNow } from "./drain-reading.ts";
import { recordsNow, sessionFacts } from "./facts-sessions.ts";
import { pathsOf } from "./state.ts";
import { machineTick, resumePrep } from "./step-calls-fixture.ts";
import { markBehind } from "./lane-places.ts";
import { laneAccountsStep } from "./step-lanes.ts";
import { limitsOf, modelHoldStep, programsInUse, startAccountStep } from "./step-limits.ts";
import { inboxTrustStep } from "./step-keep-alive.ts";
import { claimStartStep } from "./step-place.ts";
import { keepFleetMode } from "../providers/fleet-mode.ts";
import { markStalled } from "../usage/door.ts";

const NOW = Date.parse("2026-03-04T12:00:00Z");
const iso = (/** @type {number} */ ms) => new Date(ms).toISOString();

/** A machine of two repos and ACCOUNTS; its record's accounts from readings PUT in either repo. */
function world(
  /** @type {{ name: string, dir: string }[]} */ accounts,
  /** @type {Record<string, unknown>} */ config = {},
) {
  const root = testTempDir("lanes-accounts-");
  const repos = ["harbor", "lantern"].map((r) => join(root, r));
  const folder = (/** @type {string} */ repo) => join(repo, ".loops", ".usage");
  for (const r of repos) mkdirSync(folder(r), { recursive: true });
  const machine = join(root, "machine.json");
  writeFileSync(machine, JSON.stringify({ repos: repos.map((path) => ({ path })), ...(accounts.length ? { accounts } : {}), ...config })); // prettier-ignore
  const env = {
    HOME: root,
    RISA_CONFIG: FIXTURE_CONFIG,
    RISA_MACHINE_CONFIG: machine,
    RISA_ACCOUNT_STATE: "",
  };
  const put = (
    /** @type {number} */ repo,
    /** @type {string} */ session,
    /** @type {number} */ percent,
    /** @type {string} */ account = "",
  ) =>
    // prettier-ignore
    writeFileSync(
      join(folder(repos[repo]), `${session}.json`),
      JSON.stringify({
        session,
        ...(account ? { account } : {}),
        windows: { fiveHour: { percent, at: iso(NOW - 60_000), resetsAt: iso(NOW + 3_600_000) } },
      }),
    );
  const p = /** @type {any} */ ({
    main: repos[0],
    usage: folder(repos[0]),
    sessions: join(repos[0], ".loops", ".sessions"),
    state: join(root, "state.json"),
  });
  mkdirSync(p.sessions, { recursive: true });
  /** The account a start opens on, with none logged in or out; MORE: the mode, the fleet's facts, the logins. */
  const start = (/** @type {Record<string, unknown>} */ more = {}) =>
    startAccountOf(p, { fleet: null, env, now: NOW, acct: /** @type {any} */ ({ account: null }), ...more });
  /** The moves of this repo's lanes. */
  const moves = (/** @type {Record<string, unknown>} */ more = {}) =>
    laneAccounts(p, { fleet: null, env, now: NOW, acct: /** @type {any} */ ({ account: null }), ...more });
  const started = new Date(/** @type {any} */ (processOf(process.pid, NOW)).startedMs).toISOString();
  /** A live lane TOPIC on ACCOUNT, started AGO ms back. */
  const lane = (/** @type {string} */ topic, /** @type {string} */ account, ago = 60_000) =>
    writeFileSync(
      join(p.sessions, `prd-${topic}.json`),
      JSON.stringify({
        pid: process.pid,
        started,
        kind: "prd",
        managed: true,
        topic,
        account,
        accountAt: iso(NOW - ago),
      }),
    );
  const record = () => {
    /** @type {any} */
    let built;
    const fleet = /** @type {any} */ ({
      targetOf: () => ({ store: {}, project: "fixture" }),
      machineRecordOf: (/** @type {any} */ r) => r,
      readyAll: () => [],
      machineStep: (/** @type {any} */ o) => {
        built = o.build();
        return { lines: [], state: o.state };
      },
    });
    const g = /** @type {any} */ ({ gate: null, state: { machine: null } });
    machineTick(p, g, { fleet, env, now: NOW, dryRun: true, machine: "mac-a" });
    return built.accounts;
  };
  return { put, record, start, moves, lane, env, p };
}

/** The other machines' facts as the dispatcher hands them in: BUDGETS by account, CLAIMS as the store lists them. */
const fleetOf = (
  /** @type {Record<string, number>} */ budgets = {},
  /** @type {Record<string, unknown>[]} */ claims = [],
) =>
  /** @type {any} */ ({
    targetOf: () => ({ store: {}, project: "fixture" }),
    budgetsNow: () => ({ budgets: Object.entries(budgets).map(([account, lanes]) => ({ account, lanes })) }),
    claimsNow: () => ({ claims }),
  });
const TWO = [
  { name: "personal", dir: "/acct/personal" },
  { name: "work", dir: "/acct/work" },
];
const nameOf = (/** @type {any} */ pick) => pick?.account?.name ?? null;

describe("the account a start opens on", () => {
  it("weighs each account over both repos' folders, a program's own readings no account's", () => {
    const w = world([
      { name: "harbor", dir: "/acct/harbor" },
      { name: "lantern", dir: "/acct/lantern" },
    ]);
    w.put(0, "s1", 60, "/acct/harbor");
    w.put(0, "s2", 10, "/acct/lantern");
    expect(w.start()?.account.name).toBe("lantern");
    w.put(0, "s3", 99, "codex:/acct/lantern");
    expect(w.start()?.account.name).toBe("lantern");
    // The other repo has a session on lantern far fuller.
    w.put(1, "s4", 85, "/acct/lantern");
    expect(w.start()?.account.name).toBe("harbor");
  });
});

describe("machineTick's accounts", () => {
  it("gives each listed account its own reading over both repos, a program's own left out", () => {
    const w = world([
      { name: "ember", dir: "/acct/ember" },
      { name: "quiet", dir: "/acct/quiet" },
    ]);
    w.put(0, "s1", 20, "/acct/ember");
    w.put(1, "s2", 45, "/acct/ember");
    w.put(1, "s3", 95, "codex:/acct/codex");
    w.put(1, "s4", 80);
    const [ember, quiet] = w.record();
    expect(ember).toMatchObject({
      name: "ember",
      usage: { known: true, sessions: 2, fiveHour: { percent: 45 } },
    });
    expect(quiet).toMatchObject({ name: "quiet", usage: { known: false, fiveHour: null } });
    expect(ember.usage).not.toHaveProperty("readAt");
  });

  it("gives the current account's with none listed", () => {
    const w = world([]);
    w.put(1, "s1", 33);
    w.put(1, "s2", 95, "codex:/acct/codex");
    expect(w.record()).toEqual([
      { name: "default", usage: expect.objectContaining({ known: true, sessions: 1, fiveHour: expect.objectContaining({ percent: 33 }) }), last: { windows: [expect.objectContaining({ percent: 33 })], limitedUntil: null, limitedAt: null, changedAt: null } }, // prettier-ignore
    ]);
  });
});

describe("a start's account by the mode in force (RISA-2660)", () => {
  it("round robin alternates over three starts in a row", () => {
    const w = world(TWO);
    const mode = { fleetMode: /** @type {any} */ ({ mode: "round-robin" }) };
    // Work has far more headroom: the turn doesn't weigh it.
    w.put(0, "s1", 60, "/acct/personal");
    expect(nameOf(w.start(mode))).toBe("personal");
    w.lane("first", "personal", 3 * 60_000);
    expect(nameOf(w.start(mode))).toBe("work");
    w.lane("second", "work", 2 * 60_000);
    // One lane each: the account started on longest ago.
    expect(nameOf(w.start(mode))).toBe("personal");
    // A machine's own setting does the same with no fleet mode at all.
    const own = world(TWO, { accountMode: "round-robin" });
    own.lane("first", "personal");
    expect(nameOf(own.start())).toBe("work");
  });

  it("fleet-locked answers the named account while it is usable, and none once it isn't", () => {
    const locked = { fleetMode: /** @type {any} */ ({ mode: "fleet-locked", account: "personal" }) };
    const w = world(TWO, { accountMode: "balanced" });
    w.put(0, "s1", 60, "/acct/personal");
    w.put(0, "s2", 5, "/acct/work");
    // Work has the headroom, and the machine's own setting says balanced: the fleet's lock wins.
    expect(nameOf(w.start(locked))).toBe("personal");
    const out = {
      account: null,
      logins: { loggedOut: new Set(["personal"]), of: () => ({ follows: true }) },
    };
    expect(w.start({ ...locked, acct: out })).toMatchObject({ none: expect.stringContaining("logged out") });
    w.lane("first", "personal");
    expect(w.start({ ...locked, fleet: fleetOf({ personal: 1 }) })).toMatchObject({
      none: expect.stringContaining("budget"),
    });
    expect(nameOf(w.start({ ...locked, fleet: fleetOf({ personal: 2 }) }))).toBe("personal");
    w.put(0, "s1", 99.5, "/acct/personal");
    expect(w.start(locked)).toMatchObject({ none: expect.stringContaining("drain line") });
    // An account this machine doesn't list: nothing starts here, on a machine with no accounts either.
    const pantry = { fleetMode: /** @type {any} */ ({ mode: "fleet-locked", account: "pantry" }) };
    expect(w.start(pantry)).toMatchObject({ none: expect.stringContaining("pantry") });
    expect(world([]).start(pantry)).toMatchObject({ none: expect.stringContaining("pantry") });
    expect(world([]).start()).toBeNull();
  });

  it("machine-locked at its budget is held, never opened on the other account", () => {
    const w = world(TWO, { accountMode: "machine-locked" });
    expect(nameOf(w.start())).toBe("personal");
    w.lane("first", "personal");
    expect(w.start({ fleet: fleetOf({ personal: 1 }) })).toMatchObject({
      none: expect.stringContaining("budget"),
    });
  });

  it("a budget counts the other machines' running claims with this machine's lanes (RISA-1782)", () => {
    const w = world(TWO);
    // Work has the headroom, and two lanes here.
    w.put(0, "s1", 60, "/acct/personal");
    w.put(0, "s2", 5, "/acct/work");
    w.lane("first", "work");
    w.lane("second", "work");
    const theirs = {
      project: "cellar",
      topic: "wine-rack",
      machine: "mac-b",
      account: "work",
      at: iso(NOW - 3_600_000),
      renewedAt: iso(NOW - 3_000_000),
      state: "running",
    };
    const ours = { ...theirs, project: "fixture", topic: "first", machine: "mac-a" };
    const start = (/** @type {Record<string, unknown>[]} */ claims) =>
      w.start({ machine: "mac-a", fleet: fleetOf({ work: 3 }, claims) });
    // Two of three: room. This machine's own claims aren't counted twice.
    expect(nameOf(start([ours]))).toBe("work");
    // A third lane on another machine, its claim stale: work is passed over.
    expect(nameOf(start([ours, theirs]))).toBe("personal");
    // Landed, or on no account: it takes no place.
    expect(nameOf(start([ours, { ...theirs, state: "landed" }]))).toBe("work");
    expect(nameOf(start([ours, { ...theirs, account: null }]))).toBe("work");
  });

  it("with the fleet's mode unread nothing starts and no lane moves", () => {
    const w = world(TWO);
    expect(w.start({ fleetMode: "unread" })).toMatchObject({ none: expect.stringContaining("hub") });
    w.put(0, "prd-first", 99.5, "/acct/personal");
    w.lane("first", "personal");
    expect(w.moves().changes.map((c) => [c.name, c.account])).toEqual([["prd-first", "work"]]);
    const held = w.moves({ fleetMode: "unread" });
    expect(held.changes).toEqual([]);
    expect(held.lines).toHaveLength(1);
  });

  it("under a fleet lock a lane moves only onto the named account, and one on a usable account stays", () => {
    const w = world([...TWO, { name: "spare", dir: "/acct/spare" }]);
    const locked = { fleetMode: /** @type {any} */ ({ mode: "fleet-locked", account: "personal" }) };
    w.put(0, "prd-first", 99.5, "/acct/work");
    w.put(0, "s2", 40, "/acct/personal");
    w.lane("first", "work");
    w.lane("second", "spare");
    w.put(0, "prd-second", 5, "/acct/spare");
    // Spare has the most headroom: balanced would take it.
    expect(w.moves().changes.map((c) => [c.name, c.account])).toEqual([["prd-first", "spare"]]);
    expect(w.moves(locked).changes.map((c) => [c.name, c.account])).toEqual([["prd-first", "personal"]]);
    // The move says the lock made it (the context hook's word over a repo's pin); another mode's doesn't.
    expect(w.moves(locked).changes[0]).toMatchObject({ accountLock: true });
    expect(w.moves().changes[0]).not.toHaveProperty("accountLock");
    // The lock lifted: the lanes it marked are named, to drop the mark; not while it holds, or can't be read (RISA-5376).
    const marked = join(w.p.sessions, "prd-first.json");
    writeFileSync(marked, JSON.stringify({ ...JSON.parse(readFileSync(marked, "utf8")), accountLock: true }));
    // A planner's and a dead lane's too.
    const ended = { ...JSON.parse(readFileSync(marked, "utf8")), pid: 1, started: iso(0), ended: iso(NOW) };
    for (const kind of ["plan", "prd"])
      writeFileSync(
        join(w.p.sessions, `${kind}-past.json`),
        JSON.stringify({ ...ended, kind, topic: "past" }),
      );
    expect(w.moves().unlocked.sort()).toEqual(["plan-past", "prd-first", "prd-past"]);
    expect(w.moves(locked).unlocked).toEqual([]);
    expect(w.moves({ fleetMode: "unread" }).unlocked).toEqual([]);
    // The locked account itself unusable: the lane stays where it is.
    w.put(0, "s2", 99.5, "/acct/personal");
    expect(w.moves(locked).changes).toEqual([]);
  });
});

describe("a lane a limit stopped (RISA-6378)", () => {
  const at = Date.now();
  const hours = (/** @type {number} */ n) => at + n * 3_600_000;
  /** Lane first, dead, stopped on personal hours before its reset; MORE of its record. */
  const stopped = (/** @type {object} */ more = {}) => {
    const w = world(TWO);
    const file = join(w.p.sessions, "prd-first.json");
    const record = { kind: "prd", topic: "first", managed: true, pid: 1, started: iso(hours(-3)), ended: iso(at), account: "personal", ...more }; // prettier-ignore
    writeFileSync(file, JSON.stringify(record));
    markStalled(w.p.usage, "prd-first", { error: "limited", resetsAt: hours(2), pid: 1, now: at, account: "/acct/personal" }); // prettier-ignore
    const use = (/** @type {number} */ percent) =>
      writeFileSync(
        join(w.p.usage, "s2.json"),
        JSON.stringify({
          session: "s2",
          account: "/acct/work",
          windows: { fiveHour: { percent, at: iso(at), resetsAt: iso(hours(2)) } },
        }),
      );
    const moves = () => w.moves({ now: at }).changes;
    /** What the resume claims of it, with the machine's current account CURRENT. */
    const claimed = (/** @type {Record<string, unknown>} */ acct = { account: "/acct/personal" }) => {
      const records = [{ name: "prd-first", live: false, record: JSON.parse(readFileSync(file, "utf8")) }];
      const facts = { now: at, worktrees: [{ name: "first", branch: "prd/first" }], rows: [], sessions: [], ownKinds: {}, paused: false }; // prettier-ignore
      const g = /** @type {any} */ ({ facts, records, processes: () => new Map() });
      const p = { ...w.p, landing: join(w.env.HOME, "landing"), allow: join(w.env.HOME, "allow") };
      const limited = /** @type {any} */ ({ state: "limited", why: "personal is at its stop line" });
      const how = {
        dryRun: true,
        env: /** @type {any} */ (w.env),
        out: () => {},
        journal: { list: () => [] },
      };
      const got = resumePrep(p, g, limited, { ...how, acct: /** @type {any} */ (acct) });
      return got?.decision.acts.map((a) => a.session);
    };
    const move = (/** @type {any} */ [{ account, accountAt }]) =>
      writeFileSync(file, JSON.stringify({ ...record, account, accountAt }));
    return { use, moves, claimed, move };
  };

  it("moves to the account with room and goes on there at once, not at its own account's reset", () => {
    const w = stopped();
    w.use(40);
    expect(w.claimed()).toEqual([]);
    const moved = w.moves();
    expect(moved.map((c) => [c.name, c.from, c.account])).toEqual([["prd-first", "personal", "work"]]);
    w.move(moved);
    expect(w.claimed()).toEqual(["prd-first"]);
    expect(w.moves()).toEqual([]);
  });

  it("waits where it is while no other account has room, or the fleet's lock is unread", () => {
    const w = stopped();
    w.use(99.9);
    expect(w.moves()).toEqual([]);
    w.use(40);
    w.move(w.moves());
    expect(w.claimed({ account: "/acct/personal", lockUnread: true })).toEqual([]);
    w.use(99.9);
    expect(w.claimed()).toEqual([]);
  });

  it("leaves one that names no account to the current one: it goes on once that has changed", () => {
    const w = stopped({ account: undefined });
    w.use(40);
    expect(w.moves()).toEqual([]);
    expect(w.claimed()).toEqual([]);
  });
});

describe("the usage limits (limitsOf)", () => {
  /** The programs limitsOf names, with session NAME on RECORD. */
  const topicsOn = (
    /** @type {Record<string, unknown>} */ config,
    /** @type {Record<string, any>} */ record = {},
    name = "prd-crust",
    /** @type {string[]} */ said = [],
  ) => {
    const w = world([], config);
    const rows = [
      { topic: "crust", state: "planned", flags: ["lander"] },
      { topic: "crumb", state: "planned" },
      { topic: "rind", state: "planned", lander: true },
    ];
    const facts = /** @type {any} */ ({ now: NOW, ownDrains: {}, ownKinds: {}, pinDrains: {}, rows });
    const records = [{ name, record }];
    const env = /** @type {any} */ ({ ...w.env, RISA_LOGIN_CHECK: "off" });
    limitsOf(w.p, /** @type {any} */ ({ facts, records }), env, (l) => said.push(l));
    return facts.ownTopics;
  };

  it("name the program of a lander topic whose setting names its model, as its start chooses it (RISA-5425)", () => {
    const gpt = { sessions: { landerModel: "gpt-lander" } };
    const agents = { orchestrator: { cli: "codex", model: "gpt-test" } };
    expect(topicsOn(gpt)).toEqual({ "prd-crust": "codex", "prd-rind": "codex" });
    expect(topicsOn({ sessions: { landerModel: "opus" }, agents })).toEqual({
      "prd-crust": null,
      "prd-rind": null,
    });
    expect(topicsOn({ sessions: { landerModel: "warble-3" } })).toBeUndefined();
    expect(topicsOn(gpt, { landerBack: 2 })).toEqual({ "prd-rind": "codex" });
  });

  it("name the program of a planner and an orchestrator kept on the model it was asked for", () => {
    expect(topicsOn({}, { cli: "codex", model: "gpt-test", modelBy: "asked" }, "plan-crumb")).toEqual({
      "plan-crumb": "codex",
    });
    expect(topicsOn({}, { cli: "codex", model: "gpt-test", modelBy: "asked" })).toEqual({
      "prd-crust": "codex",
    });
  });

  it("say a setting's model no program runs once, not again for each lander topic", () => {
    /** @type {string[]} */
    const said = [];
    topicsOn({ sessions: { landerModel: "warble-3" } }, {}, "prd-crust", said);
    expect(said.filter((l) => l.includes("warble-3"))).toHaveLength(1);
  });

  it("read the login of a program only a worktree's session is recorded on: a handed-back wave's (RISA-5425)", () => {
    const facts = /** @type {any} */ ({
      ownKinds: {},
      ownTopics: {},
      worktrees: [
        { name: "crust", branch: "prd/crust", dir: "/w/crust" },
        { name: "draft", branch: "plan/rind", dir: "/w/draft" },
        { name: "plan-crumb", branch: "", detached: true, dir: "/w/plan-crumb" },
      ],
      sessions: [
        { name: "prd-crust", own: "codex" },
        { name: "plan-rind", own: "codex" },
        { name: "plan-crumb", own: null },
        { name: "prd-gone", own: "other" },
      ],
    });
    expect(programsInUse(facts)).toEqual(["codex", "codex", null]);
  });

  /** The drain of W's tick, and what it said. */
  const limits = (/** @type {ReturnType<typeof world>} */ w, /** @type {any} */ fleet = null) => {
    const facts = /** @type {any} */ ({ now: NOW, ownDrains: {}, ownKinds: {}, pinDrains: {}, rows: [] });
    limitsOf(w.p, /** @type {any} */ ({ facts, records: [] }), /** @type {any} */ (w.env), () => {}, fleet);
    return facts.drain;
  };

  it("say a lock on an unlisted account whatever this machine's own reads, through a swap too (RISA-5374, RISA-5375)", () => {
    const w = world(TWO, { hub: { url: "postgres://fictional.invalid/limits-lock" } });
    Object.assign(w.env, { RISA_LOGIN_CHECK: "off", RISA_ACCOUNT_STATE: join(w.p.main, "account.json") });
    const row = { mode: "fleet-locked", account: "pantry", why: "drain it", at: iso(NOW) };
    keepFleetMode(/** @type {any} */ (w.env), /** @type {any} */ (row));
    const locked = { unlisted: expect.stringContaining("pantry") };
    expect(limits(w)).toMatchObject({ state: "draining", ...locked });
    w.put(0, "s1", 98.5, "/acct/personal");
    w.put(0, "s2", 98.5, "/acct/work");
    expect(limits(w)).toMatchObject({ state: "draining", why: expect.stringContaining("98.5%"), ...locked });
    w.put(0, "s1", 100, "/acct/personal");
    expect(limits(w)).toMatchObject({ state: "limited", ...locked });
  });

  it("judge a kind whose role the repo pins by its own account, whatever the current one's use (RISA-5403)", () => {
    const factsOf = (/** @type {unknown} */ pin, /** @type {[number, number]} */ [personal, work]) => {
      const w = world(TWO);
      const file = /** @type {string} */ (w.env.RISA_MACHINE_CONFIG);
      const config = JSON.parse(readFileSync(file, "utf8"));
      config.repos[0].claudeConfigDir = pin;
      writeFileSync(file, JSON.stringify(config));
      Object.assign(w.env, { RISA_LOGIN_CHECK: "off", RISA_ACCOUNT_STATE: join(w.p.main, "account.json") });
      w.put(0, "s1", personal, "/acct/personal");
      w.put(0, "s2", work, "/acct/work");
      const facts = /** @type {any} */ ({ now: NOW, ownDrains: {}, ownKinds: {}, pinDrains: {} });
      facts.rows = [{ topic: "first", state: "planned", flags: [], waiting: 1 }];
      limitsOf(w.p, /** @type {any} */ ({ facts, records: [] }), /** @type {any} */ (w.env), () => {});
      return facts;
    };
    // Pinned to an account no machine lists, both listed ones at their limit: the pick starts it.
    const elsewhere = factsOf("/acct/pantry", [99, 99]);
    expect(elsewhere.drain.state).not.toBe("normal");
    expect(pick(elsewhere).action).toBe("start");
    // Its own use holds it, though the current account has room; a kind the entry names no folder for isn't it.
    const own = factsOf({ orchestrator: "/acct/work" }, [10, 99]);
    expect(own.drain.state).toBe("normal");
    expect(pick(own)).toMatchObject({ action: "none", why: expect.stringContaining("99%") });
    // No pin: the current account's, as before.
    expect(pick(factsOf(undefined, [99, 99])).action).not.toBe("start");
  });

  it("leave the tick running under that lock: the inbox's folder is still read (RISA-5369)", () => {
    const w = world(TWO);
    const row = { mode: "fleet-locked", account: "pantry", why: "drain it", at: iso(NOW) };
    for (const [k, v] of Object.entries({
      ...w.env,
      RISA_CLAUDE_CONFIG_DIR: "",
      RISA_HUB_URL: "postgres://fictional.invalid/trust-lock",
    }))
      vi.stubEnv(k, v);
    onTestFinished(() => void vi.unstubAllEnvs());
    keepFleetMode(process.env, /** @type {any} */ (row));
    expect(() => launchChoice({ main: w.p.main })).toThrow(/pantry/);
    const facts = /** @type {any} */ ({ g: { records: [{ name: "inbox", record: { dir: w.p.main } }] }, env: w.env }); // prettier-ignore
    expect(inboxTrustStep.step(facts, {}, () => {})).toMatchObject({
      untrusted: expect.stringContaining("isn't trusted yet"),
    });
  });

  it("say unread machine records once while a swap stays due, and again after a good read (RISA-5379)", () => {
    const w = world(TWO);
    Object.assign(w.env, { RISA_LOGIN_CHECK: "off", RISA_ACCOUNT_STATE: join(w.p.main, "account.json") });
    w.put(0, "s1", 99.5, "/acct/personal");
    w.put(0, "s2", 99.5, "/acct/work");
    let down = true;
    let calls = 0;
    const fleet = {
      targetOf: () => ({ store: {} }),
      machinesNow: () => {
        if (down) throw new Error(`the hub is down (call ${++calls})`);
        return {};
      },
    };
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => said.mockRestore());
    const lines = () => said.mock.calls.filter(([l]) => String(l).includes("machine records")).length;
    limits(w, fleet);
    limits(w, fleet);
    expect(lines()).toBe(1);
    down = false;
    limits(w, fleet);
    down = true;
    limits(w, fleet);
    expect(lines()).toBe(2);
    // No swap due, so nothing is read; the next outage at a due swap is another one (RISA-5392).
    w.put(0, "s1", 20, "/acct/personal");
    limits(w, fleet);
    expect(lines()).toBe(2);
    w.put(0, "s1", 99.5, "/acct/personal");
    limits(w, fleet);
    expect(lines()).toBe(3);
  });
});

describe("the tick's start account (startAccountStep)", () => {
  it("holds a start with no usable account, but never an orchestrator on a program's own account", () => {
    const w = world(TWO);
    const out = { account: null, logins: { loggedOut: new Set(["personal", "work"]), of: () => ({ follows: true }) } }; // prettier-ignore
    const account = (/** @type {Record<string, string>} */ ownKinds) =>
      startAccountStep.step(
        /** @type {any} */ ({ p: w.p, env: w.env, g: { facts: { now: NOW, ownKinds } } }),
        /** @type {any} */ ({ fleet: null, acct: out }),
        () => {},
      );
    const held = account({});
    expect(held.room("first")).toMatchObject({ ok: false });
    expect(held.of("first")).toMatchObject({ none: expect.stringContaining("logged out") });
    // Its orchestrator runs on another program, with an account of its own: these accounts don't hold it.
    const own = account({ prd: "codex" });
    expect([own.room("first"), own.of("first")]).toEqual([{ ok: true, why: null }, null]);
  });

  /** The step's answers in W, both accounts' use PUT before; FACTS and MORE over its own. */
  const stepIn = (
    /** @type {ReturnType<typeof world>} */ w,
    /** @type {Record<string, unknown>} */ facts = {},
    /** @type {Record<string, string>} */ more = {},
  ) =>
    startAccountStep.step(
      /** @type {any} */ ({ p: w.p, env: { ...w.env, ...more }, g: { facts: { now: NOW, ...facts } } }),
      /** @type {any} */ ({ fleet: null, acct: { account: null } }),
      () => {},
    );

  it("names the account a reopened session launches on by its record as it is now, moved this tick or not (RISA-6014)", () => {
    const w = world(TWO);
    mkdirSync(w.p.sessions, { recursive: true });
    const recorded = (/** @type {string | undefined} */ account) =>
      writeFileSync(join(w.p.sessions, "prd-first.json"), JSON.stringify({ kind: "prd", account }));
    recorded("personal");
    const opens = stepIn(w);
    expect(opens.backOn("first")).toBe("personal");
    recorded("work");
    expect(opens.backOn("first")).toBe("work");
    // None recorded: the one any launch here takes.
    recorded(undefined);
    expect(opens.backOn("first")).toBe("personal");
  });

  it("claims a parked topic's return on the account its lane moved to this tick, with that one's budget (RISA-6166)", () => {
    const w = world(TWO);
    const record = {
      kind: "prd",
      topic: "first",
      managed: true,
      pid: 999_999,
      started: iso(NOW - 60_000),
    };
    writeFileSync(join(w.p.sessions, "prd-first.json"), JSON.stringify({ ...record, account: "personal" }));
    // As the tick: what a start opens on is worked out before the pick, the lane moves after it, then the claim.
    const { backOn } = stepIn(w);
    expect(backOn("first")).toBe("personal");
    // Parked at the last tick, and what parked it is over.
    const choice = pick({
      now: NOW,
      rows: [{ topic: "first", state: "running", waiting: 1, open: 1 }],
      worktrees: [{ name: "first", branch: "prd/first" }],
      sessions: sessionFacts(w.p.sessions, recordsNow(w.p.sessions), false, w.p.main),
      parkedLanes: ["first"],
    });
    expect(choice).toMatchObject({ action: "reopen", topic: "first", returns: true });
    const facts = /** @type {any} */ ({
      p: { ...pathsOf(w.p.main, w.env), ...w.p },
      env: w.env,
      mode: { dryRun: false },
      g: { facts: { now: NOW, rows: [] }, state: {}, gate: { busy: false } },
    });
    const logins = { loggedOut: new Set(["personal"]), of: () => ({ follows: true, record: true }) };
    laneAccountsStep.step(
      facts,
      /** @type {any} */ ({ fleet: null, acct: { account: null, logins } }),
      () => {},
    );
    /** @type {any[]} */
    const claimed = [];
    const fleet = {
      ...fleetOf({ personal: 1, work: 4 }),
      claimIn: (/** @type {unknown} */ _store, /** @type {any} */ c) => (claimed.push(c), { holder: c }),
    };
    const claimWith = (/** @type {object} */ more) =>
      claimStartStep.step(
        facts,
        /** @type {any} */ ({
          fleet,
          target: { project: "fixture", store: {} },
          machine: "galley",
          account: () => "personal",
          room: () => ({ ok: true, why: null }),
          backOn,
          next: { choice, pickReasons: [], laneCare: false },
          pickWithout: () => expect.unreachable("the return is claimed"),
          ...more,
        }),
        () => {},
      );
    // Another lane moved there and its claim couldn't follow: the hub counts one too few, so none is asked (RISA-6204).
    const none = { choice: { action: "none", why: "nothing else", reasons: [] } };
    const held = claimWith({ unclaimed: ["work"], pickWithout: () => none });
    expect(held?.start).toBe(false);
    expect(held?.choice.why).toContain("work");
    expect(claimed).toEqual([]);
    // Nor where this project's lanes couldn't be gone through, or another's on this machine is so (RISA-6261).
    const none2 = { pickWithout: () => none };
    expect(claimWith({ unclaimed: null, ...none2 })?.start).toBe(false);
    const beside = join(w.p.main, "..", "lantern", ".loops", ".sessions");
    markBehind(w.env, beside, ["work"]);
    expect(claimWith(none2)?.start).toBe(false);
    markBehind(w.env, beside, []);
    expect(claimed).toEqual([]);
    // Another account's is no matter here, nor is one with no budget to overrun.
    expect(claimWith({ unclaimed: ["personal"] })?.start).toBe(true);
    expect(claimed).toMatchObject([{ topic: "first", account: "work", budget: 4 }]);
    const unbudgeted = { ...fleet, ...fleetOf({}), claimIn: fleet.claimIn };
    expect(claimWith({ unclaimed: ["work"], fleet: unbudgeted })?.start).toBe(true);
  });

  it("lets the topic allowed past the drain line start until the stop line, and no other (RISA-5366)", () => {
    const w = world(TWO);
    const lines = { RISA_USAGE_DRAIN: "95", RISA_USAGE_STOP: "98" };
    // The stored allowance alone: the facts' own is null while the current account is under its line.
    w.p.allow = join(w.env.HOME, "allow");
    writeFileSync(w.p.allow, "first\n");
    w.put(0, "prd-a", 96, "/acct/personal");
    w.put(0, "prd-b", 99, "/acct/work");
    const opens = stepIn(w, { drain: { state: "normal", why: "", allow: null } }, lines);
    expect(opens.room("second")).toMatchObject({ ok: false, why: expect.stringContaining("drain line 95%") });
    expect(opens.room("first")).toEqual({ ok: true, why: null });
    expect(opens.of("first")).toMatchObject({
      account: { name: "personal" },
      why: expect.stringContaining("work at 99%, at or over its stop line 98%"),
    });
    w.put(0, "prd-a", 98, "/acct/personal");
    const past = stepIn(w, { drain: { state: "normal", why: "", allow: null } }, lines);
    expect(past.room("first")).toMatchObject({ ok: false });
  });

  it("takes an account in Claude Code's default folder for no pin, and a pin to it for one (RISA-5363)", () => {
    const at = (/** @type {{ name: string, dir: string }[]} */ accounts, /** @type {unknown} */ pin) => {
      const w = world(accounts);
      const file = /** @type {string} */ (w.env.RISA_MACHINE_CONFIG);
      const config = JSON.parse(readFileSync(file, "utf8"));
      if (pin) config.repos[0].claudeConfigDir = pin === "default" ? join(w.env.HOME, ".claude") : pin;
      writeFileSync(file, JSON.stringify(config));
      return w;
    };
    const usual = { name: "usual", dir: "~/.claude" };
    const role = "orchestrator";
    const w = at([usual, TWO[0]], null);
    w.put(0, "prd-a", 50);
    w.put(0, "prd-b", 10, TWO[0].dir);
    expect(w.start({ role })).toMatchObject({ account: { name: TWO[0].name } });
    const locked = { mode: "fleet-locked", account: TWO[0].name };
    expect(w.start({ role, fleetMode: locked })).toMatchObject({ account: { name: TWO[0].name } });
    // Pinned to it by name, or by folders named for other roles alone (accountChoice): it is what opens.
    for (const pin of ["default", { planner: "/acct/pantry" }]) {
      expect(at([usual, TWO[0]], pin).start({ role })).toMatchObject({ account: { name: "usual" } });
      expect(at(TWO, pin).start({ role })).toMatchObject({ unlisted: expect.any(String) });
    }
    // A lock wins over a pin.
    expect(at([usual, TWO[0]], "default").start({ role, fleetMode: locked })).toMatchObject({
      account: { name: TWO[0].name },
    });
  });

  it("judges a repo's pinned account alone, and is held by none when it isn't listed (RISA-5363)", () => {
    const pinnedTo = (/** @type {unknown} */ claudeConfigDir) => {
      const w = world(TWO);
      const file = /** @type {string} */ (w.env.RISA_MACHINE_CONFIG);
      const config = JSON.parse(readFileSync(file, "utf8"));
      config.repos[0].claudeConfigDir = claudeConfigDir;
      writeFileSync(file, JSON.stringify(config));
      w.put(0, "prd-a", 99, "/acct/personal");
      return w;
    };
    const elsewhere = pinnedTo("/acct/pantry");
    elsewhere.put(0, "prd-b", 99, "/acct/work");
    const opens = stepIn(elsewhere);
    expect([opens.room("first"), opens.nameOf("first")]).toEqual([{ ok: true, why: null }, null]);
    // A listed one: its own use counts, whatever room the other has.
    expect(stepIn(pinnedTo("/acct/personal")).room("first")).toMatchObject({
      ok: false,
      why: expect.stringContaining("pinned account personal"),
    });
    expect(stepIn(pinnedTo("/acct/work")).nameOf("first")).toBe("work");
    // A planner's start reads its own role's pin.
    const orchestrators = stepIn(pinnedTo({ orchestrator: "/acct/pantry", planner: "/acct/work" }));
    expect(orchestrators.of("first")).toEqual({ unlisted: "/acct/pantry" });
    expect(orchestrators.of("first", "plan")).toMatchObject({ account: { name: "work" } });
  });
});

describe("a start on a model whose own limit is spent (RISA-5612)", () => {
  const rows = [
    { topic: "dawn", state: "planned", flags: ["builder", "builder-fable"], waiting: 1 },
    { topic: "dusk", state: "planned", flags: ["builder"], waiting: 1 },
    { topic: "noon", state: "to-write", flags: ["design-fable"], waiting: 1 },
    { topic: "gone", state: "done", flags: ["builder-fable"] },
  ];
  /** The tick's answers and what the pick is told, a session having met Fable's limit on each of ACCOUNTS. */
  const after = (
    /** @type {any} */ w,
    /** @type {string[]} */ accounts,
    { more = {}, acct = {}, ...over } = {},
  ) => {
    for (const [i, account] of accounts.entries())
      markStalled(w.p.usage, `prd-old${i}`, {
        model: "fable",
        resetsAt: NOW + 9e7,
        now: NOW,
        account,
        ...over,
      });
    const { fleet = null, ...at_ } = /** @type {any} */ (more);
    const facts = /** @type {any} */ ({ now: NOW, rows, ownKinds: {}, modelHeld: {} });
    const at = /** @type {any} */ ({ p: w.p, env: { ...w.env, ...at_ }, g: { facts, records: [] } });
    const now = { account: accounts[0] ?? null, ...acct };
    const opens = startAccountStep.step(at, /** @type {any} */ ({ fleet, acct: now }), () => {});
    modelHoldStep.step(at, { opens }, () => {});
    return { opens, held: facts.modelHeld, facts };
  };

  it("passes over the account it was met on, for that model alone", () => {
    const { opens, held } = after(world(TWO), ["/acct/personal"]);
    expect([opens.nameOf("dawn"), opens.nameOf("dusk")]).toEqual(["work", "personal"]);
    expect([opens.planMoves("noon"), opens.planMoves("dusk")]).toEqual([true, false]);
    expect(opens.of("noon", "plan")).toMatchObject({ account: { name: "work" } });
    expect(held).toEqual({});
  });

  it("holds it with that model spent everywhere, and the pick goes on to the next topic", () => {
    const { opens, held, facts } = after(world(TWO), ["/acct/personal", "/acct/work"]);
    expect(Object.keys(held.prd)).toEqual(["dawn"]);
    expect(Object.keys(held.plan)).toEqual(["noon"]);
    expect(held.prd.dawn).toContain("personal's own fable limit is spent");
    expect(opens.room("dusk")).toEqual({ ok: true, why: null });
    expect(pick(facts)).toMatchObject({ action: "start", topic: "dusk" });
    // Past its reset it holds nothing.
    expect(after(world(TWO), ["/acct/personal", "/acct/work"], { resetsAt: NOW - 1 }).held).toEqual({});
  });

  it("claims a plan on the account its planner opens on, not its wave's (RISA-5612)", () => {
    const w = world(TWO);
    w.put(0, "prd-a", 60, "/acct/work");
    const { opens } = after(w, ["/acct/personal"]);
    expect([opens.nameOf("noon"), opens.nameOf("noon", "plan")]).toEqual(["personal", "work"]);
    expect(opens.nameOf("dusk", "plan")).toBe("personal");
  });

  it("holds a planner whose account is logged out with its model spent on the other", () => {
    const logins = { loggedOut: new Set(["personal"]), of: () => ({ follows: true, out: true }) };
    const { opens, held } = after(world(TWO), ["/acct/work"], {
      acct: { account: "/acct/personal", logins },
    });
    expect(Object.keys(held.plan)).toEqual(["noon"]);
    expect([opens.planMoves("dusk"), opens.of("dusk", "plan")]).toMatchObject([
      true,
      { account: { name: "work" } },
    ]);
    // A pick that fails finds it none either: it never opens on the logged-out one.
    const fleet = {
      targetOf: () => {
        throw new Error("the store is out");
      },
    };
    const acct = { account: "/acct/personal", logins };
    const failed = after(world(TWO), ["/acct/work"], { acct, more: { fleet } });
    expect(Object.keys(failed.held.plan)).toContain("noon");
    expect(failed.opens.of("noon", "plan")).toMatchObject({ none: expect.stringContaining("out") });
  });

  it("answers a plan's claim and its launch alike, whatever a session meets between them", () => {
    const w = world(TWO);
    const { opens } = after(w, []);
    expect(opens.nameOf("noon", "plan")).toBe("personal");
    const { opens: next } = after(w, ["/acct/personal"]);
    expect([opens.planMoves("noon"), next.planMoves("noon")]).toEqual([false, true]);
  });

  it("names the account a planner was claimed on, whatever a swap makes current since", () => {
    const w = world(TWO);
    const state = join(w.env.HOME, "account.json");
    writeFileSync(state, JSON.stringify({ account: "personal" }));
    const { opens } = after(w, [], { more: { RISA_ACCOUNT_STATE: state } });
    const claimed = opens.nameOf("dusk", "plan");
    writeFileSync(state, JSON.stringify({ account: "work" }));
    expect([claimed, opens.nameOf("dusk", "plan")]).toEqual(["personal", "personal"]);
  });

  it("still holds it when the account's pick fails, and never with the usage watch off", () => {
    const fleet = {
      targetOf: () => ({ store: {}, project: "fixture" }),
      machinesNow: () => {
        throw new Error("the store is out");
      },
    };
    expect(Object.keys(after(world(TWO), ["/acct/personal"], { more: { fleet } }).held.prd)).toEqual([
      "dawn",
    ]);
    const both = ["/acct/personal", "/acct/work"];
    const off = after(world(TWO), both, { more: { RISA_USAGE_WATCH: "off" } });
    expect([off.held, off.opens.planMoves("noon")]).toEqual([{}, false]);
  });

  it("holds it on a machine that lists no accounts, by the one its sessions use", () => {
    const w = world([]);
    markStalled(w.p.usage, "prd-old", { model: "fable", resetsAt: NOW + 9e7, now: NOW });
    const { opens, held } = after(w, []);
    expect([opens.room("dawn").ok, opens.room("dusk").ok]).toEqual([false, true]);
    expect([Object.keys(held.prd), Object.keys(held.plan)]).toEqual([["dawn"], ["noon"]]);
  });
});

describe("the dispatcher's account under a fleet lock (accountsNow)", () => {
  it("is the locked account's, with no automatic swap; with no lock, the current one's as before", () => {
    const w = world(TWO);
    const env = { ...w.env, RISA_ACCOUNT_STATE: join(w.env.HOME, "account.json") };
    writeFileSync(env.RISA_ACCOUNT_STATE, JSON.stringify({ account: "work" }));
    expect(accountsNow(env, null)).toMatchObject({
      account: "/acct/work",
      auto: { current: { name: "work" } },
    });
    const locked = accountsNow(env, "personal");
    expect(locked).toMatchObject({ account: "/acct/personal", auto: null, swap: null });
    expect(locked.lock).toEqual({ name: "personal", listed: true });
    // One this machine doesn't list: its own account still, and the lock said.
    expect(accountsNow(env, "pantry")).toMatchObject({
      account: "/acct/work",
      lock: { name: "pantry", listed: false },
    });
  });

  it("makes no swap while the lock can't be read, and still judges the drain by the swap's facts (RISA-5607, RISA-5614)", () => {
    const w = world(TWO);
    const env = {
      ...w.env,
      RISA_ACCOUNT_STATE: join(w.env.HOME, "account.json"),
      RISA_HUB_URL: "postgres://nowhere",
    };
    const moved = { account: "work", from: "personal", at: "2026-01-01T00:00:00Z" };
    writeFileSync(env.RISA_ACCOUNT_STATE, JSON.stringify(moved));
    w.put(0, "s1", 99.6, "/acct/work");
    const read = (/** @type {any} */ mode) => {
      keepFleetMode(env, mode);
      const facts = /** @type {any} */ ({ now: NOW, ownDrains: {}, ownKinds: {}, pinDrains: {}, rows: [] });
      const g = /** @type {any} */ ({ facts, records: [], processes: () => new Map() });
      /** @type {string[]} */ const lines = [];
      const got = limitsOf(w.p, g, /** @type {any} */ ({ ...env, RISA_LOGIN_CHECK: "off" }), (l) =>
        lines.push(l),
      );
      return { got, said: lines.filter((l) => l.startsWith("account swap:")) };
    };
    const open = read(null);
    expect(open.got.auto?.decision?.swap.name).toBe("personal");
    expect(open.said).toEqual([]);
    const unread = read("unread");
    expect(unread.got.auto).toMatchObject({ decision: null, held: true });
    expect(unread.got.swap?.swap).toEqual(open.got.swap?.swap);
    expect([unread.got.drain.state, open.got.drain.state]).toEqual(["draining", "draining"]);
    expect(unread.said).toHaveLength(1);
    // Once an outage: not on its next tick, and again in the one after a read.
    expect(read("unread").said).toEqual([]);
    expect(read(null).said).toEqual([]);
    expect(read("unread").said).toEqual(unread.said);
  });
});
