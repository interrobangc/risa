// Another machine's claims on the facts of the pick (claim-steps.ts applyClaims, RISA-1194), from values, and
// the home's start with no account that has room (RISA-1782); the rest of the home's start and the lane step
// are in lane-claims.test.mjs and reclaim.test.mjs. All
// projects, machines and topics are fictional.
import { describe, expect, it } from "vitest";
import { claimTopic, land, renew } from "./claim-rules.ts";
import { CLAIM_GRACE_MS, RENEW_MS, applyClaims, claimStep, laneStep } from "./claim-steps.ts";

/** @type {import("./claim-rules.ts").Claims} */
const NO_CLAIMS = { v: 1, claims: [] };

const AT = "2026-11-29T12:00:00.000Z";
const none = NO_CLAIMS;
const one = { project: "bakery", topic: "oven-timer" };

/** A deep copy, to show an edit never changed its input. */
const frozen = (/** @type {any} */ v) => JSON.parse(JSON.stringify(v));

describe("applyClaims", () => {
  it("with only this machine's own claims known, marks each other topic with a worktree here, a detached planner's and one with no row too (RISA-6160)", () => {
    const own = claimTopic(none, { ...one, machine: "mac-a", at: AT }).claims;
    const worktrees = [
      { name: "oven-timer", branch: "prd/oven-timer" },
      { name: "plan-bread-log", branch: "", detached: true },
      { name: "rye", branch: "prd/rye" },
    ];
    const rows = ["oven-timer", "bread-log", "far-off"].map((topic) => ({ topic, state: "to-write" }));
    const r = applyClaims(
      { rows, worktrees },
      { ...own, ownOnly: true },
      { project: "bakery", machine: "mac-a" },
    );
    expect(r.facts.rows.filter((x) => x.elsewhere).map((x) => x.topic)).toEqual(["bread-log", "rye"]);
  });

  const facts = {
    rows: [
      { topic: "oven-timer", state: "planned", flags: [] },
      { topic: "bread-log", state: "planned", flags: [] },
      { topic: "fixes", state: "planned", flags: ["standing"], waiting: 2 },
      { topic: "own-lane", state: "planned", flags: [] },
    ],
  };
  let c = claimTopic(none, { ...one, machine: "mac-b", at: AT }).claims;
  c = claimTopic(c, { project: "bakery", topic: "bread-log", machine: "mac-b", at: AT }).claims;
  c = land(c, { project: "bakery", topic: "bread-log", machine: "mac-b", at: AT }).claims;
  c = claimTopic(c, { project: "bakery", topic: "fixes", machine: "mac-b", at: AT }).claims;
  c = land(c, { project: "bakery", topic: "fixes", machine: "mac-b", at: AT }).claims;
  c = claimTopic(c, { project: "bakery", topic: "own-lane", machine: "mac-a", at: AT }).claims;
  c = claimTopic(c, { project: "orchard", topic: "oven-timer", machine: "mac-b", at: AT }).claims;
  c = claimTopic(c, { project: "bakery", topic: "new-elsewhere", machine: "mac-c", at: AT }).claims;

  it("another machine's claim reads as running, a landed one as done on a non-standing row; a standing row and this machine's own are left alone", () => {
    const before = frozen(facts);
    const r = applyClaims(facts, c, { project: "bakery", machine: "mac-a" });
    expect(r.facts.rows.map((x) => [x.topic, x.state])).toEqual([
      ["oven-timer", "running"],
      ["bread-log", "done"],
      ["fixes", "planned"],
      ["own-lane", "planned"],
      ["new-elsewhere", "running"],
    ]);
    expect(r.notes).toEqual([
      "claim bakery/oven-timer by mac-b reads as running",
      "claim bakery/bread-log landed on mac-b: reads as done",
      "claim bakery/new-elsewhere by mac-c reads as running",
    ]);
    expect(facts).toEqual(before);
  });

  it("names the machine on a row that already runs here, with no note, and never on this machine's own (RISA-6160)", () => {
    const here = { rows: facts.rows.map((r) => ({ ...r, state: "running" })) };
    const r = applyClaims(here, c, { project: "bakery", machine: "mac-a" });
    const by = Object.fromEntries(r.facts.rows.map((x) => [x.topic, /** @type {any} */ (x).elsewhere]));
    expect(by).toMatchObject({ "oven-timer": "mac-b", "new-elsewhere": "mac-c", "own-lane": undefined });
    expect(r.notes.some((n) => n.includes("oven-timer"))).toBe(false);
  });

  it("returns FACTS as given with no claim from elsewhere", () => {
    expect(applyClaims(facts, null, { project: "bakery", machine: "mac-a" })).toEqual({ facts, notes: [] });
    const own = applyClaims(facts, c, { project: "bakery", machine: "mac-b" });
    expect(own.facts.rows.find((x) => x.topic === "own-lane")?.state).toBe("running");
  });

  it("reads a topic this machine just claimed by hand as running until its worktree is there (RISA-6299)", () => {
    const own = claimTopic(none, { ...one, machine: "mac-a", at: AT }).claims;
    const rows = [{ topic: "oven-timer", state: "planned" }];
    const state = (/** @type {number} */ age, /** @type {any[]} */ worktrees = []) =>
      applyClaims({ rows, worktrees, now: Date.parse(AT) + age }, own, {
        project: "bakery",
        machine: "mac-a",
      }).facts.rows[0]?.state;
    expect(state(60_000)).toBe("running");
    expect(state(CLAIM_GRACE_MS)).toBe("planned");
    expect(state(60_000, [{ name: "oven-timer", branch: "prd/oven-timer" }])).toBe("planned");
  });

  it("a standing topic whose claim landed claims again", () => {
    const r = claimTopic(c, {
      project: "bakery",
      topic: "fixes",
      machine: "mac-a",
      at: "2026-11-29T15:00:00.000Z",
    });
    expect(r.claims).not.toBe(c);
    expect(r.holder).toMatchObject({ machine: "mac-a", state: "running" });
  });
});

