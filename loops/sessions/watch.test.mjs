// The watch (watch.ts): the pure decision on fictional facts, the marks file in a
// temporary folder, and the command on a throwaway .loops (no real worktree,
// session, ask or log).
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { gitInit, withOldGit } from "../test-support/git-init.mjs";
import {
  decide,
  formatReading,
  leftRunning,
  nextState,
  parseUntil,
  readBranchesMerged,
  readMarks,
  readTipMerged,
  reading,
  readingClock,
  settingsFrom,
  watchFacts,
  writeMark,
} from "./watch.ts";
import { runGroup, spawnGroup, tempDir, testTempDir } from "../test-support/test-temp.mjs";
import { isKnownWait, parseCpuTime, readIdle } from "./idle-command.ts";
import { isFinal } from "../build/handoff.ts";

// Every execFileSync the watch makes, passed through to the real one (RISA-3417).
const execCalls = vi.hoisted(() => /** @type {{ cmd: string, args: string[] }[]} */ ([]));
vi.mock("node:child_process", async (importOriginal) => {
  const real = /** @type {typeof import("node:child_process")} */ (await importOriginal());
  return {
    ...real,
    execFileSync: (/** @type {any[]} */ ...a) => {
      execCalls.push({ cmd: a[0], args: a[1] ?? [] });
      return /** @type {any} */ (real.execFileSync)(...a);
    },
  };
});

const HERE = dirname(fileURLToPath(import.meta.url));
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

describe("a slice's branch merged (RISA-2262)", () => {
  it("is merged once a merge commit on the PRD branch has its tip as a parent, not when only an ancestor", () => {
    const dir = realpathSync(testTempDir("watch-merged-"));
    const git = (...args) => {
      const r = runGroup(
        "git",
        ["-C", dir, "-c", "user.email=loop@example.test", "-c", "user.name=Fixture", ...args],
        { encoding: "utf8" },
      );
      if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    };
    gitInit(["-q", "-b", "prd/topic", dir]);
    git("commit", "-q", "--allow-empty", "-m", "chore: start");
    git("checkout", "-q", "-b", "slice/topic/4");
    // Freshly cut (not merged) is the RISA-2796 case below.
    const merged = () => readBranchesMerged([{ n: "4", name: "topic-4", dir }], "topic").merged;
    git("commit", "-q", "--allow-empty", "-m", "feat: work");
    expect(merged()).toEqual({ 4: false });
    git("checkout", "-q", "prd/topic");
    git("merge", "-q", "--no-ff", "-m", "merge slice 4", "slice/topic/4");
    git("checkout", "-q", "slice/topic/4");
    expect(merged()).toEqual({ 4: true });
    // A fix's new commit is past the merge.
    git("commit", "-q", "--allow-empty", "-m", "fix: more");
    expect(merged()).toEqual({ 4: false });
    // A slice cut at the PRD tip, that tip merged into another slice and that slice into
    // the PRD branch: the sync merge inside slice 5 isn't a merge of slice 6.
    git("checkout", "-q", "-b", "slice/topic/6", "prd/topic");
    git("checkout", "-q", "-b", "slice/topic/5", "prd/topic~1");
    git("commit", "-q", "--allow-empty", "-m", "feat: five");
    git("merge", "-q", "--no-ff", "-m", "merge prd/topic for a fix", "prd/topic");
    git("checkout", "-q", "prd/topic");
    git("commit", "-q", "--allow-empty", "-m", "chore: tip moves");
    git("merge", "-q", "--no-ff", "-m", "merge slice 5", "slice/topic/5");
    git("checkout", "-q", "slice/topic/6");
    expect(merged()).toEqual({ 4: false });
  });
});

