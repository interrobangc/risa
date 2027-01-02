// The resume after a limit's decision (resume-decision.ts), pure: fictional sessions and a fake clock.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { stubHookConfig } from "../test-support/config-fixture.mjs";
import { runGroup, testTempDir } from "../test-support/test-temp.mjs";
import { END_WAIT_MS, SWAP_ERROR } from "../scheduling/drain-state.ts";
import { ROTATING_GRACE_MS } from "../sessions/door.ts";
import { resumeDecision, resumingOf, sessionOfBranch } from "./resume-decision.ts";
import { finishStep } from "./step-calls-fixture.ts";
import { lineWith } from "../test-support/line-with.ts";

const MIN = 60_000;
const NOW = Date.parse("2026-11-24T12:00:00Z");
const iso = (/** @type {number} */ t) => new Date(t).toISOString();
const normal = { state: /** @type {const} */ ("normal"), why: "under the drain line" };
/** A stall at NOW - 2h whose reset passed a minute ago. */
const mark = (session, extra = {}) => ({
  session,
  stalled: {
    at: iso(NOW - 120 * MIN),
    error: "limited",
    resetsAt: iso(NOW - MIN),
    pid: 99_999_999,
    ...extra,
  },
});
const dead = (name, extra = {}) => ({
  name,
  live: false,
  managed: true,
  pid: 99_999_999,
  started: iso(NOW - 180 * MIN),
  ...extra,
});
const trees = [
  { name: "a", branch: "prd/a" },
  { name: "b", branch: "prd/b" },
  { name: "plan-c", branch: "plan/c" },
];
const decide = (over = {}) =>
  resumeDecision({
    marks: [],
    sessions: [],
    worktrees: trees,
    rows: [],
    drain: normal,
    now: NOW,
    ...over,
  });

describe("sessionOfBranch", () => {
  it("names prd and plan sessions only", () => {
    expect(sessionOfBranch("prd/a")).toBe("prd-a");
    expect(sessionOfBranch("plan/c")).toBe("plan-c");
    expect(sessionOfBranch("slice/a/1")).toBeNull();
    expect(sessionOfBranch("hotfix/h")).toBeNull();
  });
});

