// The drain (drain-core.ts): the decision at the lines, the limited tick's actions and the
// landing test, pure; the pick holding starts, plans and reopens; and commands/new.sh refusing a
// slice worktree while draining, against a throwaway repo with the stub stack hook and
// fake pnpm, lsof and nvm. Every reading here is made up; nothing reads the real .loops.
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { pick } from "../dispatch/dispatch-pick.ts";
import {
  configuredLines,
  drainLineFor,
  drainSettings,
  planLabel,
  planOf,
  readAllowance,
  sessionDrains,
  swapGraceMs,
} from "./drain-facts.ts";
import {
  SWAP_GRACE_MIN,
  drainDecision,
  isLanding,
  landingUnder,
  limitActions,
  sessionAccount,
  stalledSessions,
  swapActions,
} from "./drain-rules.ts";
import { END_WAIT_MS, SWAP_ERROR, drainHolds, probeAllowed } from "./drain-state.ts";
import { readState } from "../dispatch/state.ts";
import { resumeDecision } from "../dispatch/resume-decision.ts";
import { resumePrep } from "../dispatch/step-calls-fixture.ts";
import { REOPEN_MS, markSwapEnded, swapDeps, swapReopenStep } from "../dispatch/swap-reopen.ts";
import { accountReading, markStalled, readReadings } from "../usage/door.ts";
import { stubHookConfig } from "../test-support/config-fixture.mjs";
import { copyLoopsFolders, loopsCopyFilter } from "../test-support/test-loops-files.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { tempDir, removeTemp } from "../test-support/test-temp.mjs";

const HERE = new URL("..", import.meta.url).pathname;
/** The default account's READINGS merged. */
const mergeReadings = (readings, opts) => accountReading(readings, null, opts).usage;
const NOW = Date.parse("2026-11-22T12:00:00Z");
const MIN = 60_000;
const STALE = 15 * MIN;
const iso = (ms) => new Date(ms).toISOString();
/** One line for both windows (drainDecision's `drain` and `stop`, with no per-window `lines`). */
const lines = { drain: 95, stop: 98 };

/** The merged usage of one session's reading, read just now. */
const usageOf = (windows, extra = {}) =>
  mergeReadings(
    [
      {
        session: "prd-a",
        windows: Object.fromEntries(
          Object.entries(windows).map(([k, w]) => [
            k,
            { at: iso(NOW - MIN), resetsAt: iso(NOW + 60 * MIN), ...w },
          ]),
        ),
        ...extra,
      },
    ],
    { now: NOW, staleMs: STALE },
  );
const decide = (usage, opts = {}) => drainDecision(usage, { ...lines, now: NOW, staleMs: STALE, ...opts });

describe("the drain decision", () => {
  it("is normal under 95%, draining from 95%, limited from 98%, on the 5-hour or the weekly window", () => {
    for (const w of ["fiveHour", "sevenDay"]) {
      expect(decide(usageOf({ [w]: { percent: 94.9 } })).state).toBe("normal");
      expect(decide(usageOf({ [w]: { percent: 95 } })).state).toBe("draining");
      expect(decide(usageOf({ [w]: { percent: 97.9 } })).state).toBe("draining");
      expect(decide(usageOf({ [w]: { percent: 98 } })).state).toBe("limited");
    }
    const d = decide(usageOf({ fiveHour: { percent: 40 }, sevenDay: { percent: 96 } }));
    expect(d).toMatchObject({ state: "draining", resetsAt: NOW + 60 * MIN, unknown: false });
    expect(d.why).toMatch(/^7d 96%, at or over the drain line 95% \(until \d\d:\d\d\)$/);
  });

  it("with a usable backup the stop line drains, not limits; overage still limits", () => {
    expect(decide(usageOf({ fiveHour: { percent: 98 } }), { backup: true }).state).toBe("draining");
    expect(decide(usageOf({ fiveHour: { percent: 98 } }), { backup: true }).why).toContain(
      "a backup account usable",
    );
    expect(decide(usageOf({ fiveHour: { percent: 98 } })).state).toBe("limited");
    expect(decide(usageOf({ fiveHour: { percent: 100 } }), { backup: true }).state).toBe("limited");
    expect(decide(usageOf({ sevenDay: { percent: 99 } }), { backup: true }).state).toBe("draining");
  });

  it("the spend window never drains: only the plan's", () => {
    expect(decide(usageOf({ spend: { percent: 99 } })).state).toBe("normal");
  });

  it("overage (a plan window at 100%) is limited, whatever the stop line", () => {
    const d = decide(usageOf({ fiveHour: { percent: 100 } }), { stop: 120, drain: 85 });
    expect(d.state).toBe("limited");
    expect(d.why).toMatch(/^over the plan limit \(5h 100%\): extra usage/);
  });

  it("takes the reset of the latest window over the line", () => {
    const d = decide(
      usageOf({
        fiveHour: { percent: 99, resetsAt: iso(NOW + 30 * MIN) },
        sevenDay: { percent: 98, resetsAt: iso(NOW + 3 * 60 * MIN) },
      }),
    );
    expect(d).toMatchObject({ state: "limited", resetsAt: NOW + 3 * 60 * MIN });
    expect(d.why).toContain("5h 99%, 7d 98%, at or over the stop line 98%");
  });

  it("a session stopped on a limit is limited until its reset, with no current reading", () => {
    const stalled = (resetsAt) =>
      mergeReadings(
        [{ session: "prd-b", windows: {}, stalled: { at: iso(NOW - 5 * MIN), error: "limited", resetsAt } }],
        {
          now: NOW,
          staleMs: STALE,
        },
      );
    const d = decide(stalled(iso(NOW + 20 * MIN)));
    expect(d).toMatchObject({ state: "limited", resetsAt: NOW + 20 * MIN });
    expect(d.why).toMatch(/^stopped on a limit: prd-b/);
    expect(decide(stalled(iso(NOW - MIN))).state).toBe("normal");
  });

  it("RISA_USAGE_DRAIN, RISA_USAGE_STOP and RISA_USAGE_WATCH=off", () => {
    expect(drainSettings({})).toEqual({
      drain: 98,
      stop: 99.5,
      lines: { drain: { fiveHour: 98, weekly: 99 }, stop: { fiveHour: 99.5, weekly: 99.5 } },
      off: false,
      line: null,
    });
    expect(drainSettings({ RISA_USAGE_DRAIN: "70", RISA_USAGE_STOP: "95" })).toEqual({
      drain: 70,
      stop: 95,
      lines: { drain: { fiveHour: 70, weekly: 70 }, stop: { fiveHour: 95, weekly: 95 } },
      off: false,
      line: "RISA_USAGE_DRAIN: drain line 70%",
    });
    expect(drainSettings({ RISA_USAGE_DRAIN: "nope", RISA_USAGE_STOP: "-1" })).toMatchObject({
      drain: 98,
      stop: 99.5,
    });
    // A drain line over the stop line drains at the stop line.
    expect(drainSettings({ RISA_USAGE_DRAIN: "99.8" }).lines.drain).toEqual({ fiveHour: 99.5, weekly: 99.5 });
    expect(drainSettings({ RISA_USAGE_STOP: "98.5" }).lines.drain).toEqual({ fiveHour: 98, weekly: 98.5 });
    const off = drainSettings({ RISA_USAGE_WATCH: "off" });
    expect(decide(usageOf({ fiveHour: { percent: 100 } }), off)).toMatchObject({
      state: "normal",
      unknown: false,
    });
    expect(decide(usageOf({ fiveHour: { percent: 75 } }), { drain: 70, stop: 95 }).state).toBe("draining");
  });

  it("unknown (none, or stale) doesn't drain, and asks for a report only with a session live past the stale age", () => {
    const none = mergeReadings([], { now: NOW, staleMs: STALE });
    const stale = mergeReadings(
      [
        {
          session: "x",
          windows: { fiveHour: { percent: 99, at: iso(NOW - 20 * MIN), resetsAt: iso(NOW + MIN) } },
        },
      ],
      { now: NOW, staleMs: STALE },
    );
    for (const u of [none, stale]) {
      expect(decide(u, { sessions: [{ live: true, startedMs: NOW - 20 * MIN }] })).toMatchObject({
        state: "normal",
        unknown: true,
      });
      // Just started: its first reading comes after its first API response.
      expect(decide(u, { sessions: [{ live: true, startedMs: NOW - MIN }] }).unknown).toBe(false);
      expect(decide(u, { sessions: [{ live: false, startedMs: NOW - 60 * MIN }] }).unknown).toBe(false);
      expect(decide(u).why).toMatch(/^usage unknown/);
    }
  });

  it("allows no probe while limited", () => {
    expect(probeAllowed(decide(usageOf({ fiveHour: { percent: 99 } })))).toBe(false);
    expect(probeAllowed(decide(usageOf({ fiveHour: { percent: 90 } })))).toBe(true);
  });
});