describe("a slice whose merge git couldn't read (RISA-2796)", () => {
  it("names the slice and git's error, counted not merged; a clean read says nothing", () => {
    const clean = realpathSync(testTempDir("watch-merge-read-"));
    gitInit(["-q", "-b", "prd/topic", clean]);
    const git = (...args) =>
      runGroup("git", [
        "-C",
        clean,
        "-c",
        "user.email=loop@example.test",
        "-c",
        "user.name=Fixture",
        ...args,
      ]);
    git("commit", "-q", "--allow-empty", "-m", "chore: start");
    git("checkout", "-q", "-b", "slice/topic/4");
    // No prd branch at all: git can't read the merge.
    const broken = realpathSync(testTempDir("watch-merge-unread-"));
    gitInit(["-q", "-b", "slice/topic/5", broken]);
    const r = readBranchesMerged(
      [
        { n: "4", name: "topic-4", dir: clean },
        { n: "5", name: "topic-5", dir: broken },
      ],
      "topic",
    );
    expect(r.merged).toEqual({ 4: false, 5: false });
    expect(r.unread.map((u) => u.slice)).toEqual(["topic-5"]);
    const text = formatReading({ topic: "topic", gapSeconds: null, workers: [], unread: r.unread });
    const line = text.split("\n").find((l) => l.includes("topic-5"));
    expect(line).toContain(r.unread[0].error);
    expect(r.unread[0].error).not.toBe("");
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

  it("readTipMerged: a fast-forwarded tip is merged; a fresh branch at its fork isn't", () => {
    const dir = realpathSync(testTempDir("watch-tip-merged-"));
    const git = (...args) => {
      const r = runGroup(
        "git",
        ["-C", dir, "-c", "user.email=loop@example.test", "-c", "user.name=Fixture", ...args],
        { encoding: "utf8" },
      );
      if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
      return String(r.stdout).trim();
    };
    gitInit(["-q", "-b", "prd/topic", dir]);
    git("commit", "-q", "--allow-empty", "-m", "chore: start");
    git("checkout", "-q", "-b", "slice/topic/7");
    const tip = () => readTipMerged(dir, git("rev-parse", "HEAD"), "slice/topic/7", "prd/topic");
    expect(tip()).toBe(false);
    git("commit", "-q", "--allow-empty", "-m", "fix: work");
    expect(tip()).toBe(false);
    git("checkout", "-q", "prd/topic");
    git("merge", "-q", "--ff-only", "slice/topic/7");
    git("checkout", "-q", "slice/topic/7");
    expect(readBranchesMerged([{ n: "7", name: "topic-7", dir }], "topic").merged).toEqual({ 7: false });
    expect(tip()).toBe(true);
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

  it("a known wait is ok, and so are a turn under way and a check queued for its lease", () => {
    const loops = "/fixture/releases/v1.0.0/loops";
    for (const command of [
      `node ${loops}/dispatch/job.ts wait topic-4-x`,
      `node ${loops}/jobs/job.ts wait topic-4-x`,
      `node ${loops}/commands/job-front.ts wait topic-4-x`,
      `node ${loops}/jobs/job.ts poll --at x`,
      `node ${loops}/asks/message.ts messages --wait --main /fixture`,
      `node ${loops}/commands/message-front.ts messages --wait --main /fixture`,
      `node ${loops}/asks/ask.ts ask --wait a1`,
      `node ${loops}/asks/ask.ts asks --watch`,
      `node ${loops}/commands/ask-front.ts ask --wait a1`,
      `node ${loops}/commands/ask-front.ts asks --watch`,
      `node ${loops}/sessions/watch.ts topic --wait`,
      `node ${loops}/sessions/wait-any.ts --main /fixture`,
      "node /fixture/releases/v1.0.0/ci/ci.mjs run unit --wait",
      "gh run watch 12",
      `bash ${loops}/lease.sh wait check`,
      `bash ${loops}/check-run.sh slice`,
    ])
      expect(after(25, 0.3, { command }), command).toMatchObject({ state: "ok", action: "none" });
    // Words quoted in another command are no wait.
    expect(isKnownWait(`grep -r "node ${loops}/dispatch/job.ts wait" .`)).toBe(false);
    for (const file of ["commands/message-front.ts", "asks/message.ts"])
      expect(isKnownWait(`grep -r "node ${loops}/${file} messages --wait" .`), file).toBe(false);
    expect(isKnownWait(`node ${loops}/commands/message-front.ts messages --json`)).toBe(false);
    expect(isKnownWait(`node ${loops}/commands/ask-front.ts asks --relay`)).toBe(false);
    expect(isKnownWait(`grep -r "node ${loops}/commands/ask-front.ts ask --wait" .`)).toBe(false);
    const queued = { ...f, leases: [{ kind: "check", waiting: true }] };
    expect(after(25, 0.3, { facts: queued })).toMatchObject({ state: "ok" });
    const working = { ...f, agents: [{ ...f.agents[0], stoppedAt: null }] };
    expect(after(25, 0.3, { facts: working })).toMatchObject({ state: "ok" });
  });

  it("a baseline from before the turn's end or a sleep counts for nothing", () => {
    const prev = { at: at(30), cpu: { 70: 0.1, 71: 0.2 } };
    const read = { roots: [70], table: table(0.2), prev, now: NOW };
    expect(readIdle({ ...read, from: NOW - 40 * M })).toEqual(prev);
    expect(readIdle({ ...read, from: NOW - 10 * M })?.at).toBe(at(0));
  });

  it("two at once are each nudged, not one all-quiet finding", () => {
    const hung = (n) => worker(n, { running: ["cat"], idleSince: at(25), lastActivityAt: at(30) });
    const d = run([hung(4), hung(5)]);
    expect(d.finding).toBeNull();
    expect(d.workers.map((w) => w.action)).toEqual(["nudge", "nudge"]);
  });

  it("reads ps's times, with days, hours and hundredths", () => {
    expect(["0:00.32", "64:16", "01:02:03", "1-00:00:01"].map(parseCpuTime)).toEqual([
      0.32, 3856, 3723, 86401,
    ]);
  });
});

describe("watchFacts and the state", () => {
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

  it("keeps a pending action's first time and raises a finding once", () => {
    const d = { workers: [{ n: "4", action: "nudge" }], finding: { key: "4,5@x", raised: false } };
    const first = nextState(null, d, NOW - M, null, { raise: true });
    expect(first.actions).toEqual({ 4: { action: "nudge", since: at(1) } });
    expect(first.findings).toEqual(["4,5@x"]);
    const again = nextState(first, d, NOW, null);
    expect(again.actions[4].since).toBe(at(1));
    expect(nextState(again, { workers: [], finding: null }, NOW, null).actions).toEqual({});
  });

  it("parses a recheck time", () => {
    expect(parseUntil("+30m", NOW)).toBe(at(-30));
    expect(parseUntil("+2h", NOW)).toBe(at(-120));
    expect(parseUntil("2026-11-24T13:00:00Z", NOW)).toBe(at(-60));
    expect(parseUntil("soon", NOW)).toBeNull();
  });
});

describe("the command", () => {
  let root, loops, sessions, watchDir, sleeper;
  const env = () => ({
    ...process.env,
    RISA_SESSIONS_DIR: sessions,
    RISA_ASKS_DIR: join(root, "asks"),
    RISA_WATCH_DIR: watchDir,
    RISA_LEASE_ROOT: join(root, "lease"),
    RISA_BROWSER_LEASES: "",
    RISA_RUN_LOG: join(root, "none.jsonl"),
    RISA_CHECK_LOG: join(root, "none.log"),
    RISA_WATCH_POLL: "1",
    RISA_WATCH_WAKE: "off",
  });
  const watchWith = (extra, ...args) =>
    spawnSync("node", [join(HERE, "watch.ts"), "topic", ...args], {
      encoding: "utf8",
      env: { ...env(), ...extra },
    });
  const watch = (...args) => watchWith({}, ...args);
  // A slice's checkout at DIR: on its slice branch, one empty commit.
  const sliceRepo = (dir) => {
    gitInit(["-q", "-b", "slice/topic/4", dir]);
    spawnSync("git", [
      "-C",
      dir,
      "-c",
      "user.email=loop@example.test",
      "-c",
      "user.name=Fixture",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "chore: start",
    ]);
  };
  const beat = (lastMin) => {
    const t = new Date(Date.now() - lastMin * M).toISOString();
    const dir = join(loops, ".heartbeat", "prd-topic");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "agent1.json.tmp"),
      JSON.stringify({
        pid: sleeper.pid,
        agent: "agent1",
        worktree: "topic-4",
        firstAt: t,
        lastStart: t,
        lastEnd: t,
        running: {},
      }),
    );
    spawnSync("mv", [join(dir, "agent1.json.tmp"), join(dir, "agent1.json")]);
  };

  beforeAll(() => {
    root = realpathSync(tempDir("watch-"));
    loops = join(root, "main", ".loops");
    sessions = join(loops, ".sessions");
    watchDir = join(root, "watch");
    mkdirSync(sessions, { recursive: true });
    sliceRepo(join(loops, "topic-4"));
    // A live session the heartbeat belongs to: a process of our own, recorded as started now.
    sleeper = spawn("sleep", ["120"], { stdio: "ignore" });
    writeFileSync(
      join(sessions, "prd-topic.json"),
      JSON.stringify({ pid: sleeper.pid, kind: "prd", topic: "topic", started: new Date().toISOString() }),
    );
  });
  afterAll(() => {
    sleeper?.kill();
    rmSync(root, { recursive: true, force: true });
  });

  it("the slice fixture stops at a failed git init, before any later git command", () => {
    const dir = join(root, "old-git");
    const { error, calls } = withOldGit(() => sliceRepo(dir));
    expect(error?.message).toMatch(/^git init -q -b slice\/topic\/4 .* failed \(exit 129\)/);
    expect(calls).toEqual([`init -q -b slice/topic/4 ${dir}`]);
  });

  it("marks survive a new process; a bad mark is refused", () => {
    expect(watch("--mark", "4", "left", "--until", "+30m").status).toBe(0);
    expect(watch("--mark", "topic-4", "asked", "--ask", "a7").status).toBe(0);
    const marks = readMarks(watchDir, "topic");
    expect(marks[4].map((m) => m.mark)).toEqual(["left", "asked"]);
    expect(Date.parse(marks[4][0].until)).toBeGreaterThan(Date.now() + 29 * M);
    expect(marks[4][1].ask).toBe("a7");
    expect(watch("--mark", "4", "forgot").status).toBe(2);
    expect(watch("--mark", "x", "nudged").status).toBe(2);
    writeMark(watchDir, "fresh", { slice: "2", mark: "nudged", at: at(1) });
    expect(readMarks(watchDir, "fresh")).toEqual({ 2: [{ slice: "2", mark: "nudged", at: at(1) }] });
    rmSync(join(watchDir, "topic"), { recursive: true, force: true });
  });

  it("refuses a second restart mark of a slice", () => {
    expect(watch("--mark", "4", "restarted").status).toBe(0);
    const again = watch("--mark", "4", "restarted");
    expect(again.status).toBe(1);
    expect(again.stderr).toMatch(/restarted once already.*second restart is refused/);
    expect(readMarks(watchDir, "topic")[4].map((m) => m.mark)).toEqual(["restarted"]);
    rmSync(join(watchDir, "topic"), { recursive: true, force: true });
  });

  it("reports a state it can't write on stderr and still prints JSON", () => {
    mkdirSync(join(watchDir, "topic", "state.json"), { recursive: true });
    const r = watch("--json");
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/^watch: writing the state: /m);
    expect(JSON.parse(r.stdout).topic).toBe("topic");
    rmSync(join(watchDir, "topic"), { recursive: true, force: true });
  });

  // The plan's rows come from planning's one reader (RISA-4925): the builder's wave and the merge
  // were read as the state, and an added column moved it.
  it.each([
    [
      "a builder's table",
      "Part",
      "| Part | Title | Wave | State | Merge |",
      "| 4 | Crust | 2 | handed off | |",
    ],
    ["no wave column", "Slice", "| Slice | State | Merge |", "| 4 | handed off | abc |"],
    [
      "a column added before State",
      "Slice",
      "| Slice | Item | Wave | State |",
      "| 4: Crust | X-1 | 2 | handed off |",
    ],
  ])("reads a worker's state from the plan: %s", (_, unit, head, row) => {
    beat(30);
    const plans = join(loops, "topic", "plans");
    mkdirSync(plans, { recursive: true });
    writeFileSync(
      join(plans, "topic-plan.md"),
      `# Plan\n\n## Status\n\n${head}\n${head.replace(/[^|]+/g, " - ")}\n${row}\n\n## ${unit} 4: Crust\n`,
    );
    const r = JSON.parse(watch("--json").stdout);
    expect(r.workers).toEqual([
      expect.objectContaining({ action: "none", reason: expect.stringMatching(/_Status_: handed off$/) }),
    ]);
    rmSync(plans, { recursive: true, force: true });
    rmSync(join(watchDir, "topic"), { recursive: true, force: true });
  });

  it("reads the plan in the folder the config's paths.plans names", () => {
    beat(30);
    const folder = join(loops, "topic/work/plans");
    const config = join(root, "elsewhere.json");
    const own = JSON.parse(readFileSync(String(process.env.RISA_CONFIG), "utf8"));
    writeFileSync(config, JSON.stringify({ ...own, paths: { ...own.paths, plans: "work/plans" } }));
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "topic-plan.md"),
      "# Plan\n\n## Status\n\n| Slice | State |\n| - | - |\n| 4 | handed off |\n\n## Slice 4: Crust\n",
    );
    const r = JSON.parse(watchWith({ RISA_CONFIG: config }, "--json").stdout);
    expect(r.workers[0].reason).toMatch(/_Status_: handed off$/);
    rmSync(join(loops, "topic"), { recursive: true, force: true });
    rmSync(join(watchDir, "topic"), { recursive: true, force: true });
  });

  it("--wait times out with nothing to act on, then exits with the action on a stall", () => {
    beat(1);
    const calm = watch("--wait", "--timeout", "2");
    expect(calm.status).toBe(75);
    beat(30);
    const stall = watch("--wait", "--json", "--timeout", "30");
    expect(stall.status).toBe(0);
    const r = JSON.parse(stall.stdout);
    expect(r.workers).toEqual([
      expect.objectContaining({ name: "topic-4", state: "quiet", action: "nudge" }),
    ]);
    const state = JSON.parse(readFileSync(join(watchDir, "topic", "state.json"), "utf8"));
    expect(state.actions[4].action).toBe("nudge");
    expect(watch("--mark", "4", "nudged").status).toBe(0);
    expect(watch().stdout).toMatch(
      /^topic-4 +quiet +none +no tool call for 30m; nudged \d+s ago, no reply yet$/m,
    );
  });
});

