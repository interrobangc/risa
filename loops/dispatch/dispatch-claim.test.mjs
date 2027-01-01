// Claim, then start (step-place.ts claimStartStep, fleet-reconciler RISA-1333), with no dispatch fixture repo:
// fleet's door loaded between ticks for a project moved to an inbox store (RISA-1083); the step on a fake
// fleet (the account a start opens on, RISA-1782); two machines' steps on one real hub; and a checkout that
// takes no new work. The machines (galley, pantry), the project (bakery) and its topics are fictional.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { loadHome, refreshHome, runLoop } from "../dispatch.mjs";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { freshHub } from "../test-support/test-hub.ts";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";
import { overBudget } from "../scheduling/budgets.ts";
import { applyClaims, laneStep } from "../scheduling/claim-steps.ts";
import { claimIn, claimsNow } from "../scheduling/claims.ts";
import { nextPick } from "../scheduling/next-pick.ts";
import { hubCall } from "../store/hub.ts";
import { HubDown } from "../store/hub-db.ts";
import { pathsOf, readState } from "./state.ts";
import { laneClaimsStep } from "./step-lanes.ts";
import { claimStartStep } from "./step-place.ts";
import { LIST } from "./tick-list.ts";

describe("fleet's door between ticks (RISA-1083)", () => {
  const STOP = new Error("stop");
  /** @type {string} */
  let dir;
  /** @type {string} */
  let cfg;
  /** @type {NodeJS.ProcessEnv} */
  let env;
  const writeConfig = (/** @type {boolean} */ inbox) => {
    const c = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    if (inbox) c.inbox = { repo: "git@example.invalid:fictional/inbox.git" };
    else delete c.inbox;
    writeFileSync(cfg, JSON.stringify(c, null, 2));
  };
  /** Ticks the loop TICKS times; CHANGE(n) runs in the sleep after tick n; each tick's door and the reads. */
  const drive = async (ticks, change = (/** @type {number} */ _n) => {}) => {
    const homes = [];
    let reads = 0;
    const load = (/** @type {NodeJS.ProcessEnv} */ e) => (reads++, loadHome(e));
    const end = await runLoop({
      every: 60,
      started: null,
      current: () => null,
      step: async () => void homes.push(await refreshHome(env, load)),
      sleep: async () => {
        if (homes.length >= ticks) throw STOP;
        change(homes.length);
      },
    }).catch((e) => (e === STOP ? "ran on" : Promise.reject(e)));
    expect(end).toBe("ran on");
    return { homes, reads };
  };
  beforeEach(() => {
    dir = realpathSync(tempDir("dispatch-claim-"));
    cfg = join(dir, "risa.json");
    env = { ...process.env, RISA_CONFIG: cfg };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("a dispatcher started with no inbox group has the door from the first tick after it appears", async () => {
    writeConfig(false);
    expect(await loadHome(env)).toBeNull();
    const { homes, reads } = await drive(4, (n) => n === 2 && writeConfig(true));
    expect(homes.slice(0, 2)).toEqual([null, null]);
    expect(typeof homes[2]?.leadTick).toBe("function");
    expect(homes[3]).toBe(homes[2]);
    // Read once: the tick after the change; the unchanged ticks only stat the file.
    expect(reads).toBe(1);
    // The group gone again: the door drops the same way.
    writeConfig(false);
    expect(await refreshHome(env)).toBeNull();
  });

  it("one whose group was there at start keeps its door, reading nothing again", async () => {
    writeConfig(true);
    const home = await loadHome(env);
    expect(typeof home?.leadTick).toBe("function");
    const { homes, reads } = await drive(3);
    expect(homes).toEqual([home, home, home]);
    expect(reads).toBe(0);
  });

  it("a config that doesn't load keeps the door, says so once naming the file, and is read again next tick", async () => {
    writeConfig(true);
    const home = await loadHome(env);
    writeFileSync(cfg, "{ half");
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await refreshHome(env)).toBe(home);
      expect(await refreshHome(env)).toBe(home);
      // Read again each tick, told once for the one stamp (RISA-3460).
      expect(err.mock.calls.filter((c) => String(c[0]).includes(cfg))).toHaveLength(1);
    } finally {
      err.mockRestore();
    }
    writeConfig(false);
    expect(await refreshHome(env)).toBeNull();
  });

  it("gives the tick every step of the fleet's and scheduling's, none left out unsaid (RISA-5063)", async () => {
    const loaded = async () =>
      /** @type {Record<string, unknown> | null} */ ((await import("./project-load.ts")).fleetModule);
    writeConfig(false);
    await loadHome(env);
    expect(await loaded()).toBeNull();
    writeConfig(true);
    await loadHome(env);
    const steps = await loaded();
    const named = [
      ...["digestOf", "digestStep", "charterOf", "targetOf", "digestBuilds", "digestsNow", "publishedDigest"],
      ...["answersStep"],
      ...["machineStep", "machineRecordOf", "machinesNow", "readyAll", "readinessOf"],
      ...["applyRanks", "ranksNow", "applyBudget", "budgetsNow"],
      ...["applyClaims", "claimsNow", "claimIn", "renewIn", "landIn", "dropIn"],
      ...["laneStep", "runningHere", "overBudget"],
    ];
    expect(named.filter((name) => typeof steps?.[name] !== "function")).toEqual([]);
  });
});

const NOW = Date.parse("2026-12-01T09:00:00Z");
const ENV = { ...process.env, RISA_CONFIG: FIXTURE_CONFIG, RISA_MACHINE_CONFIG: "" };
const START = { action: "start", topic: "oven-timer", why: "next", reasons: [] };
const git = (/** @type {string} */ dir, /** @type {string[]} */ args) =>
  runGroup(
    "git",
    ["-C", dir, "-c", "user.name=Fleet Test", "-c", "user.email=fleet@example.invalid", ...args],
    { encoding: "utf8" },
  );

/**
 * One machine's claim-then-start step on MAIN: the pick CHOICE, the FLEET's parts, MACHINE, the account's ROOM
 * and the tick's MODE. What it answered, said and asked of the account.
 */
