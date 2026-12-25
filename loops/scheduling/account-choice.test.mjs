// Which account a swap moves to and a slice opens on (account-choice.ts), over made-up accounts and
// readings; a start's and a lane's are in account-headroom.test.mjs and loops/dispatch/step-lanes.test.mjs.
import { describe, expect, it } from "vitest";
import {
  SWAP_PERCENT,
  autoSwapDecision,
  autoSwapState,
  sliceAccount,
  swapDue,
  swapPercent,
  swapTarget,
  usableTarget,
} from "./account-choice.ts";

const ACCOUNTS = [
  { name: "main", dir: "~/.claude" },
  { name: "work", dir: "/acct/work" },
];

describe("a headless slice's account (RISA-2733)", () => {
  it("is its orchestrator's: the record's account, else the chosen folder's; none unlisted", () => {
    const env = { HOME: "/h" };
    const at = (/** @type {any} */ prd, /** @type {string | undefined} */ dir) =>
      sliceAccount({ accounts: ACCOUNTS, prd, dir, env })?.name ?? null;
    expect(at({ account: "work", configDir: "/h/.claude" }, "/h/.claude")).toBe("work");
    expect(at({ account: "gone" }, "/h/.claude")).toBe("main");
    expect(at(null, "/acct/work/")).toBe("work");
    // The folder given decides: a record's configDir is configDirFor's to read, not this one's.
    expect(at({ configDir: "/acct/work" }, "/h/.claude")).toBe("main");
    expect([at(null, undefined), at(null, "/acct/other")]).toEqual([null, null]);
    expect(sliceAccount({ accounts: [], prd: { account: "work" }, env })).toBeNull();
  });
});

describe("the swap's target", () => {
  const NOW = Date.parse("2026-11-28T10:00:00Z");
  const three = [...ACCOUNTS, { name: "spare", dir: "/acct/spare" }];
  const at = (/** @type {number} */ percent, resetsAt = NOW + 3_600_000) => ({
    fiveHour: { percent, resetsAt, at: NOW },
    sevenDay: null,
  });

  it("takes a named account, refusing the current one and one not listed", () => {
    expect(swapTarget(ACCOUNTS, ACCOUNTS[0], {}, { name: "work", now: NOW })).toEqual({
      account: ACCOUNTS[1],
    });
    expect(swapTarget(ACCOUNTS, ACCOUNTS[0], {}, { name: "main", now: NOW })).toEqual({
      error: "main is already the current account",
    });
    expect(swapTarget(ACCOUNTS, ACCOUNTS[0], {}, { name: "gone", now: NOW })).toEqual({
      error: "no account named gone (main, work)",
    });
    expect(swapTarget([], null, {}, { name: "work", now: NOW })).toHaveProperty("error");
  });

  it("with no name takes the other account with the lowest reading, one with none counting as usable", () => {
    const readings = { main: at(99), work: at(60), spare: null };
    expect(swapTarget(three, three[0], readings, { now: NOW })).toEqual({ account: three[2] });
    // Known readings: the lowest; a window past its reset no longer counts.
    const known = { main: at(99), work: at(60), spare: at(80) };
    expect(swapTarget(three, three[0], known, { now: NOW })).toEqual({ account: three[1] });
    const reset = { main: at(99), work: at(60), spare: at(80, NOW - 1) };
    expect(swapTarget(three, three[0], reset, { now: NOW })).toEqual({ account: three[2] });
    // Never the current one, however low.
    expect(swapTarget(three, three[1], known, { now: NOW })).toEqual({ account: three[2] });
  });
});

