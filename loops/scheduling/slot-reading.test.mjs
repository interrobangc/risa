// The slice slots counted from values (slot-reading.ts), no folder on disk: the budget, the full/ok/off state,
// which slices count live, stale or finished, and which claims count. The facts and the command are
// loops/dispatch/slice-budget.test.mjs's; the scripts that wait on it, commands/start-gate.test.mjs's.
import { describe, expect, it } from "vitest";
import {
  budgetState,
  claimState,
  isDevServer,
  isMailWait,
  liveSlices,
  sayBudget,
  sliceBudget,
  sliceStarts,
  staleSlices,
} from "./slot-reading.ts";

describe("the slice budget", () => {
  it("is the check slots times 3, and RISA_MAX_SLICES wins", () => {
    expect(sliceBudget({})).toEqual({ budget: 6, slots: 2, from: "check slots" });
    expect(sliceBudget({ RISA_CHECK_SLOTS: "3" })).toMatchObject({ budget: 9, slots: 3 });
    expect(sliceBudget({ RISA_CHECK_SLOTS: "3", RISA_MAX_SLICES: "4" })).toMatchObject({
      budget: 4,
      from: "RISA_MAX_SLICES",
    });
    for (const bad of ["", "0", "-1", "2.5", "lots"]) {
      expect(sliceBudget({ RISA_MAX_SLICES: bad }).budget).toBe(6);
      expect(sliceBudget({ RISA_CHECK_SLOTS: bad }).budget).toBe(6);
    }
  });

  it("is full at the budget, off with the load gate off, and never full unread", () => {
    expect(budgetState(5, {}).state).toBe("ok");
    expect(budgetState(6, {}).state).toBe("full");
    expect(budgetState(7, {}).state).toBe("full");
    expect(budgetState(1, { RISA_MAX_SLICES: "1" }).state).toBe("full");
    expect(budgetState(9, { RISA_LOAD_GATE: "off" }).state).toBe("off");
    expect(budgetState(9, { RISA_LEASES: "off" }).state).toBe("off");
    expect(budgetState(null, {}).state).toBe("unread");
    expect(sayBudget(budgetState(6, {}))).toBe(
      "slice budget: 6 of 6 live slices (2 check slots x 3): FULL, new slices wait",
    );
    expect(sayBudget(budgetState(1, { RISA_MAX_SLICES: "4" }))).toBe(
      "slice budget: 1 of 4 live slices (RISA_MAX_SLICES)",
    );
  });

  it("counts a slice live by its live headless session or a working subagent", () => {
    const rec = (name, live, extra = {}) => ({ name, live, record: { headless: "true", pid: 1, ...extra } });
    const slices = ["a-1", "a-2", "a-3", "a-4", "a-5", "a-6"];
    const records = [
      rec("slice-a-1", true),
      rec("slice-a-2", false),
      rec("slice-a-3", true, { ended: "2026-11-30T00:00:00Z" }),
      { name: "slice-a-4", live: true, record: { pid: 1 } },
    ];
    const heartbeats = [
      { session: "prd-a", agent: "x", worktree: "a-5", stoppedAt: null, running: {} },
      { session: "prd-a", agent: "y", worktree: "a-6", stoppedAt: "2026-11-30T00:00:00Z", running: {} },
      { session: "prd-a", agent: null, worktree: "a-4", stoppedAt: null, running: {} },
    ];
    expect(liveSlices({ slices, records, heartbeats })).toEqual(["a-1", "a-5"]);
  });

  // RISA-2378: a merged slice's record that outlived its session took a slot ("7 of 6 live").
  it("counts only slices whose session is live, naming the stale records", () => {
    const rec = (name, live) => ({ name: `slice-${name}`, live, record: { headless: "true", pid: 1 } });
    const slices = ["b-1", "b-2", "b-3", "b-4", "b-5", "b-6"];
    const records = slices.map((s) => rec(s, s !== "b-2" && s !== "b-5"));
    const args = { slices, records, heartbeats: [] };
    expect(liveSlices(args)).toHaveLength(4);
    expect(budgetState(liveSlices(args).length, {}).state).toBe("ok");
    expect(staleSlices(args)).toEqual(["b-2", "b-5"]);
  });

  // RISA-2380: slices handed off and idle, waiting for their merge, held slots ("full 8 6").
  it("counts a slice handed off with its session idle as finished; handed off and working, live", () => {
    const rec = (name) => ({ name: `slice-${name}`, live: true, record: { headless: "true", pid: 1 } });
    const slices = ["c-1", "c-2", "c-3", "c-4", "c-5", "c-6"];
    const own = (name, beat) => ({
      session: `slice-${name}`,
      agent: null,
      worktree: name,
      running: {},
      ...beat,
    });
    const stopped = { stoppedAt: "2026-12-06T10:00:00Z", busyAt: "2026-12-06T09:50:00Z" };
    const heartbeats = [
      own("c-1", stopped),
      own("c-2", stopped),
      // Handed off, then woken for a fix: at work, and woken but not yet started.
      own("c-3", { stoppedAt: null, busyAt: "2026-12-06T10:05:00Z" }),
      own("c-4", { ...stopped, busyAt: "2026-12-06T10:05:00Z" }),
      // Stopped with no hand-off: live.
      own("c-5", stopped),
    ];
    const args = { slices, records: slices.map(rec), heartbeats, handedOff: ["c-1", "c-2", "c-3", "c-4"] };
    expect(liveSlices(args)).toEqual(["c-3", "c-4", "c-5", "c-6"]);
    expect(budgetState(liveSlices(args).length, {}).state).toBe("ok");
    expect(staleSlices(args)).toEqual([]);
  });

  // RISA-2400: a stack slice's dev server, run in the background, kept it live after its hand-off.
  it("counts a handed-off slice whose only background work is its dev server as finished", () => {
    const rec = (name) => ({ name: `slice-${name}`, live: true, record: { headless: "true", pid: 1 } });
    const slices = ["d-1", "d-2", "d-3", "d-4"];
    const bg = (...commands) =>
      Object.fromEntries(commands.map((command, i) => [`t${i}`, { command, at: "2026-12-06T09:00:00Z" }]));
    const own = (name, background) => ({
      session: `slice-${name}`,
      agent: null,
      worktree: name,
      running: {},
      stoppedAt: "2026-12-06T10:00:00Z",
      busyAt: "2026-12-06T09:50:00Z",
      background,
    });
    const serve = "cd /tmp/w/.loops/d && risa serve";
    const heartbeats = [
      own("d-1", bg(serve)),
      own("d-2", bg("risa job run --label dev -- risa serve")),
      // Any other background work keeps it live, beside the server or chained after it.
      own("d-3", bg(serve, "cd /tmp/w && risa job run --label t -- pnpm test")),
      own("d-4", bg("cd /tmp/w && risa serve && pnpm test")),
    ];
    const args = { slices, records: slices.map(rec), heartbeats, handedOff: slices };
    expect(liveSlices(args)).toEqual(["d-3", "d-4"]);
  });

  // RISA-2577: every headless slice keeps `risa messages --wait` in the background after its
  // hand-off, so a merged slice held its slot ("full 6 6") until it was ended by hand.
  it("counts a handed-off slice whose only background work is its mail wait as finished", () => {
    const rec = (name) => ({ name: `slice-${name}`, live: true, record: { headless: "true", pid: 1 } });
    const slices = ["e-1", "e-2", "e-3", "e-4", "e-5"];
    const bg = (...commands) =>
      Object.fromEntries(commands.map((command, i) => [`t${i}`, { command, at: "2026-12-06T09:00:00Z" }]));
    const own = (name, background) => ({
      session: `slice-${name}`,
      agent: null,
      worktree: name,
      running: {},
      stoppedAt: "2026-12-06T10:00:00Z",
      busyAt: "2026-12-06T09:50:00Z",
      background,
    });
    const mail = "cd /tmp/w/.loops/e-1 && risa messages --wait";
    const heartbeats = [
      own("e-1", bg(mail)),
      own("e-2", bg(mail, "cd /tmp/w && risa serve")),
      // A job wait beside it is work; so is a slice not handed off.
      own("e-3", bg(mail, "cd /tmp/w && risa job wait 12 --timeout 170")),
      own("e-4", bg(mail)),
      own("e-5", bg("cd /tmp/w && risa job wait 12")),
    ];
    const args = { slices, records: slices.map(rec), heartbeats, handedOff: ["e-1", "e-2", "e-3", "e-5"] };
    expect(liveSlices(args)).toEqual(["e-3", "e-4", "e-5"]);
    expect(staleSlices(args)).toEqual([]);
  });

  // RISA-2722: a subagent killed mid-turn never writes its stop, so its heartbeat held a slot for
  // as long as its orchestrator lived ("8 of 6 live").
  it("counts an unstopped subagent quiet past the bound, with nothing in the background, as gone", () => {
    const now = Date.parse("2026-12-08T12:00:00Z");
    const ago = (min) => new Date(now - min * 60_000).toISOString();
    const beat = (worktree, extra) => ({
      session: "prd-f",
      agent: worktree,
      worktree,
      stoppedAt: null,
      ...extra,
    });
    const heartbeats = [
      beat("f-1", { busyAt: ago(5), running: {} }),
      beat("f-2", { busyAt: ago(90), lastEnd: ago(80), running: {} }),
      beat("f-3", { busyAt: ago(90), running: { t: { tool: "Bash", at: ago(2) } } }),
      beat("f-4", {
        busyAt: ago(90),
        running: {},
        background: { t: { command: "risa job run -- pnpm test" } },
      }),
      beat("f-5", { busyAt: ago(90), running: {}, background: { t: { command: "risa messages --wait" } } }),
    ];
    const args = { slices: ["f-1", "f-2", "f-3", "f-4", "f-5"], records: [], heartbeats, now };
    expect(liveSlices(args)).toEqual(["f-1", "f-3", "f-4"]);
    expect(liveSlices({ ...args, quietMs: 120 * 60_000 })).toEqual(["f-1", "f-2", "f-3", "f-4", "f-5"]);
  });

  it("never counts a merged slice live, and names it stale", () => {
    const slices = ["f-1", "f-2"];
    const rec = (/** @type {string} */ s) => ({
      name: `slice-${s}`,
      live: true,
      record: { headless: "true" },
    });
    const args = { slices, records: slices.map(rec), heartbeats: [], merged: ["f-1"] };
    expect(liveSlices(args)).toEqual(["f-2"]);
    expect(staleSlices(args)).toEqual(["f-1"]);
  });

  it("gives each slice's latest start, live or ended, from its record or its subagent", () => {
    const records = [
      { name: "slice-j-1", live: false, record: { started: "2026-12-08T10:00:00Z", ended: "x" } },
    ];
    const beat = (/** @type {string} */ at) => ({
      session: "prd-j",
      agent: at,
      worktree: "j-1",
      firstAt: at,
    });
    const heartbeats = [beat("2026-12-08T11:00:00Z"), beat("2026-12-08T09:00:00Z")];
    expect(sliceStarts({ slices: ["j-1", "j-2"], records, heartbeats })).toEqual({
      "j-1": Date.parse("2026-12-08T11:00:00Z"),
    });
  });

  it("gives a slice that already holds a slot, live or by its claim, the same one again", () => {
    const now = 1_000_000;
    const claim = { path: "/w/h-2", at: now - 1000, ms: 60_000 };
    const ask = (/** @type {string} */ slice, more = {}) =>
      claimState({ held: ["/w/h-1"], claims: [claim], slice, budget: 2, now, ...more });
    expect(ask("/w/h-1")).toEqual({ state: "held", count: 2 });
    expect(ask("/w/h-2")).toEqual({ state: "held", count: 2 });
    expect(ask("/w/h-3")).toEqual({ state: "full", count: 2 });
    expect(ask("/w/h-3", { budget: 3 })).toEqual({ state: "ok", count: 2 });
    // The claim past its bound, or its slice started since it was taken: it counts none.
    expect(ask("/w/h-3", { now: now + 60_000 })).toEqual({ state: "ok", count: 1 });
    expect(ask("/w/h-3", { starts: { "/w/h-2": now } })).toEqual({ state: "ok", count: 1 });
  });

  it("reads a mail wait only bare, after set-up", () => {
    const wait = (command) => isMailWait({ command });
    expect(wait("risa messages --wait")).toBe(true);
    expect(wait("cd /tmp/w && export X=1 && pnpm prd messages --wait")).toBe(true);
    expect(wait("risa messages fixes-bug --wait --timeout 600")).toBe(true);
    expect(wait("cd /tmp/w && risa wait any")).toBe(true);
    expect(wait("risa wait check")).toBe(false);
    expect(wait("risa messages")).toBe(false);
    expect(wait("risa job wait 12")).toBe(false);
    expect(wait("risa messages --wait && pnpm test")).toBe(false);
    expect(wait("risa messages --wait; risa messages --wait")).toBe(false);
    expect(wait(null)).toBe(false);
  });

  // RISA-2406: only `&&` and `;` split steps, and a lazy job prefix read a later `-- risa serve`.
  it("reads a serve beside other work on &, || or | as more than the dev server", () => {
    const server = (command) => isDevServer({ command });
    expect(server("risa serve")).toBe(true);
    expect(server("risa job run dev -- risa serve")).toBe(true);
    expect(server("cd /tmp/w && risa serve > log 2>&1")).toBe(true);
    expect(server("risa serve & pnpm test")).toBe(false);
    expect(server("risa serve || pnpm test")).toBe(false);
    expect(server("risa serve | tee x")).toBe(false);
    expect(server("risa job run x -- pnpm test -- risa serve")).toBe(false);
  });
});
