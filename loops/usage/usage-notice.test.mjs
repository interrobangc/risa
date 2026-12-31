// The usage notice (RISA-1503, RISA-6314): usage-notice.ts noticeDue and tellUsage, the machine
// config's `usage.notice` check, an older release's pushed notice in the asks store, and the
// watchdog's step (tellUsageNotices) over temp readings with an injected hub and filer. Fictional
// accounts and folders.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAsk, listAsks, markRelayed, relayPlan } from "../attention/door.ts";
import { HubDown } from "../store/hub-db.ts";
import { machineProblems, noticeLinesOf } from "../config/machine.ts";
import { accountReadings, noticeDue, noticeKey, noticeText, tellUsage } from "./usage-notice.ts";
import { FIXTURE_CONFIG } from "../test-support/config-fixture.mjs";
import { testTempDir } from "../test-support/test-temp.mjs";
import { tellUsageNotices } from "../dispatch/watchdog-notices.ts";
import { isLateCard } from "../planning/door.ts";
import { whoIsLive } from "../sessions/coordinator-live.ts";

/** SESSIONS as facts are handed in. */
const withLive = (/** @type {any} */ facts) => ({ ...facts, live: whoIsLive(facts.sessions ?? []) });

const T = Date.parse("2026-11-20T10:00:00Z");
const HOUR = 3_600_000;
const RESET = T + 2 * HOUR;
const NEXT_RESET = RESET + 5 * HOUR;
const WEEK_RESET = T + 3 * 24 * HOUR;

/** One account's merged reading. */
const reading = (
  /** @type {string} */ account,
  /** @type {number | null} */ five,
  /** @type {number | null} */ week,
  fiveReset = RESET,
) => ({
  account,
  fiveHour: five == null ? null : { percent: five, resetsAt: fiveReset },
  weekly: week == null ? null : { percent: week, resetsAt: WEEK_RESET },
});

describe("noticeDue", () => {
  it("is empty with no setting", () => {
    expect(noticeDue([reading("galley", 99, 99)], null, [])).toEqual([]);
    expect(noticeDue([reading("galley", 99, 99)], undefined, [])).toEqual([]);
  });

  it("names an account at its five-hour line once, not again for that reset, and again after it", () => {
    const notice = { fiveHour: [90] };
    expect(noticeDue([reading("galley", 89.9, null)], notice, [])).toEqual([]);
    const due = noticeDue([reading("galley", 90, null), reading("bridge", 40, null)], notice, []);
    expect(due).toEqual([
      {
        account: "galley",
        window: "fiveHour",
        percent: 90,
        line: 90,
        resetsAt: new Date(RESET).toISOString(),
      },
    ]);
    const told = due.map(noticeKey);
    expect(told).toEqual([`galley:fiveHour:${new Date(RESET).toISOString()}:90`]);
    expect(noticeDue([reading("galley", 95, null)], notice, told)).toEqual([]);
    // A reset read a few seconds apart is the same window.
    expect(noticeDue([reading("galley", 96, null, RESET + 20_000)], notice, told)).toEqual([]);
    // The window rolled over: a new reset time tells again.
    const after = noticeDue([reading("galley", 91, null, NEXT_RESET)], notice, told);
    expect(after.map((n) => n.resetsAt)).toEqual([new Date(NEXT_RESET).toISOString()]);
  });

  it("treats the weekly window apart, each on its own line", () => {
    const told = [`galley:fiveHour:${new Date(RESET).toISOString()}`];
    expect(noticeDue([reading("galley", 95, 85)], { fiveHour: [90], weekly: [80] }, told)).toEqual([
      {
        account: "galley",
        window: "weekly",
        percent: 85,
        line: 80,
        resetsAt: new Date(WEEK_RESET).toISOString(),
      },
    ]);
    // A window the setting leaves out is off.
    expect(noticeDue([reading("galley", 95, 99)], { fiveHour: [99] }, [])).toEqual([]);
    // Told weekly: the five-hour still tells.
    const weekTold = [`galley:weekly:${new Date(WEEK_RESET).toISOString()}`];
    expect(
      noticeDue([reading("galley", 95, 99)], { fiveHour: [90], weekly: [80] }, weekTold).map((n) => n.window),
    ).toEqual(["fiveHour"]);
  });

  it("tells each line of a window once, and one that jumps past several for the highest alone", () => {
    const notice = { weekly: [90, 97] };
    const linesAt = (/** @type {number} */ percent, /** @type {string[]} */ told) => {
      const due = noticeDue([reading("galley", null, percent)], notice, told);
      told.push(...due.map(noticeKey));
      return due.map((n) => n.line);
    };
    /** @type {string[]} */ const told = [];
    expect([89, 91, 96, 97.5, 99].map((percent) => linesAt(percent, told))).toEqual([[], [90], [], [97], []]);
    /** @type {string[]} */ const jumped = [];
    expect([98, 98, 91].map((percent) => linesAt(percent, jumped))).toEqual([[97], [], []]);
  });

  it("takes an older release's key for the lowest line, and a line set higher since for a new one", () => {
    const old = [`galley:weekly:${new Date(WEEK_RESET).toISOString()}`];
    const due = (
      /** @type {number} */ percent,
      /** @type {number[]} */ weekly,
      /** @type {string[]} */ told,
    ) => noticeDue([reading("galley", null, percent)], { weekly }, told).map((n) => n.line);
    expect([due(91, [90, 97], old), due(98, [90, 97], old)]).toEqual([[], [97]]);
    expect(due(96, [95], [`${old[0]}:90`])).toEqual([95]);
  });

  it("skips a window with no reset time", () => {
    const r = { account: "galley", fiveHour: { percent: 99, resetsAt: null }, weekly: null };
    expect(noticeDue([r], { fiveHour: [90] }, [])).toEqual([]);
  });
});