describe("claimStep: claim, then start", () => {
  /** The step for a start that fits; the topics claimed. */
  const step = (/** @type {Partial<Parameters<typeof claimStep>[0]>} */ over = {}) => {
    /** @type {string[]} */
    const claimed = [];
    const r = claimStep({
      project: "bakery",
      machine: "galley",
      choice: { action: "start", topic: "oven-timer" },
      may: () => ({ ok: true }),
      claim: (topic) => {
        claimed.push(topic);
        return claimTopic(none, { project: "bakery", topic, machine: "galley", at: AT });
      },
      ...over,
    });
    return { ...r, claimed };
  };
  const held = claimTopic(none, { project: "bakery", topic: "oven-timer", machine: "pantry", at: AT });

  it("claims a start and a plan before either goes ahead", () => {
    for (const action of ["start", "plan"]) {
      const r = step({ choice: { action, topic: "oven-timer" } });
      expect(r.claimed).toEqual(["oven-timer"]);
      expect(r.start).toBe(true);
    }
  });

  it("starts nothing on another machine's running claim, naming its holder", () => {
    const r = step({ claim: () => held });
    expect(r.start).toBe(false);
    expect(r.why).toContain("pantry");
    // The topic's own no: another may start (RISA-5466).
    expect(r).not.toHaveProperty("whole");
  });

  it("starts nothing and writes no claim when the start doesn't fit this machine", () => {
    const r = step({
      may: () => ({ ok: false, why: "the machine's lane cap is full (2 of 2)", whole: true }),
    });
    expect(r).toMatchObject({
      start: false,
      whole: true,
      claimed: [],
      why: "the machine's lane cap is full (2 of 2)",
    });
  });

  it("starts nothing when the store gives no answer: the claim is the only lock", () => {
    const r = step({
      claim: () => {
        throw new Error("the hub can't serve the claims");
      },
    });
    expect(r.start).toBe(false);
    expect(r.why).toContain("the hub can't serve the claims");
    expect(r.whole).toBe(true);
    // A write that came back with no holder (the hub's quiet period) is no claim either.
    expect(step({ claim: () => ({ holder: null }) })).toMatchObject({ start: false, whole: true });
  });

  it("starts nothing on a claim its account's budget refused in the write (RISA-1782)", () => {
    const r = step({ claim: () => ({ holder: null, over: "work" }) });
    expect(r.start).toBe(false);
    expect(r.why).toContain("work is at its budget across the fleet");
  });

  it("lets a start go ahead unclaimed where no claim is read: placement off, or no store", () => {
    expect(step({ claim: null })).toMatchObject({ start: true, claimed: [] });
  });

  it("is no start for any other choice", () => {
    expect(step({ choice: { action: "reopen", topic: "oven-timer" } })).toMatchObject({
      start: false,
      why: null,
    });
    expect(step({ choice: null })).toMatchObject({ start: false, claimed: [] });
  });
});

