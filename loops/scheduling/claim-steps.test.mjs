// Another machine's claims on the facts of the pick (claim-steps.ts applyClaims, RISA-1194), from values, and
// the home's start with no account that has room (RISA-1782); the rest of the home's start and the lane step
// are in loops/fleet/fleet-home.test.mjs and reclaim.test.mjs. All
// projects, machines and topics are fictional.
import { describe, expect, it } from "vitest";
import { claimTopic, land, parseClaims } from "./claim-rules.ts";
import { RENEW_MS, applyClaims, homeStep, laneStep } from "./claim-steps.ts";

const AT = "2026-11-29T12:00:00.000Z";
const none = parseClaims(null);
const one = { project: "bakery", topic: "oven-timer" };

/** A deep copy, to show an edit never changed its input. */
const frozen = (/** @type {any} */ v) => JSON.parse(JSON.stringify(v));

describe("applyClaims", () => {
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

  it("returns FACTS as given with no claim from elsewhere", () => {
    expect(applyClaims(facts, null, { project: "bakery", machine: "mac-a" })).toEqual({ facts, notes: [] });
    const own = applyClaims(facts, c, { project: "bakery", machine: "mac-b" });
    expect(own.facts.rows.find((x) => x.topic === "own-lane")?.state).toBe("running");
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

describe("homeStep with the account's verdict (RISA-1782)", () => {
  const T = Date.parse(AT);
  /** The home's step on a free machine, its plan on origin's trunk; the topics claimed. */
  const step = (/** @type {Partial<Parameters<typeof homeStep>[0]>} */ over = {}) => {
    /** @type {string[]} */
    const claimed = [];
    const r = homeStep({
      project: "bakery",
      machine: "mac-home",
      choice: { action: "start", topic: "oven-timer" },
      offered: null,
      gate: { busy: false },
      laneRoom: { cap: null, running: 0 },
      published: () => "# Plan",
      claim: (topic) => {
        claimed.push(topic);
        return claimTopic(none, { project: "bakery", topic, machine: "mac-home", at: AT });
      },
      now: T,
      ...over,
    });
    return { ...r, claimed };
  };
  const full = { ok: false, why: "work at its budget's 3 lanes" };

  it("with no account that has room it writes no claim and offers the topic", () => {
    const r = step({ account: full });
    expect(r.claimed).toEqual([]);
    expect(r.start).toBe(false);
    expect(r.offer).toEqual({ topic: "oven-timer", at: AT, needs: [] });
    expect(r.why).toContain("work at its budget's 3 lanes");
    // Its plan not on origin's trunk: held here, offered to nobody.
    const held = step({ account: full, published: () => null });
    expect(held).toMatchObject({ start: false, offer: null, claimed: [] });
  });

  it("a claim its account's budget refused in the write starts nothing and offers the topic", () => {
    const claim = () => ({ holder: null, over: "work" });
    const r = step({ account: { ok: true, why: null }, claim });
    expect(r).toMatchObject({ start: false, offer: { topic: "oven-timer", at: AT, needs: [] } });
    expect(r.why).toContain("work is at its budget across the fleet");
    expect(step({ claim, published: () => null })).toMatchObject({ start: false, offer: null });
  });

  it("with an account, or with none judged, it claims as before", () => {
    for (const account of [{ ok: true, why: null }, null, undefined]) {
      const r = step({ account });
      expect(r.claimed).toEqual(["oven-timer"]);
      expect(r).toMatchObject({ start: true, offer: null });
    }
  });

  it("a lone urgent item's hotfix is never held by it", () => {
    const r = step({ choice: { action: "hotfix", topic: "fixes-urgent" }, account: full });
    expect(r).toMatchObject({ start: true, offer: null });
  });
});

describe("laneStep with the lane's account (RISA-1782)", () => {
  const T = Date.parse(AT);
  const claims = claimTopic(none, { ...one, machine: "mac-home", account: "personal", at: AT }).claims;
  /** The lane step a minute after the claim (not yet due), the lane on ACCOUNT; each renewal's account. */
  const step = (/** @type {string | null | undefined} */ account, now = T + 60_000) => {
    /** @type {(string | null)[]} */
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
    expect(step(undefined, T + RENEW_MS).renewed).toEqual([null]);
  });
});