describe("resumeDecision", () => {
  it("wakes a live open lead, keeps its mark while the leads are unread, and only clears any other (RISA-1427)", () => {
    const names = ["lead-tides", "lead-old", "backlog-a"];
    const sessions = names.map((n) => dead(n, { live: true, kind: "backlog" }));
    const marks = names.map((n) => mark(n));
    const leads = new Set(["lead-tides"]);
    const told = decide({ marks, sessions, leads });
    expect([told.wake, told.clear]).toEqual([["lead-tides"], ["backlog-a", "lead-old"]]);
    const unread = decide({ marks, sessions, leads: null });
    expect([unread.wake, unread.clear]).toEqual([[], ["backlog-a"]]);
    const down = decide({ marks: [mark("lead-tides")], sessions: [dead("lead-tides")], leads });
    expect([down.wake, down.clear]).toEqual([[], ["lead-tides"]]);
  });

  it("a swap's mark is reset at once: resumed this tick, though its old account's reset is hours ahead; a limited one still waits", () => {
    const ahead = { resetsAt: iso(NOW + 180 * MIN) };
    const d = decide({ marks: [mark("prd-a", { ...ahead, error: SWAP_ERROR })], sessions: [dead("prd-a")] });
    expect(d.claim.map((c) => [c.session, c.claim.error])).toEqual([["prd-a", "swap"]]);
    expect(d.acts).toEqual([
      {
        type: "open",
        session: "prd-a",
        worktree: "a",
        why: lineWith("swap"),
      },
    ]);
    const held = decide({ marks: [mark("prd-a", ahead)], sessions: [dead("prd-a")] });
    expect(held.claim).toEqual([]);
    expect(held.acts).toEqual([]);
  });

  it("a limit met on another account than the one it opens on holds nothing, whose own drain alone does (RISA-6378)", () => {
    const marks = [{ ...mark("prd-a", { resetsAt: iso(NOW + 120 * MIN) }), account: "/acct/tern" }];
    const on = (/** @type {object} */ more, drain = normal) =>
      decide({ marks, sessions: [dead("prd-a", more)], drain });
    const limited = { state: /** @type {const} */ ("limited"), why: "over the stop line" };
    const went = on({ opensOn: "/acct/heron", drain: normal }, limited);
    expect(went.acts.map((a) => [a.type, a.session])).toEqual([["open", "prd-a"]]);
    expect(went.claim[0].claim.left).toBe(true);
    expect(on({ opensOn: null }).acts).toHaveLength(1);
    // The same account, one that isn't known, or one with no room either: it waits.
    expect(on({ opensOn: "/acct/tern" }).claim).toEqual([]);
    expect(on({}).claim).toEqual([]);
    expect(on({ opensOn: "/acct/heron", drain: limited }).claim).toEqual([]);
    const draining = { state: /** @type {const} */ ("draining"), why: "at the drain line" };
    expect(on({ opensOn: "/acct/heron", drain: draining }).acts).toEqual([]);
  });

  it("after the reset: claims a stalled managed session and resumes it, with --continue and the carry-on prompt", () => {
    const d = decide({ marks: [mark("prd-a")], sessions: [dead("prd-a")] });
    expect(d.claim).toEqual([
      {
        session: "prd-a",
        claim: { at: NOW, since: NOW - 120 * MIN, pid: 99_999_999, error: "limited" },
      },
    ]);
    expect(d.acts).toEqual([
      {
        type: "open",
        session: "prd-a",
        worktree: "a",
        why: lineWith("carry-on"),
      },
    ]);
    expect(resumingOf({}, d)).toEqual(new Set(["prd-a"]));
  });

  it("claims a StopFailure's rate_limit mark too, and a planner", () => {
    const d = decide({
      marks: [mark("plan-c", { error: "rate_limit", pid: null })],
      sessions: [dead("plan-c")],
    });
    expect(d.claim).toMatchObject([{ session: "plan-c", claim: { error: "rate_limit", pid: null } }]);
    expect(d.acts).toMatchObject([{ type: "open", session: "plan-c", worktree: "plan-c" }]);
  });

  it("before the reset, or while limited: nothing is claimed", () => {
    const before = mark("prd-a", { resetsAt: iso(NOW + MIN) });
    expect(decide({ marks: [before], sessions: [dead("prd-a")] })).toMatchObject({ claim: [], acts: [] });
    const limited = { state: /** @type {const} */ ("limited"), why: "5h 99%" };
    expect(decide({ marks: [mark("prd-a")], sessions: [dead("prd-a")], drain: limited })).toMatchObject({
      claim: [],
      acts: [],
    });
  });

  it("one per tick: the oldest claim first, the rest wait", () => {
    const claimed = {
      "prd-b": { at: NOW - 2 * MIN, since: NOW - 120 * MIN, pid: 99_999_999, error: "limited" },
    };
    const d = decide({
      marks: [mark("prd-a")],
      sessions: [dead("prd-a"), dead("prd-b")],
      claimed,
    });
    expect(d.acts).toMatchObject([{ type: "open", session: "prd-b" }]);
    expect(d.waits).toEqual([{ session: "prd-a", why: lineWith("prd-b") }]);
    // Both stay the resume's, so the pick counts neither as a death.
    expect(resumingOf(claimed, d)).toEqual(new Set(["prd-a", "prd-b"]));
  });

  it("an already claimed session's new mark is only cleared", () => {
    const claimed = { "prd-a": { at: NOW - MIN, since: NOW - 120 * MIN, pid: 99_999_999, error: "limited" } };
    const d = decide({ marks: [mark("prd-a")], sessions: [dead("prd-a")], claimed });
    expect(d.claim).toEqual([]);
    expect(d.clear).toEqual(["prd-a"]);
    expect(d.acts).toMatchObject([{ type: "open", session: "prd-a" }]);
  });

  it("neither ends nor opens a session whose topic another machine runs (RISA-6160)", () => {
    const rows = [{ topic: "a", state: "running", elsewhere: "pantry" }];
    for (const live of [false, true]) {
      const base = { marks: [mark("prd-a")], sessions: [dead("prd-a", { live })] };
      expect(decide(base).acts).toHaveLength(1);
      const d = decide({ ...base, rows });
      expect([d.acts, d.waits]).toEqual([[], [{ session: "prd-a", why: lineWith("pantry runs") }]]);
    }
  });

  it("waits while paused, draining, on hold, being rotated, or with a landing marker", () => {
    const base = { marks: [mark("prd-a")], sessions: [dead("prd-a")] };
    const why = (over) => decide({ ...base, ...over }).waits.map((w) => w.why);
    expect(why({ paused: true })).toEqual([lineWith("paused")]);
    expect(why({ drain: { state: "draining", why: "5h 90%" } })).toEqual([lineWith("draining")]);
    expect(why({ rows: [{ topic: "a", state: "running", flags: ["hold"] }] })).toEqual([lineWith("hold")]);
    expect(why({ landing: new Set(["prd-a"]) })).toEqual([lineWith("landing")]);
    expect(
      why({ sessions: [dead("prd-a", { rotating: true, rotatingAt: NOW - ROTATING_GRACE_MS + MIN })] }),
    ).toEqual([lineWith("rotated")]);
    // Waiting still claims it: the pick leaves it alone.
    const d = decide({ ...base, paused: true });
    expect(d.acts).toEqual([]);
    expect(resumingOf({}, d)).toEqual(new Set(["prd-a"]));
  });

  it("waits while git gives no answer on whether its topic landed, its row done or not; a planner doesn't (RISA-5617)", () => {
    const at = { marks: [mark("prd-a"), mark("plan-c")], sessions: [dead("prd-a"), dead("plan-c")] };
    const d = decide({
      ...at,
      unread: { a: "git gone quiet", c: "x" },
      rows: [{ topic: "a", state: "done" }],
    });
    expect(d.waits).toEqual([{ session: "prd-a", why: expect.stringContaining("git gone quiet") }]);
    expect(d.drop).toEqual([]);
    expect(d.acts).toMatchObject([{ type: "open", session: "plan-c" }]);
  });

  it("a live stalled session is ended first (TERM, KILL after the wait), never in a pnpm prd command", () => {
    const live = { ...dead("prd-a"), live: true };
    const base = { marks: [mark("prd-a")], sessions: [live] };
    expect(decide(base).acts).toEqual([{ type: "end", session: "prd-a", pid: 99_999_999 }]);
    expect(decide({ ...base, commands: new Set(["prd-a"]) })).toMatchObject({
      acts: [],
      waits: [{ session: "prd-a", why: lineWith("pnpm prd") }],
    });
    expect(decide({ ...base, commands: null }).waits[0].why).toContain("process");
    expect(decide({ ...base, landing: new Set(["prd-a"]) }).acts).toEqual([]);
    const termed = (at) => ({
      "prd-a": {
        at: NOW - 5 * MIN,
        since: NOW - 120 * MIN,
        pid: 99_999_999,
        error: "limited",
        termPid: 99_999_999,
        termAt: at,
      },
    });
    expect(decide({ sessions: [live], claimed: termed(NOW - 1000) })).toMatchObject({
      acts: [],
      waits: [{ why: lineWith("TERM") }],
    });
    expect(decide({ sessions: [live], claimed: termed(NOW - END_WAIT_MS) }).acts).toEqual([
      { type: "kill", session: "prd-a", pid: 99_999_999 },
    ]);
  });

  it("drops a claim whose session came back, whose worktree or record went, or whose topic is done", () => {
    const claimed = { "prd-a": { at: NOW - MIN, since: NOW - 120 * MIN, pid: 99_999_999, error: "limited" } };
    const back = { name: "prd-a", live: true, managed: true, pid: 99_999_998, started: iso(NOW - 10 * MIN) };
    const drops = (over) => decide({ claimed, ...over }).drop.map((x) => x.why);
    expect(drops({ sessions: [back] })).toEqual([lineWith("back")]);
    expect(drops({ sessions: [dead("prd-a")], worktrees: [] })).toEqual([lineWith("worktree")]);
    expect(drops({ sessions: [] })).toEqual([lineWith("record")]);
    expect(drops({ sessions: [dead("prd-a")], rows: [{ topic: "a", state: "done" }] })).toEqual([
      lineWith("done"),
    ]);
    expect(resumingOf(claimed, decide({ claimed, sessions: [back] }))).toEqual(new Set());
  });

  it("a hand-opened session is only reported; another managed session's mark is only cleared", () => {
    const d = decide({
      marks: [
        mark("prd-b", { error: "rate_limit" }),
        mark("hotfix-h", { error: "rate_limit" }),
        mark("backlog"),
      ],
      sessions: [
        { ...dead("prd-b"), managed: false, live: true },
        { ...dead("hotfix-h"), managed: false },
        dead("backlog"),
      ],
    });
    expect(d.claim).toEqual([]);
    expect(d.acts).toEqual([]);
    expect(d.clear).toEqual(["backlog"]);
    expect(d.report?.sessions).toEqual(["hotfix-h", "prd-b"]);
    expect(d.report?.text).toEqual(lineWith("hotfix-h, prd-b", "reset"));
  });

  it("a dead landing journal holding a claim is reported once, naming land --resume; a live one only waits", () => {
    const base = { marks: [mark("prd-a")], sessions: [dead("prd-a")] };
    const journal = (extra = {}) => ({
      session: "prd-a",
      branch: "prd/a",
      started: iso(NOW - 150 * MIN),
      live: false,
      ...extra,
    });
    const first = decide({ ...base, journals: [journal()] });
    expect(first.acts).toEqual([]);
    expect(first.waits).toEqual([{ session: "prd-a", why: lineWith("landing") }]);
    expect(first.reports).toEqual([
      {
        session: "prd-a",
        journal: { branch: "prd/a", started: iso(NOW - 150 * MIN) },
        text: lineWith("prd-a", "land --resume prd/a"),
      },
    ]);
    // The claim records it (the dispatcher writes journalReported): the next tick only waits.
    const claimed = {
      "prd-a": {
        ...first.claim[0].claim,
        journalReported: first.reports[0].journal,
      },
    };
    const next = decide({ sessions: [dead("prd-a")], claimed, journals: [journal()] });
    expect(next.reports).toEqual([]);
    expect(next.waits).toEqual([{ session: "prd-a", why: lineWith("landing") }]);
    // A live journal: a waits line only.
    const live = decide({ ...base, journals: [journal({ live: true })] });
    expect(live.reports).toEqual([]);
    expect(live.waits.map((w) => w.why)).toEqual([lineWith("landing")]);
    // A new journal for the branch (another start) reports again.
    const again = decide({
      sessions: [dead("prd-a")],
      claimed,
      journals: [journal({ started: iso(NOW - 30 * MIN) })],
    });
    expect(again.reports).toMatchObject([
      { session: "prd-a", journal: { branch: "prd/a", started: iso(NOW - 30 * MIN) } },
    ]);
  });
});