describe("the pick while draining or limited", () => {
  const facts = (state, extra = {}) => ({
    rows: [
      { topic: "a", state: "planned", waiting: 1 },
      { topic: "p", state: "to-write", waiting: 3 },
      { topic: "d", state: "running" },
    ],
    worktrees: [{ name: "d", branch: "prd/d" }],
    sessions: [{ name: "prd-d", live: false, managed: true }],
    now: NOW,
    drain: { state, why: "5h 90%, at or over the drain line 85% (until 13:00)" },
    ...extra,
  });

  it("normal: the dead session is reopened, then a start and a plan may follow", () => {
    expect(pick(facts("normal")).action).toBe("reopen");
    expect(
      pick({ ...facts("normal"), sessions: [{ name: "prd-d", live: true, managed: true }] }).action,
    ).toBe("start");
  });

  for (const state of ["draining", "limited"])
    it(`${state}: no start, no plan, no reopen, and no reopen ask; each says why`, () => {
      const p = pick(facts(state));
      expect(p.action).toBe("none");
      expect(p.why).toBe(`usage is ${state}: 5h 90%, at or over the drain line 85% (until 13:00)`);
      const why = Object.fromEntries(p.reasons.map((r) => [r.topic, r.why]));
      expect(why.a).toBe(
        `no start while usage is ${state}: 5h 90%, at or over the drain line 85% (until 13:00)`,
      );
      expect(why.p).toMatch(new RegExp(`^no plan while usage is ${state}`));
      expect(why.d).toMatch(new RegExp(`^its orchestrator died; not reopened while usage is ${state}`));
      // Past the reopen limit there is no ask either.
      expect(pick(facts(state, { reopens: { "prd-d": 5 } })).action).toBe("none");
    });

  it("a pause still wins", () => {
    expect(pick({ ...facts("draining"), paused: true }).why).toBe("the dispatcher is paused");
  });
});

describe("the allowance (dispatch --allow): one topic past the drain line", () => {
  const facts = (percent, allow, extra = {}) => {
    const d = decide(usageOf({ fiveHour: { percent } }), { allow });
    return {
      rows: [
        { topic: "a", state: "planned", waiting: 1 },
        { topic: "b", state: "planned", waiting: 1 },
        { topic: "p", state: "to-write", waiting: 3 },
      ],
      now: NOW,
      drain: { state: d.state, why: d.why, allow: d.allow ?? null },
      ...extra,
    };
  };

  it("at 96% the allowed topic starts and another doesn't; the drain says so", () => {
    const d = decide(usageOf({ fiveHour: { percent: 96 } }), { allow: "b" });
    expect(d.state).toBe("draining");
    expect(d.allow).toBe("b");
    expect(d.why).toContain("b is allowed past it");
    expect(drainHolds(d, "b")).toBe(false);
    expect(drainHolds(d, "a")).toBe(true);
    const p = pick(facts(96, "b"));
    expect(p.action).toBe("start");
    expect(p.topic).toBe("b");
    const why = Object.fromEntries(p.reasons.map((r) => [r.topic, r.why]));
    expect(why.a).toMatch(/^no start while usage is draining/);
    expect(why.p).toMatch(/^no plan while usage is draining/);
    // Without it, nothing starts.
    expect(pick(facts(96, null)).action).toBe("none");
  });

  it("at 96% the allowed topic is planned, and its dead orchestrator reopened", () => {
    const planned = pick(facts(96, "p"));
    expect(planned.action).toBe("plan");
    expect(planned.topic).toBe("p");
    const dead = {
      rows: [{ topic: "d", state: "running" }],
      worktrees: [{ name: "d", branch: "prd/d" }],
      sessions: [{ name: "prd-d", live: false, managed: true }],
    };
    expect(pick(facts(96, "d", dead)).action).toBe("reopen");
    expect(pick(facts(96, "a", dead)).action).toBe("none");
  });

  it("at 98% neither starts: the allowance ends at the stop", () => {
    const d = decide(usageOf({ fiveHour: { percent: 98 } }), { allow: "b" });
    expect(d.state).toBe("limited");
    expect(d.why).toContain("the allowance for b ends here");
    expect(drainHolds(d, "b")).toBe(true);
    expect(drainHolds(d, "a")).toBe(true);
    const p = pick(facts(98, "b"));
    expect(p.action).toBe("none");
    const why = Object.fromEntries(p.reasons.map((r) => [r.topic, r.why]));
    expect(why.a).toMatch(/^no start while usage is limited/);
    expect(why.b).toMatch(/^no start while usage is limited/);
  });

  it("under the line it changes nothing, and never holds", () => {
    const d = decide(usageOf({ fiveHour: { percent: 50 } }), { allow: "b" });
    expect(d.state).toBe("normal");
    expect(drainHolds(d, "a")).toBe(false);
    expect(pick(facts(50, "b")).topic).toBe("a");
  });

  it("the resume of the allowed topic's session goes ahead while draining; another waits", () => {
    const base = {
      marks: [],
      sessions: [
        { name: "prd-a", live: false, managed: true },
        { name: "prd-b", live: false, managed: true },
      ],
      worktrees: [
        { name: "a", branch: "prd/a" },
        { name: "b", branch: "prd/b" },
      ],
      claimed: {
        "prd-a": { at: NOW - MIN, since: NOW - 60 * MIN, pid: 1, error: "limited" },
        "prd-b": { at: NOW - MIN, since: NOW - 60 * MIN, pid: 2, error: "limited" },
      },
      now: NOW,
    };
    const d = decide(usageOf({ fiveHour: { percent: 96 } }), { allow: "b" });
    const r = resumeDecision({ ...base, drain: d });
    expect(r.waits).toContainEqual({ session: "prd-a", why: "usage is draining" });
    expect(r.waits.map((w) => w.session)).not.toContain("prd-b");
    expect(r.acts.map((a) => a.session)).toContain("prd-b");
  });

  it("reads a stored topic; none, an empty or a bad one is no allowance", () => {
    const dir = tempDir("drain-allow-");
    try {
      const f = join(dir, ".drain-allow");
      expect(readAllowance(f)).toBe(null);
      expect(readAllowance(null)).toBe(null);
      writeFileSync(f, "fixes-tooling\n");
      expect(readAllowance(f)).toBe("fixes-tooling");
      writeFileSync(f, "a b\n");
      expect(readAllowance(f)).toBe(null);
      writeFileSync(f, "");
      expect(readAllowance(f)).toBe(null);
    } finally {
      removeTemp(dir);
    }
  });
});