function stepOn(
  /** @type {string} */ main,
  /** @type {{ fleet: any, machine?: string, choice?: any, next?: any, room?: any, mode?: any, now?: number, pickWithout?: any, env?: any, maybeLive?: Set<string>, rows?: any[] }} */ {
    fleet,
    machine = "galley",
    choice = START,
    next = { choice, pickReasons: [], laneCare: false },
    room = { ok: true, why: null },
    mode = {},
    now = NOW,
    env = ENV,
    pickWithout = () => ({ choice: { action: "none", why: "nothing to do", reasons: [] } }),
    maybeLive = undefined,
    rows = [],
  },
) {
  /** @type {string[]} */
  const asked = [];
  /** @type {string[]} */
  const lines = [];
  const facts = {
    p: pathsOf(main, ENV),
    g: { facts: { now, rows }, state: {}, gate: { busy: false } },
    env,
    mode: { dryRun: false, ...mode },
  };
  const earlier = {
    fleet,
    target: { project: "bakery", store: fleet.store ?? {} },
    machine,
    account: () => "work",
    room: (/** @type {string} */ topic) => (asked.push(topic), room),
    backOn: () => "backup",
    next,
    pickWithout,
    maybeLive,
  };
  const started = claimStartStep.step(/** @type {any} */ (facts), /** @type {any} */ (earlier), (l) =>
    lines.push(l),
  );
  return { started, asked, lines, facts };
}

