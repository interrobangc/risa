// Another machine's claims on a machine's own pick, and the lane step (claim-steps.ts applyClaims and laneStep,
// RISA-1194) as unit cases: the store's edits are injected fakes, the pick the real one. The claim before a
// start is in loops/scheduling/claim-steps.test.mjs. All projects, machines and topics are fictional.
import { describe, expect, it } from "vitest";
import { pick } from "./pick.ts";
import { lanesNow } from "./pick-view.ts";
import { CLAIM_GRACE_MS, RENEW_MS, applyClaims, laneStep } from "./claim-steps.ts";
import { claimTopic, land } from "./claim-rules.ts";

/** @type {import("./claim-rules.ts").Claims} */
const NO_CLAIMS = { v: 1, claims: [] };

const AT = "2026-11-29T12:00:00.000Z";
const T = Date.parse(AT);
const PROJECT = "bakery";
const HOME = "mac-a";
const AWAY = "mac-b";
const row = (/** @type {string} */ topic, /** @type {string} */ state, extra = {}) => ({
  topic,
  flags: [],
  after: [],
  hot: [],
  state,
  waiting: state === "planned" ? 1 : 0,
  ...extra,
});

describe("applyClaims on a machine's own facts", () => {
  const claims = (/** @type {string} */ state) => {
    const c = claimTopic(NO_CLAIMS, { project: PROJECT, topic: "oven-timer", machine: AWAY, at: AT });
    return state === "landed"
      ? land(c.claims, { project: PROJECT, topic: "oven-timer", machine: AWAY, at: AT }).claims
      : c.claims;
  };

  it("a topic another machine claimed reads as running and isn't picked for a start", () => {
    const facts = { now: T, rows: [row("oven-timer", "planned")] };
    expect(pick(facts)).toMatchObject({ action: "start", topic: "oven-timer" });
    const r = applyClaims(facts, claims("running"), { project: PROJECT, machine: HOME });
    expect(r.facts.rows[0].state).toBe("running");
    expect(pick(r.facts).action).not.toBe("start");
  });

  it("a landed claim reads as done until the row does, and a standing row ignores it", () => {
    const facts = { now: T, rows: [row("oven-timer", "planned")] };
    const r = applyClaims(facts, claims("landed"), { project: PROJECT, machine: HOME });
    expect(r.facts.rows[0].state).toBe("done");
    expect(pick(r.facts).action).toBe("none");
    const standing = { now: T, rows: [row("oven-timer", "planned", { flags: ["standing"] })] };
    expect(applyClaims(standing, claims("landed"), { project: PROJECT, machine: HOME }).facts).toBe(standing);
    // Once the machine's own row reads done, the lane step drops the landed claim.
    const dropped = [];
    laneStep({
      project: PROJECT,
      machine: HOME,
      lanes: [],
      claims: claims("landed"),
      renew: () => {},
      land: () => {},
      drop: (c) => dropped.push(c.topic),
      merged: () => false,
      done: ["oven-timer"],
      now: T,
    });
    expect(dropped).toEqual(["oven-timer"]);
  });
});

