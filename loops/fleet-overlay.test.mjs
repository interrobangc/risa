// The overlay (fleet-overlay.mjs, RISA-794): applyRanks as unit cases, each also run through
// the real pick to show the start it changes (prior art: dispatch-pick.test.mjs); ranksNow
// on a stand-in store; and the tick's call in this process with a stand-in home and fleet
// module (as fleet-asks.test.mjs runs the answers step). All projects, topics and machines
// are fictional; nothing touches a real store or a real Claude.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pick } from "./dispatch-pick.mjs";
import { applyRanks, ranksNow } from "./fleet-overlay.mjs";
import { RANKS_FILE } from "./fleet-records.mjs";
import {
  env as fixtureEnv,
  main as fixtureMain,
  scripts,
  setRows,
  useDispatchRepo,
} from "./dispatch-fixture.mjs";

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

// ---- the tick ----------------------------------------------------------------

describe("the tick's overlay", () => {
  useDispatchRepo();

  /** A stand-in home.mjs: AWAY names the project's home elsewhere. */
  const homeOf = ({ away = false } = {}) => ({
    homeTick: () => ({
      name: "fictional",
      me: "mac-a",
      away: away ? { fictional: "mac-b" } : {},
      unknown: [],
      lines: [],
      blocked: away ? "fictional's home isn't here" : null,
      inboxWhy: null,
      state: {},
    }),
  });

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
    const p = pathsOf(fixtureMain, fixtureEnv);
    return tick(p, { env: fixtureEnv, say: () => {}, dryRun: true, ...opts }).lines;
  };

  it("with the home held and a hold rank, a dry run prints the fleet: note and picks the next row", async () => {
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

  it("with the home away, the pick is the table's own", async () => {
    const lines = await dryTick({ home: homeOf({ away: true }), fleet: fleetOf(holdRank) });
    expect(lines.join("\n")).not.toContain("fleet: rank");
    expect(lines).toContain("  alpha: waits: fictional's home isn't here");
  });

  it("with an unreadable file, the pick is the table's own and one line says so", async () => {
    const lines = await dryTick({ home: homeOf(), fleet: fleetOf("{ not json") });
    expect(lines[0]).toBe("start alpha: planned, and nothing stops it");
    expect(lines.filter((l) => l.startsWith("fleet:"))).toEqual([
      expect.stringMatching(/^fleet: fleet-ranks\.json: not JSON .*; no rank applied$/),
    ]);
  });
});
