// The watch's decision (watch-decision.ts) and what it knows of a slice (watch-facts.ts), run on plain
// fictional values: no record, mailbox, job or log on disk.
import { describe, expect, it } from "vitest";
import { isFinal } from "./handoff.ts";
import { readIdle } from "./idle-command.ts";
import { decide } from "./watch-decision.ts";
import { leftRunning, watchFacts } from "./watch-facts.ts";
import { parseUntil, readingClock, settingsFrom } from "./watch-settings.ts";

const NOW = Date.parse("2026-11-24T12:00:00Z");
const M = 60_000;
const at = (min) => new Date(NOW - min * M).toISOString();
const settings = settingsFrom({});

/** A slice worker's watch facts: active a minute ago, progress five minutes ago. */
const worker = (n, extra = {}) => ({
  n: String(n),
  name: `topic-${n}`,
  status: "started",
  unknown: false,
  stopped: false,
  firstAt: at(60),
  startedAt: at(60),
  lastActivityAt: at(1),
  lastProgressAt: at(5),
  running: [],
  leases: [],
  dirty: false,
  risky: null,
  openAsk: null,
  ...extra,
});
const run = (workers, extra = {}) =>
  decide({ now: NOW, workers, orchestrator: null, marks: {}, usual: null, settings, ...extra });
const one = (w, extra = {}) => run([w], extra).workers[0];
const quiet = (n = 4, extra = {}) => worker(n, { lastActivityAt: at(25), ...extra });