describe("a session in a landing", () => {
  const table = (rows) => new Map(rows.map(([pid, ppid, args]) => [pid, { ppid, args }]));

  it("is one with landing/land.sh, or `prd land`, among its descendants", () => {
    expect(isLanding("bash /repo/loops/land.sh prd/x -m done")).toBe(true);
    expect(isLanding("land.sh prd/x")).toBe(true);
    expect(isLanding("bash /repo/loops/prd.sh land prd/x")).toBe(true);
    expect(isLanding("node /pnpm.cjs prd land prd/x")).toBe(true);
    expect(isLanding("bash /repo/loops/prd.sh check --quick")).toBe(false);
    expect(isLanding("grep land.sh notes")).toBe(false);
    const t = table([
      [100, 1, "claude"],
      [101, 100, "zsh -c pnpm prd land prd/x"],
      [102, 101, "bash /r/loops/land.sh prd/x"],
      [200, 1, "claude"],
      [201, 200, "bash /r/loops/prd.sh check"],
    ]);
    expect(landingUnder(100, t)).toBe(true);
    expect(landingUnder(200, t)).toBe(false);
    // A landing journal's pid under it counts too, whatever it runs.
    expect(landingUnder(200, t, new Set([201]))).toBe(true);
    expect(landingUnder(100, table([[100, 1, "claude"]]))).toBe(false);
  });
});

describe("the limited tick's actions", () => {
  const limited = {
    state: /** @type {const} */ ("limited"),
    resetsAt: NOW + MIN,
    why: "5h 99%",
    unknown: false,
  };
  const sessions = [
    { name: "prd-a", pid: 11, live: true, managed: true },
    { name: "prd-b", pid: 12, live: true, managed: true },
    { name: "backlog", pid: 13, live: true, managed: true, kind: "backlog" },
    { name: "hotfix-h", pid: 14, live: true, managed: false },
    { name: "prd-dead", pid: 15, live: false, managed: true },
    { name: "mine", pid: 16, live: true, managed: false },
  ];

  it("ends each live managed prd session but one in a landing, and reports the hand-opened and backlog ones once", () => {
    const a = limitActions({ sessions, landing: new Set(["prd-b"]), stalls: {}, drain: limited, now: NOW });
    expect(a).toEqual([
      { type: "end", session: "prd-a", pid: 11 },
      { type: "wait", session: "prd-b", why: "it runs a landing: ended once that finishes" },
      expect.objectContaining({ type: "report", sessions: ["backlog", "hotfix-h", "mine"] }),
    ]);
    expect(a[2].text).toContain(
      "never ends one opened by hand, or a backlog or inbox session: backlog, hotfix-h, mine are still live",
    );
    const hands = limitActions({
      sessions: sessions.filter((s) => s.name !== "backlog"),
      landing: new Set(),
      stalls: {},
      drain: limited,
      now: NOW,
    });
    expect(hands.find((x) => x.type === "report").text).toContain(
      "never ends one opened by hand: hotfix-h, mine are still live",
    );
    const again = limitActions({
      sessions,
      landing: new Set(),
      stalls: {},
      reported: ["backlog", "hotfix-h", "mine"],
      drain: limited,
      now: NOW,
    });
    expect(again.some((x) => x.type === "report")).toBe(false);
    // Its landing over, the session is ended.
    expect(again.find((x) => x.session === "prd-b")).toEqual({ type: "end", session: "prd-b", pid: 12 });
  });

  it("waits a sent TERM out, then KILLs; a mark for an older pid is no mark", () => {
    const one = [sessions[0]];
    const mark = (at, pid = 11, error = "limited") => ({ "prd-a": { at: iso(at), pid, error } });
    const act = (stalls) =>
      limitActions({ sessions: one, landing: new Set(), stalls, drain: limited, now: NOW });
    expect(act(mark(NOW - 1000))).toEqual([
      { type: "wait", session: "prd-a", why: "sent TERM; waiting for it to end" },
    ]);
    expect(act(mark(NOW - END_WAIT_MS))).toEqual([{ type: "kill", session: "prd-a", pid: 11 }]);
    expect(act(mark(NOW - END_WAIT_MS, 99))).toEqual([{ type: "end", session: "prd-a", pid: 11 }]);
    expect(act(mark(NOW - END_WAIT_MS, 11, "rate_limit"))).toEqual([
      { type: "end", session: "prd-a", pid: 11 },
    ]);
    // A swap's mark on an old-account session it ended (RISA-1147) is its own too: no second end.
    expect(act(mark(NOW - END_WAIT_MS, 11, SWAP_ERROR))).toEqual([
      { type: "kill", session: "prd-a", pid: 11 },
    ]);
  });

  it("sessionDrains: an account with a usable backup drains at the stop line; another account is limited", () => {
    const at = (account, percent) => ({
      session: `s-${account}`,
      account,
      windows: { fiveHour: { percent, at: iso(NOW - MIN), resetsAt: iso(NOW + 60 * MIN) } },
    });
    const readings = [at("/acct/a", 99), at("/acct/b", 99)];
    const d = sessionDrains(readings, ["s-/acct/a", "s-/acct/b"], {
      ...lines,
      now: NOW,
      staleMs: STALE,
      backup: (a) => a === "/acct/a",
    });
    expect(d["s-/acct/a"].state).toBe("draining");
    expect(d["s-/acct/b"].state).toBe("limited");
  });

  it("does nothing unless limited", () => {
    for (const state of ["normal", "draining"])
      expect(
        limitActions({ sessions, landing: new Set(), stalls: {}, drain: { ...limited, state }, now: NOW }),
      ).toEqual([]);
  });
});

