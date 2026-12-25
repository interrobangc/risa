// The overlay (rank-overlay.ts, RISA-794) and the account budget (budgets.ts
// applyBudget, RISA-1170): applyRanks and applyBudget as unit cases, each also run through
// the real pick to show the start it changes (prior art: pick.test.mjs); ranksNow
// on a stand-in store; and the tick's call in this process with a stand-in home and fleet
// module (as attention's answers.test.mjs runs the answers step). All projects, topics and machines
// are fictional; nothing touches a real store or a real Claude.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pick } from "./pick.ts";
import { applyBudget, budgetsNow } from "./budgets.ts";
import { BUDGET_FILE } from "./caps.ts";
import { digestsNow } from "../fleet/fleet-digest.ts";
import { applyRanks, ranksNow } from "./rank-overlay.ts";
import { RANKS_FILE } from "../../backlog/door.ts";
import { nowOf } from "../dispatch/watchdog-facts.ts";
import { SAMPLE_CONFIG } from "../sample-project/repo.mjs";
import { ledBy, leadDoor, leadsHere } from "../test-support/test-lead.ts";
import { testTempDir } from "../test-support/test-temp.mjs";
import {
  env as fixtureEnv,
  main as fixtureMain,
  scripts,
  setRows,
  useDispatchRepo,
} from "../dispatch/dispatch-fixture.mjs";

const NOW = Date.parse("2026-11-21T12:00:00Z");
const BY = { machine: "mac-b", project: "orchard", session: "backlog" };

/** A registry row as `prd list --json` gives it: a planned one has an item waiting. */
const row = (/** @type {string} */ topic, /** @type {string} */ state, extra = {}) => ({
  topic,
  flags: [],
  after: [],
  hot: [],
  state,
  waiting: state === "planned" || state === "to-write" ? 1 : 0,
  ...extra,
});

/** A rank for bakery (a topic row with TOPIC, else the project row). */
const rank = (/** @type {Record<string, any>} */ r) => ({
  id: "r1",
  project: "bakery",
  topic: null,
  order: null,
  hold: null,
  lanes: null,
  why: "the user wants rye first",
  cites: [],
  source: "opus",
  by: BY,
  at: "2026-11-20T09:00:00.000Z",
  ...r,
});
const ranksOf = (/** @type {any[]} */ list) => ({ v: 1, seq: list.length, ranks: list });

/** @param {Record<string, any>} extra */
const factsOf = (extra = {}) => ({
  rows: [row("bakery-1", "planned"), row("bakery-2", "planned"), row("bakery-3", "to-write")],
  caps: { prds: 4, planners: 1, fixesMin: 3 },
  now: NOW,
  ...extra,
});

/** applyRanks, then the real pick on its facts. */
const overlaid = (/** @type {any} */ facts, /** @type {any[]} */ list, project = "bakery") => {
  const r = applyRanks(facts, ranksOf(list), project);
  return { ...r, pick: pick(r.facts) };
};

