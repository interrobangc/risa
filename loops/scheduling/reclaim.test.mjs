// The re-claim (fleet-state-2-3, slice 2): runningHere and laneStep's claimed-again lines as
// unit cases, and the tick's laneClaimsStep on a temp checkout with an injected fleet (the claim
// writes spies, the store a stub whose marker lists `claims` or not). No hub, no git, no
// child process. All projects, machines, accounts and topics are fictional.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CLAIM_GRACE_MS, laneStep, runningHere } from "./claim-steps.ts";
import { pathsOf } from "../dispatch.mjs";
import { laneTick } from "../dispatch/step-calls-fixture.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";

/** @type {import("./claim-rules.ts").Claims} */
const NO_CLAIMS = { v: 1, claims: [] };

const AT = "2026-11-29T12:00:00.000Z";
const T = Date.parse(AT);
const prdBranch = (/** @type {string} */ t) => `prd/${t}`;
const wt = (/** @type {string} */ name, /** @type {string} */ branch) => ({
  name,
  branch,
  dir: `/x/.loops/${name}`,
});

describe("runningHere", () => {
  it("names a running or held row with a worktree on its prd/ branch, nothing else", () => {
    const rows = [
      { topic: "oven-timer", state: "running" },
      { topic: "flour-scale", state: "held" },
      { topic: "dough-log", state: "running" },
      { topic: "crust-gauge", state: "done" },
      { topic: "yeast-meter", state: "to-write" },
    ];
    const worktrees = [
      wt("oven-timer", "prd/oven-timer"),
      wt("flour-scale", "prd/flour-scale"),
      wt("crust-gauge", "prd/crust-gauge"),
      wt("yeast-meter", "prd/yeast-meter"),
      wt("rye-sifter", "prd/rye-sifter"),
    ];
    expect(runningHere({ worktrees, rows, prdBranch })).toEqual(["oven-timer", "flour-scale"]);
  });

  it("names a topic with a worktree on its plan/ branch, so a planner's claim lasts while it plans", () => {
    const rows = [
      { topic: "yeast-meter", state: "to-write" },
      { topic: "crust-gauge", state: "done" },
      { topic: "oven-timer", state: "to-write" },
    ];
    const worktrees = [
      wt("plan-yeast-meter", "plan/yeast-meter"),
      wt("plan-crust-gauge", "plan/crust-gauge"),
    ];
    const planBranch = (/** @type {string} */ t) => `plan/${t}`;
    expect(runningHere({ worktrees, rows, prdBranch, planBranch })).toEqual(["yeast-meter"]);
  });

  it("the clash: a folder named as a topic on another topic's slice branch is not that topic", () => {
    const rows = [
      { topic: "fleet-x", state: "running" },
      { topic: "fleet-x-3", state: "planned" },
    ];
    const worktrees = [wt("fleet-x", "prd/fleet-x"), wt("fleet-x-3", "slice/fleet-x/3")];
    expect(runningHere({ worktrees, rows, prdBranch })).toEqual(["fleet-x"]);
  });
});

describe("laneStep's re-claim", () => {
  const base = {
    project: "bakery",
    machine: "mac-a",
    lanes: [],
    claims: NO_CLAIMS,
    renew: () => {},
    land: () => {},
    drop: () => {},
    merged: () => false,
    now: T,
  };
  const holder = (/** @type {string} */ machine) => ({
    project: "bakery",
    topic: "oven-timer",
    machine,
    account: null,
    at: AT,
    renewedAt: AT,
    state: /** @type {const} */ ("running"),
  });

  it("claims an unclaimed topic once and says so", () => {
    /** @type {string[]} */
    const calls = [];
    const r = laneStep({
      ...base,
      unclaimed: ["oven-timer"],
      claim: (t) => (calls.push(t), { holder: holder("mac-a") }),
    });
    expect(calls).toEqual(["oven-timer"]);
    expect(r.lines).toEqual(["fleet: claimed bakery/oven-timer again: the hub had no claim"]);
  });

  it("a claim lost to another machine is one line naming it; no write is no line", () => {
    expect(
      laneStep({ ...base, unclaimed: ["oven-timer"], claim: () => ({ holder: holder("mac-b") }) }).lines,
    ).toEqual(["fleet: bakery/oven-timer is unclaimed here and mac-b holds it"]);
    expect(laneStep({ ...base, unclaimed: ["oven-timer"], claim: () => ({ holder: null }) }).lines).toEqual(
      [],
    );
  });

  it("with neither unclaimed nor claim it does as before", () => {
    expect(laneStep(base).lines).toEqual([]);
  });
});