describe("finishStep", () => {
  /**
   * The step's dry run in a repo whose dev holds a landed prd/a (no slice left), its facts gathered with ROWS
   * and the backlog holding ITEM by now: what it said, and how often it read ps.
   */
  function dryRun(rows, item = "") {
    const main = testTempDir("resume-ps-");
    const git = (...a) => {
      const r = runGroup("git", ["-C", main, ...a], { encoding: "utf8" });
      expect(r.status, String(r.stderr)).toBe(0);
    };
    git("init", "-q", "-b", "dev");
    for (const [k, v] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test"],
      ["commit.gpgsign", "false"],
    ])
      git("config", k, v);
    mkdirSync(join(main, "plans"));
    const plan =
      "## Status\n\n| Slice | Wave | State | Merge |\n| - | - | - | - |\n| 1 | 1 | merged | abc |\n";
    writeFileSync(join(main, "plans/a-plan.md"), plan);
    const table =
      "| PRD | Flags | After | Hot files | Doc and notes |\n| - | - | - | - | - |\n| `a` | — | — | — | landed |";
    writeFileSync(join(main, "plans/backlog.md"), `# Backlog\n\n## PRDs\n\n${table}\n\n## Items\n${item}`);
    git("add", ".");
    git("commit", "-q", "-m", "chore: init");
    git("switch", "-q", "-c", "prd/a");
    writeFileSync(join(main, "a.txt"), "work\n");
    git("add", ".");
    git("commit", "-q", "-m", "feat(a): work");
    git("switch", "-q", "dev");
    git("merge", "-q", "--no-ff", "-m", "feat(a): land", "prd/a");
    vi.stubEnv("RISA_CONFIG", stubHookConfig(main));
    const processes = Object.assign(
      vi.fn(() => new Map()),
      { stale: () => {} },
    );
    const loops = join(main, ".loops");
    const p = /** @type {any} */ ({
      main,
      loops,
      state: join(loops, ".dispatch.json"),
      asks: join(loops, "asks"),
    });
    const g = /** @type {any} */ ({
      facts: { paused: false, now: NOW, rows, worktrees: [] },
      records: [],
      processes,
    });
    /** @type {string[]} */
    const lines = [];
    finishStep(p, g, /** @type {any} */ (normal), {
      dryRun: true,
      env: { ...process.env, TRUNK: "dev", RISA_SESSIONS_DIR: join(loops, ".sessions") },
      out: (/** @type {string} */ l) => lines.push(l),
    });
    vi.unstubAllEnvs();
    return { lines, ps: processes.mock.calls.length };
  }

  it("reads the process table once when a topic has landed, else not at all", () => {
    expect(dryRun([]).ps).toBe(0);
    expect(dryRun([{ topic: "a", flags: [] }]).ps).toBe(1);
  });

  it("keeps a landed topic whose item was filed after the gather (RISA-5272)", () => {
    const rows = [{ topic: "a", flags: [] }];
    const item = (/** @type {string} */ status) =>
      `\n### B-1 · bug · Late one\n\n- status: ${status}\n- prd: a\n- owner:\n- commit:\n`;
    expect(dryRun(rows, item("landed")).lines).toEqual([expect.stringMatching(/^finish: would /)]);
    expect(dryRun(rows, item("inbox")).lines).toEqual([]);
  });
});
