// The stuck orchestrator's tick (B-408): dispatch.mjs on dispatch-fixture.mjs's
// throwaway repo, with a stub rotate.sh. Its decision is
// dispatch-stuck-decision.test.mjs's.
import { execFileSync } from "node:child_process";
import { lineWith } from "../test-support/line-with.ts";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { STUCK_OPTIONS, STUCK_PLAN_OPTIONS } from "./dispatch-stuck.ts";
import { STUCK_SESSION } from "./names.ts";
import { spawnGroup } from "../test-support/test-temp.mjs";
import {
  loops,
  sessions,
  asks,
  state,
  scripts,
  calls,
  helperStarts,
  ok,
  dstate,
  setClock,
  T0,
  answer,
  askFile,
  until,
  setRows,
  useDispatchRepo,
  worktree,
} from "./dispatch-fixture.mjs";

useDispatchRepo();

// What the decision makes of the facts (an answer, a retry's wait, a heartbeat never written, a
// session opened by hand, a paused dispatcher) is dispatch-stuck-decision.test.mjs's, in process.
// The ticks here show the dispatcher reading the facts and acting: each dispatcher run is
// seconds of node children (RISA-3644), so no case ticks only to see a decision hold again.

const ROTATE_SH = `#!/usr/bin/env bash
echo "$*" >> "$STUB_STATE/rotate.calls"
[[ ! -e $STUB_STATE/refuse ]] || { echo "rotate: plan has uncommitted changes" >&2; exit 1; }
echo "rotating"
`;