describe("the claim-then-start step and the account a start opens on (RISA-1782)", () => {
  /** The step on a free machine with a fake fleet, the pick a start of oven-timer; ROOM: the account's verdict. */
  const tick = (/** @type {{ ok: boolean, why: string | null }} */ room, /** @type {any} */ given = {}) => {
    const { next, plan, mode, damage, pickWithout, env, rows, ...more } = given;
    const main = realpathSync(tempDir("dispatch-claim-start-"));
    if (!plan) expect(git(main, ["init", "-q", "-b", "dev"]).status).toBe(0);
    else {
      // The plan as every machine reads it: on origin's trunk as last fetched (no remote: the checkout is fit as it stands).
      mkdirSync(join(main, "plans"));
      writeFileSync(join(main, "plans", "oven-timer-plan.md"), plan);
      for (const args of [
        ["init", "-q", "-b", "dev"],
        ["add", "-A"],
        ["commit", "-q", "-m", "the plan"],
        ["update-ref", "refs/remotes/origin/dev", "HEAD"],
      ])
        expect(git(main, args).status).toBe(0);
    }
    damage?.(main);
    /** @type {any[]} */
    const claimed = [];
    const fleet = {
      claimIn: (/** @type {unknown} */ _store, /** @type {any} */ c) => {
        claimed.push(c);
        return { holder: { ...c, renewedAt: c.at, state: "running" }, written: "abc" };
      },
      ...more,
    };
    const r = stepOn(main, {
      fleet,
      room,
      ...(next ? { next } : {}),
      ...(mode ? { mode } : {}),
      ...(rows ? { rows } : {}),
      ...(pickWithout ? { pickWithout } : {}),
      ...(env ? { env: env(main) } : {}),
    });
    rmSync(main, { recursive: true, force: true });
    return { ...r, claimed };
  };

  it("with no account that has room it asks before any claim, claims nothing and starts nothing", () => {
    const r = tick({ ok: false, why: "work at its budget's 3 lanes" });
    expect(r.asked).toEqual(["oven-timer"]);
    expect(r.claimed).toEqual([]);
    expect(r.started).toMatchObject({ start: false, choice: { action: "none" } });
    expect(r.started?.choice.why).toContain("work at its budget's 3 lanes");
  });

  it("a claim over its account's budget across the fleet is dropped and nothing starts (RISA-1782)", () => {
    /** @type {any[]} */
    const dropped = [];
    const at = new Date(NOW).toISOString();
    const theirs = {
      project: "cellar",
      topic: "wine-rack",
      machine: "pantry",
      account: "work",
      at,
      renewedAt: at,
      state: "running",
    };
    const ours = { ...theirs, project: "bakery", topic: "oven-timer", machine: "galley" };
    /** The fleet's parts with LANES on work's budget, the other machine's claim written at the same moment. */
    const parts = (
      /** @type {number} */ lanes,
      /** @type {any} */ list = () => ({ v: 1, claims: [theirs, ours] }),
    ) => ({
      budgetsNow: () => ({ v: 1, seq: 1, budgets: [{ id: "b1", account: "work", lanes }] }),
      claimsNow: list,
      overBudget,
      dropIn: (/** @type {unknown} */ _store, /** @type {any} */ c) => dropped.push(c),
    });
    // Bakery sorts before cellar: with one place, ours keeps it.
    expect(tick({ ok: true, why: null }, parts(1)).started).toMatchObject({ start: true });
    expect(dropped).toEqual([]);
    // With none left it is ours that goes.
    const r = tick(
      { ok: true, why: null },
      parts(1, () => ({ v: 1, claims: [{ ...theirs, at: "2026-12-01T08:00:00.000Z" }, ours] })),
    );
    expect(r.claimed).toHaveLength(1);
    expect(dropped).toMatchObject([{ project: "bakery", topic: "oven-timer", machine: "galley" }]);
    expect(r.started).toMatchObject({ start: false, choice: { action: "none" } });
    expect(r.started?.choice.why).toContain("work is at its budget across the fleet");
    expect(
      r.lines.some((l) => l.includes("bakery/oven-timer not started") && l.includes("claim dropped")),
    ).toBe(true);
    // A check that can't read the claims starts nothing either.
    dropped.length = 0;
    const unread = tick(
      { ok: true, why: null },
      parts(1, () => {
        throw new Error("hub gone");
      }),
    );
    expect(unread.started).toMatchObject({ start: false });
    expect(dropped).toHaveLength(1);
  });

  it("under a fleet lock this machine doesn't list, the pick starts nothing and nothing is claimed (RISA-2660)", () => {
    // The real pick on the drain the limits step sets, handed to the step as the tick hands it.
    const why = "the fleet is locked to the account pantry-crew, which this machine doesn't list";
    const next = nextPick(
      /** @type {any} */ ({
        now: NOW,
        rows: [{ topic: "oven-timer", state: "planned", waiting: 1, waitingIds: ["BAK-1"] }],
        drain: { state: "draining", why, allow: null, unlisted: why },
      }),
      { resume: null, lanes: [], workOff: null },
    );
    expect(next.choice.action).toBe("none");
    const r = tick({ ok: true, why: null }, { next });
    expect(r.asked).toEqual([]);
    expect(r.claimed).toEqual([]);
    expect(r.started).toMatchObject({ start: false, choice: { action: "none" } });
  });

  describe("a parked topic's return (RISA-6014)", () => {
    const back = { action: "reopen", topic: "oven-timer", session: "prd-oven-timer", returns: true };
    const next = { choice: { ...back, reasons: [] }, pickReasons: [], laneCare: false };
    const ROOM = { ok: true, why: null };

    it("is claimed as a start is, on the account its session launches on, and a crash's reopen isn't", () => {
      const r = tick({ ok: false, why: "another account's" }, { next });
      expect(r.claimed).toMatchObject([
        { topic: "oven-timer", machine: "galley", account: "backup", kind: "lane" },
      ]);
      expect(r.started).toMatchObject({ start: true, choice: back });
      const { returns: _, ...crash } = next.choice;
      expect(tick(ROOM, { next: { ...next, choice: crash } })).toMatchObject({
        claimed: [],
        started: { start: false, choice: crash },
      });
    });

    it("waits while another project's lanes fill this machine", () => {
      const env = (/** @type {string} */ main) => {
        const sessions = join(main, "cellar", ".loops", ".sessions");
        mkdirSync(sessions, { recursive: true });
        const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
        const live = { kind: "prd", topic: "wine-rack", managed: true, pid: process.pid, started };
        writeFileSync(join(sessions, "prd-wine-rack.json"), JSON.stringify(live));
        const file = join(main, "machine.json");
        writeFileSync(file, JSON.stringify({ lanes: 1, repos: [{ path: join(main, "cellar") }] }));
        return { ...ENV, RISA_MACHINE_CONFIG: file };
      };
      const r = tick(ROOM, { next, env });
      expect(r.claimed).toEqual([]);
      expect(r.started).toMatchObject({ start: false, choice: { action: "none" } });
      expect(r.started?.choice.why).toContain("the machine's lane cap is full (1 of 1)");
    });

    it("never shares a machine's last lane with another project's: the first one's launch counts from its check on", () => {
      const root = realpathSync(tempDir("dispatch-claim-two-"));
      const file = join(root, "machine.json");
      const mains = ["bakery", "cellar"].map((name) => join(root, name));
      writeFileSync(file, JSON.stringify({ lanes: 1, repos: mains.map((path) => ({ path })) }));
      const record = (/** @type {string} */ main) => join(main, ".loops", ".sessions", "prd-oven-timer.json");
      for (const main of mains) {
        mkdirSync(join(main, ".loops", ".sessions"), { recursive: true });
        const dead = { kind: "prd", topic: "oven-timer", managed: true, started: "2026-11-30T09:00:00Z" };
        writeFileSync(record(main), JSON.stringify(dead));
      }
      const env = { ...ENV, RISA_MACHINE_CONFIG: file };
      const run = (/** @type {string} */ main, /** @type {any} */ holder = (/** @type {any} */ c) => c) => {
        const claimIn = (/** @type {unknown} */ _s, /** @type {any} */ c) => ({ holder: holder(c) });
        return stepOn(main, { fleet: { claimIn }, next, env }).started;
      };
      const out = (/** @type {string} */ main) =>
        "launchingAt" in JSON.parse(readFileSync(record(main), "utf8"));
      // Its claim refused, the place is given back.
      expect(run(mains[0], (/** @type {any} */ c) => ({ ...c, machine: "pantry" }))?.start).toBe(false);
      expect(out(mains[0])).toBe(false);
      expect(run(mains[0])?.start).toBe(true);
      const second = run(mains[1]);
      expect(second?.start).toBe(false);
      expect(second?.choice.why).toContain("the machine's lane cap is full (1 of 1)");
      expect(out(mains[1])).toBe(false);
      // That launch may have left a session: no retry is let through, and its mark is left as it was.
      const mark = readFileSync(record(mains[0]), "utf8");
      const maybeLive = new Set(["prd-oven-timer"]);
      const claimed = [];
      const claimIn = (_s, c) => (claimed.push(c), { holder: c });
      const held = stepOn(mains[0], { fleet: { claimIn }, next, env, maybeLive }).started;
      expect([held?.start, claimed]).toEqual([false, []]);
      expect(readFileSync(record(mains[0]), "utf8")).toBe(mark);
      // Its launch failed: the retry is let past its own mark, and the place is still no other's.
      expect(run(mains[0])?.start).toBe(true);
      expect(run(mains[1])?.start).toBe(false);
      rmSync(root, { recursive: true, force: true });
    });

    it("is marked as launched with no lane cap too, so that one cut off is found, and not once refused (RISA-6156)", () => {
      const main = realpathSync(tempDir("dispatch-claim-uncapped-"));
      const file = join(main, ".loops", ".sessions", "prd-oven-timer.json");
      mkdirSync(join(main, ".loops", ".sessions"), { recursive: true });
      const dead = { kind: "prd", topic: "oven-timer", managed: true, started: "2026-11-30T09:00:00Z" };
      writeFileSync(file, JSON.stringify(dead));
      const marked = (/** @type {string} */ machine) => {
        const claimIn = (/** @type {unknown} */ _s, /** @type {any} */ c) => ({ holder: { ...c, machine } });
        stepOn(main, { fleet: { claimIn }, next });
        return "launchingAt" in JSON.parse(readFileSync(file, "utf8"));
      };
      expect([marked("pantry"), marked("galley")]).toEqual([false, true]);
      rmSync(main, { recursive: true, force: true });
    });

    it("nor does a plain start, whose session has no record till its worktree is made (RISA-6164)", () => {
      const root = realpathSync(tempDir("dispatch-claim-place-"));
      const file = join(root, "machine.json");
      const [bakery, cellar] = ["bakery", "cellar"].map((name) => join(root, name));
      writeFileSync(file, JSON.stringify({ lanes: 1, repos: [{ path: bakery }, { path: cellar }] }));
      for (const main of [bakery, cellar]) {
        mkdirSync(join(main, ".loops", ".sessions"), { recursive: true });
        expect(git(main, ["init", "-q", "-b", "dev"]).status).toBe(0);
      }
      const env = { ...ENV, RISA_MACHINE_CONFIG: file };
      const fleet = { claimIn: (/** @type {unknown} */ _s, /** @type {any} */ c) => ({ holder: c }) };
      const run = (/** @type {string} */ main, /** @type {any} */ more = {}) =>
        stepOn(main, { fleet, env, ...more }).started;
      const refused = { claimIn: (_s, c) => ({ holder: { ...c, machine: "pantry" } }) };
      const FULL = "the machine's lane cap is full (1 of 1)";
      // A claim refused gives the place back.
      expect(run(bakery, { fleet: refused })?.start).toBe(false);
      expect(run(bakery)?.start).toBe(true);
      // Neither another project's start nor its return gets by; its own next try does.
      expect(run(cellar)?.choice.why).toContain(FULL);
      expect(run(cellar, { next })?.choice.why).toContain(FULL);
      expect(run(bakery)?.start).toBe(true);
      // Its record out, the start is counted by that alone.
      const record = join(bakery, ".loops", ".sessions", "prd-oven-timer.json");
      const launched = { kind: "prd", topic: "oven-timer", managed: true };
      writeFileSync(record, JSON.stringify({ ...launched, launchingAt: new Date().toISOString() }));
      expect(run(cellar)?.choice.why).toContain(FULL);
      rmSync(record);
      // Its start over, or the tick that took the place cut off before it: the next tick gives it back.
      const idle = {
        choice: { action: "none", why: "nothing", reasons: [] },
        pickReasons: [],
        laneCare: false,
      };
      run(bakery, { next: idle });
      expect(run(cellar)?.start).toBe(true);
      // One whose dispatcher is gone holds nothing.
      const place = join(
        root,
        readdirSync(root).find((f) => f.startsWith(".lane-place.") && f.endsWith(".json")) ?? "",
      );
      writeFileSync(place, JSON.stringify({ ...JSON.parse(readFileSync(place, "utf8")), pid: 999_999 }));
      expect(run(bakery)?.start).toBe(true);
      rmSync(root, { recursive: true, force: true });
    });

    it("is claimed after the tick's move of the lanes' accounts, so on the one its session launches on", () => {
      const at = (/** @type {string} */ name) => LIST.findIndex((l) => l.name === name);
      expect(at("lane accounts")).toBeGreaterThan(at("pick"));
      expect(at("claim start")).toBeGreaterThan(at("lane accounts"));
    });

    it("over its account's budget takes its claim off the account, never drops it, and the next topic starts", () => {
      const at = new Date(NOW).toISOString();
      const claim = { project: "bakery", topic: "oven-timer", machine: "galley", account: "backup" };
      const ours = { ...claim, at, renewedAt: at, state: "running" };
      const theirs = { ...ours, project: "cellar", topic: "wine-rack", at: "2026-12-01T08:00:00.000Z" };
      /** @type {any[]} */
      const renewed = [];
      const r = tick(ROOM, {
        next,
        budgetsNow: () => ({ v: 1, seq: 1, budgets: [{ id: "b1", account: "backup", lanes: 1 }] }),
        claimsNow: () => ({ v: 1, claims: [theirs, ours] }),
        overBudget,
        dropIn: () => expect.unreachable("its worktree is here: the claim stays"),
        renewIn: (/** @type {unknown} */ _s, /** @type {any} */ c) => (renewed.push(c), { written: 1 }),
        pickWithout: () => ({ choice: { ...START, topic: "flour-scale" } }),
      });
      expect(renewed).toMatchObject([{ topic: "oven-timer", account: null }]);
      expect(r.started).toMatchObject({ start: true, choice: { action: "start", topic: "flour-scale" } });
    });
  });

  it("with an account it claims on that account and starts", () => {
    const r = tick({ ok: true, why: null });
    expect(r.claimed).toMatchObject([{ project: "bakery", topic: "oven-timer", account: "work" }]);
    expect(r.started).toMatchObject({ start: true, choice: { action: "start" } });
  });

  it("leaves a topic whose tag this machine lacks to another working machine that has it, and starts it with none", () => {
    const plan = "# Plan: oven-timer\n\n## Slice 1: the bell\n\nStack: yes\n";
    const record = (/** @type {object} */ more) => ({
      machine: "pantry",
      tags: ["stack"],
      projects: [{ project: "bakery", ready: true }],
      ...more,
    });
    const withRecords = (/** @type {object} */ records) =>
      tick({ ok: true, why: null }, { plan, machinesNow: () => records });
    const held = withRecords({ pantry: record({}) });
    expect(held.claimed).toEqual([]);
    expect(held.started).toMatchObject({ start: false, choice: { action: "none" } });
    expect(held.started?.choice.why).toContain("pantry");
    expect(held.started?.choice.why).toContain("stack");
    // Nobody else has the tag, the one that has it doesn't work on this project, or it is this machine's own record.
    for (const records of [
      {},
      { pantry: record({ tags: [] }) },
      { pantry: record({ projects: [{ project: "bakery", ready: false }] }) },
      { pantry: record({ projects: [{ project: "mill", ready: true }] }) },
      { galley: record({ machine: "galley" }) },
    ]) {
      const r = withRecords(records);
      expect(r.claimed).toMatchObject([{ topic: "oven-timer" }]);
      expect(r.started).toMatchObject({ start: true });
    }
    // A plan with no such need never reads the records.
    const plain = tick(
      { ok: true, why: null },
      {
        plan: "# Plan: oven-timer\n",
        machinesNow: () => {
          throw new Error("never read");
        },
      },
    );
    expect(plain.started).toMatchObject({ start: true });
    expect(plain.lines.some((l) => l.includes("never read"))).toBe(false);
  });

  it("starts no topic whose tag's holder, or whose plan, can't be read (RISA-5484)", () => {
    const room = { ok: true, why: null };
    const out = () => {
      throw new Error("the hub is out");
    };
    const torn = (/** @type {any} */ o) => (o.unread("pantry.machine.json: not JSON"), {});
    for (const [machinesNow, why] of /** @type {[any, string][]} */ ([
      [out, "the hub is out"],
      [torn, "pantry.machine.json: not JSON"],
    ])) {
      const r = tick(room, { plan: "Stack: yes\n", machinesNow });
      expect(r.claimed).toEqual([]);
      expect(r.started).toMatchObject({ start: false, choice: { action: "none" } });
      expect(r.started?.choice.why).toContain(why);
    }
    // The plan's text is lost: held, though no other machine is known and it needs nothing.
    const damage = (/** @type {string} */ main) => {
      const blob = git(main, ["rev-parse", "HEAD:plans/oven-timer-plan.md"]).stdout.trim();
      rmSync(join(main, ".git", "objects", blob.slice(0, 2), blob.slice(2)), { force: true });
    };
    const lost = tick(room, { plan: "# Plan: oven-timer\n", damage });
    expect(lost.claimed).toEqual([]);
    expect(lost.started?.choice.why).toContain("oven-timer-plan.md");
  });

  describe("a topic marked with what it needs (RISA-6299)", () => {
    const ROOM = { ok: true, why: null };
    const row = (/** @type {string} */ topic, /** @type {string[]} */ flags = []) => ({
      ...{ topic, flags, state: "planned", waiting: 1, waitingIds: ["BAK-1"] },
    });
    const pantry = (/** @type {string[]} */ tags) => () => ({
      pantry: { machine: "pantry", tags, projects: [{ project: "bakery", ready: true }] },
    });
    const run = (/** @type {any[]} */ rows, /** @type {any} */ more = {}) => {
      const pickWithout = (/** @type {any} */ refused) =>
        nextPick(/** @type {any} */ ({ now: NOW, rows, refused }), {
          resume: null,
          lanes: [],
          workOff: null,
        });
      return tick(ROOM, { rows, pickWithout, next: pickWithout({}), machinesNow: pantry([]), ...more });
    };
    const offers = (/** @type {string[]} */ tags) => (/** @type {string} */ main) => {
      const file = join(main, "machine.json");
      writeFileSync(file, JSON.stringify({ tags, repos: [{ path: main }] }));
      return { ...ENV, RISA_MACHINE_CONFIG: file };
    };
    const IOS = ["needs-ios-build"];

    it("is passed over where the need isn't met, with no claim, and the next topic starts", () => {
      const r = run([row("oven-timer", IOS), row("dough-log")], { machinesNow: pantry(["ios-build"]) });
      expect(r.claimed.map((c) => c.topic)).toEqual(["dough-log"]);
      expect(r.started).toMatchObject({ start: true, choice: { topic: "dough-log" } });
      const why = r.started?.choice.reasons.find((x) => x.topic === "oven-timer")?.why;
      expect(why).toContain("ios-build");
      expect(why).toContain("pantry");
    });

    it("waits though no machine offers it, and starts where this one does", () => {
      const rows = [row("oven-timer", IOS)];
      expect(run(rows)).toMatchObject({ claimed: [], started: { start: false } });
      expect(run(rows, { env: offers(["ios-build"]) })).toMatchObject({
        claimed: [{ topic: "oven-timer" }],
        started: { start: true },
      });
    });

    it("kept for another machine is passed over, and for this one starts", () => {
      const r = run([row("oven-timer", ["on-pantry"]), row("dough-log", ["on-galley"])]);
      expect(r.claimed.map((c) => c.topic)).toEqual(["dough-log"]);
      expect(r.started?.choice.reasons.find((x) => x.topic === "oven-timer")?.why).toContain("pantry");
    });

    it("doesn't return once parked, and is still planned here", () => {
      const rows = [row("oven-timer", IOS)];
      const as = (/** @type {any} */ choice) => ({
        next: { choice: { ...choice, reasons: [] }, pickReasons: [], laneCare: false },
        pickWithout: () => ({ choice: { action: "none", why: "nothing", reasons: [] } }),
      });
      const back = { action: "reopen", topic: "oven-timer", session: "prd-oven-timer", returns: true };
      expect(run(rows, as(back))).toMatchObject({ claimed: [], started: { start: false } });
      expect(run(rows, as({ action: "plan", topic: "oven-timer" }))).toMatchObject({
        claimed: [{ topic: "oven-timer", kind: "plan" }],
        started: { start: true },
      });
    });
  });

  describe("a topic refused for a reason of its own (RISA-5466)", () => {
    const rows = ["oven-timer", "dough-log", "crust-gauge"].map((topic, i) => ({
      ...{ topic, state: "planned", waiting: 1, waitingIds: [`BAK-${i}`] },
    }));
    const pickWithout = (/** @type {any} */ refused) =>
      nextPick(/** @type {any} */ ({ now: NOW, rows, refused }), { resume: null, lanes: [], workOff: null });
    /** The step, with each topic's claim answered by HOLDERS (its holder's machine, or a throw); none: this machine. */
    const run = (/** @type {Record<string, any>} */ holders, /** @type {any} */ more = {}) => {
      /** @type {string[]} */
      const tried = [];
      const claimIn = (/** @type {unknown} */ _s, /** @type {any} */ c) => {
        tried.push(c.topic);
        const by = holders[c.topic] ?? c.machine;
        if (by instanceof Error) throw by;
        return { holder: { ...c, machine: by, renewedAt: c.at, state: "running" }, written: "abc" };
      };
      const room = more.room ?? { ok: true, why: null };
      return { ...tick(room, { pickWithout, next: pickWithout({}), claimIn, ...more }), tried };
    };

    it("doesn't hold up the topics below it: the next that fits starts in the same tick", () => {
      const r = run({ "oven-timer": "pantry", "dough-log": "pantry" });
      expect(r.tried).toEqual(["oven-timer", "dough-log", "crust-gauge"]);
      expect(r.started).toMatchObject({ start: true, choice: { action: "start", topic: "crust-gauge" } });
      const why = Object.fromEntries(r.started?.choice.reasons.map((x) => [x.topic, x.why]) ?? []);
      expect(why["oven-timer"]).toContain("pantry holds it");
      expect(why["dough-log"]).toContain("pantry holds it");
    });

    it("with every topic refused says each one's reason, and tries none twice", () => {
      const r = run(Object.fromEntries(rows.map((x) => [x.topic, "pantry"])));
      expect(r.tried).toHaveLength(3);
      expect(r.started).toMatchObject({ start: false, choice: { action: "none" } });
      expect(r.started?.choice.why).toMatch(/^oven-timer: claimed elsewhere/);
      expect(r.started?.choice.reasons.map((x) => x.topic).sort()).toEqual(rows.map((x) => x.topic).sort());
    });

    it("ends at a no to every topic: a hub that can't claim", () => {
      const r = run({ "oven-timer": "pantry", "dough-log": new Error("the hub is out") });
      expect(r.tried).toEqual(["oven-timer", "dough-log"]);
      expect(r.started).toMatchObject({ start: false, choice: { action: "none" } });
      expect(r.started?.choice.why).toContain("the hub is out");
      expect(r.started?.choice.reasons.find((x) => x.topic === "oven-timer")?.why).toContain("pantry");
    });

    it("passes over a topic named like a part of every object, once, as any other", () => {
      const named = [{ ...rows[0], topic: "constructor" }, rows[1]];
      const without = (/** @type {any} */ refused) =>
        nextPick(/** @type {any} */ ({ now: NOW, rows: named, refused }), {
          ...{ resume: null, lanes: [], workOff: null },
        });
      const r = run({ constructor: "pantry" }, { pickWithout: without, next: without({}) });
      expect(r.tried).toEqual(["constructor", "dough-log"]);
      expect(r.started).toMatchObject({ start: true, choice: { topic: "dough-log" } });
    });

    it("starts nothing after a claim over the budget that the hub didn't drop", () => {
      const fleet = {
        budgetsNow: () => ({ budgets: [{ account: "work", lanes: 1 }] }),
        claimsNow: () => ({ v: 1, claims: [] }),
        overBudget: () => true,
      };
      const dropped = run({}, { ...fleet, dropIn: () => ({ holder: null, written: 7 }) });
      expect(dropped.tried).toHaveLength(3);
      const kept = run({}, { ...fleet, dropIn: () => ({ holder: null, written: false }) });
      expect(kept.tried).toEqual(["oven-timer"]);
      expect(kept.started).toMatchObject({ start: false, choice: { action: "none" } });
      expect(kept.lines.join("\n")).toContain("the hub gave no answer");
    });

    it("reads the machines' records once, whatever the topics need", () => {
      const machinesNow = vi.fn(() => ({
        pantry: { machine: "pantry", tags: ["stack"], projects: [{ project: "bakery", ready: true }] },
      }));
      const damage = (/** @type {string} */ main) => {
        writeFileSync(join(main, "plans", "dough-log-plan.md"), "Stack: yes\n");
        git(main, ["add", "-A"]);
        git(main, ["commit", "-q", "-m", "another"]);
        git(main, ["update-ref", "refs/remotes/origin/dev", "HEAD"]);
      };
      const r = run({}, { plan: "Stack: yes\n", damage, machinesNow });
      expect(machinesNow).toHaveBeenCalledTimes(1);
      expect(r.tried).toEqual(["crust-gauge"]);
    });
  });

  it("claims a plan as it claims a start", () => {
    const plan = tick(
      { ok: false, why: "no room" },
      { next: { choice: { ...START, action: "plan" }, pickReasons: [], laneCare: false } },
    );
    // A plan takes no lane: the account isn't asked.
    expect(plan.asked).toEqual([]);
    expect(plan.claimed).toMatchObject([{ topic: "oven-timer" }]);
    expect(plan.started).toMatchObject({ start: true, choice: { action: "plan" } });
  });

  it("starts a topic off the lead", () => {
    // A start claims its topic, so it needs no lead.
    expect(
      tick({ ok: true, why: null }, { mode: { notLead: "pantry leads bakery, not galley" } }).started,
    ).toMatchObject({
      start: true,
    });
  });

  it("is taken whoever leads, and never with this machine's work switch off or the hub down", () => {
    const mode = {
      dryRun: false,
      paused: false,
      limited: false,
      notLead: null,
      workOff: null,
      hubDown: false,
    };
    expect(claimStartStep.runs(/** @type {any} */ ({ ...mode, notLead: "pantry leads bakery" }))).toBe(true);
    expect(claimStartStep.runs(/** @type {any} */ ({ ...mode, workOff: "the work switch is off" }))).toBe(
      false,
    );
    expect(claimStartStep.runs(/** @type {any} */ ({ ...mode, hubDown: true }))).toBe(false);
  });
});

