// The home's claims and offers (claim-steps.ts homeStep and laneStep, fleet-digest.ts's
// offer, RISA-1194) as unit cases: the claim and the store's edits are injected fakes, the
// pick the real one. All projects, machines, accounts and topics are fictional.
import { describe, expect, it } from "vitest";
import { pick } from "../dispatch/dispatch-pick.ts";
import { RENEW_MS, applyClaims, homeStep, laneStep, needsOf } from "../scheduling/claim-steps.ts";
import { claimTopic, land, parseClaims } from "../scheduling/claim-rules.ts";
import { URGENT_MS, digestDue, digestHashes, digestOf } from "./fleet-digest.ts";

const AT = "2026-11-29T12:00:00.000Z";
const T = Date.parse(AT);
const PROJECT = "bakery";
const HOME = "mac-a";
const AWAY = "mac-b";
const PLAN = "## Slice 1: The timer\n\nStack: no · Reads: x · Tests: unit\n";
const STACK_PLAN = `${PLAN}\n## Slice 2: The page\n\nStack: yes · Reads: y · Tests: browser\n`;

const row = (/** @type {string} */ topic, /** @type {string} */ state, extra = {}) => ({
  topic,
  flags: [],
  after: [],
  hot: [],
  state,
  waiting: state === "planned" ? 1 : 0,
  ...extra,
});

/** A claim fake: it records each call and answers HOLDER's claim (THROWS: the store is down). */
function claimer(
  /** @type {{ holder?: string, throws?: boolean }} */ { holder = HOME, throws = false } = {},
) {
  /** @type {string[]} */
  const calls = [];
  const claim = (/** @type {string} */ topic) => {
    calls.push(topic);
    if (throws) throw new Error("couldn't reach the store");
    return claimTopic(parseClaims(null), { project: PROJECT, topic, machine: holder, at: AT });
  };
  return { calls, claim };
}

/** homeStep with the home's defaults: a free machine, every plan on origin's trunk. */
const step = (/** @type {Partial<Parameters<typeof homeStep>[0]>} */ over = {}) =>
  homeStep({
    project: PROJECT,
    machine: HOME,
    choice: { action: "start", topic: "oven-timer" },
    offered: null,
    gate: { busy: false },
    laneRoom: { cap: null, running: 0 },
    published: () => PLAN,
    claim: claimer().claim,
    now: T,
    ...over,
  });

describe("homeStep: the home's start", () => {
  it("a free home claims, then starts", () => {
    const c = claimer();
    const r = step({ claim: c.claim });
    expect(c.calls).toEqual(["oven-timer"]);
    expect(r).toMatchObject({ start: true, offer: null });
    expect(r.lines).toEqual([`fleet: claimed ${PROJECT}/oven-timer on ${HOME}`]);
  });

  it("a busy home offers and starts nothing, claiming nothing, its `at` kept across ticks", () => {
    const c = claimer();
    const first = step({ gate: { busy: true }, claim: c.claim });
    expect(first.start).toBe(false);
    expect(first.offer).toEqual({ topic: "oven-timer", at: AT, needs: [] });
    expect(first.why).toMatch(/busy: offered/);
    expect(first.lines).toEqual([`fleet: offered ${PROJECT}/oven-timer (the machine is busy)`]);
    const later = step({ gate: { busy: true }, offered: first.offer, now: T + 10 * 60_000, claim: c.claim });
    expect(later.offer).toEqual(first.offer);
    expect(later.lines).toEqual([]);
    expect(c.calls).toEqual([]);
    // Another topic is a new offer, at now.
    const other = step({
      gate: { busy: true },
      offered: first.offer,
      choice: { action: "start", topic: "proofing" },
      now: T + 60_000,
    });
    expect(other.offer).toEqual({ topic: "proofing", at: new Date(T + 60_000).toISOString(), needs: [] });
  });

  it("a full lane cap offers too, and a stack slice is in its needs", () => {
    const r = step({ laneRoom: { cap: 2, running: 2 }, published: () => STACK_PLAN });
    expect(r.start).toBe(false);
    expect(r.offer).toEqual({ topic: "oven-timer", at: AT, needs: ["stack"] });
    expect(r.why).toMatch(/lane cap is full \(2 of 2\)/);
    expect(step({ laneRoom: { cap: 2, running: 1 } }).start).toBe(true);
    expect(needsOf(PLAN)).toEqual([]);
  });

  it("an unpublished plan is never offered", () => {
    const r = step({ gate: { busy: true }, published: () => null });
    expect(r).toMatchObject({ start: false, offer: null });
    expect(r.why).toMatch(/not offered: its plan isn't on origin's trunk/);
  });

  it("no start in the choice is no offer, and clears the last one", () => {
    const offered = { topic: "oven-timer", at: AT, needs: [] };
    expect(step({ choice: { action: "plan", topic: "oven-timer" }, offered })).toMatchObject({
      start: false,
      offer: null,
      why: null,
    });
    expect(step({ choice: null, offered }).offer).toBeNull();
  });

  it("a lone urgent item's hotfix waits on a full lane cap or a busy machine, never offered or claimed (RISA-1743)", () => {
    const c = claimer();
    const hotfix = { action: "hotfix", topic: "fixes-urgent" };
    const full = step({ choice: hotfix, laneRoom: { cap: 2, running: 2 }, claim: c.claim });
    expect(full).toMatchObject({ start: false, offer: null, lines: [] });
    expect(full.why).toBe("the machine's lane cap is full (2 of 2): its hotfix waits for a lane here");
    expect(step({ choice: hotfix, gate: { busy: true }, claim: c.claim }).start).toBe(false);
    expect(step({ choice: hotfix, laneRoom: { cap: 2, running: 1 }, claim: c.claim })).toMatchObject({
      start: true,
      offer: null,
      lines: [],
    });
    expect(c.calls).toEqual([]);
  });

  it("a refused claim skips the start, naming the holder", () => {
    const r = step({ claim: claimer({ holder: AWAY }).claim });
    expect(r).toMatchObject({ start: false, offer: null });
    expect(r.why).toBe(`claimed elsewhere: ${AWAY} holds it since ${AT}`);
    expect(r.lines).toEqual([`fleet: no start of ${PROJECT}/oven-timer: ${AWAY} holds it since ${AT}`]);
  });

  it("an unreachable store starts a never-offered topic and refuses an offered one", () => {
    const down = claimer({ throws: true }).claim;
    const never = step({ claim: down });
    expect(never.start).toBe(true);
    expect(never.lines[0]).toMatch(/never offered, so it starts unclaimed/);
    const offered = { topic: "oven-timer", at: AT, needs: [] };
    const was = step({ claim: down, offered, now: T + 60_000 });
    expect(was.start).toBe(false);
    expect(was.offer).toEqual(offered);
    expect(was.why).toMatch(/starts only on a claim/);
  });
});