describe("applyRanks", () => {
  it("an order rank makes the second planned row start first", () => {
    const facts = factsOf();
    expect(pick(facts)).toMatchObject({ action: "start", topic: "bakery-1" });
    const r = overlaid(facts, [rank({ topic: "bakery-2", order: 1 })]);
    expect(r.pick).toMatchObject({ action: "start", topic: "bakery-2" });
    expect(r.facts.rows.map((x) => x.topic)).toEqual(["bakery-2", "bakery-1", "bakery-3"]);
    expect(r.notes).toEqual(["rank r1 (opus) orders bakery-2 at 1: the user wants rye first"]);
  });

  it("a topic hold passes that row over, naming the rank in its reason, and the next row starts", () => {
    const r = overlaid(factsOf(), [rank({ id: "r4", topic: "bakery-1", hold: true, why: "waits on flour" })]);
    expect(r.pick).toMatchObject({ action: "start", topic: "bakery-2" });
    expect(r.pick.reasons).toContainEqual({ topic: "bakery-1", why: "on hold" });
    expect(r.facts.rows[0]).toMatchObject({
      state: "hold",
      held: { date: "2026-11-20", why: "fleet rank r4 (opus): waits on flour" },
    });
    expect(r.notes).toEqual(["rank r4 (opus) holds bakery-1: waits on flour"]);
  });

  it("a project hold starts and plans nothing new, and a running topic stays running", () => {
    const facts = factsOf({
      rows: [row("bakery-0", "running"), ...factsOf().rows],
      worktrees: [{ name: "bakery-0", branch: "prd/bakery-0" }],
      sessions: [{ name: "prd-bakery-0", live: true, managed: true }],
    });
    const r = overlaid(facts, [rank({ hold: true })]);
    expect(r.pick.action).toBe("none");
    expect(r.facts.rows.map((x) => [x.topic, x.state])).toEqual([
      ["bakery-0", "running"],
      ["bakery-1", "hold"],
      ["bakery-2", "hold"],
      ["bakery-3", "hold"],
    ]);
    expect(r.pick.reasons).toContainEqual({ topic: "bakery-0", why: "running" });
    expect(r.notes).toHaveLength(3);
  });

  it("a topic's no hold exempts it from its project's hold", () => {
    const r = overlaid(factsOf(), [rank({ hold: true }), rank({ id: "r2", topic: "bakery-2", hold: false })]);
    expect(r.pick).toMatchObject({ action: "start", topic: "bakery-2" });
  });

  it("lanes: 1 with one topic running gives no free slot (1 of 1 running)", () => {
    const facts = factsOf({
      rows: [row("bakery-0", "running"), ...factsOf().rows],
      worktrees: [{ name: "bakery-0", branch: "prd/bakery-0" }],
      sessions: [{ name: "prd-bakery-0", live: true, managed: true }],
    });
    expect(pick(facts)).toMatchObject({ action: "start", topic: "bakery-1" });
    const r = overlaid(facts, [rank({ lanes: 1 })]);
    expect(r.pick.reasons).toContainEqual({ topic: "bakery-1", why: "no free slot (1 of 1 running)" });
    expect(r.pick.action).not.toBe("start");
    expect(r.facts.caps).toEqual({ prds: 1, planners: 1, fixesMin: 3 });
    expect(r.notes).toEqual([
      "rank r1 (opus) caps bakery at 1 lane (the dispatcher's is 4): the user wants rye first",
    ]);
  });

  it("lanes above the dispatcher's cap change nothing", () => {
    const facts = factsOf({ caps: { prds: 2, planners: 1, fixesMin: 3 } });
    const r = overlaid(facts, [rank({ lanes: 5 })]);
    expect(r.facts.caps).toBe(facts.caps);
    expect(r.notes).toEqual([]);
    expect(r.pick).toEqual(pick(facts));
  });

  it("a closed rank and another project's rank change nothing", () => {
    const facts = factsOf();
    const r = overlaid(facts, [
      rank({ topic: "bakery-9", order: 1 }),
      rank({ id: "r2", topic: "bakery-9", hold: true }),
      rank({ id: "r3", project: "pantry", hold: true, lanes: 0 }),
      rank({ id: "r4", project: "pantry", topic: "bakery-2", order: 1 }),
    ]);
    expect(r.facts).toBe(facts);
    expect(r.notes).toEqual([]);
    expect(r.pick).toEqual(pick(facts));
  });

  it("leaves the input facts unchanged", () => {
    const facts = factsOf({ worktrees: [] });
    const before = structuredClone(facts);
    const r = applyRanks(
      facts,
      ranksOf([
        rank({ topic: "bakery-3", order: 1 }),
        rank({ id: "r2", topic: "bakery-1", hold: true }),
        rank({ id: "r3", lanes: 1, hold: true }),
      ]),
      "bakery",
    );
    expect(r.facts).not.toBe(facts);
    expect(facts).toEqual(before);
  });
});

