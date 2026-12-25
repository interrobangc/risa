// The home gate between ticks (RISA-1083): a running dispatcher stats its config each
// tick and gates a project moved to an inbox store. Pure: no dispatch fixture repo.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadHome, refreshHome, runLoop } from "../dispatch.mjs";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { runGroup, tempDir } from "../test-support/test-temp.mjs";
import { overBudget } from "../scheduling/budgets.ts";
import { homeStep } from "../scheduling/claim-steps.ts";
import { nextPick } from "../scheduling/next-pick.ts";
import { pathsOf } from "./state.ts";
import { homeStartStep } from "./step-place.ts";

describe("the home gate between ticks (RISA-1083)", () => {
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
  /** Ticks the loop TICKS times; CHANGE(n) runs in the sleep after tick n; each tick's home and the reads. */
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
    dir = realpathSync(tempDir("dispatch-home-"));
    cfg = join(dir, "risa.json");
    env = { ...process.env, RISA_CONFIG: cfg };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("a dispatcher started with no inbox group gates from the first tick after it appears", async () => {
    writeConfig(false);
    expect(await loadHome(env)).toBeNull();
    const { homes, reads } = await drive(4, (n) => n === 2 && writeConfig(true));
    expect(homes.slice(0, 2)).toEqual([null, null]);
    expect(typeof homes[2]?.homeTick).toBe("function");
    expect(homes[3]).toBe(homes[2]);
    // Read once: the tick after the change; the unchanged ticks only stat the file.
    expect(reads).toBe(1);
    // The group gone again: the gate drops the same way.
    writeConfig(false);
    expect(await refreshHome(env)).toBeNull();
  });

  it("one whose group was there at start stays gated, reading nothing again", async () => {
    writeConfig(true);
    const home = await loadHome(env);
    expect(typeof home?.homeTick).toBe("function");
    const { homes, reads } = await drive(3);
    expect(homes).toEqual([home, home, home]);
    expect(reads).toBe(0);
  });

  it("a config that doesn't load keeps the gate, says so once naming the file, and is read again next tick", async () => {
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
      ...["homeStep", "laneStep", "runningHere", "liveBackend"],
      ...["awayFacts", "placeTick", "queueNow", "hereOf"],
    ];
    expect(named.filter((name) => typeof steps?.[name] !== "function")).toEqual([]);
  });
});

describe("the home's start step and the account a start opens on (RISA-1782)", () => {
  const NOW = Date.parse("2026-12-01T09:00:00Z");
  /** The home's step on a free machine, the pick a start of oven-timer; ROOM: the account's verdict. */
  const tick = (/** @type {{ ok: boolean, why: string | null }} */ room, /** @type {any} */ given = {}) => {
    const { next: nextGiven, plan, ...more } = given;
    const main = realpathSync(tempDir("dispatch-home-start-"));
    // PLAN: oven-timer's plan on origin's trunk, as the last fetch left it.
    if (plan) {
      const git = (/** @type {string[]} */ args) =>
        runGroup("git", ["-C", main, "-c", "user.name=Fleet Test", "-c", "user.email=fleet@example.invalid", ...args]); // prettier-ignore
      git(["init", "-q", "-b", "dev"]);
      mkdirSync(join(main, "plans"));
      writeFileSync(join(main, "plans", "oven-timer-plan.md"), plan);
      git(["add", "plans"]);
      git(["commit", "-q", "-m", "docs: the plan"]);
      git(["update-ref", "refs/remotes/origin/dev", "HEAD"]);
    }
    const env = { ...process.env, RISA_CONFIG: FIXTURE_CONFIG, RISA_MACHINE_CONFIG: "" };
    /** @type {any[]} */
    const claimed = [];
    /** @type {string[]} */
    const asked = [];
    const fleet = {
      homeStep,
      claimIn: (/** @type {unknown} */ _store, /** @type {any} */ c) => {
        claimed.push(c);
        return { holder: { ...c, renewedAt: c.at, state: "running" }, written: "abc" };
      },
      ...more,
    };
    const choice = { action: "start", topic: "oven-timer", why: "next", reasons: [] };
    const facts = {
      p: pathsOf(main, env),
      g: { facts: { now: NOW }, state: {}, gate: { busy: false } },
      env,
      mode: { dryRun: false },
    };
    const earlier = {
      fleet,
      target: { project: "bakery", store: {} },
      machine: "mac-home",
      account: () => "work",
      room: (/** @type {string} */ topic) => (asked.push(topic), room),
      next: nextGiven ?? { choice, behindLoad: null, behindLock: null },
    };
    /** @type {string[]} */
    const lines = [];
    const started = homeStartStep.step(/** @type {any} */ (facts), /** @type {any} */ (earlier), (l) =>
      lines.push(l),
    );
    rmSync(main, { recursive: true, force: true });
    return { started, claimed, asked, lines };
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
      machine: "mac-b",
      account: "work",
      at,
      renewedAt: at,
      state: "running",
    };
    const ours = { ...theirs, project: "bakery", topic: "oven-timer", machine: "mac-home" };
    /** The fleet's parts with LANES on work's budget, the other machine's claim written at the same moment. */
    const parts = (
      /** @type {number} */ lanes,
      /** @type {any} */ claimsNow = () => ({ v: 1, claims: [theirs, ours] }),
    ) => ({
      budgetsNow: () => ({ v: 1, seq: 1, budgets: [{ id: "b1", account: "work", lanes }] }),
      claimsNow,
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
    expect(dropped).toMatchObject([{ project: "bakery", topic: "oven-timer", machine: "mac-home" }]);
    expect(r.started).toMatchObject({ start: false, choice: { action: "none" } });
    expect(r.started?.choice.why).toContain("work is at its budget across the fleet");
    expect(r.lines).toContain(
      "fleet: bakery/oven-timer not started: work is at its budget across the fleet; its claim dropped",
    );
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

  it("under a fleet lock this machine doesn't list, the pick's kept start is offered, never claimed (RISA-2660)", () => {
    // The real pick on the drain the limits step sets, handed to the home's step as the tick hands it.
    const why = "the fleet is locked to the account pantry, which this machine doesn't list";
    const next = nextPick(
      /** @type {any} */ ({
        now: NOW,
        rows: [{ topic: "oven-timer", state: "planned", waiting: 1, waitingIds: ["BAK-1"] }],
        drain: { state: "draining", why, allow: null, unlisted: why },
      }),
      { resume: null, lanes: [], homeBlocked: null },
    );
    expect(next.choice.action).toBe("none");
    // The start's own pick isn't asked: no account here can run it, whatever it would say.
    const r = tick({ ok: true, why: null }, { next, plan: "# Plan\n" });
    expect(r.asked).toEqual([]);
    expect(r.claimed).toEqual([]);
    expect(r.started).toMatchObject({ start: false, offer: { topic: "oven-timer" } });
    expect(r.lines.join("\n")).toContain("pantry");
  });

  it("with an account it claims on that account and starts", () => {
    const r = tick({ ok: true, why: null });
    expect(r.claimed).toMatchObject([{ project: "bakery", topic: "oven-timer", account: "work" }]);
    expect(r.started).toMatchObject({ start: true, choice: { action: "start" } });
  });
});