describe("the stuck tick", () => {
  let procs = [];
  const heartbeats = () => join(loops, ".heartbeat");
  const iso = (secs) => new Date(secs * 1000).toISOString();
  /** A live, managed, run-through orchestrator on a real process. */
  const liveOrchestrator = (script = "while :; do sleep 1; done", extra = {}) => {
    const child = spawnGroup("bash", ["-c", script], { stdio: "ignore" });
    procs.push(child);
    mkdirSync(sessions, { recursive: true });
    writeFileSync(
      join(sessions, "prd-x.json"),
      JSON.stringify({
        pid: child.pid,
        kind: "prd",
        topic: "x",
        managed: true,
        auto: true,
        started: new Date().toISOString(),
        ...extra,
      }),
    );
    return child.pid;
  };
  const beat = (pid, lastSecs, file = "session.json", extra = {}, folder = "prd-x") => {
    mkdirSync(join(heartbeats(), folder), { recursive: true });
    writeFileSync(
      join(heartbeats(), folder, file),
      JSON.stringify({
        session: "prd-x",
        pid,
        agent: file === "session.json" ? null : file.replace(/\.json$/, ""),
        lastStart: iso(lastSecs),
        lastEnd: iso(lastSecs),
        stoppedAt: null,
        running: {},
        ...extra,
      }),
    );
  };
  const stuckAsks = () =>
    readdirSync(asks)
      .map((f) => askFile(f.replace(/\.json$/, "")))
      .filter((a) => a.session === STUCK_SESSION);
  const tryAsks = () => (existsSync(asks) ? stuckAsks() : []);

  beforeAll(() => writeFileSync(scripts("sessions/rotate.sh"), ROTATE_SH));
  beforeEach(() => {
    for (const d of [heartbeats(), join(loops, ".watch")]) rmSync(d, { recursive: true, force: true });
  });
  afterEach(() => {
    for (const c of procs)
      try {
        process.kill(-c.pid, "SIGKILL");
      } catch {
        /* gone */
      }
    procs = [];
  });

  it("files one waiting question under its own session, pushes it, and asks once per stall", () => {
    const pid = liveOrchestrator();
    beat(pid, T0 - 40 * 60);
    expect(ok()).toContain("stuck: prd-x asked (");
    const [a] = stuckAsks();
    expect(a).toMatchObject({ kind: "question", topic: "x", options: STUCK_OPTIONS, defaults: false });
    expect(a.text).toContain("prd-x looks stuck");
    expect(helperStarts()).toHaveLength(1);
    expect(dstate().stuck.sessions["prd-x"]).toMatchObject({ pid, askId: a.id });
    // Never defaults, however long it waits, and isn't asked again.
    setClock(T0 + 24 * 3600);
    writeFileSync(
      join(loops, ".dispatch.json"),
      JSON.stringify({ ...dstate(), stuck: { ...dstate().stuck, lastTickAt: (T0 + 24 * 3600 - 60) * 1000 } }),
    );
    ok();
    expect(stuckAsks()).toHaveLength(1);
    expect(askFile(a.id).answeredAt).toBeFalsy();
  });

  it('rotates mid-wave on "rotate it now"; a refusal files one report', () => {
    const pid = liveOrchestrator();
    beat(pid, T0 - 40 * 60);
    ok();
    writeFileSync(join(state, "refuse"), "");
    answer(stuckAsks()[0].id, STUCK_OPTIONS[0]);
    setClock(T0 + 60);
    expect(ok()).toEqual(lineWith(/^stuck: .*\bprd-x\b.*\brefused\b/));
    expect(calls("rotate")).toEqual(["x --mid-wave --reason stuck"]);
    const reports = stuckAsks().filter((a) => a.kind === "report");
    expect(reports).toHaveLength(1);
    expect(reports[0].text).toContain("its rotation was refused");
    rmSync(join(state, "refuse"));
    setClock(T0 + 60 + 30 * 60);
    writeFileSync(
      join(loops, ".dispatch.json"),
      JSON.stringify({ ...dstate(), stuck: { ...dstate().stuck, lastTickAt: (T0 + 30 * 60) * 1000 } }),
    );
    expect(ok()).toContain("stuck: prd-x rotating");
    expect(calls("rotate")).toHaveLength(2);
    expect(stuckAsks().filter((a) => a.kind === "report")).toHaveLength(1);
  });

  it('"leave it" leaves that stall alone; a stall that ends clears it', () => {
    const pid = liveOrchestrator();
    beat(pid, T0 - 40 * 60);
    ok();
    answer(stuckAsks()[0].id, STUCK_OPTIONS[1]);
    setClock(T0 + 60);
    expect(ok()).toContain("means leave it for prd-x");
    expect(calls("rotate")).toEqual([]);
    expect(stuckAsks()).toHaveLength(1);
    beat(pid, T0 + 100);
    setClock(T0 + 180);
    expect(ok()).toContain("stuck: prd-x cleared");
    expect(dstate().stuck.sessions["prd-x"]).toBeUndefined();
  });

  it("asks about one whose only command under it is watch --wait; a pnpm prd command holds it", async () => {
    const waiting = liveOrchestrator(`bash -c "while :; do sleep 1; done # pnpm prd watch x --wait"; true`);
    beat(waiting, T0 - 40 * 60);
    await until(() => {
      try {
        return execFileSync("pgrep", ["-P", String(waiting)], { encoding: "utf8" }).trim() !== "";
      } catch {
        return false;
      }
    });
    expect(ok()).toContain("stuck: prd-x asked");
    for (const c of procs) process.kill(-c.pid, "SIGKILL");
    procs = [];
    rmSync(join(loops, ".dispatch.json"), { force: true });
    rmSync(asks, { recursive: true, force: true });
    const landing = liveOrchestrator(`bash -c "while :; do sleep 1; done # pnpm prd land x"; true`);
    beat(landing, T0 - 40 * 60);
    await until(() => {
      try {
        return execFileSync("pgrep", ["-P", String(landing)], { encoding: "utf8" }).trim() !== "";
      } catch {
        return false;
      }
    });
    expect(ok()).not.toContain("stuck:");
    expect(tryAsks()).toEqual([]);
  });

  it("files no question for a backgrounded slot-wait loop still running under it; asks once it is gone", async () => {
    const loop = "until test -e /nonexistent/slot-free; do sleep 1; done";
    const pid = liveOrchestrator(`bash -c "${loop}"; true`);
    const waiting = { t1: { command: loop, at: iso(T0 - 41 * 60), taskId: "b1" } };
    beat(pid, T0 - 40 * 60, "session.json", { background: waiting });
    await until(() => {
      try {
        return execFileSync("pgrep", ["-P", String(pid)], { encoding: "utf8" }).trim() !== "";
      } catch {
        return false;
      }
    });
    expect(ok()).not.toContain("stuck:");
    expect(tryAsks()).toEqual([]);
    // Another command in the entry: no process of it runs, so nothing holds it.
    beat(pid, T0 - 40 * 60, "session.json", { background: { t1: { ...waiting.t1, command: "sleep 3600" } } });
    expect(ok()).toContain("stuck: prd-x asked");
  });

  it("a topic its row holds with no slice worktree raises no question; with one it does (RISA-3144)", () => {
    const pid = liveOrchestrator();
    beat(pid, T0 - 40 * 60);
    setRows([{ topic: "x", state: "running", flags: ["standing", "hold"] }]);
    expect(ok()).not.toContain("stuck:");
    worktree("x-2", "slice/x/2");
    expect(ok()).toContain("stuck: prd-x asked");
  });

  it("asks about a hung slice agent's session, from its heartbeat file", () => {
    const pid = liveOrchestrator();
    beat(pid, T0 - 40 * 60);
    beat(pid, T0 - 90 * 60, "a1.json", { running: { t1: { tool: "Bash", at: iso(T0 - 90 * 60) } } });
    expect(ok()).toContain("stuck: prd-x asked");
  });

  it("asks about a watch action left unhandled, from the watch's file, while its slice's worktree stands", () => {
    const pid = liveOrchestrator();
    beat(pid, T0 - 60);
    mkdirSync(join(loops, ".watch", "x"), { recursive: true });
    writeFileSync(
      join(loops, ".watch", "x", "state.json"),
      JSON.stringify({ actions: { 2: { action: "restart", since: iso(T0 - 35 * 60) } } }),
    );
    // Slice 2's worktree gone (its wave landed): the action left behind is no one's (RISA-1581).
    expect(ok()).not.toContain("stuck:");
    worktree("x-2", "slice/x/2");
    expect(ok()).toContain("stuck: prd-x asked");
    expect(stuckAsks()[0].text).toContain("slice 2's watch action (restart)");
  });

  it("leaves alone a recent agent and a session opened by hand, read from their files", () => {
    let pid = liveOrchestrator();
    beat(pid, T0 - 40 * 60);
    beat(pid, T0 - 5 * 60, "a1.json");
    expect(ok()).not.toContain("stuck:");
    rmSync(heartbeats(), { recursive: true, force: true });
    pid = liveOrchestrator(undefined, { managed: false });
    beat(pid, T0 - 40 * 60);
    expect(ok()).not.toContain("stuck:");
    // A quiet orchestrator whose headless slice, a session of its own, just worked (RISA-5559).
    pid = liveOrchestrator();
    beat(pid, T0 - 40 * 60);
    const slice = { kind: "slice", topic: "x", pid, started: new Date().toISOString() };
    writeFileSync(join(sessions, "slice-x-2.json"), JSON.stringify(slice));
    beat(pid, T0 - 5 * 60, "session.json", { session: "slice-x-2" }, "slice-x-2");
    expect(ok()).not.toContain("stuck:");
    expect(tryAsks()).toEqual([]);
  });

  it("a paused dispatcher asks nothing and writes no clock, but its own tick time moves", () => {
    const pid = liveOrchestrator();
    beat(pid, T0 - 40 * 60);
    // The clocks a tick at T0 leaves and --pause's mark (the command's own test is pause-command.test.mjs), written.
    const paused = { at: new Date(T0 * 1000).toISOString(), why: "t" };
    writeFileSync(
      join(loops, ".dispatch.json"),
      JSON.stringify({ paused, lastTickAt: T0 * 1000, stuck: { lastTickAt: T0 * 1000, clockFrom: null } }),
    );
    setClock(T0 + 60);
    const out = ok();
    expect(out).toContain("paused");
    expect(out).not.toContain("stuck:");
    expect(tryAsks()).toEqual([]);
    // A paused tick writes nothing, its clocks neither.
    expect(dstate().stuck).toEqual({ lastTickAt: T0 * 1000, clockFrom: null });
    // But the tick's own heartbeat (risa status's last tick) still moves.
    expect(dstate().lastTickAt).toBe((T0 + 60) * 1000);
  });

  it("a tick gap resets the clocks: the stall counts again from the wake", () => {
    const pid = liveOrchestrator();
    beat(pid, T0 - 40 * 60);
    writeFileSync(
      join(loops, ".dispatch.json"),
      JSON.stringify({ stuck: { lastTickAt: (T0 - 3600) * 1000 } }),
    );
    expect(ok()).not.toContain("stuck:");
    expect(dstate().stuck.clockFrom).toBe(T0 * 1000);
    // The ticks between, written not run (each dispatcher run is a child, RISA-2805):
    // the last a minute ago, so no gap resets the clock, and at 30 minutes from the wake it asks.
    setClock(T0 + 30 * 60);
    writeFileSync(
      join(loops, ".dispatch.json"),
      JSON.stringify({ ...dstate(), stuck: { ...dstate().stuck, lastTickAt: (T0 + 29 * 60) * 1000 } }),
    );
    expect(ok()).toContain("stuck: prd-x asked");
    expect(dstate().stuck.clockFrom).toBe(T0 * 1000);
  });

  // RISA-2225: a managed planner idle on its Agent call, its plan skeptic dead.
  it("files one planner stall question with no rotation, and dismisses it once the planner is active", () => {
    const child = spawnGroup("bash", ["-c", "while :; do sleep 1; done"], { stdio: "ignore" });
    mkdirSync(sessions, { recursive: true });
    writeFileSync(
      join(sessions, "plan-t.json"),
      JSON.stringify({
        pid: child.pid,
        kind: "plan",
        topic: "t",
        managed: true,
        started: new Date().toISOString(),
      }),
    );
    const planBeat = (lastSecs, file = "session.json", extra = {}) => {
      mkdirSync(join(heartbeats(), "plan-t"), { recursive: true });
      writeFileSync(
        join(heartbeats(), "plan-t", file),
        JSON.stringify({
          session: "plan-t",
          pid: child.pid,
          agent: file === "session.json" ? null : file.replace(/\.json$/, ""),
          lastStart: iso(lastSecs),
          lastEnd: iso(lastSecs),
          stoppedAt: null,
          running: {},
          ...extra,
        }),
      );
    };
    planBeat(T0 - 40 * 60, "session.json", { running: { t1: { tool: "Agent", at: iso(T0 - 40 * 60) } } });
    planBeat(T0 - 35 * 60, "s1.json");
    expect(ok()).toContain("stuck: plan-t asked (");
    const [a] = stuckAsks();
    expect(a).toMatchObject({ kind: "question", topic: "t", options: STUCK_PLAN_OPTIONS, defaults: false });
    expect(a.options).not.toContain(STUCK_OPTIONS[0]);
    // Active again: the stall clears and its question is dismissed.
    planBeat(T0 + 100);
    setClock(T0 + 180);
    expect(ok()).toContain("stuck: plan-t cleared");
    expect(askFile(a.id).doneAt).toBeTruthy();
    expect(calls("rotate")).toEqual([]);
    rmSync(join(sessions, "plan-t.json"));
  });

  it("several going quiet together raise one report and no question", () => {
    const pid = liveOrchestrator();
    beat(pid, T0 - 40 * 60);
    const child = spawnGroup("bash", ["-c", "while :; do sleep 1; done"], { stdio: "ignore" });
    procs.push(child);
    writeFileSync(
      join(sessions, "prd-y.json"),
      JSON.stringify({
        pid: child.pid,
        kind: "prd",
        topic: "y",
        managed: true,
        auto: true,
        started: new Date().toISOString(),
      }),
    );
    mkdirSync(join(heartbeats(), "prd-y"), { recursive: true });
    writeFileSync(
      join(heartbeats(), "prd-y", "session.json"),
      JSON.stringify({
        session: "prd-y",
        pid: child.pid,
        agent: null,
        lastEnd: iso(T0 - 45 * 60),
        running: {},
      }),
    );
    expect(ok()).toEqual(lineWith(/^stuck: reported prd-x, prd-y\b/));
    setClock(T0 + 60);
    ok();
    const all = stuckAsks();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ kind: "report" });
    expect(all[0].text).toContain("prd-x, prd-y went quiet together");
  });
});
