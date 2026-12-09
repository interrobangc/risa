// The account swap on a dispatcher-kept coordinator or tender (RISA-2574): drain-core.mjs
// swapActions ends one left on the old account past the grace without holding the tick, its
// end is no keep-alive quick death, and a keep-alive open refuses on a pause or an account
// state that changed after the tick read its facts. Pure calls only; every name is made up.
import { describe, expect, it } from "vitest";
import { SWAP_GRACE_MIN, swapActions } from "./drain-core.mjs";
import { keepAliveDecision, keepOpenStale } from "./keep-alive.mjs";

const MIN = 60_000;
const NOW = Date.parse("2031-03-04T10:00:00Z");
const iso = (t) => new Date(t).toISOString();

describe("the account swap on a kept coordinator", () => {
  const GRACE = SWAP_GRACE_MIN * MIN;
  const swap = { account: "backup", from: "main", at: iso(NOW) };
  const past = NOW + GRACE;
  const live = (name, pid, extra = {}) => ({ name, pid, live: true, managed: true, kind: name, ...extra });
  // Every reading names the old account (main: Claude Code's default, no `account`).
  const reading = (s) => ({ session: s.name, pid: s.pid, windows: {} });
  const sessions = [live("coordinator", 21), live("backlog", 22)];
  const act = (now) =>
    swapActions({
      sessions,
      readings: sessions.map(reading),
      current: "/acct/backup",
      swap,
      now,
      graceMs: GRACE,
    });

  it("ends the coordinator past the grace without holding the tick, and only reports the backlog session", () => {
    const within = act(NOW + MIN);
    expect(within.holding).toBe(false);
    expect(within.actions).toEqual([]);
    const after = act(past);
    expect(after.holding).toBe(false);
    expect(after.kept).toEqual(["coordinator"]);
    expect(after.actions.filter((a) => a.type !== "report")).toEqual([
      { type: "end", session: "coordinator", pid: 21 },
    ]);
    expect(after.actions.filter((a) => a.type === "report").map((a) => a.sessions)).toEqual([["backlog"]]);
  });

  it("its end is no quick death: the keep-alive reopens it with its count as it was", () => {
    const opened = past - 5 * MIN;
    const decide = (entry) =>
      keepAliveDecision({
        kinds: ["coordinator"],
        sessions: [{ name: "coordinator", live: false }],
        processes: [],
        keep: { coordinator: entry },
        now: past + MIN,
      })[0];
    expect(decide({ deaths: 0, openedAt: opened, swapped: past })).toMatchObject({
      action: "open",
      deaths: 0,
    });
    expect(decide({ deaths: 2, openedAt: opened, swapped: past })).toMatchObject({
      action: "open",
      deaths: 2,
    });
    // Without the swap's mark the same end is a death (the third asks).
    expect(decide({ deaths: 2, openedAt: opened })).toMatchObject({ action: "ask" });
  });
});

describe("keepOpenStale", () => {
  const tick = { paused: false, accountAt: iso(NOW - 60 * MIN) };
  it("refuses an open when the pause or the account state changed after the tick's read", () => {
    expect(keepOpenStale(tick, { ...tick })).toBeNull();
    expect(keepOpenStale(tick, { ...tick, paused: true })).not.toBeNull();
    expect(keepOpenStale(tick, { ...tick, accountAt: iso(NOW) })).not.toBeNull();
    expect(
      keepOpenStale({ paused: false, accountAt: null }, { paused: false, accountAt: iso(NOW) }),
    ).not.toBeNull();
  });
});
