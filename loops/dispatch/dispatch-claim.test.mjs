// Claim, then start (step-place.ts claimStartStep, fleet-reconciler RISA-1333), with no dispatch fixture repo:
// fleet's door loaded between ticks for a project moved to an inbox store (RISA-1083); the step on a fake
// fleet (the account a start opens on, RISA-1782); two machines' steps on one real hub; and a checkout that
// takes no new work. The machines (galley, pantry), the project (bakery) and its topics are fictional.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
import { MARKER_FILE, markerText } from "../store/live-backend.ts";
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
      ...["digestOf", "digestStep", "charterOf", "targetOf", "digestBuilds", "digestsNow", "answersStep"],
      ...["machineStep", "machineRecordOf", "machinesNow", "readyAll", "readinessOf"],
      ...["applyRanks", "ranksNow", "applyBudget", "budgetsNow"],
      ...["applyClaims", "claimsNow", "claimIn", "renewIn", "landIn", "dropIn"],
      ...["laneStep", "runningHere", "liveBackend", "overBudget"],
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
  /** @type {{ fleet: any, machine?: string, choice?: any, next?: any, room?: any, mode?: any, now?: number, env?: any }} */ {
    fleet,
    machine = "galley",
    choice = START,
    next = { choice, pickReasons: [], laneCare: false },
    room = { ok: true, why: null },
    mode = {},
    now = NOW,
    env = ENV,
  },
) {
  /** @type {string[]} */
  const asked = [];
  /** @type {string[]} */
  const lines = [];
  const facts = {
    p: pathsOf(main, env),
    g: { facts: { now }, state: {}, gate: { busy: false } },
    env,
    mode: { dryRun: false, ...mode },
  };
  const earlier = {
    fleet,
    target: { project: "bakery", store: fleet.store ?? {} },
    machine,
    account: () => "work",
    room: (/** @type {string} */ topic) => (asked.push(topic), room),
    next,
  };
  const started = claimStartStep.step(/** @type {any} */ (facts), /** @type {any} */ (earlier), (l) =>
    lines.push(l),
  );
  return { started, asked, lines, facts };
}