describe("ranksNow", () => {
  /** A stand-in store holding TEXT as the ranks file; records each read's options. */
  const storeOf = (/** @type {string | null} */ text) => {
    /** @type {any[]} */
    const reads = [];
    return {
      reads,
      read: (/** @type {string} */ file, /** @type {any} */ opts) => (reads.push([file, opts]), text),
    };
  };
  const file = JSON.stringify(ranksOf([rank({ hold: true })]));

  it("reads the last fetched copy", () => {
    const store = storeOf(file);
    expect(ranksNow({ store, env: {} })?.ranks).toHaveLength(1);
    expect(store.reads).toEqual([[RANKS_FILE, { fetch: false }]]);
  });

  it("is off by RISA_FLEET_RANKS=off", () => {
    const store = storeOf(file);
    expect(ranksNow({ store, env: { RISA_FLEET_RANKS: "off" } })).toBeNull();
    expect(store.reads).toEqual([]);
  });

  it("is null with no file", () => {
    expect(ranksNow({ store: storeOf(null), env: {} })).toBeNull();
  });

  it("throws on v: 2", () => {
    expect(() => ranksNow({ store: storeOf(JSON.stringify({ v: 2, seq: 0, ranks: [] })), env: {} })).toThrow(
      /fleet-ranks\.json: version 2/,
    );
  });
});