describe("another machine's planner, or its topic at rest (RISA-5449)", () => {
  const theirs = (/** @type {any} */ kind) =>
    claimTopic(NO_CLAIMS, { project: PROJECT, topic: "oven-timer", machine: AWAY, at: AT, kind }).claims;
  const read = (/** @type {any} */ facts, /** @type {any} */ kind) =>
    applyClaims(facts, theirs(kind), { project: PROJECT, machine: HOME }).facts;
  const rows = [row("oven-timer", "planned"), row("crust-gauge", "planned")];

  it("leaves the last lane to a ready topic, and isn't started here itself", () => {
    const facts = { now: T, rows, caps: { prds: 1 } };
    for (const kind of ["plan", "rest"])
      expect(pick(read(facts, kind)), kind).toMatchObject({ action: "start", topic: "crust-gauge" });
    // A lane does count, and so does a claim whose kind an older release didn't tell.
    for (const kind of ["lane", undefined])
      expect(pick(read(facts, kind)).action, String(kind)).not.toBe("start");
  });

  it("holds no lane where a worktree of it is left here with nobody in it, and holds one with a session there", () => {
    const here = {
      now: T,
      rows,
      caps: { prds: 1 },
      worktrees: [{ name: "oven-timer", branch: "prd/oven-timer" }],
    };
    const session = (/** @type {boolean} */ live) => [{ name: "prd-oven-timer", live, managed: true }];
    expect(lanesNow(read({ ...here, sessions: session(false) }, "rest")).held.size).toBe(0);
    expect(lanesNow(read({ ...here, sessions: session(false) }, "lane")).held.size).toBe(1);
    expect(lanesNow(read({ ...here, sessions: session(true) }, "rest")).held.size).toBe(1);
  });

  it("isn't at work beside a dead session that waits for the last lane", () => {
    const facts = {
      now: T,
      caps: { prds: 1 },
      rows: [rows[0], row("crust-gauge", "running")],
      worktrees: [{ name: "crust-gauge", branch: "prd/crust-gauge" }],
      sessions: [{ name: "prd-crust-gauge", live: false, managed: true }],
    };
    expect(pick(read(facts, "plan"))).toMatchObject({ action: "reopen", topic: "crust-gauge" });
    expect(pick(read(facts, "lane")).action).toBe("none");
  });
});

describe("laneStep", () => {
  /** Claims of fictional topics: two of HOME's and one of AWAY's, all at AT. */
  const fleet = () => {
    let c = NO_CLAIMS;
    for (const [topic, machine] of [
      ["oven-timer", HOME],
      ["proofing", HOME],
      ["crust", HOME],
      ["glaze", AWAY],
    ])
      c = claimTopic(c, { project: PROJECT, topic, machine, at: AT }).claims;
    c = claimTopic(c, { project: "dairy", topic: "churn", machine: HOME, at: AT }).claims;
    return c;
  };
  const run = (
    /** @type {number} */ now,
    /** @type {Partial<Parameters<typeof laneStep>[0]>} */ over = {},
  ) => {
    /** @type {string[]} */
    const acts = [];
    const r = laneStep({
      project: PROJECT,
      machine: HOME,
      lanes: ["oven-timer"],
      claims: fleet(),
      renew: (c) => acts.push(`renew ${c.topic}`),
      land: (c) => acts.push(`land ${c.topic}`),
      drop: (c) => acts.push(`drop ${c.topic}`),
      merged: (t) => t === "proofing",
      now,
      ...over,
    });
    return { acts, lines: r.lines };
  };

  it("renews a live lane's claim at 5 minutes, not before", () => {
    expect(run(T + RENEW_MS - 1).acts).not.toContain("renew oven-timer");
    expect(run(T + RENEW_MS).acts).toContain("renew oven-timer");
  });

  it("lands a gone lane whose branch is merged and drops one whose branch isn't; others' claims stay", () => {
    const { acts, lines } = run(T + CLAIM_GRACE_MS);
    expect(acts).toEqual(["renew oven-timer", "land proofing", "drop crust"]);
    expect(lines).toEqual([
      `fleet: renewed ${PROJECT}/oven-timer`,
      `fleet: landed ${PROJECT}/proofing: its lane is gone and its branch merged`,
      `fleet: dropped ${PROJECT}/crust: its lane is gone and its branch isn't merged`,
    ]);
  });

  it("a failed edit is one line, and the rest still run", () => {
    const { lines } = run(T + CLAIM_GRACE_MS, {
      land: () => {
        throw new Error("push refused");
      },
    });
    expect(lines).toEqual([
      `fleet: renewed ${PROJECT}/oven-timer`,
      `fleet: couldn't land ${PROJECT}/proofing: its lane is gone and its branch merged (push refused)`,
      `fleet: dropped ${PROJECT}/crust: its lane is gone and its branch isn't merged`,
    ]);
  });
});
