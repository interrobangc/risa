// The drain on headless sessions and side agents (drain-core.mjs limitActions and swapActions,
// resume-decision.ts resumeDecision), pure: a headless slice or a side agent (headless or in a tab)
// has no managed record, yet the usage kill ends it and the swap holds a slice; the resume
// only clears a slice's mark. And a tab side's settings (host.mjs sessionSettings) carry the
// context watch. Every session and reading here is made up.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { END_WAIT_MS, LIMITED_ERROR, SWAP_ERROR, limitActions, swapActions } from "./drain-core.mjs";
import { sessionSettings } from "../config/host.mjs";
import { resumeDecision } from "./resume-decision.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

const MIN = 60_000;
const NOW = Date.parse("2026-11-28T12:00:00Z");
const iso = (/** @type {number} */ t) => new Date(t).toISOString();
const limited = { state: /** @type {const} */ ("limited"), why: "5-hour window at 99%" };

const live = (name, pid, extra = {}) => ({ name, pid, live: true, managed: false, ...extra });

describe("limitActions on headless sessions", () => {
  const sessions = [
    live("slice-t-1", 101, { kind: "slice" }),
    live("side-main-x", 102, { kind: "side" }),
    live("hotfix-x", 103),
    live("backlog", 104, { kind: "backlog", managed: true }),
  ];

  it("ends a slice and a side agent, and still reports the hand-opened and backlog ones", () => {
    const acts = limitActions({ sessions, landing: new Set(), stalls: {}, drain: limited, now: NOW });
    expect(acts.filter((a) => a.type === "end")).toEqual([
      { type: "end", session: "slice-t-1", pid: 101 },
      { type: "end", session: "side-main-x", pid: 102 },
    ]);
    const report = acts.find((a) => a.type === "report");
    expect(report?.sessions).toEqual(["backlog", "hotfix-x"]);
    expect(report?.text).toContain("one opened by hand");
    expect(report?.text).not.toContain("slice-t-1");
    expect(report?.text).not.toContain("side-main-x");
  });

  it("kills each one END_WAIT_MS past its limited mark, waits before", () => {
    const mark = (pid, at) => ({ pid, at: iso(at), error: LIMITED_ERROR });
    const acts = limitActions({
      sessions,
      landing: new Set(),
      stalls: { "slice-t-1": mark(101, NOW - END_WAIT_MS), "side-main-x": mark(102, NOW - 1000) },
      reported: ["hotfix-x", "backlog"],
      drain: limited,
      now: NOW,
    });
    expect(acts).toEqual([
      { type: "kill", session: "slice-t-1", pid: 101 },
      { type: "wait", session: "side-main-x", why: "sent TERM; waiting for it to end" },
    ]);
  });

  it("ends a tab side session on a limited account like a headless slice, never a backlog or inbox one", () => {
    // As session.sh records a tab side (job-agent.mjs tabLine): kind side, not managed, not headless.
    const tab = live("side-main-y", 106, { kind: "side" });
    const all = [
      live("slice-t-1", 101, { kind: "slice", headless: "true" }),
      tab,
      live("backlog", 104, { kind: "backlog", managed: true }),
      live("inbox", 107, { kind: "inbox", managed: true }),
    ];
    // Their own (old) account is limited; the dispatcher's is not.
    const drains = Object.fromEntries(all.map((s) => [s.name, limited]));
    const normal = { state: /** @type {const} */ ("normal"), why: "under the drain line" };
    const acts = limitActions({
      sessions: all,
      landing: new Set(),
      stalls: {},
      drain: normal,
      drains,
      now: NOW,
    });
    expect(acts.filter((a) => a.type === "end")).toEqual([
      { type: "end", session: "slice-t-1", pid: 101 },
      { type: "end", session: "side-main-y", pid: 106 },
    ]);
    expect(acts.find((a) => a.type === "report")?.sessions).toEqual(["backlog", "inbox"]);
  });

  it("takes a name's prefix as its kind when the record names none", () => {
    const acts = limitActions({
      sessions: [live("slice-t-2", 105)],
      landing: new Set(),
      stalls: {},
      drain: limited,
      now: NOW,
    });
    expect(acts).toEqual([{ type: "end", session: "slice-t-2", pid: 105 }]);
  });
});