describe("the account budget", () => {
  const AT = "2026-11-21T09:00:00.000Z";
  /** A budget on personal. */
  const budgetsOf = (lanes = 4, extra = {}) => ({
    v: 1,
    seq: 2,
    budgets: [
      {
        id: "b2",
        account: "personal",
        lanes,
        why: "the plan's hours",
        source: "user",
        by: BY,
        at: AT,
        ...extra,
      },
    ],
  });
  /** Another project's digest: RUNNING topics, MINUTES old. */
  const digest = (running = 0, { account = "personal", minutes = 5 } = {}) => ({
    v: 1,
    account,
    at: new Date(NOW - minutes * 60_000).toISOString(),
    lanes: { running: Array.from({ length: running }, (_, i) => `t-${i}`), cap: 4 },
  });
  /** FACTS with bakery-0 running (a row and its prd/ worktree) N times over. */
  const runningHere = (/** @type {number} */ n) =>
    factsOf({
      rows: [...Array.from({ length: n }, (_, i) => row(`bakery-r${i}`, "running")), ...factsOf().rows],
      worktrees: Array.from({ length: n }, (_, i) => ({ name: `bakery-r${i}`, branch: `prd/bakery-r${i}` })),
      sessions: Array.from({ length: n }, (_, i) => ({
        name: `prd-bakery-r${i}`,
        live: true,
        managed: true,
      })),
    });
  /** applyBudget for bakery on personal, then the real pick. */
  const budgeted = (/** @type {any} */ facts, /** @type {Record<string, any>} */ opts = {}) => {
    const r = applyBudget(facts, {
      project: "bakery",
      account: "personal",
      budgets: budgetsOf(),
      digests: {},
      ranks: null,
      now: NOW,
      ...opts,
    });
    return { ...r, pick: pick(r.facts) };
  };

  it("budget 4 with another project running 3: one lane here, so no free slot with one running", () => {
    const digests = { pantry: digest(3), bakery: digest(1) };
    const one = budgeted(runningHere(1), { digests });
    expect(pick(runningHere(1))).toMatchObject({ action: "start", topic: "bakery-1" });
    expect(one.pick.reasons).toContainEqual({ topic: "bakery-1", why: "no free slot (1 of 1 running)" });
    expect(one.pick.action).not.toBe("start");
    expect(one.notes).toEqual(["budget b2 (user) caps bakery at 1 lane: personal reserves 3 of 4 elsewhere"]);
    const none = budgeted(factsOf(), { digests });
    expect(none.facts.caps).toEqual({ prds: 1, planners: 1, fixesMin: 3 });
    expect(none.pick).toMatchObject({ action: "start", topic: "bakery-1" });
  });

  it("a share: another project's share 2 reserves 2, and this one's share 2 lets it start 2", () => {
    const ranks = ranksOf([
      rank({ id: "r1", project: "pantry", lanes: 2 }),
      rank({ id: "r2", project: "bakery", lanes: 2 }),
    ]);
    const facts = applyRanks(runningHere(1), ranks, "bakery").facts;
    expect(facts.caps.prds).toBe(2);
    const r = budgeted(facts, { digests: { pantry: digest(0) }, ranks });
    expect(r.facts.caps.prds).toBe(2);
    expect(r.notes).toEqual([]);
    expect(r.pick).toMatchObject({ action: "start", topic: "bakery-1" });
    // Without bakery's own share, the 2 pantry reserves leave it 2 of the 4 as well.
    const bare = budgeted(runningHere(0), {
      digests: { pantry: digest(0) },
      ranks: ranksOf([rank({ project: "pantry", lanes: 2 })]),
    });
    expect(bare.facts.caps.prds).toBe(2);
    expect(bare.notes).toEqual([
      "budget b2 (user) caps bakery at 2 lanes: personal reserves 2 of 4 elsewhere",
    ]);
  });

  it("lowering only: a budget above the cap changes nothing, and running past it keeps the running count", () => {
    const facts = factsOf();
    const above = budgeted(facts, { budgets: budgetsOf(9), digests: { pantry: digest(2) } });
    expect(above.facts).toBe(facts);
    expect(above.notes).toEqual([]);
    const three = runningHere(3);
    const over = budgeted(three, { digests: { pantry: digest(3) } });
    expect(over.facts.caps.prds).toBe(3);
    expect(over.facts.rows).toBe(three.rows);
    expect(over.pick.reasons).toContainEqual({ topic: "bakery-1", why: "no free slot (3 of 3 running)" });
    expect(over.pick.reasons.filter((x) => x.why === "running")).toHaveLength(3);
    expect(over.notes).toEqual([
      "budget b2 (user) caps bakery at 3 lanes, the 3 it runs: personal reserves 3 of 4 elsewhere",
    ]);
  });

  it("leaves out a stale digest with a note, and another account's digest doesn't count", () => {
    const facts = factsOf();
    const r = budgeted(facts, {
      digests: { pantry: digest(3, { minutes: 61 }), cellar: digest(3, { account: "work" }) },
    });
    expect(r.facts).toBe(facts);
    expect(r.notes).toEqual(["budget b2 (user) leaves out pantry's digest: 61 minutes old"]);
    expect(r.pick).toEqual(pick(facts));
  });

  it("no budget for the account changes nothing", () => {
    const facts = factsOf();
    const r = budgeted(facts, { account: "work", digests: { pantry: digest(3, { account: "work" }) } });
    expect(r.facts).toBe(facts);
    expect(r.notes).toEqual([]);
  });

  /** A stand-in store holding TEXT as the budgets file. */
  const storeOf = (/** @type {string | null} */ text) => ({
    names: () => [],
    read: (/** @type {string} */ f, /** @type {any} */ o) =>
      o?.fetch === false && f === BUDGET_FILE ? text : null,
  });

  it("budgetsNow: RISA_FLEET_BUDGET=off and no file give null, so nothing changes; v: 2 throws", () => {
    const text = JSON.stringify(budgetsOf());
    expect(budgetsNow({ store: storeOf(text), env: {} })?.budgets).toHaveLength(1);
    const facts = factsOf();
    for (const budgets of [
      budgetsNow({ store: storeOf(text), env: { RISA_FLEET_BUDGET: "off" } }),
      budgetsNow({ store: storeOf(null), env: {} }),
    ]) {
      expect(budgets).toBeNull();
      expect(budgeted(facts, { budgets, digests: { pantry: digest(3) } }).facts).toBe(facts);
    }
    expect(() =>
      budgetsNow({ store: storeOf(JSON.stringify({ v: 2, seq: 0, budgets: [] })), env: {} }),
    ).toThrow(/fleet-budget\.json: version 2/);
  });

  it("digestsNow reads the last fetched copy's digests and leaves out one that doesn't read", () => {
    /** @type {any[]} */
    const reads = [];
    const files = /** @type {Record<string, string>} */ ({
      "pantry.status.json": JSON.stringify(digest(1)),
      "cellar.status.json": "{ not json",
      [BUDGET_FILE]: "{}",
    });
    const store = {
      names: (/** @type {any} */ o) => (reads.push(["names", o]), Object.keys(files)),
      read: (/** @type {string} */ f, /** @type {any} */ o) => (reads.push([f, o]), files[f] ?? null),
    };
    expect(Object.keys(digestsNow({ store }))).toEqual(["pantry"]);
    expect(reads.every(([, o]) => o?.fetch === false)).toBe(true);
  });
});