describe("a reading of a command left running (RISA-4641)", () => {
  it("keeps its baseline between readings and nudges past the limit", () => {
    const root = realpathSync(testTempDir("watch-idle-"));
    const loops = join(root, "main", ".loops");
    const sessions = join(loops, ".sessions");
    const dir = join(loops, "topic-4");
    const beats = join(loops, ".heartbeat", "prd-topic");
    mkdirSync(sessions, { recursive: true });
    mkdirSync(beats, { recursive: true });
    gitInit(["-q", "-b", "slice/topic/4", dir]);
    // The hung command, in the slice's worktree, and the session its stopped agent beat for.
    const hung = spawnGroup("sleep", ["120"], { cwd: dir, stdio: "ignore" });
    try {
      const started = new Date().toISOString();
      writeFileSync(
        join(sessions, "prd-topic.json"),
        JSON.stringify({ pid: hung.pid, kind: "prd", topic: "topic", started }),
      );
      const ended = new Date(Date.now() - 30 * M).toISOString();
      writeFileSync(
        join(beats, "agent1.json"),
        JSON.stringify({
          ...{ pid: hung.pid, agent: "agent1", worktree: "topic-4", running: {} },
          ...{ firstAt: ended, lastStart: ended, lastEnd: ended, stoppedAt: ended },
        }),
      );
      const env = {
        ...process.env,
        RISA_SESSIONS_DIR: sessions,
        RISA_ASKS_DIR: join(root, "asks"),
        RISA_WATCH_DIR: join(root, "watch"),
        RISA_LEASE_ROOT: join(root, "lease"),
        RISA_BROWSER_LEASES: "",
        RISA_JOBS_DIR: join(root, "jobs"),
        RISA_RUN_LOG: join(root, "none.jsonl"),
        RISA_CHECK_LOG: join(root, "none.log"),
        RISA_WATCH_WAKE: "off",
      };
      const first = reading({ topic: "topic", env });
      expect(first.workers).toEqual([expect.objectContaining({ state: "ok", action: "none" })]);
      // The baseline it kept, as if taken 25 minutes ago.
      const file = join(root, "watch", "topic", "state.json");
      const state = JSON.parse(readFileSync(file, "utf8"));
      expect(Object.keys(state.idle[4].cpu)).toEqual([String(hung.pid)]);
      state.idle[4].at = new Date(Date.now() - 25 * M).toISOString();
      writeFileSync(file, JSON.stringify(state));
      const later = reading({ topic: "topic", env });
      expect(later.workers).toEqual([expect.objectContaining({ state: "quiet", action: "nudge" })]);
    } finally {
      hung.stopGroup();
    }
  });
});

