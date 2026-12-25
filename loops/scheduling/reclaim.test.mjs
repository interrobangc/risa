// The re-claim (fleet-state-2-3, slice 2): runningHere and laneStep's claimed-again lines as
// unit cases, and the tick's laneClaimsStep on a temp checkout with an injected fleet (the claim
// writes spies, the store a stub whose marker lists `claims` or not). No hub, no git, no
// child process. All projects, machines, accounts and topics are fictional.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { laneStep, runningHere } from "./claim-steps.ts";
import { parseClaims } from "./claim-rules.ts";
import { pathsOf } from "../dispatch.mjs";
import { laneTick } from "../dispatch/step-calls-fixture.ts";
import { liveBackend, markerText, MARKER_FILE } from "../store/live-backend.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";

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
    claims: parseClaims(null),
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
  /** The store stub: its marker lists KINDS (null: no marker). */
  const storeOf = (/** @type {string[] | null} */ kinds) => ({
    read: (/** @type {string} */ f) => (f === MARKER_FILE && kinds ? markerText(kinds) : null),
    write: () => null,
  });
  /** The injected fleet: the claim writes recorded, claimIn's holder this machine. */
  const fleetOf = () => {
    /** @type {any[]} */
    const claimed = [];
    const fleet = {
      laneStep,
      runningHere,
      liveBackend,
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
  const tickOf = (/** @type {string[] | null} */ kinds, /** @type {boolean} */ dryRun) => {
    const { p, env } = checkout();
    const { fleet, claimed } = fleetOf();
    const lines = laneTick(p, {
      fleet,
      target: { project: "bakery", store: storeOf(kinds) },
      claims,
      machine: "mac-a",
      lead: false,
      rows,
      claimed: null,
      env,
      now: T,
      dryRun,
      worktrees,
      account: () => "personal",
    });
    return { lines, claimed };
  };

  it("with claims on the hub, claims again what runs here with no claim row, a held lane too", () => {
    const { lines, claimed } = tickOf(["claims"], false);
    expect(claimed).toEqual([
      { project: "bakery", topic: "oven-timer", machine: "mac-a", account: "personal", at: AT },
      { project: "bakery", topic: "flour-scale", machine: "mac-a", account: "personal", at: AT },
      { project: "bakery", topic: "fleet-x", machine: "mac-a", account: "personal", at: AT },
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
    const tick = () =>
      laneTick(p, {
        fleet,
        target: { project: "bakery", store: storeOf(["claims"]) },
        claims: planning,
        machine: "mac-a",
        lead: false,
        rows: [{ topic: "yeast-meter", state: "to-write" }],
        claimed: null,
        env,
        now: T,
        dryRun: false,
        worktrees: [],
        account: () => "personal",
      });
    mkdirSync(join(p.loops, "plan-yeast-meter"), { recursive: true });
    tick();
    expect(dropped).toEqual([]);
    rmSync(join(p.loops, "plan-yeast-meter"), { recursive: true });
    tick();
    expect(dropped).toEqual(["yeast-meter"]);
  });

  it("claims nothing with no marker or a marker without claims", () => {
    expect(tickOf(null, false)).toEqual({ lines: [], claimed: [] });
    expect(tickOf(["messages"], false)).toEqual({ lines: [], claimed: [] });
  });

  it("on a dry run never calls claimIn and says it would have", () => {
    const { lines, claimed } = tickOf(["claims"], true);
    expect(claimed).toEqual([]);
    expect(lines).toEqual([
      "fleet: would have claimed bakery/oven-timer again: the hub had no claim",
      "fleet: would have claimed bakery/flour-scale again: the hub had no claim",
      "fleet: would have claimed bakery/fleet-x again: the hub had no claim",
    ]);
  });
});