// ---- the tick ----------------------------------------------------------------

describe("the tick's overlay", () => {
  useDispatchRepo();

  /** A stand-in for fleet's door: this machine leads the project, or (AWAY) another does. */
  const homeOf = ({ away = false } = {}) =>
    leadDoor(
      {
        INBOX_LEAD: "inbox",
        targetOf: () => ({ store: { read: () => null, write: () => null }, project: "fictional" }),
        inboxKeeper: () => null,
      },
      { fictional: away ? ledBy("mac-b") : leadsHere },
      "mac-a",
    );

  /** A stand-in fleet module whose store holds TEXT as the ranks file; the real overlay. */
  const fleetOf = (/** @type {string | null} */ text) => {
    /** @type {any[]} */
    const digests = [];
    return {
      digests,
      targetOf: () => ({
        store: { read: (/** @type {string} */ f) => (f === RANKS_FILE ? text : null), write: () => null },
        project: "fictional",
      }),
      charterOf: () => null,
      digestOf: (/** @type {any} */ i) => i,
      digestStep: (/** @type {any} */ o) => {
        digests.push(o.build());
        return { lines: [], state: o.state ?? {} };
      },
      applyRanks,
      ranksNow,
    };
  };
  const holdRank = JSON.stringify(
    ranksOf([rank({ id: "r4", project: "fictional", topic: "alpha", hold: true, why: "waits on the oven" })]),
  );

  /** @type {NodeJS.ProcessEnv} */
  let saved;
  /** @type {string} */
  let cwd;
  beforeEach(() => {
    saved = { ...process.env };
    Object.assign(process.env, fixtureEnv);
    cwd = process.cwd();
    process.chdir(fixtureMain);
    setRows([
      { topic: "alpha", state: "planned" },
      { topic: "beta", state: "planned" },
    ]);
  });
  afterEach(() => {
    process.chdir(cwd);
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });

  const dryTick = async (/** @type {Record<string, any>} */ opts) => {
    const { pathsOf, tick } = await import(scripts("dispatch.mjs"));
    const env = { ...fixtureEnv, RISA_MACHINE_NAME: "mac-a" };
    return tick(pathsOf(fixtureMain, env), { env, say: () => {}, dryRun: true, ...opts }).lines;
  };

  it("on the lead, with a hold rank, a dry run prints the fleet: note and picks the next row", async () => {
    const f = fleetOf(holdRank);
    const lines = await dryTick({ home: homeOf(), fleet: f });
    expect(lines[0]).toBe("start beta: planned, and nothing stops it");
    expect(lines).toContain("  alpha: on hold since 2026-11-20: fleet rank r4 (opus): waits on the oven");
    expect(lines).toContain("fleet: rank r4 (opus) holds alpha: waits on the oven");
    // The digest gets the table's own rows and the overlay's pick.
    expect(f.digests).toHaveLength(1);
    expect(f.digests[0].facts.rows.map((/** @type {any} */ r) => r.state)).toEqual(["planned", "planned"]);
    expect(f.digests[0].choice).toMatchObject({ action: "start", topic: "beta" });
  });

  /** FLEETOF's stand-in, with the budget's functions and a store holding BUDGET and a digest. */
  const budgetFleetOf = (/** @type {string | null} */ budget) => {
    const f = fleetOf(null);
    const files = /** @type {Record<string, string | null>} */ ({
      [BUDGET_FILE]: budget,
      // pantry, on the same account (no machine config: default), runs one lane now.
      "pantry.status.json": JSON.stringify({
        v: 1,
        project: "pantry",
        account: "default",
        at: new Date(nowOf(fixtureEnv)).toISOString(),
        lanes: { running: ["pantry-1"], cap: 4 },
      }),
    });
    return {
      ...f,
      targetOf: () => ({
        store: {
          names: () => Object.keys(files),
          read: (/** @type {string} */ file) => files[file] ?? null,
          write: () => null,
        },
        project: "fictional",
      }),
      applyBudget,
      budgetsNow,
      digestsNow,
    };
  };
  const budgetOne = (/** @type {number} */ lanes) =>
    JSON.stringify({
      v: 1,
      seq: 1,
      budgets: [
        { id: "b1", account: "default", lanes, why: "the oven's hours", source: "user", by: BY, at: AT0 },
      ],
    });
  const AT0 = "2026-11-20T09:00:00.000Z";

  it("with a budget, a dry run prints the fleet: budget note and picks under the lower cap", async () => {
    const lines = await dryTick({ home: homeOf(), fleet: budgetFleetOf(budgetOne(1)) });
    expect(lines).toContain(
      "fleet: budget b1 (user) caps fictional at 0 lanes: default reserves 1 of 1 elsewhere",
    );
    expect(lines[0]).not.toMatch(/^start /);
    expect(lines.join("\n")).toContain("no free slot (0 of 0 running)");
  });

  it("with an unreadable budgets file, the pick is the table's own and one line says so", async () => {
    const lines = await dryTick({ home: homeOf(), fleet: budgetFleetOf("{ not json") });
    expect(lines[0]).toBe("start alpha: planned, and nothing stops it");
    expect(lines.filter((l) => l.startsWith("fleet:"))).toEqual([
      expect.stringMatching(/^fleet: fleet-budget\.json: not JSON .*; no budget applied$/),
    ]);
  });

  it("on a machine that isn't the lead the rank holds too, and no digest is written there", async () => {
    const f = fleetOf(holdRank);
    const lines = await dryTick({ home: homeOf({ away: true }), fleet: f });
    expect(lines[0]).toBe("start beta: planned, and nothing stops it");
    expect(lines).toContain("fleet: rank r4 (opus) holds alpha: waits on the oven");
    expect(f.digests).toEqual([]);
  });

  it("with an unreadable file, the pick is the table's own and one line says so", async () => {
    const lines = await dryTick({ home: homeOf(), fleet: fleetOf("{ not json") });
    expect(lines[0]).toBe("start alpha: planned, and nothing stops it");
    expect(lines.filter((l) => l.startsWith("fleet:"))).toEqual([
      expect.stringMatching(/^fleet: fleet-ranks\.json: not JSON .*; no rank applied$/),
    ]);
  });

  it("is what a gated project's tick loads: a held rank stops the start with the loader's own modules", async () => {
    const config = join(testTempDir("rank-overlay-"), "risa.json");
    const own = JSON.parse(readFileSync(SAMPLE_CONFIG, "utf8"));
    writeFileSync(config, JSON.stringify({ ...own, inbox: { repo: "git@example.invalid:store.git" } }));
    const { loadHome } = await import(scripts("dispatch/project-load.ts"));
    await loadHome({ ...fixtureEnv, RISA_CONFIG: config });
    const loaded = (await import(scripts("dispatch/project-load.ts"))).fleetModule;
    const { targetOf, charterOf, digestOf, digestStep } = fleetOf(holdRank);
    const { applyRanks: apply, ranksNow: read } = loaded;
    const fleet = { targetOf, charterOf, digestOf, digestStep, applyRanks: apply, ranksNow: read };
    const lines = await dryTick({ home: homeOf(), fleet });
    expect(lines[0]).toBe("start beta: planned, and nothing stops it");
    expect(lines).toContain("fleet: rank r4 (opus) holds alpha: waits on the oven");
  });
});