describe("a plain reading's git and lsof calls (RISA-3417)", () => {
  let root, loops;
  const commit = (dir) =>
    spawnSync(
      "git",
      ["-C", dir, "-c", "user.email=loop@example.test", "-c", "user.name=Fixture"].concat([
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "chore: start",
      ]),
    );
  const repo = (name, branch) => {
    const dir = join(loops, name);
    gitInit(["-q", "-b", branch, dir]);
    commit(dir);
    writeFileSync(join(dir, "new.mjs"), "");
  };
  const env = () => ({
    ...process.env,
    RISA_SESSIONS_DIR: join(loops, ".sessions"),
    RISA_ASKS_DIR: join(root, "asks"),
    RISA_WATCH_DIR: join(root, "watch"),
    RISA_LEASE_ROOT: join(root, "lease"),
    RISA_BROWSER_LEASES: "",
    RISA_JOBS_DIR: join(root, "jobs"),
    RISA_RUN_LOG: join(root, "none.jsonl"),
    RISA_CHECK_LOG: join(root, "none.log"),
    RISA_WATCH_WAKE: "off",
  });
  /** One reading's git calls by worktree and its lsof calls. */
  const calls = (raise) => {
    execCalls.length = 0;
    const r = reading({ topic: "topic", env: env(), raise });
    /** @type {Record<string, string[]>} */
    const git = {};
    for (const c of execCalls.filter((c) => c.cmd === "git" && c.args[0] === "-C"))
      (git[c.args[1].slice(loops.length + 1)] ??= []).push(c.args[2]);
    return { r, git, lsof: execCalls.filter((c) => c.cmd === "lsof").length };
  };

  beforeAll(() => {
    root = realpathSync(tempDir("watch-calls-"));
    loops = join(root, "main", ".loops");
    mkdirSync(join(loops, ".sessions"), { recursive: true });
    repo("topic", "prd/topic");
    for (const n of [4, 5, 6]) repo(`topic-${n}`, `slice/topic/${n}`);
    // Another topic's slices and orchestrator: never this watch's to read.
    for (const n of [1, 2]) repo(`other-${n}`, `slice/other/${n}`);
    repo("other", "prd/other");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("reads git only in its own slices, one status each, one lsof at most, as --wait's first reading does", () => {
    const plain = calls(false);
    expect(plain.r.workers.map((w) => w.name)).toEqual(["topic-4", "topic-5", "topic-6"]);
    expect(Object.keys(plain.git).sort()).toEqual(["topic-4", "topic-5", "topic-6"]);
    for (const subs of Object.values(plain.git)) {
      expect(subs.filter((s) => s === "status")).toHaveLength(1);
      // log -1, status, a merge under way, HEAD and its check record, its branch merged.
      expect(subs.length).toBeLessThanOrEqual(6);
    }
    expect(plain.lsof).toBeLessThanOrEqual(1);
    const wait = calls(true);
    expect(wait.git).toEqual(plain.git);
    expect(wait.lsof).toBe(plain.lsof);
  });
});