describe("homeStep: a claim that writes nothing (RISA-1861)", () => {
  const offered = { topic: "oven-timer", at: AT, needs: [] };
  const none = () => ({ holder: null });

  it("keeps an offered topic's offer and `at`; a never-offered topic gets none", () => {
    const was = step({ claim: none, offered, now: T + 60_000 });
    expect(was).toMatchObject({ start: false, offer: offered });
    expect(step({ claim: none }).offer).toBeNull();
  });

  it("another machine's holder drops the offer, offered or not", () => {
    const away = claimer({ holder: AWAY }).claim;
    expect(step({ claim: away, offered }).offer).toBeNull();
    expect(step({ claim: away }).offer).toBeNull();
  });
});

describe("applyClaims at home", () => {
  const claims = (/** @type {string} */ state) => {
    const c = claimTopic(parseClaims(null), { project: PROJECT, topic: "oven-timer", machine: AWAY, at: AT });
    return state === "landed"
      ? land(c.claims, { project: PROJECT, topic: "oven-timer", machine: AWAY, at: AT }).claims
      : c.claims;
  };

  it("an offered topic another machine claimed reads as running and isn't started", () => {
    const facts = { now: T, rows: [row("oven-timer", "planned")] };
    expect(pick(facts)).toMatchObject({ action: "start", topic: "oven-timer" });
    const r = applyClaims(facts, claims("running"), { project: PROJECT, machine: HOME });
    expect(r.facts.rows[0].state).toBe("running");
    const p = pick(r.facts);
    expect(p.action).not.toBe("start");
    // The home's step has no start to claim or offer: the offer goes.
    expect(step({ choice: p, offered: { topic: "oven-timer", at: AT, needs: [] } }).offer).toBeNull();
  });

  it("a landed claim reads as done until the row does, and a standing row ignores it", () => {
    const facts = { now: T, rows: [row("oven-timer", "planned")] };
    const r = applyClaims(facts, claims("landed"), { project: PROJECT, machine: HOME });
    expect(r.facts.rows[0].state).toBe("done");
    expect(pick(r.facts).action).toBe("none");
    const standing = { now: T, rows: [row("oven-timer", "planned", { flags: ["standing"] })] };
    expect(applyClaims(standing, claims("landed"), { project: PROJECT, machine: HOME }).facts).toBe(standing);
    // Once the home's own row reads done, the lane step drops the landed claim.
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
    let c = parseClaims(null);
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

describe("the digest's offer", () => {
  const input = (/** @type {Record<string, any>} */ over = {}) => ({
    project: PROJECT,
    machine: HOME,
    account: "personal",
    release: "0.1.0",
    now: T,
    facts: { rows: [row("oven-timer", "planned")], asks: [] },
    choice: { action: "none", why: "the machine is busy", reasons: [] },
    usage: null,
    items: [],
    charter: null,
    ...over,
  });

  it("carries the offer, null with none", () => {
    expect(digestOf(input()).offer).toBeNull();
    const offer = { topic: "oven-timer", at: AT, needs: ["stack"] };
    expect(digestOf(input({ offer })).offer).toEqual(offer);
  });

  it("a changed offer is urgent", () => {
    const before = digestOf(input());
    const state = { at: T, ...digestHashes(before) };
    const offered = digestOf(
      input({ offer: { topic: "oven-timer", at: AT, needs: [] }, now: T + URGENT_MS }),
    );
    expect(digestHashes(offered).urgent).not.toBe(state.urgent);
    expect(digestDue(state, offered, T + URGENT_MS)).toBe("urgent");
    const moved = digestOf(
      input({ offer: { topic: "proofing", at: AT, needs: [] }, now: T + 2 * URGENT_MS }),
    );
    expect(digestHashes(moved).urgent).not.toBe(digestHashes(offered).urgent);
    expect(digestDue(state, digestOf(input({ now: T + URGENT_MS })), T + URGENT_MS)).toBeNull();
  });
});