describe("the account swap's actions", () => {
  // Fictional folders: the backup account's, and the main one as Claude Code's default (null).
  const BACKUP = "/acct/backup";
  const GRACE = SWAP_GRACE_MIN * MIN;
  const swap = { account: "backup", from: "main", at: iso(NOW - 5 * MIN) };
  const past = NOW - 5 * MIN + GRACE;
  const live = (name, pid, extra = {}) => ({ name, pid, live: true, managed: true, ...extra });
  const reading = (session, pid, account) => ({ session, pid, windows: {}, ...(account ? { account } : {}) });
  const sessions = [
    live("prd-a", 11, { kind: "prd" }),
    live("plan-b", 12, { kind: "plan" }),
    live("backlog", 13, { kind: "backlog" }),
    live("inbox", 14, { kind: "inbox" }),
    live("hotfix-h", 15, { managed: false, kind: "hotfix" }),
  ];
  // Every session's live pid wrote its reading on the old account (main: no `account`).
  const onOld = sessions.map((s) => reading(s.name, s.pid, null));
  const act = (over = {}) =>
    swapActions({ sessions, readings: onOld, current: BACKUP, swap, now: NOW, graceMs: GRACE, ...over });

  it("holds while an orchestrator and a planner are on the old account; past the grace ends both, one in a landing waits", () => {
    const within = act();
    expect(within.holding).toBe(true);
    expect(within.held).toEqual(["prd-a", "plan-b"]);
    expect(within.why).toMatch(
      /^the account swap to backup: prd-a, plan-b still on main \(ended at .* unless handed off first\)$/,
    );
    expect(within.actions).toEqual([]);
    const after = act({ now: past, landing: new Set(["plan-b"]) });
    expect(after.holding).toBe(true);
    expect(after.why).toContain("past the 15m grace: ended");
    expect(after.actions.filter((a) => a.type !== "report")).toEqual([
      { type: "end", session: "prd-a", pid: 11 },
      { type: "wait", session: "plan-b", why: "it runs a landing: ended once that finishes" },
    ]);
    expect(after.old["prd-a"]).toBeNull();
  });

  it("names the backlog, inbox and hand-opened ones in one report per swap, never ends them", () => {
    const a = act({ now: past });
    const reports = a.actions.filter((x) => x.type === "report");
    expect(reports).toEqual([expect.objectContaining({ sessions: ["backlog", "hotfix-h", "inbox"] })]);
    expect(reports[0].text).toContain("backlog, hotfix-h, inbox are still on main past the 15m grace");
    expect(
      a.actions.some((x) => x.type !== "report" && ["backlog", "inbox", "hotfix-h"].includes(x.session)),
    ).toBe(false);
    const next = act({ now: past + MIN, reported: ["backlog", "hotfix-h", "inbox"] });
    expect(next.actions.some((x) => x.type === "report")).toBe(false);
  });

  it("waits a sent TERM out, then KILLs (its own swap mark only)", () => {
    const mark = (at, error = SWAP_ERROR) => ({ "prd-a": { at: iso(at), pid: 11, error } });
    const one = (stalls, now = past) => act({ sessions: [sessions[0]], now, stalls }).actions;
    expect(one(mark(past - 1000))).toEqual([
      { type: "wait", session: "prd-a", why: "sent TERM; waiting for it to end" },
    ]);
    expect(one(mark(past - END_WAIT_MS))).toEqual([{ type: "kill", session: "prd-a", pid: 11 }]);
    expect(one(mark(past - END_WAIT_MS, "limited"))).toEqual([{ type: "end", session: "prd-a", pid: 11 }]);
  });

  it("every session on the current account: nothing, and no hold", () => {
    const a = act({ now: past, readings: sessions.map((s) => reading(s.name, s.pid, BACKUP)) });
    expect(a).toMatchObject({ holding: false, why: "", actions: [] });
  });

  it("a session pinned to the old account's folder, its reading naming it, past the grace: no end and no hold", () => {
    const a = act({ now: past, sessions: [sessions[0]], expected: { "prd-a": null } });
    expect(a).toMatchObject({ holding: false, held: [], actions: [] });
    // Unpinned (its expected account the current one): ended.
    expect(act({ now: past, sessions: [sessions[0]] }).actions).toEqual([
      { type: "end", session: "prd-a", pid: 11 },
    ]);
  });

  it("a reading with no account while the current account is the default folder is not on the old account", () => {
    const back = { account: "main", from: "backup", at: swap.at };
    const a = act({ now: past, current: null, swap: back });
    expect(a).toMatchObject({ holding: false, actions: [] });
    // The same readings from the backup's side: all on the old account.
    const b = act({
      now: past,
      current: null,
      swap: back,
      readings: sessions.map((s) => reading(s.name, s.pid, BACKUP)),
    });
    expect(b.held).toEqual(["prd-a", "plan-b"]);
    expect(b.old["prd-a"]).toBe(BACKUP);
  });

  it("a reopened orchestrator (a new pid) whose reading is its older pid's, on the old account: no end and no hold", () => {
    const a = act({
      now: past,
      sessions: [live("prd-a", 21, { kind: "prd" })],
      readings: [reading("prd-a", 11, null)],
    });
    expect(a).toMatchObject({ holding: false, actions: [] });
  });

  it("a session with no reading while the current account is the backup: no end", () => {
    const a = act({ now: past, sessions: [live("prd-a", 11, { kind: "prd" })], readings: [] });
    expect(a).toMatchObject({ holding: false, actions: [] });
  });

  it("the grace: RISA_SWAP_GRACE_MIN, else 15 minutes", () => {
    expect(swapGraceMs({})).toBe(15 * MIN);
    expect(swapGraceMs({ RISA_SWAP_GRACE_MIN: "2" })).toBe(2 * MIN);
    expect(swapGraceMs({ RISA_SWAP_GRACE_MIN: "no" })).toBe(15 * MIN);
  });
});