describe("swapActions on headless sessions", () => {
  const swap = { account: "work", from: "personal", at: iso(NOW - 20 * MIN) };
  const graceMs = 15 * MIN;
  const sessions = [live("slice-t-1", 101, { kind: "slice" }), live("side-main-x", 102, { kind: "side" })];
  const readings = [
    { session: "slice-t-1", pid: 101, account: "personal" },
    { session: "side-main-x", pid: 102, account: "personal" },
  ];

  it("holds and, past the grace, ends a slice on the old account; names a side agent", () => {
    const step = swapActions({
      sessions,
      readings,
      current: "work",
      expected: { "prd-t": "work", "slice-t-1": "personal" },
      swap,
      now: NOW,
      graceMs,
    });
    expect(step.holding).toBe(true);
    expect(step.held).toEqual(["slice-t-1"]);
    expect(step.actions.filter((a) => a.type !== "report")).toEqual([
      { type: "end", session: "slice-t-1", pid: 101 },
    ]);
    const report = step.actions.find((a) => a.type === "report");
    expect(report?.sessions).toEqual(["side-main-x"]);
  });

  it("holds a slice without ending it inside the grace, and kills it past its swap mark", () => {
    const inside = swapActions({
      sessions,
      readings,
      current: "work",
      expected: { "prd-t": "work" },
      swap: { ...swap, at: iso(NOW - 5 * MIN) },
      now: NOW,
      graceMs,
    });
    expect(inside.held).toEqual(["slice-t-1"]);
    expect(inside.actions).toEqual([]);
    const marked = swapActions({
      sessions,
      readings,
      current: "work",
      expected: { "prd-t": "work" },
      stalls: { "slice-t-1": { pid: 101, at: iso(NOW - END_WAIT_MS), error: SWAP_ERROR } },
      reported: ["side-main-x"],
      swap,
      now: NOW,
      graceMs,
    });
    expect(marked.actions).toEqual([{ type: "kill", session: "slice-t-1", pid: 101 }]);
  });

  it("leaves a slice alone whose reading matches its prd's expected account", () => {
    const step = swapActions({
      sessions: [sessions[0]],
      readings,
      current: "work",
      expected: { "prd-t": "personal" },
      swap,
      now: NOW,
      graceMs,
    });
    expect(step).toMatchObject({ holding: false, held: [], actions: [], old: {} });
  });

  it("leaves a slice on the account swapped to though its prd runs on the old one (RISA-2747)", () => {
    // The orchestrator opened on personal (its record's account); its headless slice runs under
    // Claude Code's default (work, null): never ended for the swap to work.
    const step = swapActions({
      sessions: [sessions[0]],
      readings: [{ session: "slice-t-1", pid: 101, account: null }],
      current: null,
      expected: { "prd-t": "/home/x/.claude-personal" },
      swap: { ...swap, at: iso(NOW - 2 * 24 * 60 * MIN) },
      now: NOW,
      graceMs,
    });
    expect(step).toMatchObject({ holding: false, held: [], actions: [], old: {} });
  });
});

describe("resumeDecision on headless sessions", () => {
  it("clears a passed mark on a slice and files no report for it", () => {
    const d = resumeDecision({
      marks: [
        {
          session: "slice-t-1",
          stalled: { at: iso(NOW - 120 * MIN), error: "limited", resetsAt: iso(NOW - MIN), pid: 101 },
        },
        { session: "side-main-x", stalled: { at: iso(NOW - 120 * MIN), error: SWAP_ERROR, pid: 102 } },
      ],
      sessions: [
        { name: "slice-t-1", live: false, managed: false, pid: 101 },
        { name: "side-main-x", live: false, managed: false, pid: 102 },
      ],
      worktrees: [{ name: "t", branch: "prd/t" }],
      drain: { state: "normal", why: "under the drain line" },
      now: NOW,
    });
    expect(d.clear).toEqual(["side-main-x", "slice-t-1"]);
    expect(d.claim).toEqual([]);
    expect(d.report).toBeNull();
    expect(d.acts).toEqual([]);
  });
});

describe("a tab side session's settings", () => {
  it("carry the context hook beside the job result Stop hook", () => {
    const dir = testTempDir("risa-side-settings-");
    // An empty config folder and no project config: nothing of this checkout's own.
    const env = { CLAUDE_CONFIG_DIR: dir, RISA_CONFIG: join(dir, "risa.json"), HOME: dir };
    const settings = JSON.parse(sessionSettings("side", env, "side-main-y"));
    const commands = (/** @type {string} */ event) =>
      (settings.hooks[event] ?? []).flatMap((/** @type {any} */ m) => m.hooks.map((h) => h.command));
    for (const event of ["PreToolUse", "PostToolUse"])
      expect(commands(event).some((c) => c.includes("RISA_CONTEXT_HOOK"))).toBe(true);
    const stop = commands("Stop");
    expect(stop.some((c) => c.includes("RISA_CONTEXT_HOOK"))).toBe(true);
    expect(stop.some((c) => c.includes("job-agent.mjs") && c.includes("stop-hook"))).toBe(true);
  });
});
