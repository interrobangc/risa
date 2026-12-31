// The claims' rules (claim-rules.ts, RISA-1194), from values: each edit and what is stale. All
// projects, machines, accounts and topics are fictional.
import { describe, expect, it } from "vitest";
import { STALE_MS, claimTopic, drop, land, renew, stale } from "./claim-rules.ts";

const AT = "2026-11-29T12:00:00.000Z";
const T = Date.parse(AT);
/** @type {import("./claim-rules.ts").Claims} */
const none = { v: 1, claims: [] };
const one = { project: "bakery", topic: "oven-timer" };
const claimA = claimTopic(none, { ...one, machine: "mac-a", account: "personal", at: AT });

/** A deep copy, to show an edit never changed its input. */
const frozen = (/** @type {any} */ v) => JSON.parse(JSON.stringify(v));

describe("the edits", () => {
  it("claims an unclaimed topic", () => {
    expect(claimA.holder).toEqual({
      project: "bakery",
      topic: "oven-timer",
      machine: "mac-a",
      account: "personal",
      at: AT,
      renewedAt: AT,
      state: "running",
    });
    expect(claimA.claims.claims).toEqual([claimA.holder]);
    expect(none).toEqual({ v: 1, claims: [] });
  });

  // RISA-4168: a stale claim is only marked so, never taken, or two machines would run one topic.
  it.each([
    ["a claim just renewed", 5 * 60_000, false],
    ["a stale one", 3 * 60 * 60_000, true],
  ])(
    "refuses a topic held elsewhere by %s, naming the holder, its claims as given",
    (_what, later, isStale) => {
      const before = frozen(claimA.claims);
      expect(claimA.holder && stale(claimA.holder, T + later)).toBe(isStale);
      const r = claimTopic(claimA.claims, {
        ...one,
        machine: "mac-b",
        at: new Date(T + later).toISOString(),
      });
      expect(r.claims).toBe(claimA.claims);
      expect(r.holder?.machine).toBe("mac-a");
      expect(claimA.claims).toEqual(before);
    },
  );

  it("moves a machine's own claim to the account its new start opens on, under that one's budget (RISA-5612)", () => {
    const at = new Date(T + 1000).toISOString();
    const again = { ...one, machine: "mac-a", account: "work", at };
    const moved = claimTopic(claimA.claims, { ...again, budget: 1 });
    expect(moved.claims.claims).toEqual([{ ...claimA.holder, account: "work", at, renewedAt: at }]);
    const full = claimTopic(claimA.claims, { ...again, budget: 1, elsewhere: 1 });
    expect(full).toEqual({ claims: claimA.claims, holder: null, over: "work" });
    // The same account, none named, or another machine's: as it stands.
    for (const over of [{ account: "personal" }, { account: null }, { machine: "mac-b" }])
      expect(claimTopic(claimA.claims, { ...again, ...over }).holder).toBe(claimA.holder);
  });

  it("refuses a claim that would put its account past its budget, whatever its time (RISA-1782)", () => {
    const pies = { project: "galley", topic: "pies" };
    // An earlier `at` than the running claim's: the order of the writes decides, never the times.
    const early = "2026-11-29T11:00:00.000Z";
    const args = { ...pies, machine: "mac-b", account: "personal", at: early };
    const refused = claimTopic(claimA.claims, { ...args, budget: 1 });
    expect(refused).toEqual({ claims: claimA.claims, holder: null, over: "personal" });
    expect(claimTopic(claimA.claims, { ...args, budget: 2 }).holder).toMatchObject({ machine: "mac-b" });
    // Claims the given value doesn't hold count too (the hub's, which reads one project).
    expect(claimTopic(none, { ...args, budget: 1, elsewhere: 1 }).over).toBe("personal");
    expect(claimTopic(none, { ...args, budget: 1 }).holder).toMatchObject({ topic: "pies" });
    // Another account's claims, a landed one, and a claim with no budget or no account: never refused.
    expect(claimTopic(claimA.claims, { ...args, account: "work", budget: 1 }).over).toBeUndefined();
    const landed = land(claimA.claims, { ...one, machine: "mac-a", at: AT }).claims;
    expect(claimTopic(landed, { ...args, budget: 1 }).over).toBeUndefined();
    expect(claimTopic(claimA.claims, args).over).toBeUndefined();
    expect(claimTopic(claimA.claims, { ...args, account: null, budget: 0 }).over).toBeUndefined();
    // A topic already running stays its holder's, budget or not.
    expect(claimTopic(claimA.claims, { ...one, machine: "mac-b", account: "personal", budget: 1 }).holder).toBe(claimA.holder); // prettier-ignore
  });

  it("refuses a renewal onto an account at its budget, the claim left where it is (RISA-5357)", () => {
    const mine = { ...one, machine: "mac-a" };
    const onto = { ...mine, account: "work", budget: 1 };
    expect(renew(claimA.claims, { ...onto, elsewhere: 1 })).toEqual({
      claims: claimA.claims,
      holder: claimA.holder,
      over: "work",
    });
    expect(renew(claimA.claims, onto).holder).toMatchObject({ account: "work" });
    // On that account already, or with no budget named: as any renewal.
    const full = { budget: 0, elsewhere: 5 };
    expect(renew(claimA.claims, { ...mine, account: "personal", ...full }).over).toBeUndefined();
    expect(renew(claimA.claims, { ...mine, account: "work", elsewhere: 5 }).holder?.account).toBe("work");
    expect(renew(claimA.claims, { ...mine, account: null, ...full }).holder?.account).toBe(null);
  });

  it("replaces a landed claim", () => {
    const landed = land(claimA.claims, { ...one, machine: "mac-a", at: "2026-11-29T13:00:00.000Z" }).claims;
    const before = frozen(landed);
    const r = claimTopic(landed, {
      ...one,
      machine: "mac-b",
      account: "work",
      at: "2026-11-29T14:00:00.000Z",
    });
    expect(r.holder).toMatchObject({ machine: "mac-b", account: "work", state: "running" });
    expect(r.claims.claims).toHaveLength(1);
    expect(landed).toEqual(before);
  });

  it("renews and lands by the holder only", () => {
    const later = "2026-11-29T12:10:00.000Z";
    const before = frozen(claimA.claims);
    const other = renew(claimA.claims, { ...one, machine: "mac-b", at: later });
    expect(other.claims).toBe(claimA.claims);
    expect(other.holder?.machine).toBe("mac-a");
    const mine = renew(claimA.claims, { ...one, machine: "mac-a", at: later });
    expect(mine.holder).toMatchObject({ at: AT, renewedAt: later, state: "running" });
    expect(land(claimA.claims, { ...one, machine: "mac-b", at: later }).claims).toBe(claimA.claims);
    const landed = land(claimA.claims, { ...one, machine: "mac-a", at: later });
    expect(landed.holder).toMatchObject({ state: "landed", renewedAt: later });
    // A landed claim is no longer renewed or landed again.
    expect(renew(landed.claims, { ...one, machine: "mac-a" }).claims).toBe(landed.claims);
    // No claim: nothing to renew.
    expect(renew(none, { ...one, machine: "mac-a" })).toEqual({ claims: none, holder: null });
    expect(claimA.claims).toEqual(before);
  });

  it("a renewal with an account moves the claim onto it; null takes it off any; without one, or from another machine, it stays", () => {
    const later = "2026-11-29T12:10:00.000Z";
    const before = frozen(claimA.claims);
    const moved = renew(claimA.claims, { ...one, machine: "mac-a", account: "work", at: later });
    expect(moved.holder).toMatchObject({ account: "work", at: AT, renewedAt: later, state: "running" });
    const plain = renew(claimA.claims, { ...one, machine: "mac-a", at: later });
    expect(plain.holder).toMatchObject({ account: "personal", renewedAt: later });
    expect(renew(claimA.claims, { ...one, machine: "mac-a", account: null, at: later }).holder).toMatchObject(
      { machine: "mac-a", account: null, renewedAt: later, state: "running" },
    );
    const other = renew(claimA.claims, { ...one, machine: "mac-b", account: "work", at: later });
    expect(other.claims).toBe(claimA.claims);
    expect(other.holder).toMatchObject({ machine: "mac-a", account: "personal", renewedAt: AT });
    expect(claimA.claims).toEqual(before);
  });

  it("drops by anyone", () => {
    const two = claimTopic(claimA.claims, { project: "bakery", topic: "bread-log", machine: "mac-b" }).claims;
    const before = frozen(two);
    const r = drop(two, one);
    expect(r.holder?.machine).toBe("mac-a");
    expect(r.claims.claims.map((c) => c.topic)).toEqual(["bread-log"]);
    expect(drop(r.claims, one)).toEqual({ claims: r.claims, holder: null });
    expect(two).toEqual(before);
  });

  it("drops with a machine named only that machine's running claim", () => {
    const mine = drop(claimA.claims, { ...one, machine: "mac-a" });
    expect(mine.holder?.machine).toBe("mac-a");
    expect(mine.claims.claims).toEqual([]);
    const other = drop(claimA.claims, { ...one, machine: "mac-b" });
    expect(other.claims).toBe(claimA.claims);
    expect(other.holder).toBe(claimA.holder);
    const landed = land(claimA.claims, { ...one, machine: "mac-a" });
    const mineLanded = drop(landed.claims, { ...one, machine: "mac-a" });
    expect(mineLanded.claims).toBe(landed.claims);
    expect(mineLanded.holder).toBe(landed.holder);
    expect(drop(none, { ...one, machine: "mac-a" })).toEqual({ claims: none, holder: null });
  });

  it("stale: running and unrenewed past 20 minutes", () => {
    const c = /** @type {any} */ (claimA.holder);
    expect(STALE_MS).toBe(20 * 60_000);
    expect(stale(c, T + 19 * 60_000)).toBe(false);
    expect(stale(c, T + 21 * 60_000)).toBe(true);
    expect(stale({ ...c, renewedAt: "2026-11-29T12:10:00.000Z" }, T + 21 * 60_000)).toBe(false);
    expect(stale({ ...c, state: "landed" }, T + 60 * 60_000)).toBe(false);
  });
});
