// The round-robin pick (account-turn.ts, RISA-2660). Pure: values in, an account out. Fictional accounts.
import { describe, expect, it } from "vitest";
import { turnAccount } from "./account-turn.ts";

const NOW = Date.parse("2026-03-04T12:00:00Z");
const HOUR = 3_600_000;
const accounts = [
  { name: "harbor", dir: "/acct/harbor" },
  { name: "lantern", dir: "/acct/lantern" },
];
const at = (/** @type {number} */ percent) =>
  /** @type {any} */ ({
    known: true,
    at: NOW - 60_000,
    fiveHour: { percent, resetsAt: NOW + HOUR },
    sevenDay: null,
    stalled: [],
  });
const turn = (/** @type {Record<string, unknown>} */ more = {}) =>
  turnAccount({ accounts, now: NOW, ...more })?.account.name ?? null;

describe("turnAccount", () => {
  it("takes the account with the fewest lanes, whatever its headroom", () => {
    expect(turn({ lanesByAccount: { harbor: 1, lantern: 0 } })).toBe("lantern");
    expect(turn({ lanesByAccount: { harbor: 0, lantern: 2 } })).toBe("harbor");
    const readings = { harbor: at(10), lantern: at(80) };
    expect(turn({ lanesByAccount: { harbor: 1, lantern: 0 }, readings })).toBe("lantern");
  });

  it("with equal lanes takes the one started on longest ago, then the config's order", () => {
    const lanesByAccount = { harbor: 1, lantern: 1 };
    const older = "2026-03-04T10:00:00Z";
    const newer = "2026-03-04T11:00:00Z";
    expect(turn({ lanesByAccount, startedAt: { harbor: newer, lantern: older } })).toBe("lantern");
    expect(turn({ lanesByAccount, startedAt: { harbor: older, lantern: newer } })).toBe("harbor");
    // One never started on counts as the oldest.
    expect(turn({ lanesByAccount, startedAt: { harbor: older } })).toBe("lantern");
    expect(turn({ lanesByAccount })).toBe("harbor");
    expect(turn()).toBe("harbor");
  });

  it("never takes an account that is logged out, stalled, over its line or at its budget", () => {
    const lanesByAccount = { harbor: 3, lantern: 0 };
    expect(turn({ lanesByAccount, loggedOut: new Set(["lantern"]) })).toBe("harbor");
    const stalled = { ...at(50), stalled: [{ error: "rate_limit", resetsAt: NOW + HOUR }] };
    expect(turn({ lanesByAccount, readings: { lantern: stalled } })).toBe("harbor");
    expect(turn({ lanesByAccount, readings: { lantern: at(96) }, drains: { lantern: 95 } })).toBe("harbor");
    const budgets = /** @type {any} */ ({ budgets: [{ account: "lantern", lanes: 1 }] });
    expect(turn({ lanesByAccount: { harbor: 3, lantern: 1 }, budgets })).toBe("harbor");
  });

  it("answers null when none is usable, and says what it passed over", () => {
    expect(turn({ loggedOut: new Set(["harbor", "lantern"]) })).toBeNull();
    expect(turnAccount({ accounts: [], now: NOW })).toBeNull();
    const got = turnAccount({ accounts, now: NOW, loggedOut: new Set(["harbor"]) });
    expect(got?.account.name).toBe("lantern");
    expect(got?.why).toContain("harbor logged out");
  });
});