describe("two machines' claim-then-start steps on one hub", () => {
  /** @type {string} */ let root;
  /** @type {() => Promise<void>} */ let drop;
  /** @type {(op: string, args?: any) => any} */ let hub;
  const store = {};
  /** The fleet's parts as MACHINE's dispatcher has them: the real claims, on the test's hub. */
  const fleetOf = (/** @type {string} */ machine) => {
    const opts = { hub, dir: join(root, `cache-${machine}`), machine, log: () => {} };
    mkdirSync(opts.dir, { recursive: true });
    return {
      store,
      claimIn: (/** @type {any} */ s, /** @type {any} */ c) => claimIn(s, c, opts),
      claimsNow: () => claimsNow({ store: /** @type {any} */ (store), ...opts }),
    };
  };
  const ROWS = [
    { topic: "oven-timer", state: "planned", waiting: 1, waitingIds: ["BAK-1"] },
    { topic: "dough-log", state: "planned", waiting: 1, waitingIds: ["BAK-2"] },
  ];
  /** MACHINE's checkout, with no remote and no plan. */
  const repoOf = (/** @type {string} */ machine) => {
    const main = join(root, machine);
    if (existsSync(main)) return main;
    mkdirSync(main);
    expect(git(main, ["init", "-q", "-b", "dev"]).status).toBe(0);
    return main;
  };
  const HOW = { resume: null, lanes: [], workOff: null };
  /** MACHINE's pick again as the tick's own list makes it (tick-list.ts), on the facts it had before any claim. */
  const againOn = (/** @type {string} */ machine, more = {}, fleet = /** @type {any} */ (fleetOf)) => {
    const line = /** @type {any} */ (LIST.find((l) => l.name === "claim start"));
    const read = { now: NOW, rows: ROWS, ...more };
    const results = {
      claims: { lanes: [], claimsTarget: { project: "bakery", store } },
      read,
      lead: { me: machine },
    };
    const taken = { given: { fleet: { ...fleet(machine), applyClaims } }, env: ENV, results: { ...results, next: {}, limits: { acct: {} } } }; // prettier-ignore
    return line.takes(taken).pickWithout;
  };

  beforeAll(async () => {
    root = realpathSync(tempDir("dispatch-claim-hub-"));
    const fresh = await freshHub(join(root, "hub"));
    drop = fresh.drop;
    hub = (op, args) => hubCall(op, args, { env: { ...process.env, RISA_HUB_URL: fresh.url } });
  });
  afterAll(async () => {
    await drop?.();
    rmSync(root, { recursive: true, force: true });
  });

  /** Both machines pick from the queue as it was before either claimed, then take their step in turn. */
  const race = (/** @type {any} */ more, fleet = fleetOf) => {
    const machines = ["galley", "pantry"];
    const facts = /** @type {any} */ ({ now: NOW, rows: ROWS, ...more });
    return machines.map((machine) => {
      const parts = { machine, next: nextPick(facts, HOW), pickWithout: againOn(machine, more) };
      return stepOn(repoOf(machine), { fleet: fleet(machine), ...parts });
    });
  };

  it("exactly one starts the topic both picked; the other passes over what shares its files, and starts the next at once (RISA-5466)", () => {
    const hotPaths = ["src/oven.ts"];
    const crust = { topic: "crust-gauge", state: "planned", waiting: 1, waitingIds: ["BAK-3"] };
    const rows = [...ROWS.map((r) => ({ ...r, hot: hotPaths, hotPaths })), crust];
    const [galley, pantry] = race({ caps: { prds: 3 }, rows });
    expect(galley.started).toMatchObject({ start: true, choice: { topic: "oven-timer" } });
    expect(pantry.started).toMatchObject({ start: true, choice: { topic: "crust-gauge" } });
    const why = Object.fromEntries(pantry.started?.choice.reasons.map((r) => [r.topic, r.why]) ?? []);
    expect(why["oven-timer"]).toContain("galley");
    expect(why["dough-log"]).toContain("oven-timer");
    const held = fleetOf("pantry").claimsNow().claims;
    expect(held.map((/** @type {any} */ c) => [c.topic, c.machine]).sort()).toEqual([
      ["crust-gauge", "pantry"],
      ["oven-timer", "galley"],
    ]);
  });

  it("the other starts nothing past the project's lanes (RISA-5466)", () => {
    /** @type {Record<string, any>} The claims, kept here: the one above runs them on the hub. */
    const kept = {};
    const fleet = () => ({
      claimIn: (/** @type {unknown} */ _s, /** @type {any} */ c) => ({
        holder: (kept[c.topic] ??= { ...c, renewedAt: c.at, state: "running" }),
        written: 1,
      }),
    });
    const [galley, pantry] = race({ caps: { prds: 1 } }, /** @type {any} */ (fleet));
    expect(galley.started).toMatchObject({ start: true, choice: { topic: "oven-timer" } });
    expect(pantry.started).toMatchObject({ start: false });
    expect(Object.keys(kept)).toEqual(["oven-timer"]);
  });

  it("a topic refused for its tag or its account is passed over on the claims as they are now (RISA-5466)", () => {
    const hotPaths = ["src/rye.ts"];
    const rows = ["rye-starter", "rye-loaf"].map((topic, i) => ({
      ...{ topic, state: "planned", waiting: 1, waitingIds: [`BAK-1${i}`], hot: hotPaths, hotPaths },
    }));
    const refused = { "rye-starter": "it needs stack, which this machine lacks" };
    const again = (/** @type {number} */ prds) =>
      againOn("pantry", { rows, caps: { prds } })(refused).choice.topic ?? null;
    expect(again(9)).toBe("rye-loaf");
    // The other machine claims it while this one was still asking what it needs.
    const at = new Date(NOW).toISOString();
    const theirs = { project: "bakery", topic: "rye-starter", machine: "galley", account: "crew", at };
    expect(fleetOf("galley").claimIn(store, theirs).holder?.machine).toBe("galley");
    expect(again(9)).toBeNull();
    const running = fleetOf("pantry")
      .claimsNow()
      .claims.filter((/** @type {any} */ c) => c.state === "running" && c.machine !== "pantry");
    const apart = rows.map((r) => ({ ...r, hot: [], hotPaths: [] }));
    const onLanes = (/** @type {number} */ prds) =>
      againOn("pantry", { rows: apart, caps: { prds } })(refused).choice.topic ?? null;
    expect([onLanes(running.length), onLanes(running.length + 1)]).toEqual([null, "rye-loaf"]);
  });

  it("starts nothing more in a tick whose hub went down after the first refusal (RISA-5611)", () => {
    const facts = /** @type {any} */ ({ now: NOW, rows: ROWS, caps: { prds: 9 } });
    const down = (/** @type {string} */ machine) => ({
      ...fleetOf(machine),
      claimIn: (/** @type {unknown} */ _s, /** @type {any} */ c) => ({
        holder: { ...c, machine: "galley", renewedAt: c.at, state: "running" },
        written: null,
      }),
      claimsNow: (/** @type {any} */ asked) =>
        claimsNow({
          ...{ ...asked, store, machine, log: () => {}, dir: join(root, `cache-${machine}`) },
          hub: () => {
            throw new HubDown("no answer");
          },
        }),
    });
    // The hub's own answer, which gives this machine's kept claims to a caller that doesn't say it needs them all.
    expect(down("pantry").claimsNow({}).claims).toEqual(expect.any(Array));
    const got = stepOn(repoOf("pantry"), {
      machine: "pantry",
      next: nextPick(facts, HOW),
      pickWithout: againOn("pantry", { caps: { prds: 9 } }, down),
      fleet: /** @type {any} */ (down("pantry")),
    });
    expect(got.started).toMatchObject({ start: false, choice: { action: "none" } });
    expect(got.started?.choice.why).toContain("the hub can't be reached");
    // The same where the first refusal is this machine's own: its account has no room.
    const full = stepOn(repoOf("pantry"), {
      machine: "pantry",
      next: nextPick(facts, HOW),
      pickWithout: againOn("pantry", { caps: { prds: 9 } }, down),
      fleet: /** @type {any} */ (down("pantry")),
      room: { ok: false, why: "crew at its budget's 3 lanes" },
    });
    expect(full.asked).toEqual(["oven-timer"]);
    expect(full.started).toMatchObject({ start: false, choice: { action: "none" } });
    expect(full.started?.choice.why).toContain("the hub can't be reached");
  });

  it("starts nothing more in a tick whose claims can't be read again (RISA-5466)", () => {
    const next = nextPick(/** @type {any} */ ({ now: NOW, rows: ROWS }), HOW);
    const fleet = {
      claimIn: (/** @type {unknown} */ _s, /** @type {any} */ c) => ({
        holder: { ...c, machine: "galley", renewedAt: c.at, state: "running" },
        written: null,
      }),
    };
    const pickWithout = () => {
      throw new Error("the claims file is torn");
    };
    const got = stepOn(repoOf("pantry"), {
      machine: "pantry",
      next,
      pickWithout,
      fleet: /** @type {any} */ (fleet),
    });
    expect(got.started).toMatchObject({ start: false, choice: { action: "none" } });
    expect(got.started?.choice.why).toContain("the claims file is torn");
  });

  it("a machine that isn't the lead claims and starts as the lead does", () => {
    const main = repoOf("larder");
    const choice = { ...START, topic: "rye-label" };
    const r = stepOn(main, {
      fleet: fleetOf("larder"),
      machine: "larder",
      choice,
      mode: { notLead: "galley leads bakery" },
    });
    expect(r.started).toMatchObject({ start: true, choice: { topic: "rye-label" } });
    const mine = fleetOf("larder")
      .claimsNow()
      .claims.filter((/** @type {any} */ c) => c.machine === "larder");
    expect(mine).toMatchObject([{ topic: "rye-label" }]);
  });
});