describe("decide", () => {
  it("an active agent is ok and left alone", () => {
    expect(one(worker(4))).toMatchObject({ state: "ok", action: "none" });
  });

  it("never acts on a stopped, unknown, handed-off, running or lease-waiting worker", () => {
    expect(one(quiet(4, { stopped: true }))).toMatchObject({ state: "stopped", action: "none" });
    expect(one(quiet(4, { unknown: true }))).toMatchObject({ state: "unknown", action: "none" });
    expect(one(quiet(4, { status: "handed off" }))).toMatchObject({ state: "quiet", action: "none" });
    expect(one(quiet(4, { status: "merged (opus)" })).action).toBe("none");
    const busy = one(quiet(4, { running: ["pnpm prd check --quick"] }));
    expect(busy).toMatchObject({ state: "ok", action: "none" });
    expect(busy.reason).toMatch(/running pnpm prd check/);
    expect(one(quiet(4, { leases: ["check (queued)"] }))).toMatchObject({ state: "ok", action: "none" });
  });

  it("one quiet agent gets a nudge, then a restart once the nudge goes unanswered", () => {
    expect(one(quiet())).toMatchObject({ state: "quiet", action: "nudge" });
    const nudged = { 4: [{ mark: "nudged", at: at(5) }] };
    expect(one(quiet(), { marks: nudged })).toMatchObject({ action: "none" });
    const long = { 4: [{ mark: "nudged", at: at(12) }] };
    expect(one(quiet(), { marks: long })).toMatchObject({ state: "quiet", action: "restart" });
  });

  it("a replied nudge is never restarted", () => {
    const marks = {
      4: [
        { mark: "nudged", at: at(15) },
        { mark: "replied", at: at(14) },
      ],
    };
    expect(one(quiet(), { marks })).toMatchObject({ action: "none" });
    expect(one(quiet(), { marks }).reason).toMatch(/replied/);
  });

  it("a dirty tree, a risky step or a second stall goes to the skeptic, not a restart", () => {
    const marks = { 4: [{ mark: "nudged", at: at(12) }] };
    expect(one(quiet(4, { dirty: true }), { marks })).toMatchObject({ action: "skeptic" });
    expect(one(quiet(4, { risky: "a changed migration (x)" }), { marks }).action).toBe("skeptic");
    const second = {
      4: [
        { mark: "nudged", at: at(90) },
        { mark: "nudged", at: at(12) },
      ],
    };
    const s = one(quiet(), { marks: second });
    expect(s).toMatchObject({ action: "skeptic" });
    expect(s.reason).toMatch(/second stall/);
  });

  it("a running child past the busy limit with no progress reads no-progress; under it, ok", () => {
    const running = ["pnpm exec vitest run loops/dispatch.test.mjs"];
    const hung = one(worker(4, { running, lastProgressAt: at(95), firstAt: at(180) }));
    expect(hung).toMatchObject({ state: "no-progress", action: "skeptic" });
    expect(hung.reason).toMatch(/running pnpm exec vitest run loops\/dispatch\.test\.mjs/);
    expect(hung.reason).toMatch(/no commit or change for 1h/);
    // Past the no-progress limit but under the busy one: the live child still reads ok.
    const live = one(worker(4, { running, lastProgressAt: at(60), firstAt: at(180) }));
    expect(live).toMatchObject({ state: "ok", action: "none" });
    expect(live.reason).toMatch(/running pnpm exec vitest/);
    // A lease waits the same way, and the limit is a setting.
    const leased = { leases: ["check (queued)"], lastProgressAt: at(30), firstAt: at(180) };
    expect(one(worker(4, leased)).state).toBe("ok");
    const short = { ...settings, busyStaleMin: 20 };
    expect(one(worker(4, leased), { settings: short }).state).toBe("no-progress");
    expect(settingsFrom({ RISA_WATCH_BUSY_STALE_MIN: "120" }).busyStaleMin).toBe(120);
    expect(settings.busyStaleMin).toBe(90);
  });

  it("an agent making calls without progress goes to the skeptic", () => {
    const w = worker(4, { lastProgressAt: at(50), firstAt: at(120) });
    expect(one(w)).toMatchObject({ state: "no-progress", action: "skeptic" });
    // A restarted agent's own first call starts its clock.
    expect(one({ ...w, firstAt: at(10) })).toMatchObject({ state: "ok" });
  });

  it("slow gets one nudge, only with three usual samples", () => {
    const usual = { samples: 3, slowestSeconds: 30 * 60 };
    expect(one(worker(4), { usual })).toMatchObject({ state: "slow", action: "nudge" });
    expect(one(worker(4), { usual: { ...usual, samples: 2 } })).toMatchObject({ state: "ok" });
    const marks = { 4: [{ mark: "nudged", at: at(20) }] };
    expect(one(worker(4), { usual, marks })).toMatchObject({ state: "slow", action: "none" });
  });

  it("an open ask means no action; an answered one goes to the skeptic", () => {
    expect(one(quiet(4, { openAsk: "a9" }))).toMatchObject({ action: "none" });
    const marks = {
      4: [
        { mark: "nudged", at: at(20) },
        { mark: "asked", at: at(15), ask: "a9" },
      ],
    };
    expect(one(quiet(), { marks, askOpen: () => true }).action).toBe("none");
    expect(one(quiet(), { marks, askOpen: () => false }).action).toBe("skeptic");
  });

  it("a left slice waits for its recheck time, then goes to the skeptic", () => {
    const left = (until) => ({
      4: [
        { mark: "nudged", at: at(20) },
        { mark: "left", at: at(15), until },
      ],
    });
    expect(one(quiet(), { marks: left(at(-30)) })).toMatchObject({ action: "none" });
    expect(one(quiet(), { marks: left(at(1)) })).toMatchObject({ action: "skeptic" });
  });

  it("a restart under way waits; no call since it for the restart limit goes to the skeptic", () => {
    const marks = (min) => ({
      4: [
        { mark: "nudged", at: at(24) },
        { mark: "restarted", at: at(min) },
      ],
    });
    expect(one(quiet(), { marks: marks(5) }).action).toBe("none");
    expect(one(quiet(), { marks: marks(11) }).action).toBe("skeptic");
  });

  it("an unconfirmed stop goes to the skeptic; a confirmed one says to spawn", () => {
    const marks = {
      4: [
        { mark: "nudged", at: at(40) },
        { mark: "restarted", at: at(15) },
      ],
    };
    // Still quiet, no stop recorded, no new agent's call since the mark.
    const unconfirmed = one(quiet(4, { lastActivityAt: at(50) }), { marks });
    expect(unconfirmed).toMatchObject({ state: "quiet", action: "skeptic" });
    expect(unconfirmed.reason).toMatch(/stop isn't confirmed .*spawn nothing/);
    const confirmed = one(quiet(4, { lastActivityAt: at(50), stopped: true }), { marks });
    expect(confirmed).toMatchObject({ state: "stopped", action: "none" });
    expect(confirmed.reason).toMatch(/stop confirmed: spawn its --continue agent/);
    expect(one(quiet(4, { stopped: true })).reason).not.toMatch(/spawn/);
  });

  it("a second restart becomes skeptic", () => {
    // Restarted once; the new agent worked, then went quiet again and wasn't answering a nudge.
    const marks = {
      4: [
        { mark: "nudged", at: at(90) },
        { mark: "restarted", at: at(80) },
        { mark: "nudged", at: at(12) },
      ],
    };
    const s = one(quiet(4, { firstAt: at(78) }), { marks });
    expect(s).toMatchObject({ state: "quiet", action: "skeptic" });
    expect(s.reason).toMatch(/second stall/);
  });

  it("two quiet agents at once are one finding, and neither is acted on", () => {
    const marks = { 4: [{ mark: "nudged", at: at(12) }] };
    const d = run([quiet(4), quiet(5, { lastActivityAt: at(30) }), worker(6)], { marks });
    expect(d.workers.map((w) => w.action)).toEqual(["none", "none", "none"]);
    expect(d.finding).toMatchObject({ slices: ["4", "5"], orchestrator: false, raised: false });
    expect(run([quiet(4), quiet(5)], { raised: [d.finding.key] }).finding).toBeTruthy();
    // Quiet far apart is two stalls, not one outage.
    expect(run([quiet(4), quiet(5, { lastActivityAt: at(80) })]).finding).toBeNull();
  });

  it("merged, idle slices never count toward all quiet at once, nor get a nudge (RISA-2262)", () => {
    const handoff = { at: at(30), head: "abcdef0123456789", final: true, text: "done" };
    const merged = [
      quiet(6, { branchMerged: true }),
      quiet(7, { handoff, handoffMerged: true }),
      quiet(8, { status: "merged (opus)" }),
      quiet(9, { handoff }),
    ];
    const handoffsRaised = { 7: handoff.at, 9: handoff.at };
    const d = run([...merged, worker(5, { running: ["risa check --quick"] })], { handoffsRaised });
    expect(d.finding).toBeNull();
    expect(d.workers.map((w) => w.action)).toEqual(["none", "none", "none", "none", "none"]);
    // Two unmerged slices quiet past the bound are still one finding.
    const two = run([...merged, quiet(4), quiet(5, { lastActivityAt: at(30) })], { handoffsRaised });
    expect(two.finding).toMatchObject({ slices: ["4", "5"] });
  });

  it("a merged row on a branch moved past its merge counts for nothing (RISA-2151)", () => {
    const stale = (n, extra = {}) =>
      quiet(n, {
        status: "merged (opus)",
        statusStale: true,
        mergedAt: at(90),
        branchMerged: false,
        ...extra,
      });
    const s = one(stale(4));
    expect(s).toMatchObject({ state: "quiet", action: "nudge" });
    expect(s.reason).not.toMatch(/_Status_/);
    // Merged at its tip, or never merged: the row holds, as before.
    const tip = one(quiet(4, { status: "merged (opus)", mergedAt: at(90), branchMerged: true }));
    expect(tip.action).toBe("none");
    expect(tip.reason).toMatch(/_Status_: merged/);
    expect(one(quiet(4, { status: "merged (opus)" })).action).toBe("none");
    // Two stale rows quiet at once are one finding; a merged one at its tip stays out.
    const two = run([
      stale(4),
      stale(5, { lastActivityAt: at(30) }),
      quiet(6, { status: "merged", branchMerged: true }),
    ]);
    expect(two.finding).toMatchObject({ slices: ["4", "5"] });
  });

  it("a quiet agent and its quiet orchestrator are one finding; a stopped orchestrator isn't quiet", () => {
    const orch = { lastActivityAt: at(26), stopped: false, running: false };
    const d = run([quiet()], { orchestrator: orch });
    expect(d.finding).toMatchObject({ slices: ["4"], orchestrator: true });
    expect(d.workers[0].action).toBe("none");
    expect(run([quiet()], { orchestrator: { ...orch, stopped: true } }).workers[0].action).toBe("nudge");
  });

  it("a sleep gap resets the clocks", () => {
    expect(one(quiet(), { clockFrom: NOW - 2 * M })).toMatchObject({ state: "ok", action: "none" });
    const clock = readingClock({ lastReadingAt: at(120) }, NOW, settings.sleepGapSec);
    expect(clock).toEqual({ clockFrom: NOW, gapSeconds: 7200 });
    expect(readingClock({ lastReadingAt: at(1) }, NOW, settings.sleepGapSec)).toEqual({
      clockFrom: null,
      gapSeconds: null,
    });
    expect(readingClock(null, NOW, settings.sleepGapSec, NOW - 3 * M).clockFrom).toBe(NOW - 3 * M);
    expect(readingClock({ lastReadingAt: at(1), clockFrom: at(30) }, NOW, 600).clockFrom).toBe(NOW - 30 * M);
  });
});

describe("a re-sent hand-off (RISA-1443)", () => {
  const handoff = { at: at(1), head: "abcdef0123456789", final: true, text: "done" };

  it("a raised final hand-off whose head is merged into the PRD branch gets none, naming the merge", () => {
    const w = one(worker(4, { handoff, handoffMerged: true }), { handoffsRaised: { 4: handoff.at } });
    expect(w).toMatchObject({ action: "none" });
    expect(w.reason).toMatch(/hand-off of abcdef0 already merged/);
    expect(w).not.toHaveProperty("handoffAt");
  });

  it("a never raised one whose branch merged since it, its tip moved by a fix round's merge, gets none (RISA-3688)", () => {
    const moved = { handoff, handoffMerged: true, branchMerged: false };
    const w = one(worker(4, { ...moved, mergedAt: at(0) }));
    expect(w).toMatchObject({ action: "none" });
    expect(w.reason).toMatch(/already merged/);
    // No merge since its fork: a no-op slice's hand-off is still raised (RISA-2532).
    expect(one(worker(4, moved))).toMatchObject({ action: "handoff", handoffAt: handoff.at });
  });

  it("one whose head is past the merge (a fix's new commit) is raised", () => {
    const w = one(worker(4, { handoff, handoffMerged: false }));
    expect(w).toMatchObject({ action: "handoff", handoffAt: handoff.at });
  });

  it("a merged slice's fix commit with a noted hand-off line is raised though _Status_ says merged (RISA-3389)", () => {
    // Merged at the old tip, restarted for a CI fix: its hand-off line carries a note, as the hook reads it.
    const text = "Hand-off: slice 6 (CI fix)\n\nFixed the failing test.";
    const fix = { at: at(2), head: "1904756460000000", final: isFinal(text, 6), text };
    const merged = { status: "merged (opus)", lastActivityAt: at(31), mergedAt: at(40) };
    const w = one(worker(6, { ...merged, handoff: fix, handoffMerged: false }), {
      handoffsRaised: { 6: at(60) },
    });
    expect(w).toMatchObject({ action: "handoff", handoffAt: fix.at });
    // No new commit: its raised hand-off's head is merged with its branch, and it stays quiet.
    const old = { at: at(60), head: "abcdef0123456789", final: true, text: "Hand-off: slice 6" };
    const idle = { ...merged, handoff: old, handoffMerged: true, branchMerged: true };
    expect(one(worker(6, idle), { handoffsRaised: { 6: old.at } }).action).toBe("none");
  });

  it("watchFacts carries each slice's merged flag, false when unread", () => {
    const f = (name) => ({
      name,
      dir: `/fixture/${name}`,
      branch: `slice/topic/${name.split("-")[1]}`,
      agents: [],
      unknown: false,
      lastActivityAt: null,
      stopped: false,
      running: [],
      leases: [],
      changes: [],
      lastProgressAt: null,
    });
    const out = watchFacts({
      topic: "topic",
      facts: [f("topic-4"), f("topic-5")],
      plan: {},
      asks: [],
      handoffs: { 4: handoff, 5: handoff },
      handoffsMerged: { 4: true },
    });
    expect(out.workers.map((w) => [w.n, w.handoffMerged])).toEqual([
      ["4", true],
      ["5", false],
    ]);
  });

  it("watchFacts sets a merged row aside once the branch moved past its merge (RISA-2151)", () => {
    const gone = {
      name: "topic-6",
      dir: "/fixture/topic-6",
      branch: "slice/topic/6",
      agents: [],
      unknown: false,
      lastActivityAt: null,
      stopped: false,
      running: [],
      leases: [],
      changes: [],
      lastProgressAt: null,
      headless: { live: false, name: "slice-topic-6", started: at(120), rotating: false },
    };
    const facts = (merged) =>
      watchFacts({
        topic: "topic",
        facts: [gone],
        plan: { 6: "merged (opus)" },
        asks: [],
        mergedAt: { 6: at(90) },
        branchesMerged: { 6: merged },
      }).workers[0];
    const stale = facts(false);
    expect(stale.statusStale).toBe(true);
    expect(stale.handoffMissing).toMatchObject({ restart: expect.stringMatching(/\S/) });
    const tip = facts(true);
    expect(tip.statusStale).toBe(false);
    expect(tip.handoffMissing).toBeNull();
  });
});

describe("a slice whose tip is already merged (RISA-4468)", () => {
  const gone = {
    name: "topic-7",
    dir: "/fixture/topic-7",
    branch: "slice/topic/7",
    agents: [],
    unknown: false,
    lastActivityAt: null,
    stopped: false,
    running: [],
    leases: [],
    changes: [],
    lastProgressAt: null,
    headless: { live: false, name: "slice-topic-7", started: at(120), rotating: false },
  };
  const facts = (extra) =>
    watchFacts({
      topic: "topic",
      facts: [gone],
      plan: {},
      asks: [],
      checks: { 7: { head: "b".repeat(40), checked: "b".repeat(40) } },
      ...extra,
    }).workers[0];

  it("reads merged, not lost, with a passing check and no hand-off", () => {
    expect(facts({}).handoffMissing).not.toBeNull();
    const w = facts({ tipsMerged: { 7: true } });
    expect(w.handoffMissing).toBeNull();
    const d = one(w);
    expect(d.state).not.toBe("handoff-missing");
    expect(d.action).toBe("none");
  });

  it("flags a hand-off naming a head other than the branch tip", () => {
    const handoff = { at: at(2), head: "a".repeat(40), final: true, text: "Hand-off: slice 7\n" };
    const off = facts({ handoffs: { 7: handoff } });
    expect(off.handoffOffTip).toEqual({ named: "a".repeat(40), tip: "b".repeat(40) });
    const d = one(off);
    expect(d.action).toBe("handoff");
    expect(d.reason).toContain("aaaaaaa");
    expect(d.reason).toContain("bbbbbbb");
    const on = facts({ handoffs: { 7: { ...handoff, head: "b".repeat(40) } } });
    expect(on.handoffOffTip).toBeNull();
    expect(one(on).reason).not.toContain("aaaaaaa");
  });
});

describe("a slice waiting on its own job (RISA-1496)", () => {
  const f = {
    name: "topic-4",
    dir: "/fixture/topic-4",
    branch: "slice/topic/4",
    agents: [
      {
        session: "prd-topic",
        agent: "a1",
        firstAt: at(30),
        lastActivityAt: at(12),
        stoppedAt: at(12),
        running: [],
      },
    ],
    unknown: false,
    lastActivityAt: at(12),
    stopped: false,
    running: [],
    leases: [],
    changes: [],
    lastProgressAt: at(12),
  };
  const job = (extra = {}) => ({
    id: "topic-4-20261124-114800-ab12",
    owner: "prd-topic",
    state: "running",
    ...extra,
  });
  const of = (jobs) => one(watchFacts({ topic: "topic", facts: [f], plan: {}, asks: [], jobs }).workers[0]);

  it("is stopped with no job, or with a job that isn't running or isn't its", () => {
    expect(of([])).toMatchObject({ state: "stopped", reason: "its stop is recorded" });
    expect(of([job({ state: "done" })])).toMatchObject({ state: "stopped" });
    expect(of([job({ state: "lost" })])).toMatchObject({ state: "stopped" });
    expect(of([job({ id: "topic-40-20261124-114800-ab12" })])).toMatchObject({ state: "stopped" });
  });

  it("is ok while its own job runs, named by its id or its owner", () => {
    expect(of([job()])).toMatchObject({
      state: "ok",
      action: "none",
      reason: "running job topic-4-20261124-114800-ab12",
    });
    expect(of([job({ id: "main-20261124-114800-ab12", owner: "topic-4" })])).toMatchObject({
      state: "ok",
      reason: "running job main-20261124-114800-ab12",
    });
  });

  // Reopened: a check run as a background Bash (no job) or progress after the stop.
  const after = (extra) =>
    one(watchFacts({ topic: "topic", facts: [{ ...f, ...extra }], plan: {}, asks: [], jobs: [] }).workers[0]);

  it("is not stopped with work after its recorded stop; with none since, it is", () => {
    const check = { source: "process", pid: 7, command: "pnpm exec vitest run", since: at(11) };
    expect(after({ running: [check] })).toMatchObject({
      state: "ok",
      reason: "running pnpm exec vitest run",
    });
    expect(after({ lastProgressAt: at(2) }).state).not.toBe("stopped");
    expect(after({ lastProgressAt: at(20) })).toMatchObject({ state: "stopped" });
  });
});

describe("a hung background command (RISA-4641)", () => {
  const f = {
    name: "topic-4",
    dir: "/fixture/topic-4",
    branch: "slice/topic/4",
    agents: [
      {
        session: "slice-topic-4",
        agent: null,
        firstAt: at(90),
        lastActivityAt: at(50),
        stoppedAt: at(50),
        running: [],
      },
    ],
    headless: { live: true, name: "slice-topic-4", started: at(90), ended: null, rotating: false },
    unknown: false,
    lastActivityAt: at(50),
    stopped: false,
    running: [{ source: "process", pid: 70, command: "pnpm exec prettier --write", since: at(51) }],
    leases: [],
    changes: [],
    lastProgressAt: at(55),
  };
  /** The processes: pnpm at 70 with COMMAND under it at 71, its processor SECONDS. */
  const table = (seconds, command = "node prettier.cjs --write") =>
    new Map([
      [70, { ppid: 1, seconds: 0.1, command: "pnpm exec prettier --write" }],
      [71, { ppid: 70, seconds, command }],
      [99, { ppid: 1, seconds: 900, command: "node other.mjs" }],
    ]);
  /** The slice read MIN minutes after a first reading that saw 0.2 s, SECONDS used by then. */
  const after = (min, seconds, { command, facts = f, extra = new Map() } = {}) => {
    const left = leftRunning(facts);
    if (!left) return one(watchFacts({ topic: "topic", facts: [facts], plan: {}, asks: [] }).workers[0]);
    const read = { roots: left.pids, from: left.endedAt };
    const prev = readIdle({ ...read, table: table(0.2, command), prev: null, now: NOW - min * M });
    const kept = readIdle({
      ...read,
      table: new Map([...table(seconds, command), ...extra]),
      prev,
      now: NOW,
    });
    const idle = kept ? { 4: kept } : {};
    return one(watchFacts({ topic: "topic", facts: [facts], plan: {}, asks: [], idle }).workers[0]);
  };

  it("is nudged past the quiet limit, not before, and before the busy-stale rule", () => {
    expect(after(25, 0.3)).toMatchObject({ state: "quiet", action: "nudge" });
    expect(after(15, 0.3)).toMatchObject({ state: "ok", action: "none" });
    expect(after(25, 0.3, { facts: { ...f, lastProgressAt: at(95), agents: f.agents } }).action).toBe(
      "nudge",
    );
  });

  it("is ok while it uses processor time or starts commands; a polling sleep is neither", () => {
    expect(after(25, 60)).toMatchObject({ state: "ok", action: "none" });
    const child = (command) => ({ extra: new Map([[72, { ppid: 71, seconds: 0, command }]]) });
    expect(after(25, 0.3, child("git status"))).toMatchObject({ state: "ok" });
    expect(after(25, 0.3, child("sleep 30"))).toMatchObject({ action: "nudge" });
  });

  it("is ok with a turn under way or a check queued for its lease, and with a known wait", () => {
    expect(after(25, 0.3, { command: "gh run watch 12" })).toMatchObject({ state: "ok", action: "none" });
    const queued = { ...f, leases: [{ kind: "check", waiting: true }] };
    expect(after(25, 0.3, { facts: queued })).toMatchObject({ state: "ok" });
    const working = { ...f, agents: [{ ...f.agents[0], stoppedAt: null }] };
    expect(after(25, 0.3, { facts: working })).toMatchObject({ state: "ok" });
  });

  it("two at once are each nudged, not one all-quiet finding", () => {
    const hung = (n) => worker(n, { running: ["cat"], idleSince: at(25), lastActivityAt: at(30) });
    const d = run([hung(4), hung(5)]);
    expect(d.finding).toBeNull();
    expect(d.workers.map((w) => w.action)).toEqual(["nudge", "nudge"]);
  });
});

describe("what the watch knows of a topic", () => {
  it("picks the topic's slices, their _Status_ state and the orchestrator", () => {
    const f = (name, branch, agents, extra = {}) => ({
      name,
      dir: `/fixture/${name}`,
      branch,
      agents,
      unknown: false,
      lastActivityAt: agents[0]?.lastActivityAt ?? null,
      stopped: false,
      running: [],
      leases: [],
      lastCommitAt: at(5),
      changes: [],
      lastChangeAt: null,
      lastProgressAt: at(5),
      ...extra,
    });
    const agent = {
      session: "prd-topic",
      agent: "a1",
      firstAt: at(30),
      lastActivityAt: at(2),
      stoppedAt: null,
      running: [],
    };
    const facts = [
      f("topic", "prd/topic", [{ ...agent, agent: null, lastActivityAt: at(3) }]),
      f("topic-4", "slice/topic/4", [agent], { changes: ["db/migrations/0009_x.sql"] }),
      f("other-4", "slice/other/4", [agent]),
    ];
    const plan = { 4: "handed off" };
    const out = watchFacts({ topic: "topic", facts, plan, asks: [{ id: "a3", text: "slice 4 is stuck" }] });
    expect(out.orchestrator).toEqual({ lastActivityAt: at(3), stopped: false, running: false });
    expect(out.workers).toEqual([
      expect.objectContaining({ n: "4", status: "handed off", dirty: true, openAsk: "a3" }),
    ]);
    expect(out.workers[0].risky).toMatch(/migration/);
  });

  it("parses a recheck time", () => {
    expect(parseUntil("+30m", NOW)).toBe(at(-30));
    expect(parseUntil("+2h", NOW)).toBe(at(-120));
    expect(parseUntil("2026-11-24T13:00:00Z", NOW)).toBe(at(-60));
    expect(parseUntil("soon", NOW)).toBeNull();
  });
});