describe("the automatic swap", () => {
  const NOW = Date.parse("2026-11-28T10:00:00Z");
  const HOUR = 3_600_000;
  const five = (/** @type {number} */ percent, resetsAt = NOW + HOUR) => ({
    fiveHour: { percent, resetsAt, at: NOW },
    sevenDay: null,
  });
  const facts = (/** @type {any} */ main, /** @type {any} */ work, state = null) => ({
    accounts: ACCOUNTS,
    current: ACCOUNTS[0],
    drains: { main: { usage: main, line: 95 }, work: { usage: work, line: 95 } },
    state,
    now: NOW,
    swapLine: SWAP_PERCENT,
  });

  it("swaps at 99% on the 5-hour or weekly window with a usable backup; not at 98%, or with the backup at its line", () => {
    expect(SWAP_PERCENT).toBe(99);
    expect(swapPercent({})).toBe(99);
    expect(swapPercent({ RISA_USAGE_SWAP: "97" })).toBe(97);
    expect(swapPercent({ RISA_USAGE_SWAP: "x" })).toBe(99);
    expect(autoSwapDecision(facts(five(98), null))).toBeNull();
    // An unknown backup is usable.
    expect(autoSwapDecision(facts(five(99), null))).toEqual({
      swap: ACCOUNTS[1],
      from: "main",
      why: "main's 5h window at 99%, at or over the swap line 99% (automatic)",
      window: "5h",
      percent: 99,
      resetsAt: NOW + HOUR,
    });
    const weekly = { fiveHour: null, sevenDay: { percent: 99.4, resetsAt: NOW + 24 * HOUR, at: NOW } };
    expect(autoSwapDecision(facts(weekly, five(10)))).toMatchObject({ window: "7d", percent: 99 });
    // The backup at its own drain line: not usable.
    expect(autoSwapDecision(facts(five(99), five(95)))).toBeNull();
    expect(autoSwapDecision(facts(five(99), five(94)))).toMatchObject({ swap: ACCOUNTS[1] });
    // A window past its reset no longer counts.
    expect(autoSwapDecision(facts(five(99, NOW - 1), null))).toBeNull();
    // Without two accounts: none.
    expect(autoSwapDecision({ ...facts(five(99), null), accounts: [ACCOUNTS[0]] })).toBeNull();
  });

  it("leaves a logged-out account for one with room, and stays with none (RISA-4277)", () => {
    const out = (/** @type {string[]} */ ...names) => ({
      ...facts(five(10), five(20)),
      loggedOut: new Set(names),
    });
    expect(autoSwapDecision(out())).toBeNull();
    expect(autoSwapDecision(out("main"))).toMatchObject({
      swap: ACCOUNTS[1],
      why: "main is logged out (automatic)",
      loggedOut: true,
      resetsAt: null,
    });
    expect(autoSwapDecision(out("main", "work"))).toBeNull();
  });

  it("never moves back to an account an automatic swap left before its reset; past it, it may", () => {
    // work is current: an automatic swap left main, its reset an hour ahead.
    const left = { account: "work", from: "main", auto: true, resetsAt: new Date(NOW + HOUR).toISOString() };
    const onWork = (/** @type {any} */ state) => ({
      ...facts(null, five(99), state),
      current: ACCOUNTS[1],
    });
    expect(autoSwapDecision(onWork(left))).toBeNull();
    expect(usableTarget(onWork(left))).toBeNull();
    const past = { ...left, resetsAt: new Date(NOW - 1).toISOString() };
    expect(autoSwapDecision(onWork(past))).toMatchObject({ swap: ACCOUNTS[0] });
    // A swap by hand holds nothing back.
    expect(autoSwapDecision(onWork({ ...left, auto: false }))).toMatchObject({ swap: ACCOUNTS[0] });
  });

  it("never moves to a backup last read near its limit, until that window resets (RISA-5155)", () => {
    const lastAt = (/** @type {number} */ percent, resetsAt = NOW + HOUR) => ({
      windows: [{ percent, resetsAt }],
      limitedUntil: null,
    });
    // Work has no fresh reading: it counts at its last figure, as a start's pick has it.
    const f = facts(five(99), null);
    expect(autoSwapDecision({ ...f, lasts: { work: lastAt(99) } })).toBeNull();
    expect(usableTarget({ ...f, lasts: { work: lastAt(99) } })).toBeNull();
    expect(autoSwapDecision({ ...f, lasts: { work: lastAt(99, NOW - 1) } })).toMatchObject({
      swap: ACCOUNTS[1],
    });
    expect(usableTarget({ ...f, lasts: { work: lastAt(60) } })).toEqual(ACCOUNTS[1]);
    // A fresh reading under the line stands over an older last figure.
    expect(usableTarget({ ...facts(five(99), five(40)), lasts: { work: lastAt(99) } })).toEqual(ACCOUNTS[1]);
    // Another machine's record of its last figure counts the same.
    const recordOf = (/** @type {number} */ resetsAt) => ({
      "mill-b": /** @type {any} */ ({
        v: 1,
        machine: "mill-b",
        at: new Date(NOW).toISOString(),
        accounts: [
          {
            name: "work",
            fiveHour: null,
            sevenDay: null,
            resetsAt: null,
            stalled: false,
            last: {
              windows: [{ percent: 99, resetsAt: new Date(resetsAt).toISOString() }],
              limitedUntil: null,
            },
          },
        ],
      }),
    });
    expect(autoSwapDecision({ ...f, fleet: recordOf(NOW + HOUR) })).toBeNull();
    expect(autoSwapDecision({ ...f, fleet: recordOf(NOW - 1) })).toMatchObject({ swap: ACCOUNTS[1] });
  });

  it("says a swap is due whether or not a target is usable here, so the fleet's records are read first", () => {
    const lasts = { work: { windows: [{ percent: 99, resetsAt: NOW + HOUR }], limitedUntil: null } };
    const stuck = { ...facts(five(99), null), lasts };
    // No target by this machine's last figure: no decision, yet due.
    expect(autoSwapDecision(stuck)).toBeNull();
    expect(swapDue(stuck)).toMatchObject({ over: [{ label: "5h" }], stalls: [] });
    // Under the line, past its reset, or with one account: not due.
    expect(swapDue(facts(five(50), null))).toBeNull();
    expect(swapDue(facts(five(99, NOW - 1), null))).toBeNull();
    expect(swapDue({ ...stuck, accounts: [ACCOUNTS[0]] })).toBeNull();
  });

  it("a swap by hand with no name weighs an unread account at its last figure (RISA-5155)", () => {
    const three = [...ACCOUNTS, { name: "spare", dir: "/acct/spare" }];
    const readings = { spare: five(50) };
    const lasts = { work: { windows: [{ percent: 80, resetsAt: NOW + HOUR }], limitedUntil: null } };
    expect(swapTarget(three, three[0], readings, { now: NOW })).toEqual({ account: three[1] });
    expect(swapTarget(three, three[0], readings, { now: NOW, lasts })).toEqual({ account: three[2] });
    // Its window reset: unused again.
    const reset = { work: { windows: [{ percent: 80, resetsAt: NOW - 1 }], limitedUntil: null } };
    expect(swapTarget(three, three[0], readings, { now: NOW, lasts: reset })).toEqual({ account: three[1] });
  });

  it("never moves to a backup with a rate-limit stall holding, whatever its percent (RISA-1153)", () => {
    const stalled = (/** @type {string} */ error) => ({
      ...five(10),
      stalled: [{ session: "prd-w", at: NOW, error, resetsAt: NOW + HOUR }],
    });
    expect(usableTarget(facts(five(99), stalled("rate_limit")))).toBeNull();
    expect(autoSwapDecision(facts(five(99), stalled("rate_limit")))).toBeNull();
    // A swap's own mark is no limit.
    expect(usableTarget(facts(five(99), stalled("swap")))).toEqual(ACCOUNTS[1]);
  });

  it("keeps every unexpired exclusion in `left`, dropping an expired one and the new account (RISA-1154)", () => {
    const d = /** @type {NonNullable<ReturnType<typeof autoSwapDecision>>} */ (
      autoSwapDecision(facts(five(99), null))
    );
    const iso = (/** @type {number} */ t) => new Date(t).toISOString();
    expect(autoSwapState(null, d, NOW)).toEqual({
      account: "work",
      from: "main",
      at: iso(NOW),
      why: d.why,
      auto: true,
      resetsAt: iso(NOW + HOUR),
      left: { main: iso(NOW + HOUR) },
    });
    const prior = {
      account: "main",
      left: { spare: iso(NOW + 2 * HOUR), gone: iso(NOW - 1), work: iso(NOW + HOUR) },
      // The older form: from and resetsAt with auto, still read.
      from: "old",
      auto: true,
      resetsAt: iso(NOW + 3 * HOUR),
    };
    expect(autoSwapState(prior, d, NOW).left).toEqual({
      spare: iso(NOW + 2 * HOUR),
      old: iso(NOW + 3 * HOUR),
      main: iso(NOW + HOUR),
    });
    // No reset known: nothing held back for the old account.
    expect(autoSwapState(null, { ...d, resetsAt: null }, NOW)).toMatchObject({ resetsAt: null, left: {} });
  });

  it("three accounts A to B to C, A's reading stale: no swap back to A before its reset", () => {
    const A = { name: "a", dir: "/acct/a" };
    const B = { name: "b", dir: "/acct/b" };
    const C = { name: "c", dir: "/acct/c" };
    const abc = [A, B, C];
    const at99 = five(99);
    const drains = (/** @type {Record<string, any>} */ u) =>
      Object.fromEntries(abc.map((x) => [x.name, { usage: u[x.name] ?? null, line: 95 }]));
    // A at 99%: to B (C full), A left until its reset.
    const first = /** @type {any} */ (
      autoSwapDecision({
        accounts: abc,
        current: A,
        drains: drains({ a: at99, c: five(96) }),
        state: null,
        now: NOW,
        swapLine: 99,
      })
    );
    expect(first.swap).toEqual(B);
    const onB = autoSwapState(null, first, NOW);
    // B at 99%, A's reading stale (unknown), C now low: to C; A still held back.
    const later = NOW + 10 * 60_000;
    const second = /** @type {any} */ (
      autoSwapDecision({
        accounts: abc,
        current: B,
        drains: drains({ b: five(99), c: five(10) }),
        state: onB,
        now: later,
        swapLine: 99,
      })
    );
    expect(second.swap).toEqual(C);
    const onC = autoSwapState(onB, second, later);
    expect(Object.keys(onC.left ?? {}).sort()).toEqual(["a", "b"]);
    // C at 99%, A unknown: no swap back to A (nor B) before their resets.
    const third = { accounts: abc, current: C, drains: drains({ c: five(99) }), state: onC, swapLine: 99 };
    expect(autoSwapDecision({ ...third, now: later + 60_000 })).toBeNull();
    // Past A's reset (and B's): it may.
    expect(
      autoSwapDecision({ ...third, now: NOW + HOUR + 1, drains: drains({ c: five(99, NOW + 2 * HOUR) }) }),
    ).toMatchObject({
      swap: A,
    });
  });
});
