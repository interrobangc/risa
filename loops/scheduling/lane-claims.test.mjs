// Another machine's claims on a machine's own pick, and the lane step (claim-steps.ts applyClaims and laneStep,
// RISA-1194) as unit cases: the store's edits are injected fakes, the pick the real one. The claim before a
// start is in loops/scheduling/claim-steps.test.mjs. All projects, machines and topics are fictional.
import { describe, expect, it } from "vitest";
import { pick } from "./pick.ts";
import { RENEW_MS, applyClaims, laneStep } from "./claim-steps.ts";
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
    const { acts, lines } = run(T + 60_000);
    expect(acts).toEqual(["land proofing", "drop crust"]);
    expect(lines).toEqual([
      `fleet: landed ${PROJECT}/proofing: its lane is gone and its branch merged`,
      `fleet: dropped ${PROJECT}/crust: its lane is gone and its branch isn't merged`,
    ]);
  });

  it("a failed edit is one line, and the rest still run", () => {
    const { lines } = run(T + 60_000, {
      land: () => {
        throw new Error("push refused");
      },
    });
    expect(lines).toEqual([
      `fleet: couldn't land ${PROJECT}/proofing: its lane is gone and its branch merged (push refused)`,
      `fleet: dropped ${PROJECT}/crust: its lane is gone and its branch isn't merged`,
    ]);
  });
});