describe("the claim-then-start step and the account a start opens on (RISA-1782)", () => {
  /** The step on a free machine with a fake fleet, the pick a start of oven-timer; ROOM: the account's verdict. */
  const tick = (/** @type {{ ok: boolean, why: string | null }} */ room, /** @type {any} */ given = {}) => {
    const { next, plan, mode, env, ...more } = given;
    const main = realpathSync(tempDir("dispatch-claim-start-"));
    if (plan) {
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
      ...(env ? { env } : {}),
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

  it("starts no topic whose tag it lacks while who has it can't be told: records or a plan unread (RISA-5484)", () => {
    const records = tick(
      { ok: true, why: null },
      {
        plan: "Stack: yes\n",
        machinesNow: () => {
          throw new Error("the hub is out");
        },
      },
    );
    expect(records.claimed).toEqual([]);
    expect(records.started).toMatchObject({ start: false, choice: { action: "none" } });
    expect(records.started?.choice.why).toMatch(/stack.*the hub is out/);
    // A plan that can't be read may need the tag: left to the machine that has it, and started where nobody else does.
    const away = realpathSync(tempDir("dispatch-claim-store-"));
    onTestFinished(() => rmSync(away, { recursive: true, force: true }));
    const config = JSON.parse(readFileSync(FIXTURE_CONFIG, "utf8"));
    const inbox = { repo: join(away, "no-store.git"), planning: true };
    writeFileSync(join(away, "risa.json"), JSON.stringify({ ...config, inbox }));
    const env = { ...ENV, RISA_CONFIG: join(away, "risa.json"), RISA_INBOX_STORE: join(away, "clones") };
    const pantry = { machine: "pantry", tags: ["stack"], projects: [{ project: "bakery", ready: true }] };
    const left = tick({ ok: true, why: null }, { env, machinesNow: () => ({ pantry }) });
    expect(left.claimed).toEqual([]);
    expect(left.started?.choice.why).toContain("pantry");
    expect(left.lines.join()).toContain("published plan couldn't be read");
    expect(tick({ ok: true, why: null }, { env, machinesNow: () => ({}) }).started).toMatchObject({
      start: true,
    });
  });

  it("claims a plan as it claims a start, and writes no claim for a lone hotfix that still starts", () => {
    const plan = tick(
      { ok: false, why: "no room" },
      { next: { choice: { ...START, action: "plan" }, pickReasons: [], laneCare: false } },
    );
    // A plan takes no lane: the account isn't asked.
    expect(plan.asked).toEqual([]);
    expect(plan.claimed).toMatchObject([{ topic: "oven-timer" }]);
    expect(plan.started).toMatchObject({ start: true, choice: { action: "plan" } });
    const hotfix = tick(
      { ok: true, why: null },
      { next: { choice: { ...START, action: "hotfix" }, pickReasons: [], laneCare: false } },
    );
    expect(hotfix.claimed).toEqual([]);
    expect(hotfix.started).toMatchObject({ start: true, choice: { action: "hotfix" } });
  });

  it("starts a lone hotfix, which takes no claim, on the lead only", () => {
    const hotfix = { next: { choice: { ...START, action: "hotfix" }, pickReasons: [], laneCare: false } };
    const away = tick(
      { ok: true, why: null },
      { ...hotfix, mode: { notLead: "pantry leads bakery, not galley" } },
    );
    expect(away.started).toMatchObject({ start: false, choice: { action: "none" } });
    expect(away.started?.choice.why).toContain("pantry leads bakery");
    // The lead's, and a project's with no lease in use.
    expect(tick({ ok: true, why: null }, { ...hotfix, mode: { notLead: null } }).started).toMatchObject({
      start: true,
    });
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
  const store = {
    names: () => [MARKER_FILE],
    read: (/** @type {string} */ f) => (f === MARKER_FILE ? markerText(["claims"]) : null),
  };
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
  /** MACHINE's pick, the other machines' claims applied first as the tick applies them. */
  const pickOf = (/** @type {string} */ machine) => {
    const { facts } = applyClaims(
      /** @type {any} */ ({ now: NOW, rows: ROWS }),
      fleetOf(machine).claimsNow(),
      { project: "bakery", machine },
    );
    return nextPick(facts, { resume: null, lanes: [], workOff: null });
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

  it("exactly one starts the topic both picked; the other says who holds it, and its next pick is the next topic", () => {
    const mains = ["galley", "pantry"].map((m) => {
      mkdirSync(join(root, m));
      return join(root, m);
    });
    // Both read the queue before either claimed: both pick oven-timer.
    const picks = ["galley", "pantry"].map(pickOf);
    expect(picks.map((p) => p.choice.topic)).toEqual(["oven-timer", "oven-timer"]);
    const [galley, pantry] = ["galley", "pantry"].map((machine, i) =>
      stepOn(mains[i], { fleet: fleetOf(machine), machine, next: picks[i] }),
    );
    expect([galley.started?.start, pantry.started?.start]).toEqual([true, false]);
    expect(pantry.started?.choice).toMatchObject({ action: "none" });
    expect(pantry.lines.join("\n")).toContain("galley");
    const held = fleetOf("pantry")
      .claimsNow()
      .claims.filter((/** @type {any} */ c) => c.topic === "oven-timer");
    expect(held).toMatchObject([{ project: "bakery", machine: "galley", state: "running" }]);
    // The next tick on pantry: the claim is applied before the pick, which takes the next topic and starts it.
    const next = pickOf("pantry");
    expect(next.choice).toMatchObject({ action: "start", topic: "dough-log" });
    const second = stepOn(mains[1], { fleet: fleetOf("pantry"), machine: "pantry", next });
    expect(second.started).toMatchObject({ start: true, choice: { topic: "dough-log" } });
    // Galley's own claim never hides its topic from galley.
    expect(pickOf("galley").choice.topic).not.toBe("dough-log");
  });

  it("a machine that isn't the lead claims and starts as the lead does", () => {
    mkdirSync(join(root, "larder"));
    const choice = { ...START, topic: "crust-gauge" };
    const r = stepOn(join(root, "larder"), {
      fleet: fleetOf("larder"),
      machine: "larder",
      choice,
      mode: { notLead: "galley leads bakery" },
    });
    expect(r.started).toMatchObject({ start: true, choice: { topic: "crust-gauge" } });
    const mine = fleetOf("larder")
      .claimsNow()
      .claims.filter((/** @type {any} */ c) => c.machine === "larder");
    expect(mine).toMatchObject([{ topic: "crust-gauge" }]);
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
        claimed: null,
      }),
      (l) => said.push(l),
    );
    expect(renewed).toMatchObject([{ project: "bakery", topic: "dough-log", machine: "galley" }]);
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