describe("the drain line follows the account's plan", () => {
  const tmp = tempDir("risa-drain-plan-");
  afterAll(() => removeTemp(tmp));
  afterEach(() => vi.unstubAllEnvs());
  /** A made-up Claude config folder whose .claude.json holds OAUTH (none: no file). */
  const account = (name, oauth) => {
    const dir = join(tmp, name);
    mkdirSync(dir, { recursive: true });
    if (oauth !== undefined)
      writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: oauth }));
    return dir;
  };

  it("drainLineFor: the lower drain line, the same on every plan (RISA-1402)", () => {
    for (const key of ["default_claude_max_20x", "default_claude_max_5x", "claude_pro", "claude_team", ""])
      expect(drainLineFor({ key, label: key })).toBe(98);
    expect(drainLineFor(null)).toBe(98);
    expect(drainLineFor(null, { RISA_USAGE_DRAIN: "90" })).toBe(90);
  });

  it("planOf reads the account's .claude.json: the tier, else the organization type; null when missing", () => {
    const env = {};
    expect(
      planOf(
        account("max5", {
          organizationRateLimitTier: "default_claude_max_5x",
          organizationType: "claude_max",
        }),
        env,
      ),
    ).toEqual({ key: "default_claude_max_5x", label: "Max 5x" });
    expect(planOf(account("max20", { organizationRateLimitTier: "default_claude_max_20x" }), env)).toEqual({
      key: "default_claude_max_20x",
      label: "Max 20x",
    });
    expect(planOf(account("pro", { organizationType: "claude_pro" }), env)).toEqual({
      key: "claude_pro",
      label: "Pro",
    });
    expect(planOf(account("team", { organizationType: "claude_team" }), env)).toEqual({
      key: "claude_team",
      label: "Team",
    });
    // A tier with no PLAN_LABELS entry is named from its key, which stays raw (RISA-1656).
    expect(planOf(account("ultra", { organizationRateLimitTier: "default_claude_ultra" }), env)).toEqual({
      key: "default_claude_ultra",
      label: "Ultra",
    });
    expect(planOf(account("none"), env)).toBeNull();
    expect(planOf(account("blank", {}), env)).toBeNull();
    writeFileSync(join(account("bad"), ".claude.json"), "{ not json");
    expect(planOf(join(tmp, "bad"), env)).toBeNull();
  });

  it("planLabel: a known key keeps its label; any other is named from the key (RISA-1656)", () => {
    expect(planLabel("default_claude_max_20x")).toBe("Max 20x");
    expect(planLabel("default_claude_max_5x")).toBe("Max 5x");
    expect(planLabel("claude_pro")).toBe("Pro");
    expect(planLabel("default_claude_ultra")).toBe("Ultra");
    expect(planLabel("claude_team")).toBe("Team");
    expect(planLabel("default_claude_max_40x")).toBe("Max 40x");
    expect(planLabel("default_claude_")).toBe("default_claude_");
  });

  it("the default account, as null or as the ~/.claude folder, reads ~/.claude.json", () => {
    const home = join(tmp, "home");
    mkdirSync(join(home, ".claude"), { recursive: true });
    // A file in ~/.claude itself would be another account's: never read.
    writeFileSync(
      join(home, ".claude", ".claude.json"),
      JSON.stringify({ oauthAccount: { organizationType: "claude_pro" } }),
    );
    writeFileSync(
      join(home, ".claude.json"),
      JSON.stringify({ oauthAccount: { organizationRateLimitTier: "default_claude_max_20x" } }),
    );
    vi.stubEnv("HOME", home);
    const env = { HOME: home, CLAUDE_CONFIG_DIR: join(tmp, "max5") };
    const max20 = { key: "default_claude_max_20x", label: "Max 20x" };
    expect(planOf(null, env)).toEqual(max20);
    expect(planOf(join(home, ".claude"), env)).toEqual(max20);
    expect(planOf(join(home, ".claude/"), env)).toEqual(max20);
    expect(planOf("~/.claude", env)).toEqual(max20);
  });

  it("the default account's .claude.json is the given HOME's, never the machine's (RISA-1388)", () => {
    const home = join(tmp, "given-home");
    mkdirSync(home, { recursive: true });
    const env = { HOME: home };
    // Nothing there: null, whatever the machine's own ~/.claude.json holds.
    expect(planOf("~/.claude", env)).toBeNull();
    expect(planOf(null, env)).toBeNull();
    writeFileSync(
      join(home, ".claude.json"),
      JSON.stringify({ oauthAccount: { organizationType: "claude_fictional" } }),
    );
    const fictional = { key: "claude_fictional", label: "Fictional" };
    expect(planOf("~/.claude", env)).toEqual(fictional);
    expect(planOf(null, env)).toEqual(fictional);
    // An account folder outside the default still reads its own.
    expect(planOf(account("pro", { organizationType: "claude_pro" }), env)).toEqual({
      key: "claude_pro",
      label: "Pro",
    });
  });

  it("drainSettings: the same lines on every plan; the why names the window's own line", () => {
    const max5 = { key: "default_claude_max_5x", label: "Max 5x" };
    const pro = { key: "claude_pro", label: "Pro" };
    for (const plan of [max5, pro, null])
      expect(drainSettings({}, plan)).toMatchObject({ drain: 98, stop: 99.5, line: null });
    const d = decide(usageOf({ fiveHour: { percent: 98.2 } }), drainSettings({}, max5));
    expect(d.why).toMatch(/^5h 98.2%, at or over the drain line 98% \(until \d\d:\d\d\)$/);
    expect(decide(usageOf({ sevenDay: { percent: 98.5 } }), drainSettings({}, max5)).why).toBe(
      "under the drain line",
    );
  });

  it("sessionDrains: two accounts at 98.5% on the weekly and the 5-hour window, each on its own window's line", () => {
    const [A, B] = ["/tmp/fictional-claude-max20", "/tmp/fictional-claude-max5"];
    const plans = {
      [A]: { key: "default_claude_max_20x", label: "Max 20x" },
      [B]: { key: "default_claude_max_5x", label: "Max 5x" },
    };
    const at = (session, acct, window) => ({
      session,
      account: acct,
      windows: { [window]: { percent: 98.5, at: iso(NOW - MIN), resetsAt: iso(NOW + 60 * MIN) } },
    });
    const d = sessionDrains([at("prd-a", A, "sevenDay"), at("prd-b", B, "fiveHour")], ["prd-a", "prd-b"], {
      ...drainSettings({}),
      now: NOW,
      staleMs: STALE,
      env: {},
      planOf: (a) => plans[a] ?? null,
    });
    expect(d["prd-a"]).toMatchObject({ state: "normal", why: "under the drain line" });
    expect(d["prd-b"].state).toBe("draining");
    expect(d["prd-b"].why).toMatch(/^5h 98.5%, at or over the drain line 98% /);
  });
});

describe("the lines per window, from the machine config, read at each call (RISA-1402)", () => {
  const tmp = tempDir("risa-drain-lines-");
  afterAll(() => removeTemp(tmp));
  const settings = (/** @type {Record<string, string>} */ env = {}) => drainSettings(env);
  const at = (/** @type {Record<string, string>} */ env, window, percent) =>
    decide(usageOf({ [window]: { percent } }), settings(env)).state;

  it("with no config: the 5-hour window drains from 98%, the weekly from 99%, either stops at 99.5%", () => {
    expect(at({}, "fiveHour", 97.9)).toBe("normal");
    expect(at({}, "fiveHour", 98)).toBe("draining");
    expect(at({}, "sevenDay", 98.9)).toBe("normal");
    expect(at({}, "sevenDay", 99)).toBe("draining");
    expect(at({}, "fiveHour", 99.4)).toBe("draining");
    for (const w of ["fiveHour", "sevenDay"]) expect(at({}, w, 99.5)).toBe("limited");
    const d = decide(usageOf({ fiveHour: { percent: 99.5 } }), settings());
    expect(d.why).toMatch(/^5h 99\.5%, at or over the stop line 99\.5% /);
  });

  it("the machine config's keys move each line; the env overrides them; an edit is read at the next call", () => {
    const file = join(tmp, "machine.json");
    const env = { RISA_MACHINE_CONFIG: file };
    const write = (usage) => writeFileSync(file, JSON.stringify({ repos: [], usage }));
    write({ drain: { fiveHour: 90, weekly: 95 }, stop: { fiveHour: 96, weekly: 97 } });
    expect(configuredLines(env)).toEqual({
      drain: { fiveHour: 90, weekly: 95 },
      stop: { fiveHour: 96, weekly: 97 },
    });
    expect(at(env, "fiveHour", 89.9)).toBe("normal");
    expect(at(env, "fiveHour", 90)).toBe("draining");
    expect(at(env, "sevenDay", 94.9)).toBe("normal");
    expect(at(env, "sevenDay", 95)).toBe("draining");
    expect(at(env, "fiveHour", 96)).toBe("limited");
    expect(at(env, "sevenDay", 96)).toBe("draining");
    expect(at(env, "sevenDay", 97)).toBe("limited");
    expect(settings(env).line).toBe("machine config: drain lines 5h 90%, 7d 95%");
    const both = decide(usageOf({ fiveHour: { percent: 96 }, sevenDay: { percent: 97 } }), settings(env));
    expect(both.why).toContain("at or over the stop lines 5h 96%, 7d 97%");
    // The env wins, for both windows.
    expect(at({ ...env, RISA_USAGE_DRAIN: "80" }, "fiveHour", 80)).toBe("draining");
    expect(at({ ...env, RISA_USAGE_DRAIN: "80" }, "sevenDay", 80)).toBe("draining");
    expect(at({ ...env, RISA_USAGE_STOP: "99" }, "fiveHour", 98)).toBe("draining");
    expect(at({ ...env, RISA_USAGE_STOP: "99" }, "sevenDay", 98.9)).toBe("draining");
    expect(at({ ...env, RISA_USAGE_STOP: "99" }, "sevenDay", 99)).toBe("limited");
    // An edit counts at the next call, with nothing restarted.
    write({ drain: { fiveHour: 70 } });
    expect(at(env, "fiveHour", 75)).toBe("draining");
    expect(at(env, "sevenDay", 98.9)).toBe("normal");
    expect(drainLineFor(null, env)).toBe(70);
    // A config that doesn't load: the defaults (machine.ts check names its problems).
    write({ drain: { fiveHour: 120 } });
    expect(configuredLines(env)).toEqual(configuredLines({}));
    expect(at(env, "fiveHour", 97.9)).toBe("normal");
  });
});