describe("accountReadings", () => {
  it("merges each account's readings apart, named by NAMEOF", () => {
    const w = (/** @type {number} */ percent) => ({
      percent,
      resetsAt: new Date(RESET).toISOString(),
      at: new Date(T - 60_000).toISOString(),
    });
    const got = accountReadings(
      [
        { session: "a", windows: { fiveHour: w(70) } },
        { session: "b", windows: { fiveHour: w(93) }, account: "/fleet/.claude-bridge" },
        { session: "c", windows: { fiveHour: w(80) } },
      ],
      { now: T, staleMs: 15 * 60_000, nameOf: (a) => (a ? "bridge" : "galley") },
    );
    expect(got).toEqual([
      { account: "bridge", fiveHour: { percent: 93, resetsAt: RESET }, weekly: null },
      { account: "galley", fiveHour: { percent: 80, resetsAt: RESET }, weekly: null },
    ]);
  });
});

describe("tellUsage", () => {
  it("files each notice, then marks it, and stops at a failure", () => {
    const calls = /** @type {string[]} */ ([]);
    const due = noticeDue([reading("galley", 95, 85)], { fiveHour: [90], weekly: [80] }, []);
    const told = tellUsage(due, {
      file: (n) => calls.push(`file ${n.window}`),
      put: (n) => calls.push(`put ${n.window}`),
    });
    expect(told).toHaveLength(2);
    expect(calls).toEqual(["file fiveHour", "put fiveHour", "file weekly", "put weekly"]);
    expect(() =>
      tellUsage(due, {
        file: () => {},
        put: () => {
          throw new HubDown("no hub");
        },
      }),
    ).toThrow(HubDown);
  });

  it("says the account, the window, the percent, the line and the reset", () => {
    const [n] = noticeDue([reading("galley", 91.4, null)], { fiveHour: [90] }, []);
    expect(noticeText(n)).toBe(
      "Usage: galley is at 91% of its 5-hour window (your notice line 90%); it resets 2026-11-20 12:00Z.",
    );
  });
});

describe("the machine config's usage.notice", () => {
  it("accepts percents, and reads only the windows it names", () => {
    expect(machineProblems({ repos: [], usage: { notice: { fiveHour: 90, weekly: 75 } } })).toEqual([]);
    expect(noticeLinesOf({ usage: { notice: { weekly: 75 } } })).toEqual({ weekly: [75] });
    expect(noticeLinesOf({ usage: { notice: { weekly: [97, 90] } } })).toEqual({ weekly: [90, 97] });
    expect(noticeLinesOf({ usage: { drain: { fiveHour: 90 } } })).toBeNull();
    expect(noticeLinesOf(null)).toBeNull();
  });

  it("refuses a non-number and an unknown key", () => {
    expect(machineProblems({ repos: [], usage: { notice: { fiveHour: "90" } } })).toEqual([
      "usage.notice.fiveHour: must be a percent over 0, up to 100",
    ]);
    expect(machineProblems({ repos: [], usage: { notice: { daily: 50 } } })).toEqual([
      "usage.notice.daily: unknown key",
    ]);
    expect(machineProblems({ repos: [], usage: { notice: 90 } })).toEqual([
      'usage.notice: must be an object ({ "fiveHour": <percent>, "weekly": <percent> })',
    ]);
  });
});

describe("an older release's pushed notice in the asks store", () => {
  const file = (/** @type {string} */ dir) =>
    createAsk(dir, {
      kind: "report",
      notice: true,
      push: "go-between",
      session: "watchdog",
      topic: "usage",
      text: "Usage: galley is at 91% of its 5-hour window",
      now: T,
    });

  it("only a report is a notice", () => {
    const dir = testTempDir("usage-notice-asks-");
    expect(() =>
      createAsk(dir, {
        kind: "question",
        notice: true,
        topic: "usage",
        text: "Stop?",
        options: ["yes", "no"],
      }),
    ).toThrow(/only a report is a notice/);
  });

  it("the go-between is given it; relayed, it is dismissed", () => {
    const dir = testTempDir("usage-notice-asks-");
    const a = file(dir);
    const plan = relayPlan(listAsks(dir, { owed: isLateCard }), withLive({}), T + 60_000);
    expect(plan.questions.map((q) => [q.id, q.push])).toEqual([[a.id, false]]);
    expect(plan.reports).toEqual([]);
    const done = markRelayed(dir, a.id, { pushed: true, now: T + 120_000 });
    expect(done.doneAt).toBeTruthy();
    expect(done.pushedAt).toBeTruthy();
    expect(listAsks(dir, { owed: isLateCard })).toEqual([]);
  });
});