describe("a checkout that takes no new work", () => {
  /** @type {string} */ let root;
  /** @type {string} */ let main;
  const at = new Date(NOW - 60 * 60_000).toISOString();
  const mine = { project: "bakery", topic: "dough-log", machine: "galley", account: null, at, renewedAt: at, state: "running" }; // prettier-ignore

  beforeEach(() => {
    root = realpathSync(tempDir("dispatch-claim-unfit-"));
    main = join(root, "bakery");
    runGroup("git", ["init", "-q", "--bare", "-b", "dev", join(root, "origin.git")]);
    runGroup("git", ["init", "-q", "-b", "dev", main]);
    git(main, ["config", "core.hooksPath", "/dev/null"]);
    git(main, ["remote", "add", "origin", join(root, "origin.git")]);
    git(main, ["commit", "-q", "--allow-empty", "-m", "chore: first"]);
    git(main, ["push", "-q", "origin", "dev"]);
    // A lane of this machine's, running in its worktree folder.
    mkdirSync(join(main, ".loops", "dough-log"), { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  /** A fleet that records what is claimed and renewed. */
  const recording = () => {
    /** @type {any[]} */ const claimed = [];
    /** @type {any[]} */ const renewed = [];
    const fleet = {
      claimIn: (/** @type {unknown} */ _s, /** @type {any} */ c) => {
        claimed.push(c);
        return { holder: { ...c, renewedAt: c.at, state: "running" }, written: "abc" };
      },
      laneStep,
      renewIn: (/** @type {unknown} */ _s, /** @type {any} */ c) => (
        renewed.push(c),
        { holder: c, written: "abc" }
      ),
      landIn: () => ({ holder: null, written: null }),
      dropIn: () => ({ holder: null, written: null }),
    };
    return { fleet, claimed, renewed };
  };

  it("claims nothing and starts nothing, saying why, while the same tick still renews its lanes' claims", () => {
    git(main, ["commit", "-q", "--allow-empty", "-m", "feat: only here"]);
    const head = git(main, ["rev-parse", "HEAD"]).stdout;
    const { fleet, claimed, renewed } = recording();
    const r = stepOn(main, { fleet });
    expect(claimed).toEqual([]);
    expect(r.started).toMatchObject({ start: false, choice: { action: "none" } });
    const line = r.lines.find((l) => l.startsWith("checkout: "));
    expect(line).toMatch(/^checkout: .*ahead.*: no new work here$/);
    // Nothing repaired, and the refusal is kept for its one report.
    expect(git(main, ["rev-parse", "HEAD"]).stdout).toBe(head);
    expect(readState(pathsOf(main, ENV).state).checkoutNotice).toMatchObject({ since: NOW, told: false });

    // The lane step of that tick, handed nothing started: this machine's claim is renewed.
    /** @type {string[]} */
    const said = [];
    laneClaimsStep.step(
      /** @type {any} */ (r.facts),
      /** @type {any} */ ({
        fleet,
        target: { project: "bakery", store: {} },
        claims: { v: 1, claims: [mine] },
        machine: "galley",
        lead: true,
        rows: [{ topic: "dough-log", state: "running" }],
        read: { rows: [] },
        claimed: null,
      }),
      (l) => said.push(l),
    );
    expect(renewed).toMatchObject([{ project: "bakery", topic: "dough-log", machine: "galley" }]);
  });

  it("tells the hub what each of its claims is for: a lane, a planner, a topic at rest (RISA-5449)", () => {
    const { fleet, renewed } = recording();
    for (const dir of ["plan-crust-gauge", "rye-starter"]) mkdirSync(join(main, ".loops", dir));
    const topics = ["dough-log", "crust-gauge", "rye-starter"];
    const session = (/** @type {string} */ topic, /** @type {boolean} */ live) => ({ name: `prd-${topic}`, live, managed: true }); // prettier-ignore
    laneClaimsStep.step(
      /** @type {any} */ (stepOn(main, { fleet }).facts),
      /** @type {any} */ ({
        fleet,
        target: { project: "bakery", store: {} },
        claims: { v: 1, claims: topics.map((topic) => ({ ...mine, topic, kind: null })) },
        machine: "galley",
        lead: true,
        rows: topics.map((topic) => ({ topic, state: "running" })),
        read: {
          now: NOW,
          rows: topics.map((topic) => ({ topic, state: topic === "crust-gauge" ? "to-write" : "running" })),
          worktrees: [
            { name: "dough-log", branch: "prd/dough-log" },
            { name: "rye-starter", branch: "prd/rye-starter" },
            { name: "plan-crust-gauge", branch: "plan/crust-gauge" },
          ],
          sessions: [session("dough-log", true), { ...session("rye-starter", false), bye: NOW }],
        },
        claimed: null,
      }),
      () => {},
    );
    expect(Object.fromEntries(renewed.map((c) => [c.topic, c.kind]))).toEqual({
      "dough-log": "lane",
      "crust-gauge": "plan",
      "rye-starter": "rest",
    });
  });

  it("leaves the resume of its lanes to lines that wait on no claim", () => {
    // From the list: neither the lane claims nor a resume is handed what the claim step answered as a condition.
    const mode = {
      dryRun: false,
      paused: false,
      limited: false,
      notLead: null,
      workOff: null,
      hubDown: false,
    };
    for (const name of ["resume", "resume acts", "lane claims", "lane accounts"]) {
      const line = LIST.find((l) => l.name === name);
      expect(line, name).toBeDefined();
      expect(line?.step.runs(/** @type {any} */ (mode)), name).toBe(true);
    }
    const order = LIST.map((l) => l.name);
    expect(order.indexOf("resume")).toBeLessThan(order.indexOf("claim start"));
  });

  it("claims and starts once the checkout is level with origin's again, clearing the kept refusal", () => {
    git(main, ["commit", "-q", "--allow-empty", "-m", "feat: only here"]);
    const { fleet, claimed } = recording();
    expect(stepOn(main, { fleet }).started?.start).toBe(false);
    git(main, ["push", "-q", "origin", "dev"]);
    const r = stepOn(main, { fleet, now: NOW + 60_000 });
    expect(r.started).toMatchObject({ start: true });
    expect(claimed).toMatchObject([{ topic: "oven-timer" }]);
    expect(readState(pathsOf(main, ENV).state).checkoutNotice).toBeUndefined();
  });

  it("starts nothing on the tick that fast-forwards a checkout that was behind, and picks again on the next", () => {
    // Another clone moves origin's trunk: this checkout is behind, and the pick was made from it as it stood.
    const other = join(root, "pantry");
    runGroup("git", ["clone", "-q", join(root, "origin.git"), other]);
    git(other, ["config", "core.hooksPath", "/dev/null"]);
    git(other, ["commit", "-q", "--allow-empty", "-m", "feat: from the other machine"]);
    git(other, ["push", "-q", "origin", "dev"]);
    const tip = String(git(other, ["rev-parse", "HEAD"]).stdout).trim();
    const { fleet, claimed } = recording();
    const first = stepOn(main, { fleet });
    expect(first.started).toMatchObject({ start: false, choice: { action: "none" } });
    expect(claimed).toEqual([]);
    expect(String(git(main, ["rev-parse", "HEAD"]).stdout).trim()).toBe(tip);
    const next = stepOn(main, { fleet, now: NOW + 60_000 });
    expect(next.started).toMatchObject({ start: true });
    expect(claimed).toMatchObject([{ topic: "oven-timer" }]);
  });

  it("fetches and forwards nothing on a dry run", () => {
    git(main, ["commit", "-q", "--allow-empty", "-m", "feat: only here"]);
    const { fleet, claimed } = recording();
    const r = stepOn(main, { fleet, mode: { dryRun: true } });
    expect(r.lines.filter((l) => l.startsWith("checkout: "))).toEqual([]);
    expect(claimed).toEqual([]);
    expect(r.started).toMatchObject({ start: true });
  });
});