describe("laneTick's re-claim", () => {
  /** A temp checkout: its config (the sample's, prd/ and slice/ branches) and its env. */
  const checkout = () => {
    const main = testTempDir("fleet-reclaim-");
    const config = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
    config.branches.prefixes = { prd: "prd/", slice: "slice/", plan: "plan/", hotfix: "hotfix/" };
    writeFileSync(join(main, "risa.json"), JSON.stringify(config));
    const env = { HOME: main, RISA_CONFIG: join(main, "risa.json"), RISA_MACHINE_NAME: "mac-a" };
    return { p: pathsOf(main, env), env };
  };
  const store = { read: () => null, write: () => null };
  /** The injected fleet: the claim writes recorded, claimIn's holder this machine. */
  const fleetOf = () => {
    /** @type {any[]} */
    const claimed = [];
    const fleet = {
      laneStep,
      runningHere,
      renewIn: () => ({ holder: null, written: null }),
      landIn: () => ({ holder: null, written: null }),
      dropIn: () => ({ holder: null, written: null }),
      claimIn: (/** @type {any} */ _store, /** @type {any} */ args) => {
        claimed.push(args);
        return { holder: { ...args, renewedAt: args.at, state: "running" }, written: 1 };
      },
    };
    return { fleet: /** @type {any} */ (fleet), claimed };
  };
  const rows = [
    { topic: "oven-timer", state: "running" },
    { topic: "flour-scale", state: "held" },
    { topic: "dough-log", state: "running" },
    { topic: "crust-gauge", state: "running" },
    { topic: "fleet-x", state: "running" },
    { topic: "fleet-x-3", state: "planned" },
  ];
  const worktrees = [
    wt("oven-timer", "prd/oven-timer"),
    wt("flour-scale", "prd/flour-scale"),
    wt("dough-log", "prd/dough-log"),
    wt("crust-gauge", "prd/crust-gauge"),
    wt("fleet-x", "prd/fleet-x"),
    wt("fleet-x-3", "slice/fleet-x/3"),
  ];
  // dough-log: another machine's running claim; crust-gauge: a landed claim (any state counts).
  const claims = {
    v: /** @type {const} */ (1),
    claims: [
      {
        project: "bakery",
        topic: "dough-log",
        machine: "mac-b",
        account: null,
        at: AT,
        renewedAt: AT,
        state: /** @type {const} */ ("running"),
      },
      {
        project: "bakery",
        topic: "crust-gauge",
        machine: "mac-a",
        account: null,
        at: AT,
        renewedAt: AT,
        state: /** @type {const} */ ("landed"),
      },
    ],
  };
  const tickOf = (/** @type {boolean} */ dryRun) => {
    const { p, env } = checkout();
    const { fleet, claimed } = fleetOf();
    const lines = laneTick(p, {
      fleet,
      target: { project: "bakery", store },
      claims,
      machine: "mac-a",
      lead: false,
      rows,
      read: { rows },
      claimed: null,
      env,
      now: T,
      dryRun,
      worktrees,
      account: () => "personal",
    });
    return { lines, claimed };
  };

  it("claims again what runs here with no claim row, a held lane too", () => {
    const { lines, claimed } = tickOf(false);
    expect(claimed).toEqual([
      { project: "bakery", topic: "oven-timer", machine: "mac-a", account: "personal", at: AT, kind: "lane" },
      {
        project: "bakery",
        topic: "flour-scale",
        machine: "mac-a",
        account: "personal",
        at: AT,
        kind: "lane",
      },
      { project: "bakery", topic: "fleet-x", machine: "mac-a", account: "personal", at: AT, kind: "lane" },
    ]);
    expect(lines).toEqual([
      "fleet: claimed bakery/oven-timer again: the hub had no claim",
      "fleet: claimed bakery/flour-scale again: the hub had no claim",
      "fleet: claimed bakery/fleet-x again: the hub had no claim",
    ]);
  });

  it("keeps a planner's claim while its plan worktree is here, and drops it once that is gone with no lane after it", () => {
    const { p, env } = checkout();
    const { fleet } = fleetOf();
    /** @type {string[]} */
    const dropped = [];
    fleet.dropIn = (/** @type {any} */ _store, /** @type {any} */ args) => {
      dropped.push(args.topic);
      return { holder: null, written: 1 };
    };
    const planning = {
      v: /** @type {const} */ (1),
      claims: [{ ...claims.claims[0], topic: "yeast-meter", machine: "mac-a" }],
    };
    const tick = (now = T) =>
      laneTick(p, {
        fleet,
        target: { project: "bakery", store },
        claims: planning,
        machine: "mac-a",
        lead: false,
        rows: [{ topic: "yeast-meter", state: "to-write" }],
        read: { rows: [] },
        claimed: null,
        env,
        now,
        dryRun: false,
        worktrees: [],
        account: () => "personal",
      });
    mkdirSync(join(p.loops, "plan-yeast-meter"), { recursive: true });
    tick();
    expect(dropped).toEqual([]);
    rmSync(join(p.loops, "plan-yeast-meter"), { recursive: true });
    tick(T + CLAIM_GRACE_MS);
    expect(dropped).toEqual(["yeast-meter"]);
  });

  it("takes a parked lane's claim off its account, and names the launch's own once somebody is in it, none being on its record", () => {
    const { p, env } = checkout();
    const { fleet } = fleetOf();
    /** @type {any[]} */
    const renewed = [];
    fleet.renewIn = (/** @type {any} */ _store, /** @type {any} */ c) => (renewed.push(c), { written: 1 });
    mkdirSync(join(p.loops, "dough-log"), { recursive: true });
    mkdirSync(p.sessions, { recursive: true });
    writeFileSync(
      join(p.sessions, "prd-dough-log.json"),
      JSON.stringify({ kind: "prd", topic: "dough-log" }),
    );
    const tick = (
      /** @type {boolean} */ live,
      /** @type {string | null} */ account,
      claimed = null,
      unknown = false,
    ) => {
      renewed.length = 0;
      const claim = { ...claims.claims[0], machine: "mac-a", account };
      const read = {
        rows: [{ topic: "dough-log", state: "running", flags: ["hold"] }],
        worktrees: [wt("dough-log", "prd/dough-log")],
        sessions: [{ name: "prd-dough-log", live, managed: true, ...(unknown ? { unknown } : {}) }],
        parkedLanes: ["dough-log"],
      };
      laneTick(p, {
        fleet,
        target: { project: "bakery", store },
        claims: { v: 1, claims: [claim] },
        machine: "mac-a",
        lead: false,
        rows: read.rows,
        read,
        claimed,
        env,
        now: T,
        dryRun: false,
        worktrees: read.worktrees,
        account: () => "personal",
        backOn: () => "default",
      });
      return renewed.map((c) => c.account);
    };
    expect(tick(false, "default")).toEqual([null]);
    expect(tick(false, null)).toEqual([]);
    expect(tick(true, null)).toEqual(["default"]);
    expect(tick(true, "default")).toEqual([]);
    // Nobody can tell: it goes back on no account without a claim.
    expect(tick(false, null, null, true)).toEqual([]);
    // On its way back this tick: the claim it was just given stands.
    expect(tick(false, null, /** @type {any} */ ("dough-log"))).toEqual([]);
  });

  /** A standing lane's tick, its session ended, ROW and READ over what is empty; HANDS: what its folder holds. */
  const restingTick = (
    /** @type {any} */ {
      row = {},
      read = {},
      hands = () => null,
      claim = {},
      none = false,
      claimed = null,
    } = {},
  ) => {
    const { p, env } = checkout();
    const { fleet, claimed: got } = fleetOf();
    mkdirSync(join(p.loops, "dough-log"), { recursive: true });
    const trees = [wt("dough-log", "prd/dough-log")];
    const all = [{ topic: "dough-log", state: "running", flags: ["standing"], open: 1, waiting: 1, ...row }];
    /** @type {any[]} */
    const dropped = [];
    fleet.dropIn = (/** @type {any} */ _store, /** @type {any} */ a) => (dropped.push(a), { written: 1 });
    // Claimed long ago: a claim just made is a start's (RISA-6299).
    const at = new Date(T - 3_600_000).toISOString();
    const own = { ...claims.claims[0], machine: "mac-a", at, ...claim };
    const lines = laneTick(p, {
      fleet,
      target: { project: "bakery", store },
      claims: { v: 1, claims: none ? [] : [own] },
      machine: "mac-a",
      lead: false,
      rows: all,
      read: {
        rows: all,
        worktrees: trees,
        sessions: [{ name: "prd-dough-log", live: false, managed: true }],
        parkedLanes: ["dough-log"],
        laneWaits: [],
        ...read,
      },
      claimed,
      env,
      now: T,
      dryRun: false,
      worktrees: trees,
      account: () => "personal",
      handsIn: hands,
    });
    return { dropped, got, lines };
  };

  it("gives up an empty standing lane's claim, this machine's alone, and doesn't take it back (RISA-6336)", () => {
    const first = restingTick();
    expect(first.dropped).toEqual([{ project: "bakery", topic: "dough-log", machine: "mac-a", by: "mac-a" }]);
    expect(first.lines).toEqual([
      "fleet: dropped bakery/dough-log: its lane here is empty, so any machine may take it",
    ]);
    expect(restingTick({ none: true })).toEqual({ dropped: [], got: [], lines: [] });
    // Another machine has it by now: the folder here changes nothing.
    expect(restingTick({ claim: { machine: "mac-b" } })).toEqual({ dropped: [], got: [], lines: [] });
  });

  it("keeps a standing lane's claim while its start by hand waits for its session, a day at most (RISA-6299)", () => {
    const aged = (/** @type {number} */ ms) => ({ claim: { at: new Date(T - ms).toISOString() } });
    const unopened = { read: { sessions: [] } };
    const HOUR = 3_600_000;
    // Just started, with an older session's record here or none; then the start whose session nobody opened yet.
    expect(restingTick(aged(60_000)).dropped).toEqual([]);
    expect(restingTick({ ...aged(60_000), ...unopened }).dropped).toEqual([]);
    expect(restingTick({ ...aged(HOUR), ...unopened }).dropped).toEqual([]);
    expect(restingTick({ ...aged(25 * HOUR), ...unopened }).dropped).toHaveLength(1);
    // One that ran and ended is empty again after the first minutes.
    expect(restingTick(aged(HOUR)).dropped).toHaveLength(1);
  });

  it("keeps the claim of a lane with anything in hand, or that can't be read", () => {
    const wait = { id: "j1", topic: "dough-log" };
    for (const held of [
      { row: { flags: [] } },
      { row: { open: 2 } },
      { read: { laneWaits: [wait] } },
      { read: { laneWaits: undefined } },
      { read: { unlanded: ["dough-log"] } },
      { read: { sessions: [{ name: "prd-dough-log", live: true, managed: true }] } },
      { hands: () => "uncommitted changes" },
      { claimed: "dough-log" },
    ])
      expect(restingTick(held).dropped, JSON.stringify(held)).toEqual([]);
    const unread = restingTick({
      hands: () => {
        throw new Error("no git");
      },
    });
    expect(unread.dropped).toEqual([]);
    expect(unread.lines.join()).toContain("no git");
    // With work in it again, an unclaimed one is claimed as any lane.
    expect(restingTick({ none: true, hands: () => "uncommitted changes" }).got).toHaveLength(1);
  });

  it("on a dry run never calls claimIn and says it would have", () => {
    const { lines, claimed } = tickOf(true);
    expect(claimed).toEqual([]);
    expect(lines).toEqual([
      "fleet: would have claimed bakery/oven-timer again: the hub had no claim",
      "fleet: would have claimed bakery/flour-scale again: the hub had no claim",
      "fleet: would have claimed bakery/fleet-x again: the hub had no claim",
    ]);
  });
});