describe("each session on its own account", () => {
  // Two made-up Claude config folders: each reading names the one its session's claude used.
  const A = "/tmp/fictional-claude-a";
  const B = "/tmp/fictional-claude-b";
  const reading = (session, account, percent) => ({
    session,
    ...(account ? { account } : {}),
    windows: { fiveHour: { percent, at: iso(NOW - MIN), resetsAt: iso(NOW + 60 * MIN) } },
  });
  const opts = { ...lines, now: NOW, staleMs: STALE };

  it("two sessions on two config folders, one over the drain line and one under: only the one over drains", () => {
    const readings = [reading("prd-a", A, 96), reading("prd-b", B, 40)];
    const d = sessionDrains(readings, ["prd-a", "prd-b"], opts);
    expect(d["prd-a"].state).toBe("draining");
    expect(d["prd-a"].why).toContain("5h 96%");
    expect(d["prd-b"].state).toBe("normal");
    // Whichever account the dispatcher itself is on.
    for (const account of [A, B, null])
      expect(
        Object.values(sessionDrains(readings, ["prd-a", "prd-b"], { ...opts, account })).map((x) => x.state),
      ).toEqual(["draining", "normal"]);
  });

  it("a session with no reading takes the dispatcher's account; one without `account` is the default's", () => {
    const readings = [reading("prd-a", A, 99), reading("prd-d", null, 10)];
    expect(sessionDrains(readings, ["prd-new"], { ...opts, account: A })["prd-new"].state).toBe("limited");
    expect(sessionDrains(readings, ["prd-new"], { ...opts, account: B })["prd-new"].state).toBe("normal");
    expect(sessionDrains(readings, ["prd-d"], { ...opts, account: A })["prd-d"].state).toBe("normal");
  });

  it("a dispatcher on account A ends a default-account session: its mark carries null, and A's sessions stay normal", () => {
    const dir = tempDir("risa-drain-account-");
    try {
      writeFileSync(join(dir, "prd-d.json"), JSON.stringify(reading("prd-d", null, 99)));
      writeFileSync(join(dir, "prd-a.json"), JSON.stringify(reading("prd-a", A, 40)));
      const before = readReadings(dir);
      expect(sessionAccount(before, "prd-d", A)).toBe(null);
      expect(sessionAccount(before, "prd-a", A)).toBe(A);
      expect(sessionAccount(before, "prd-new", A)).toBe(A);
      // As the dispatcher's limited tick marks it.
      markStalled(dir, "prd-d", {
        error: "limited",
        resetsAt: NOW + 60 * MIN,
        pid: 11,
        now: NOW,
        account: sessionAccount(before, "prd-d", A),
      });
      const after = readReadings(dir);
      expect(after.find((r) => r.session === "prd-d").account).toBeUndefined();
      const d = sessionDrains(after, ["prd-d", "prd-a"], { ...opts, account: A });
      expect(d["prd-d"].state).toBe("limited");
      expect(d["prd-a"].state).toBe("normal");
    } finally {
      removeTemp(dir);
    }
  });

  it("a session ended on its own limited account isn't reopened until its reset; then the resume takes it", () => {
    const dir = tempDir("risa-drain-resume-");
    try {
      // prd-b on account B at 99%; the dispatcher on A, which is under the line.
      writeFileSync(join(dir, "prd-b.json"), JSON.stringify(reading("prd-b", B, 99)));
      const live = [{ name: "prd-b", pid: 21, live: true, managed: true }];
      const normal = { state: /** @type {const} */ ("normal"), resetsAt: null, why: "", unknown: false };
      // Tick 1: its own drain is limited, so it is ended and marked (as drainStep does).
      const drains = sessionDrains(readReadings(dir), ["prd-b"], { ...opts, account: A });
      expect(drains["prd-b"].state).toBe("limited");
      expect(
        limitActions({ sessions: live, landing: new Set(), stalls: {}, drain: normal, drains, now: NOW }),
      ).toEqual([{ type: "end", session: "prd-b", pid: 21 }]);
      markStalled(dir, "prd-b", {
        error: "limited",
        resetsAt: drains["prd-b"].resetsAt,
        pid: 21,
        now: NOW,
        account: B,
      });
      // Tick 2: it's dead, its mark's reset ahead: the pick doesn't reopen it.
      const tick = (now) => {
        const stalled = stalledSessions(readReadings(dir), now);
        return {
          rows: [{ topic: "b", state: "running" }],
          worktrees: [{ name: "b", branch: "prd/b" }],
          sessions: [{ name: "prd-b", live: false, managed: true, stalled: stalled.has("prd-b") }],
          now,
          drain: { state: "normal", why: "under the drain line" },
        };
      };
      const p = pick(tick(NOW + MIN));
      expect(p.action).toBe("none");
      expect(p.reasons.find((r) => r.topic === "b").why).toMatch(/not reopened before its reset/);
      // Without the mark, the same dead session would be reopened at once.
      expect(
        pick({ ...tick(NOW + MIN), sessions: [{ name: "prd-b", live: false, managed: true }] }).action,
      ).toBe("reopen");
      // After B's reset: the mark no longer holds, and the resume claims it.
      const after = NOW + 61 * MIN;
      expect(stalledSessions(readReadings(dir), after).size).toBe(0);
      const marks = readReadings(dir).map((r) => ({ session: r.session, stalled: r.stalled }));
      const d = resumeDecision({
        marks,
        sessions: [{ name: "prd-b", live: false, managed: true, pid: 21, started: iso(NOW - 60 * MIN) }],
        worktrees: [{ name: "b", branch: "prd/b" }],
        rows: [{ topic: "b", state: "running" }],
        drain: { state: "normal", why: "" },
        now: after,
      });
      expect(d.claim.map((c) => c.session)).toEqual(["prd-b"]);
    } finally {
      removeTemp(dir);
    }
  });

  it("resumePrep with a refused process list says so through out (RISA-2817)", () => {
    const dir = tempDir("risa-drain-resume-ps-");
    try {
      markStalled(dir, "prd-b", { error: "limited", resetsAt: NOW - MIN, pid: 21, now: NOW, account: B });
      /** @type {string[]} */
      const lines = [];
      const g = {
        facts: { now: NOW, worktrees: [], rows: [], paused: false },
        records: [],
        processes: () => {
          throw new Error("ps refused");
        },
      };
      resumePrep(
        /** @type {any} */ ({ state: join(dir, "state.json"), usage: dir, landing: join(dir, "landing") }),
        /** @type {any} */ (g),
        /** @type {any} */ ({ state: "normal", why: "" }),
        { dryRun: true, env: process.env, out: (l) => void lines.push(l) },
      );
      expect(lines).toContain("resume: the process list couldn't be read: ps refused");
    } finally {
      removeTemp(dir);
    }
  });

  it("never ends a backlog or inbox session, on its own limited account or the dispatcher's; a prd session there is ended", () => {
    const sessions = [
      { name: "backlog", pid: 41, live: true, managed: true, kind: "backlog" },
      { name: "inbox", pid: 42, live: true, managed: true, kind: "inbox" },
      { name: "prd-b", pid: 43, live: true, managed: true, kind: "prd" },
    ];
    const readings = [reading("backlog", B, 99), reading("inbox", B, 99), reading("prd-b", B, 99)];
    const normal = { state: /** @type {const} */ ("normal"), resetsAt: null, why: "", unknown: false };
    const limited = {
      state: /** @type {const} */ ("limited"),
      resetsAt: NOW + 60 * MIN,
      why: "5h 99%",
      unknown: false,
    };
    for (const account of [A, B]) {
      // On A, B is the sessions' own account; on B, it is the dispatcher's too.
      const drains = sessionDrains(
        readings,
        sessions.map((s) => s.name),
        { ...opts, account },
      );
      const a = limitActions({
        sessions,
        landing: new Set(),
        stalls: {},
        drain: account === B ? limited : normal,
        drains,
        now: NOW,
      });
      expect(a).toEqual([
        { type: "end", session: "prd-b", pid: 43 },
        expect.objectContaining({ type: "report", sessions: ["backlog", "inbox"] }),
      ]);
      // Only an `end` is marked stalled (drainStep): the backlog and inbox sessions get no mark.
      expect(a.filter((x) => x.type === "end").map((x) => x.session)).toEqual(["prd-b"]);
    }
  });

  it("a limited tick ends only the sessions whose own account is limited", () => {
    const readings = [reading("prd-a", A, 99), reading("prd-b", B, 40), reading("mine", A, 99)];
    const sessions = [
      { name: "prd-a", pid: 11, live: true, managed: true },
      { name: "prd-b", pid: 12, live: true, managed: true },
      { name: "mine", pid: 16, live: true, managed: false },
    ];
    const drains = sessionDrains(
      readings,
      sessions.map((s) => s.name),
      { ...opts, account: B },
    );
    // The dispatcher's own account (B) is under the line; A's sessions are still limited.
    const normal = { state: /** @type {const} */ ("normal"), resetsAt: null, why: "", unknown: false };
    const a = limitActions({ sessions, landing: new Set(), stalls: {}, drain: normal, drains, now: NOW });
    expect(a).toEqual([
      { type: "end", session: "prd-a", pid: 11 },
      expect.objectContaining({ type: "report", sessions: ["mine"] }),
    ]);
    expect(a[1].text).toContain("5h 99%");
  });
});

