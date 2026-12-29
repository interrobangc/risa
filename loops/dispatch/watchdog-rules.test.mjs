// The watchdog's pure rules (dispatch/watchdog-rules.ts): the decision, the state and the
// limit reading. Nothing here reads the real .loops, sessions or usage readings.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { liveMainRefusal } from "./live-main.ts";
import { drainDecision } from "../scheduling/drain-rules.ts";
import { probeAllowed } from "../scheduling/drain-state.ts";
import {
  LEAVE_DOWN,
  RESTART_IT,
  backoffMs,
  capStep,
  decide,
  RESTART_GRACE_MS,
  limitedOf,
  nextState,
} from "./watchdog-rules.ts";
import { dropIntent, keepIntent, signalIntent } from "./marks.ts";
import { capTick } from "./watchdog-cap.ts";
import { DEAD_PID, MIN, NOW, iso } from "./watchdog-fixture.ts";
import { tempDir } from "../test-support/test-temp.mjs";

/** A healthy machine: booted yesterday, the dispatcher live, a live session, a watchdog running for a day. */
const facts = (over = {}) => ({
  now: NOW,
  bootAt: NOW - 24 * 60 * MIN,
  stayDown: null,
  downRecord: null,
  dispatcher: { lock: "live", pid: 4242, paused: null },
  intent: false,
  recover: { running: false, pid: null },
  sessions: [{ name: "prd-alpha", kind: "prd", managed: true, started: iso(NOW - 60 * MIN), live: true }],
  usage: { limited: false, why: "under the limits" },
  state: { since: NOW - 24 * 60 * MIN },
  ...over,
});
/** After a reboot five minutes ago: every session dead, the dispatcher's lock left behind. */
const rebooted = (over = {}) =>
  facts({
    bootAt: NOW - 5 * MIN,
    dispatcher: { lock: "stale", pid: DEAD_PID, paused: null },
    sessions: [
      { name: "prd-alpha", kind: "prd", managed: true, started: iso(NOW - 60 * MIN), live: false },
      { name: "plan-beta", kind: "plan", managed: false, started: iso(NOW - 50 * MIN), live: false },
    ],
    ...over,
  });

/** INTENT as the watchdog's facts give it. */
const keptAs = (intent) => ({
  intentWhy: intent.why,
  restartAt: intent.by === "--restart" ? intent.at : undefined,
});