/** An in-memory hub serving records.put and records.list; DOWN makes it throw HubDown. */
function fakeHub() {
  /** @type {Map<string, any>} */
  const rows = new Map();
  /** @type {any[]} */
  const phone = [];
  const state = { down: false };
  const hub = (/** @type {string} */ op, /** @type {any} */ args) => {
    if (state.down) throw new HubDown("the hub is unreachable");
    if (op === "phone.file") return void phone.push(args);
    if (op === "records.put") return void rows.set(`${args.kind}\u0000${args.key}`, args.record);
    if (op === "records.list")
      return [...rows]
        .filter(([k]) => k.startsWith(`${args.kind}\u0000`))
        .map(([k, record]) => ({ key: k.split("\u0000")[1], record }))
        .sort((x, y) => x.key.localeCompare(y.key));
    throw new Error(`unexpected hub op ${op}`);
  };
  return { hub, rows, state, phone };
}

describe("the watchdog's usage notice (tellUsageNotices)", () => {
  /** A main checkout with one reading of the bridge account at PERCENT of its 5-hour window. */
  function fixture(/** @type {number} */ percent) {
    const main = testTempDir("usage-notice-main-");
    const usage = join(main, ".loops", ".usage");
    mkdirSync(usage, { recursive: true });
    writeFileSync(
      join(usage, "prd-engines.json"),
      JSON.stringify({
        session: "prd-engines",
        pid: 4242,
        at: new Date(T - 60_000).toISOString(),
        account: "/fleet/.claude-bridge",
        windows: {
          fiveHour: {
            percent,
            resetsAt: new Date(RESET).toISOString(),
            at: new Date(T - 60_000).toISOString(),
          },
        },
      }),
    );
    return { main, env: { HOME: main, RISA_USAGE_DIR: usage }, cache: testTempDir("usage-notice-cache-") };
  }
  const machine = {
    repos: [],
    accounts: [
      { name: "galley", dir: "/fleet/.claude-galley" },
      { name: "bridge", dir: "/fleet/.claude-bridge" },
    ],
    usage: { notice: { fiveHour: 90 } },
  };

  it("tells once across two ticks", async () => {
    const { main, env, cache } = fixture(92);
    const { hub, rows } = fakeHub();
    const filed = /** @type {string[]} */ ([]);
    const file = (/** @type {any} */ n) => filed.push(noticeText(n));
    const tick = (/** @type {number} */ now) =>
      tellUsageNotices(main, env, { machine, hub, dir: cache, file, now });
    expect((await tick(T))?.map((n) => n.account)).toEqual(["bridge"]);
    expect(await tick(T + 5 * 60_000)).toEqual([]);
    expect(filed).toHaveLength(1);
    expect(filed[0]).toMatch(/^Usage: bridge is at 92% of its 5-hour window/);
    expect([...rows.keys()]).toEqual([
      `usage-notice\u0000bridge:fiveHour:${new Date(RESET).toISOString()}:90`,
    ]);
  });

  it("files a phone notice on the hub and a plain report in the asks", async () => {
    const { main, env, cache } = fixture(95);
    const { hub, phone } = fakeHub();
    await tellUsageNotices(
      main,
      { ...env, RISA_CONFIG: FIXTURE_CONFIG },
      { machine, hub, dir: cache, now: T },
    );
    const [a] = listAsks(join(main, ".loops", ".asks"), { owed: isLateCard });
    expect(a).toMatchObject({ kind: "report", topic: "usage", session: "watchdog" });
    expect(a.notice).toBeFalsy();
    expect(phone).toMatchObject([{ kind: "usage", text: a.text, id: expect.stringContaining("bridge") }]);
  });

  it("is off with no setting, and a down hub tells nothing", async () => {
    const { main, env, cache } = fixture(99);
    const { hub, state } = fakeHub();
    const filed = /** @type {any[]} */ ([]);
    const file = (/** @type {any} */ n) => filed.push(n);
    expect(
      await tellUsageNotices(main, env, { machine: { repos: [] }, hub, dir: cache, file, now: T }),
    ).toBeNull();
    state.down = true;
    await expect(tellUsageNotices(main, env, { machine, hub, dir: cache, file, now: T })).rejects.toThrow(
      HubDown,
    );
    expect(filed).toEqual([]);
  });
});