describe("the sessions an account swap ended (RISA-4609)", () => {
  const NEW = "/acct/backup";
  let dir, p, env, told, restarts, lines;
  beforeEach(() => {
    dir = realpathSync(tempDir("risa-swap-reopen-"));
    const loops = join(dir, ".loops");
    p = { main: dir, loops, state: join(loops, "state.json"), sessions: join(loops, ".sessions") };
    mkdirSync(p.sessions, { recursive: true });
    env = {
      ...process.env,
      RISA_MACHINE_CONFIG: "",
      RISA_SLICE_QUEUE: join(dir, "queue"),
      RISA_MAX_SLICES: "1",
      RISA_LOAD_GATE: "",
      RISA_LEASES: "",
    };
    told = [];
    restarts = [];
    lines = [];
  });
  afterEach(() => removeTemp(dir));

  const record = (name, fields) => writeFileSync(join(p.sessions, `${name}.json`), JSON.stringify(fields));
  const dead = { pid: 999_999, configDir: "/acct/main", ended: iso(NOW) };
  const livePrd = { name: "prd-a", live: true, record: { pid: 7, configDir: NEW } };
  const marks = () => readState(p.state).swapEnded ?? {};
  const end = (name) => {
    record(name, dead);
    markSwapEnded(p, name, { at: NOW, pid: dead.pid, from: "/acct/main", to: "backup" });
  };
  /** One step at NOW + MS: the slot claim is the real one, the restart RESTART. */
  const step = (names, { ms = MIN, restart = () => null, done = () => null, ...facts } = {}) =>
    swapReopenStep(
      p,
      {
        now: NOW + ms,
        records: [livePrd, ...names.map((name) => ({ name, live: false, record: dead }))],
        rows: [],
        paused: false,
        drain: { state: "normal", why: "" },
        current: NEW,
        ...facts,
      },
      {
        dryRun: false,
        env,
        out: (l) => void lines.push(l),
        tell: (text, to) => void told.push(to),
        deps: {
          claim: swapDeps(p, env).claim,
          restart: (topic, n) => (restarts.push(`${topic}-${n}`), restart(`slice-${topic}-${n}`)),
          done,
        },
      },
    );
  const comesUp = (name) => {
    record(name, { pid: process.pid, started: new Date().toISOString(), configDir: NEW });
    return null;
  };

  it("a slice is restarted with a slot free, and settled only once its session is live", () => {
    end("slice-a-1");
    // Started, its session not up yet: still marked, nothing said.
    step(["slice-a-1"]);
    expect(restarts).toEqual(["a-1"]);
    expect(Object.keys(marks())).toEqual(["slice-a-1"]);
    expect(lines).toEqual([]);
    step(["slice-a-1"], { restart: comesUp });
    expect(marks()).toEqual({});
    expect(lines).toHaveLength(1);
    expect(told).toEqual([]);
  });

  it(
    "with no slot free it stays marked, is never started, and its orchestrator is told once",
    () => {
      end("slice-a-1");
      expect(swapDeps(p, env).claim(join(p.loops, "b-9"))).toBeNull();
      for (const ms of [REOPEN_MS, REOPEN_MS + MIN]) step(["slice-a-1"], { ms });
      expect(restarts).toEqual([]);
      expect(Object.keys(marks())).toEqual(["slice-a-1"]);
      expect(told).toEqual(["prd-a"]);
      expect(lines).toHaveLength(1);
    },
    scaledWait(40_000),
  );

  it("waits for its orchestrator to be live on the new account, and for the drain", () => {
    end("slice-a-1");
    const slice = { name: "slice-a-1", live: false, record: dead };
    const onOld = { ...livePrd, record: { pid: 7, configDir: "/acct/main" } };
    for (const prd of [{ ...livePrd, live: false }, onOld]) step([], { records: [prd, slice] });
    step(["slice-a-1"], { drain: { state: "draining", why: "another still hands off" } });
    expect(restarts).toEqual([]);
    expect(Object.keys(marks())).toEqual(["slice-a-1"]);
  });

  it("a merged slice is dropped unstarted; another session is never started here, only settled", () => {
    end("slice-a-1");
    end("prd-b");
    step(["slice-a-1", "prd-b"], { done: () => "it is merged" });
    expect(Object.keys(marks())).toEqual(["prd-b"]);
    const back = { name: "prd-b", live: true, record: { pid: 8, configDir: NEW } };
    step([], { records: [back] });
    expect(marks()).toEqual({});
    expect(restarts).toEqual([]);
  });
});

const PLAN = `# Plan: T

## Slice 1: Stackless

Stack: no · Reads: none · Tests: unit
`;