describe("laneStep with what the topic is run for (RISA-5449)", () => {
  const T = Date.parse(AT);
  /** What a renewal a minute after the claim, not due yet, says; a claim on a hub without the column has no KIND. */
  const step = (/** @type {any} */ was, /** @type {any} */ now) => {
    const { kind: _, ...bare } = /** @type {any} */ (
      claimTopic(none, { ...one, machine: "mac-home", at: AT }).holder
    );
    /** @type {any[]} */
    const renewed = [];
    laneStep({
      ...{ project: "bakery", machine: "mac-home", lanes: ["oven-timer"], now: T + 60_000 },
      claims: { v: 1, claims: [was === undefined ? bare : { ...bare, kind: was }] },
      renew: (_c, _on, kind) => renewed.push(kind),
      land: () => {},
      drop: () => {},
      merged: () => false,
      kindOf: () => now,
    });
    return renewed;
  };

  it("renews at once a claim that says another kind or none, and no other", () => {
    expect(step("plan", "lane")).toEqual(["lane"]);
    expect(step("lane", "rest")).toEqual(["rest"]);
    expect(step(null, "plan")).toEqual(["plan"]);
    expect(step("lane", "lane")).toEqual([]);
    expect(step("rest", undefined)).toEqual([]);
    // Written every tick otherwise, until the hub is migrated.
    expect(step(undefined, "lane")).toEqual([]);
  });
});

describe("laneStep with the lane's account (RISA-1782)", () => {
  const T = Date.parse(AT);
  const claims = claimTopic(none, { ...one, machine: "mac-home", account: "personal", at: AT }).claims;
  /** The lane step a minute after the claim (not yet due), the lane on ACCOUNT; each renewal's account. */
  const step = (/** @type {string | null | undefined} */ account, now = T + 60_000, more = {}) => {
    /** @type {(string | null | undefined)[]} */
    const renewed = [];
    const r = laneStep({
      project: "bakery",
      machine: "mac-home",
      lanes: ["oven-timer"],
      claims,
      renew: (_c, on) => renewed.push(on),
      land: () => {},
      drop: () => {},
      merged: () => false,
      now,
      ...(account === undefined ? {} : { accountOf: () => account }),
      ...more,
    });
    return { ...r, renewed };
  };

  it("renews a claim not yet due when its lane is on another account, handing the account on", () => {
    const r = step("work");
    expect(r.renewed).toEqual(["work"]);
    expect(r.lines).toHaveLength(1);
  });

  it("leaves a claim not yet due alone on the same account, with none known, or with no accountOf", () => {
    for (const account of ["personal", null, undefined])
      expect(step(account)).toEqual({ lines: [], renewed: [] });
  });

  it("a due renewal hands the lane's account on too", () => {
    expect(step("personal", T + RENEW_MS).renewed).toEqual(["personal"]);
    expect(step(undefined, T + RENEW_MS).renewed).toEqual([undefined]);
  });

  it("takes a down topic's claim off its account at once, then renews it as any; it goes back on once it runs", () => {
    const down = { down: ["oven-timer"] };
    expect(step("personal", undefined, down).renewed).toEqual([null]);
    const off = renew(claims, { ...one, machine: "mac-home", account: null, at: AT }).claims;
    expect(step("personal", undefined, { ...down, claims: off }).renewed).toEqual([]);
    expect(step("personal", T + RENEW_MS, { ...down, claims: off }).renewed).toEqual([null]);
    expect(step("personal", undefined, { claims: off }).renewed).toEqual(["personal"]);
    // At a budget of one lane, the topic it waits on can claim only now; the claim stays its machine's.
    const next = {
      project: "bakery",
      topic: "proofing",
      machine: "mac-home",
      account: "personal",
      budget: 1,
    };
    expect(claimTopic(claims, next).over).toBe("personal");
    const got = claimTopic(off, next);
    expect(got.holder).toMatchObject({ topic: "proofing", account: "personal" });
    expect(claimTopic(got.claims, { ...one, machine: "mac-b" }).holder?.machine).toBe("mac-home");
  });
});

describe("laneStep with a start being made by hand (RISA-6299)", () => {
  const T = Date.parse(AT);
  const claims = claimTopic(none, { ...one, machine: "mac-home", at: AT }).claims;
  /** What becomes of this machine's claim with no worktree of its topic here, AGE after it was made. */
  const after = (/** @type {number} */ age, more = {}) => {
    /** @type {string[]} */
    const done = [];
    laneStep({
      ...{ project: "bakery", machine: "mac-home", lanes: [], claims, now: T + age },
      renew: () => done.push("renew"),
      land: () => done.push("land"),
      drop: () => done.push("drop"),
      merged: () => false,
      ...more,
    });
    return done;
  };

  it("keeps a young claim with no worktree, even of a topic landed before, and ends an old one", () => {
    expect(after(CLAIM_GRACE_MS - 1)).toEqual([]);
    expect(after(CLAIM_GRACE_MS - 1, { merged: () => true })).toEqual([]);
    expect(after(CLAIM_GRACE_MS)).toEqual(["drop"]);
    expect(after(CLAIM_GRACE_MS, { merged: () => true })).toEqual(["land"]);
  });

  it("gives up a claim given at once, young or not", () => {
    /** @type {string[]} */
    const given = [];
    expect(after(0, { given: ["oven-timer"], give: () => given.push("give") })).toEqual([]);
    expect(given).toEqual(["give"]);
  });
});