describe("decide", () => {
  it("asks in this order: each answer stands over every one after it", () => {
    const restarts = [50, 30, 20].map((min) => NOW - min * MIN);
    const since = NOW - 24 * 60 * MIN;
    // Every reason at once; each step takes away the one that answered.
    const steps = [
      [{}, "nothing", /^stay-down: /],
      [{ stayDown: null }, "nothing", /^a recover is running/],
      [{ recover: { running: false, pid: null } }, "nothing", /^the dispatcher is paused/],
      [
        { dispatcher: { lock: "stale", pid: DEAD_PID, paused: null } },
        "nothing",
        /and no reboot since: left down$/,
      ],
      [{ downRecord: null }, "nothing", /^limited: /],
      [{ usage: { limited: false, why: "" } }, "nothing", /^backing off after 2 failed recovers/],
      [{ state: { since, restarts } }, "capped", /^3 restarts since /],
      [{ state: { since } }, "recover", /^the dispatcher's pid \d+ is gone; crashed: plan-beta$/],
      [
        { dispatcher: { lock: "none", pid: null, paused: null } },
        "recover",
        /^the dispatcher's kept intent to reopen/,
      ],
      [{ intent: false }, "recover", /^crashed: plan-beta$/],
      [{ sessions: [] }, "nothing", /^all healthy/],
    ];
    let f = rebooted({
      stayDown: { why: "night off" },
      recover: { running: true, pid: 777 },
      dispatcher: { lock: "stale", pid: DEAD_PID, paused: { why: "profiling" } },
      downRecord: { at: iso(NOW - MIN) },
      usage: { limited: true, why: "the 5-hour limit is at 99%" },
      state: { since, restarts, failures: 2, lastAttempt: NOW - 5 * MIN },
      intent: true,
    });
    for (const [less, action, reason] of steps) {
      f = { ...f, ...less };
      const d = decide(f);
      expect(d.reason).toMatch(reason);
      expect(d.action).toBe(action);
    }
  });

  it("recovers after a reboot that follows a down record", () => {
    const d = decide(
      facts({
        bootAt: NOW - 5 * MIN,
        downRecord: { at: iso(NOW - 30 * MIN) },
        dispatcher: { lock: "none", pid: null, paused: null },
        sessions: [],
      }),
    );
    expect(d).toMatchObject({ action: "recover", report: true });
    expect(d.reason).toMatch(/a reboot since pnpm prd down/);
  });

  it("leaves a down record alone until a reboot, whatever else is dead", () => {
    const d = decide(rebooted({ bootAt: NOW - 60 * MIN, downRecord: { at: iso(NOW - 30 * MIN) } }));
    expect(d.action).toBe("nothing");
    expect(d.reason).toMatch(/pnpm prd down at 2026-11-24 11:30Z and no reboot since: left down/);
  });

  it("recovers a crash: the dispatcher's lock with its pid gone, and a hand-opened session gone", () => {
    const d = decide(rebooted());
    expect(d.action).toBe("recover");
    expect(d.reason).toBe(`the dispatcher's pid ${DEAD_PID} is gone; crashed: plan-beta`);
  });

  it("recovers a hand-opened orchestrator that crashed with no reboot", () => {
    const d = decide(
      facts({
        sessions: [
          { name: "prd-gamma", kind: "prd", managed: false, started: iso(NOW - 20 * MIN), live: false },
        ],
      }),
    );
    expect(d).toMatchObject({ action: "recover", reason: "crashed: prd-gamma" });
  });

  it("recovers on a kept dispatcher intent with no dispatcher", () => {
    const d = decide(facts({ intent: true, dispatcher: { lock: "none", pid: null, paused: null } }));
    expect(d).toMatchObject({ action: "recover", reason: "the dispatcher's kept intent to reopen" });
  });

  it("a stray SIGTERM keeps an intent the next tick recovers; a stop request keeps none (RISA-3416)", () => {
    const ended = (intent) =>
      decide(
        facts({
          intent: intent !== null,
          intentWhy: intent?.why ?? null,
          dispatcher: { lock: "none", pid: null, paused: null },
        }),
      );
    const stray = signalIntent("SIGTERM", "", NOW);
    expect(ended(stray).action).toBe("recover");
    expect(ended(stray).reason).toContain("SIGTERM");
    const asked = signalIntent("SIGTERM", "--stop", NOW);
    expect(asked).toBeNull();
    expect(ended(asked)).toMatchObject({ action: "nothing", healthy: true });
    expect(signalIntent("SIGINT", "", NOW)).toBeNull();
    expect(signalIntent("SIGHUP", "", NOW)).not.toBeNull();
  });

  it("reopens a dispatcher a --restart stopped when its successor never started (RISA-4204)", () => {
    const kept = signalIntent("SIGTERM", "--restart", NOW - RESTART_GRACE_MS);
    expect(kept).not.toBeNull();
    const down = decide(
      facts({ dispatcher: { lock: "none", pid: null, paused: null }, intent: true, ...keptAs(kept) }),
    );
    expect(down.action).toBe("recover");
    expect(down.reason).toContain("--restart");
    expect(decide(facts({ intent: true, intentWhy: kept.why }))).toMatchObject({
      action: "nothing",
      healthy: true,
    });
  });

  it("runs no recover while a --restart's successor has its time to take the lock (RISA-5726)", () => {
    const during = (over = {}) =>
      decide(
        facts({
          intent: true,
          ...keptAs(signalIntent("SIGTERM", "--restart", NOW - 10_000)),
          dispatcher: { lock: "none", pid: null, paused: null },
          ...over,
        }),
      );
    expect(during()).toMatchObject({ action: "nothing" });
    // Not healthy: that would end an incident that still runs.
    expect(during().healthy).toBeUndefined();
    // A crash beside it waits too: its recover would restart the dispatcher a second time.
    const crashed = { name: "prd-gamma", kind: "prd", managed: false, started: iso(NOW - MIN), live: false };
    expect(during({ sessions: [crashed] }).action).toBe("nothing");
    // A successor that took the lock and died is down at once, as is one ended by a stray signal.
    expect(during({ dispatcher: { lock: "stale", pid: DEAD_PID, paused: null } }).action).toBe("recover");
    expect(during(keptAs(signalIntent("SIGTERM", "", NOW - 10_000))).action).toBe("recover");
    // A time that can't be read, or is still to come, holds nothing back.
    expect(during({ restartAt: "soon" }).action).toBe("recover");
    expect(during({ restartAt: iso(NOW + MIN) }).action).toBe("recover");
  });

  it("a deliberate stop drops an intent an earlier stray signal kept (RISA-3416)", () => {
    const main = tempDir("watchdog-intent-");
    mkdirSync(join(main, ".loops"), { recursive: true });
    const file = join(main, ".loops", ".dispatch-intent.json");
    keepIntent(main, signalIntent("SIGTERM", "", NOW));
    expect(existsSync(file)).toBe(true);
    dropIntent(main);
    expect(existsSync(file)).toBe(false);
    dropIntent(main);
  });

  it("leaves a clean dispatch --stop alone, its managed sessions too", () => {
    const d = decide(
      facts({
        dispatcher: { lock: "none", pid: null, paused: null },
        sessions: [
          { name: "prd-alpha", kind: "prd", managed: true, started: iso(NOW - 60 * MIN), live: false },
        ],
      }),
    );
    expect(d).toMatchObject({ action: "nothing", healthy: true });
    expect(d.reason).toBe("all healthy (the dispatcher isn't running)");
  });

  it("ignores ended sessions, other kinds, and records the last recover already saw", () => {
    const d = decide(
      facts({
        state: { since: NOW - 24 * 60 * MIN, lastSuccess: NOW - 30 * MIN },
        sessions: [
          {
            name: "prd-a",
            kind: "prd",
            started: iso(NOW - 90 * MIN),
            ended: iso(NOW - 10 * MIN),
            live: false,
          },
          { name: "backlog", kind: "backlog", started: iso(NOW - 20 * MIN), live: false },
          { name: "hotfix-b", kind: "hotfix", started: iso(NOW - 20 * MIN), live: false },
          { name: "recover", kind: "recovery", started: iso(NOW - 20 * MIN), live: false },
          { name: "plan-old", kind: "plan", started: iso(NOW - 40 * MIN), live: false },
        ],
      }),
    );
    expect(d).toMatchObject({ action: "nothing", healthy: true, reason: "all healthy" });
  });

  it("on its first run, takes older dead records as history", () => {
    const d = decide(
      facts({
        state: {},
        sessions: [{ name: "plan-old", kind: "plan", started: iso(NOW - 40 * MIN), live: false }],
      }),
    );
    expect(d).toMatchObject({ action: "nothing", healthy: true });
  });

  it("does nothing while paused, even after a reboot", () => {
    const d = decide(
      rebooted({ dispatcher: { lock: "stale", pid: DEAD_PID, paused: { why: "profiling" } } }),
    );
    expect(d).toMatchObject({ action: "nothing", reason: "the dispatcher is paused (profiling)" });
  });

  it("does nothing while stay-down, even after a reboot that follows its down record", () => {
    const d = decide(
      rebooted({
        downRecord: { at: iso(NOW - 30 * MIN) },
        stayDown: { at: iso(NOW - 30 * MIN), why: "night off" },
      }),
    );
    expect(d.action).toBe("nothing");
    expect(d.reason).toMatch(/^stay-down: pnpm prd down --stay \(night off\); pnpm prd recover by hand/);
  });

  it("does nothing while a recover runs", () => {
    expect(decide(rebooted({ recover: { running: true, pid: 777 } }))).toMatchObject({
      action: "nothing",
      reason: "a recover is running (pid 777)",
    });
  });

  it("does nothing while the reading says limited", () => {
    const d = decide(rebooted({ usage: { limited: true, why: "the 5-hour limit is at 99%" } }));
    expect(d).toMatchObject({ action: "nothing", reason: "limited: the 5-hour limit is at 99%" });
  });

  it("does nothing when all is healthy", () => {
    expect(decide(facts())).toMatchObject({ action: "nothing", healthy: true, reason: "all healthy" });
  });

  it("recovers a live dispatcher whose last tick is past the stale limit, stopping it first (RISA-1461)", () => {
    const live = (tickAge) => ({ lock: "live", pid: 4242, paused: null, tickAge });
    const d = decide(facts({ dispatcher: live(20 * 60) }));
    expect(d).toMatchObject({
      action: "recover",
      report: true,
      stop: 4242,
      reason: "the dispatcher's pid 4242 is alive but last ticked 20 min ago",
    });
    expect(decide(facts({ dispatcher: live(2 * 60) }))).toMatchObject({
      action: "nothing",
      healthy: true,
      reason: "all healthy",
    });
    expect(decide(facts({ dispatcher: live(null) }))).toMatchObject({ action: "nothing", healthy: true });
    expect(decide(facts()).stop).toBeUndefined(); // no lastTickAt at all
    // Its own limit; and the same back-off as a dead one.
    expect(decide(facts({ dispatcher: { ...live(5 * 60), staleS: 120 } })).action).toBe("recover");
    const failed = { since: NOW - 24 * 60 * MIN, failures: 1, lastAttempt: NOW - 5 * MIN };
    expect(decide(facts({ dispatcher: live(20 * 60), state: failed })).reason).toMatch(
      /^backing off after 1 failed recover, until 2026-11-24 12:05Z \(the dispatcher's pid 4242 is alive but last ticked 20 min ago\)/,
    );
  });

  it("backs off after failures, up to 30 minutes, and reports only the first of an incident", () => {
    expect([1, 2, 3, 4, 9].map((n) => backoffMs(n) / MIN)).toEqual([10, 20, 30, 30, 30]);
    const failed = (failures, agoMin) => ({
      since: NOW - 24 * 60 * MIN,
      failures,
      lastAttempt: NOW - agoMin * MIN,
      incident: { since: NOW - 60 * MIN, reported: true },
    });
    const early = decide(rebooted({ state: failed(1, 5) }));
    expect(early.action).toBe("nothing");
    expect(early.reason).toMatch(
      /^backing off after 1 failed recover, until 2026-11-24 12:05Z \(the dispatcher's/,
    );
    expect(decide(rebooted({ state: failed(1, 10) }))).toMatchObject({ action: "recover", report: false });
    expect(decide(rebooted({ state: failed(5, 29) })).reason).toMatch(
      /after 5 failed recovers, until 2026-11-24 12:01Z/,
    );
    expect(decide(rebooted({ state: failed(5, 30) }))).toMatchObject({ action: "recover", report: false });
  });
});

describe("nextState", () => {
  const rec = { action: "recover", reason: "x", report: true };
  it("counts failures into one reported incident, and a success or a healthy tick ends it", () => {
    let s = nextState({}, rec, 1, NOW);
    expect(s).toEqual({
      since: NOW,
      lastAttempt: NOW,
      failures: 1,
      incident: { since: NOW, reported: true },
      restarts: ["2026-11-24T12:00:00Z"],
      lastFailed: [],
    });
    s = nextState(s, { ...rec, report: false }, 1, NOW + 10 * MIN);
    expect(s).toMatchObject({
      failures: 2,
      lastAttempt: NOW + 10 * MIN,
      incident: { since: NOW, reported: true },
    });
    expect(nextState(s, rec, 0, NOW + 30 * MIN)).toMatchObject({
      failures: 0,
      incident: null,
      lastSuccess: NOW + 30 * MIN,
    });
    expect(
      nextState(s, { action: "nothing", reason: "all healthy", healthy: true }, null, NOW),
    ).toMatchObject({
      failures: 0,
      incident: null,
    });
    expect(nextState(s, { action: "nothing", reason: "paused" }, null, NOW)).toMatchObject({ failures: 2 });
  });
  it("takes recover's 75 (another one runs) as neither", () => {
    const s = { since: 1, failures: 1, lastAttempt: 5, incident: { since: 5, reported: true } };
    expect(nextState(s, rec, 75, NOW)).toEqual(s);
  });
});

describe("the restart cap", () => {
  const rec = { action: "recover", reason: "x", report: true };
  const restartsAt = (...agoMin) => ({
    since: NOW - 24 * 60 * MIN,
    restarts: agoMin.map((m) => iso(NOW - m * MIN)),
  });

  it("caps at three restarts within 60 minutes; three spread wider recover", () => {
    expect(decide(rebooted({ state: restartsAt(50, 30, 10) })).action).toBe("capped");
    expect(decide(rebooted({ state: restartsAt(70, 30, 10) })).action).toBe("recover");
  });

  it("counts a failed recover as a restart, not one another recover ran, and prunes old ones", () => {
    let s = nextState(restartsAt(65, 20), rec, 1, NOW);
    expect(s.restarts.map(Date.parse)).toEqual([NOW - 20 * MIN, NOW]);
    expect(nextState(s, rec, 75, NOW + MIN).restarts).toEqual(s.restarts);
    s = nextState(s, { action: "nothing", reason: "paused" }, null, NOW + 45 * MIN);
    expect(s.restarts.map(Date.parse)).toEqual([NOW]);
  });

  it("a dispatcher seen running clears the ask, never the restarts: a flapping one still reaches the cap", () => {
    const running = { action: "nothing", reason: "all healthy", healthy: true };
    let s = { since: NOW - 24 * 60 * MIN, capAsk: "a7" };
    let t = NOW - 40 * MIN;
    for (let i = 0; i < 3; i++) {
      // dies, restarted, seen running
      expect(decide(rebooted({ now: t, state: s })).action).toBe("recover");
      s = nextState(s, rec, 0, t);
      s = nextState(s, running, null, t + 5 * MIN, { running: true });
      expect(s.capAsk).toBeNull();
      t += 15 * MIN;
    }
    expect(s.restarts).toHaveLength(3);
    expect(decide(rebooted({ now: t, state: s })).action).toBe("capped");
  });

  it("files one ask, reads its answer: Restart it recovers with a clear window, Leave it down nothing", () => {
    const filed = [];
    let answer = null;
    const asker = {
      file: (text, options) => (filed.push({ text, options }), `a${filed.length}`),
      answer: () => answer,
    };
    const tick = (state) => capStep(state, { project: "alpha", now: NOW, asker });
    const first = tick(restartsAt(50, 30, 10));
    expect(first.recover).toBe(false);
    expect(first.state.capAsk).toBe("a1");
    expect(filed[0].options).toEqual([RESTART_IT, LEAVE_DOWN]);
    expect(filed[0].text).toContain("alpha");
    const second = tick(first.state);
    expect(filed).toHaveLength(1);
    expect(second.recover).toBe(false);

    answer = LEAVE_DOWN;
    const left = tick(second.state);
    expect(left.recover).toBe(false);
    expect(tick(left.state)).toMatchObject({ recover: false, lines: [] });

    answer = RESTART_IT;
    const restart = tick(left.state);
    expect(restart.recover).toBe(true);
    expect(restart.state).toMatchObject({ restarts: [], capAsk: null });
    expect(filed).toHaveLength(1);
    expect(decide(rebooted({ state: nextState(restart.state, rec, 0, NOW) })).action).toBe("recover");
  });
  it("main's sequence with the dispatcher live: a capped tick keeps its ask, files once, then acts on the answer", async () => {
    const filed = [];
    let answer = null;
    const asker = {
      file: (text, options) => (filed.push({ text, options }), `a${filed.length}`),
      answer: () => answer,
    };
    // decide -> capTick (main's own) -> nextState(running: true), as main runs a tick
    const tick = async (state) => {
      const d = decide(rebooted({ state }));
      const c = await capTick(state, d, { project: "alpha", now: NOW, asker: () => asker });
      const code = c.act.action === "recover" ? 0 : null;
      return { d: c.act, state: nextState(c.state, c.act, code, NOW, { running: true }) };
    };
    let t = await tick(restartsAt(50, 30, 10));
    expect(t.d.action).toBe("capped");
    expect(t.state.capAsk).toBe("a1");
    t = await tick(t.state);
    expect(filed).toHaveLength(1);
    expect(t.state.capAsk).toBe("a1");
    answer = RESTART_IT;
    t = await tick(t.state);
    expect(t.d.action).toBe("recover");
    expect(t.state.capAsk).toBeNull();
    expect(t.state.restarts.map(Date.parse)).toEqual([NOW]);
    expect(filed).toHaveLength(1);
  });
});

describe("limitedOf", () => {
  const u = (over) => ({
    known: true,
    fiveHour: null,
    sevenDay: null,
    spend: null,
    overage: false,
    stalled: [],
    resetsAt: null,
    ...over,
  });
  const drainOf = (usage, opts = {}) =>
    drainDecision(usage, { drain: 85, stop: 98, now: NOW, staleMs: 15 * MIN, timeZone: "UTC", ...opts });
  const win = (percent, resetsAt = NOW + 60 * MIN) => ({ percent, resetsAt, at: NOW });

  it("is limited at the stop line, on overage, or with a session stalled, in the drain's words", () => {
    expect(limitedOf(drainOf(u({ fiveHour: win(98.2) })))).toEqual({
      limited: true,
      why: "5h 98.2%, at or over the stop line 98% (until 13:00)",
    });
    expect(limitedOf(drainOf(u({ sevenDay: win(100), overage: true }))).why).toMatch(/^over the plan limit/);
    expect(
      limitedOf(
        drainOf(u({ stalled: [{ session: "prd-a", at: NOW, error: "rate_limit", resetsAt: NOW + MIN }] })),
      ).why,
    ).toMatch(/^stopped on a limit: prd-a/);
  });

  it("isn't limited draining, below the lines, with no reading, or with the watch off", () => {
    expect(limitedOf(drainOf(u({ fiveHour: win(90) }))).limited).toBe(false);
    expect(limitedOf(drainOf(u({ known: false })))).toMatchObject({ limited: false });
    expect(limitedOf(drainOf(u({ fiveHour: win(99) }), { off: true })).limited).toBe(false);
    expect(limitedOf(null)).toEqual({ limited: false, why: "no reading" });
  });

  it("agrees with the drain on every reading: limited exactly when nothing may open a claude (B-786)", () => {
    const stall = { session: "prd-a", at: NOW, error: "limited", resetsAt: NOW + MIN };
    const readings = [
      u({}),
      u({ known: false }),
      u({ fiveHour: win(84) }),
      u({ fiveHour: win(85) }),
      u({ sevenDay: win(97.9) }),
      u({ sevenDay: win(98) }),
      u({ fiveHour: win(100), overage: true }),
      u({ stalled: [stall], resetsAt: NOW + MIN }),
      u({ fiveHour: win(50), stalled: [stall] }),
    ];
    for (const r of readings)
      for (const opts of [{}, { stop: 90, drain: 80 }, { off: true }]) {
        const d = drainOf(r, opts);
        expect(limitedOf(d)).toEqual({ limited: d.state === "limited" && !probeAllowed(d), why: d.why });
        expect(limitedOf(d).limited).toBe(d.state === "limited");
      }
  });
});

describe("liveMainRefusal (RISA-4205)", () => {
  const tmp = tempDir("live-main-");
  const fixture = join(tmp, "repo");
  const live = join(tmp, "..", "live-checkout");
  it("under a test, refuses a main outside the run's temp folder and passes one inside it", () => {
    for (const env of [{ VITEST: "true" }, { RISA_TEST_HOME: "/h" }]) {
      expect(liveMainRefusal("dispatch", live, env, tmp)).toMatch(
        /^dispatch: refusing to act on .*live-checkout under a test: it is a real checkout.*RISA-4205/,
      );
      expect(liveMainRefusal("dispatch", fixture, env, tmp)).toBeNull();
    }
  });
  it("outside a test refuses nothing", () => {
    expect(liveMainRefusal("watchdog", live, {}, tmp)).toBeNull();
  });
});