describe("commands/new.sh slice while draining", () => {
  let root, main, loops, usage, env;
  const git = (cwd, ...a) =>
    execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", stdio: "pipe" }).trim();
  const newSlice = (extra = {}) => {
    const r = spawnSync("bash", [join(main, "loops/commands/new.sh"), "slice", "t", "1"], {
      cwd: main,
      env: { ...env, ...extra },
      encoding: "utf8",
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const reading = (percent) => {
    mkdirSync(usage, { recursive: true });
    writeFileSync(
      join(usage, "prd-t.json"),
      JSON.stringify({
        session: "prd-t",
        windows: { fiveHour: { percent, at: iso(Date.now()), resetsAt: iso(Date.now() + 60 * MIN) } },
      }),
    );
  };
  const fresh = () => {
    rmSync(join(loops, "t-1"), { recursive: true, force: true });
    git(main, "worktree", "prune");
    if (git(main, "branch", "--list", "slice/t/1")) git(main, "branch", "-q", "-D", "slice/t/1");
  };

  beforeAll(() => {
    root = realpathSync(tempDir("drain-sh-"));
    main = join(root, "repo");
    loops = join(main, ".loops");
    usage = join(loops, ".usage");
    const bin = join(root, "bin");
    const nvm = join(root, "nvm");
    mkdirSync(bin);
    mkdirSync(nvm);
    writeFileSync(join(bin, "pnpm"), "#!/usr/bin/env bash\nexit 0\n");
    writeFileSync(join(bin, "lsof"), "#!/usr/bin/env bash\nexit 1\n");
    for (const f of ["pnpm", "lsof"]) chmodSync(join(bin, f), 0o755);
    writeFileSync(join(nvm, "nvm.sh"), "nvm() { :; }\n");
    env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      SAMPLE_STACK_STATE: join(root, "stack-state"),
      NVM_DIR: nvm,
      TRUNK: "dev",
      RISA_FREE_GB: "100",
      RISA_MIN_FREE_GB: "",
      RISA_MAX_PRDS: "",
      RISA_LOAD_GATE: "off",
      RISA_LEASE_ROOT: join(root, "leases"),
      RISA_USAGE_DIR: "",
      RISA_SESSIONS_DIR: "",
      RISA_USAGE_WATCH: "",
      RISA_USAGE_DRAIN: "",
      RISA_USAGE_STOP: "",
      RISA_USAGE_STALE_MIN: "",
    };
    execFileSync("git", ["init", "-q", "-b", "dev", main]);
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git(main, "config", k, v);
    mkdirSync(join(main, "loops"), { recursive: true });
    for (const f of readdirSync(HERE).filter(loopsCopyFilter))
      copyFileSync(join(HERE, f), join(main, "loops", f));
    copyLoopsFolders(join(main, "loops"));
    // The stack and test DB hooks: the sample project's stub.
    env.RISA_CONFIG = stubHookConfig(main);
    writeFileSync(join(main, ".gitignore"), ".loops/\n.env\n.env.*\n.postgres/\n");
    mkdirSync(join(main, "plans"));
    writeFileSync(join(main, "plans/t-plan.md"), PLAN);
    git(main, "add", ".");
    git(main, "commit", "-q", "-m", "chore: init");
    git(main, "branch", "prd/t");
    mkdirSync(join(main, "db"), { recursive: true });
    mkdirSync(join(main, "web"), { recursive: true });
    writeFileSync(join(main, "db/.env"), 'DATABASE_URL="x"\nSEED_USER_PASSWORD="pw-fictional"\n');
    writeFileSync(join(main, "web/.env"), 'BETTER_AUTH_URL="x"\nCRON_SECRET="s"\n');
  });
  afterAll(() => removeTemp(root));

  it("refuses a new slice worktree while draining or limited, with the reason", () => {
    for (const percent of [98, 99.7]) {
      reading(percent);
      try {
        const r = newSlice();
        expect(r.status, r.out).toBe(1);
        expect(r.out).toMatch(
          new RegExp(
            `refused: slice t-1: usage is ${percent === 98 ? "draining" : "limited"}: 5h ${percent}%`,
          ),
        );
        expect(r.out).toContain("no new slice worktree until it resets");
        expect(existsSync(join(loops, "t-1"))).toBe(false);
      } finally {
        fresh();
      }
    }
  });

  // One start per --allow reading, never four in one (RISA-4127: four took 13.9 s at load 36).
  // Alone, the start past the line took about 6 s and a refused case 1-2 s at load 8-9, so
  // each case's limit is 40 s, grown with the load, as the under-the-line cases' (RISA-4111).
  const dispatch = (...args) =>
    spawnSync("node", [join(HERE, "dispatch.mjs"), ...args], {
      cwd: main,
      env: { ...env, RISA_MAIN: main },
      encoding: "utf8",
    });
  const allowFile = () => join(loops, ".drain-allow");
  const allowCase = (name, body) =>
    it(
      `--allow ${name}`,
      () => {
        try {
          body();
        } finally {
          rmSync(allowFile(), { force: true });
          fresh();
        }
      },
      scaledWait(40_000),
    );

  allowCase("t lets t's slice past the drain line", () => {
    reading(98);
    const set = dispatch("--allow", "t");
    expect(set.status, set.stderr).toBe(0);
    expect(set.stdout).toContain("drain allowance: t starts, plans, reopens and resumes past the drain line");
    expect(set.stdout).toContain("(was none)");
    expect(readFileSync(allowFile(), "utf8")).toBe("t\n");
    expect(readFileSync(join(loops, ".dispatch.log"), "utf8")).toContain("drain allowance: t");
    const r = newSlice();
    expect(r.status, r.out).toBe(0);
    expect(existsSync(join(loops, "t-1"))).toBe(true);
  });

  allowCase("of another topic doesn't let t past", () => {
    reading(98);
    dispatch("--allow", "t");
    expect(dispatch("--allow", "other").stdout).toContain("(was t)");
    const r = newSlice();
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain("refused: slice t-1: usage is draining");
  });

  allowCase("t ends at the stop", () => {
    dispatch("--allow", "t");
    reading(99.7);
    const r = newSlice();
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain("refused: slice t-1: usage is limited");
  });

  allowCase("none clears it", () => {
    dispatch("--allow", "t");
    const cleared = dispatch("--allow", "none");
    expect(cleared.stdout).toContain("drain allowance: none (was t)");
    expect(existsSync(allowFile())).toBe(false);
    reading(98);
    const r = newSlice();
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain("refused: slice t-1: usage is draining");
  });

  allowCase("takes a topic, or none", () => {
    const bad = dispatch("--allow", "a b");
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain("--allow takes a topic, or none");
  });

  // One start per case, never four in one (RISA-4111: four took ~25 s at load 11-13). One
  // start alone took 6-18 s at load 8-11, so each case's limit is 40 s, grown with the load.
  it.each([
    ["under the line", () => reading(50), {}],
    ["with RISA_USAGE_WATCH=off", () => reading(99), { RISA_USAGE_WATCH: "off" }],
    ["on an unknown reading", () => rmSync(usage, { recursive: true, force: true }), {}],
    [
      "on an unreadable reading",
      () => {
        mkdirSync(usage, { recursive: true });
        writeFileSync(join(usage, "prd-t.json"), "{ not json");
      },
      {},
    ],
  ])(
    "makes it %s",
    (_, setup, extra) => {
      setup();
      try {
        const r = newSlice(extra);
        expect(r.status, r.out).toBe(0);
        expect(r.out).not.toContain("refused");
        expect(existsSync(join(loops, "t-1"))).toBe(true);
      } finally {
        fresh();
      }
    },
    scaledWait(40_000),
  );
});
