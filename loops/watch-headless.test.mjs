// The watch with hand-off files and headless slices (RISA-912): the pure reader and
// decision on fictional facts, and the command on a throwaway .loops (temp sessions,
// watch and hand-off folders; no real session).
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { toolCmd } from "./config/config.ts";
import { gitInit } from "./test-support/git-init.mjs";
import { decide, hasAction } from "./build/watch-decision.ts";
import { watchFacts } from "./build/watch-facts.ts";
import { settingsFrom } from "./build/watch-settings.ts";
import { nextState } from "./build/watch-state.ts";
import { factsOf } from "./commands/workers.ts";
import { recordLive } from "./sessions/liveness.ts";
import { tempDir } from "./test-support/test-temp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const NOW = Date.parse("2026-11-24T12:00:00Z");
const M = 60_000;
const at = (min) => new Date(NOW - min * M).toISOString();
const settings = settingsFrom({});

/** A slice worktree T-2 on slice/T/2, nothing changed. */
const tree = {
  name: "T-2",
  dir: "/m/.loops/T-2",
  branch: "slice/T/2",
  lastCommitAt: at(5),
  changes: [],
  lastChangeAt: null,
};
/** The headless slice's own session heartbeat: a turn that ended MIN minutes ago (a Stop). */
const sessionBeat = (min) => ({
  session: "slice-T-2",
  pid: 42,
  agent: null,
  worktree: "T-2",
  firstAt: at(60),
  lastStart: at(min + 1),
  lastEnd: at(min + 1),
  stoppedAt: at(min),
  running: {},
});
const headlessRecord = (extra = {}) => ({
  name: "slice-T-2",
  record: { pid: 42, kind: "slice", topic: "T", headless: "true", sessionId: "s1", ...extra },
  live: !extra.ended,
});
const facts = ({ heartbeats = [], records = [] } = {}) =>
  factsOf({ worktrees: [tree], heartbeats, leases: [], processes: [], records, now: NOW });
const workers = (f, handoffs = {}, unread = {}) =>
  watchFacts({ topic: "T", facts: f, plan: {}, asks: [], handoffs, unread }).workers;
const run = (ws, extra = {}) =>
  decide({ now: NOW, workers: ws, orchestrator: null, marks: {}, usual: null, settings, ...extra });

const final = (min = 2) => ({
  at: at(min),
  head: "abc123",
  sessionId: "s1",
  text: "Hand-off: slice 2\n\nall done",
  final: true,
});

describe("hand-offs in the decision", () => {
  const live = () =>
    workers(facts({ heartbeats: [sessionBeat(1)], records: [headlessRecord()] }), { 2: final() });

  it("a final hand-off is `handoff` once, then not again after it was raised", () => {
    const d = run(live());
    expect(d.workers[0]).toMatchObject({ n: "2", action: "handoff", handoffAt: at(2) });
    expect(d.workers[0].reason).toMatch(/final hand-off is in.*watch --handoff 2/);
    expect(hasAction(d)).toBe(true);
    const state = nextState(null, d, NOW, null, { raise: true });
    expect(state.handoffs).toEqual({ 2: at(2) });
    // Not raised by a plain reading.
    expect(nextState(null, d, NOW, null).handoffs).toEqual({});
    const again = run(live(), { handoffsRaised: state.handoffs });
    expect(again.workers[0].action).toBe("none");
    expect(hasAction(again)).toBe(false);
    // A newer one is raised again.
    const newer = workers(facts({ heartbeats: [sessionBeat(1)], records: [headlessRecord()] }), {
      2: final(1),
    });
    expect(run(newer, { handoffsRaised: state.handoffs }).workers[0].action).toBe("handoff");
  });

  it("comes before any other action, and a quiet slice with its final hand-off in is left alone", () => {
    const quiet = workers(facts({ heartbeats: [sessionBeat(30)], records: [headlessRecord()] }), {
      2: final(30),
    });
    expect(run(quiet).workers[0]).toMatchObject({ state: "quiet", action: "handoff" });
    const raised = run(quiet, { handoffsRaised: { 2: at(30) } }).workers[0];
    expect(raised).toMatchObject({ state: "quiet", action: "none" });
    expect(raised.reason).toMatch(/final hand-off is in/);
  });

  it("a non-final hand-off gives none", () => {
    const f = facts({ heartbeats: [sessionBeat(1)], records: [headlessRecord()] });
    const d = run(workers(f, { 2: { ...final(), final: false, text: "working" } }));
    expect(d.workers[0].action).toBe("none");
  });
});

describe("headless slices", () => {
  it("with session-level heartbeats (agent null, a Stop after a turn) reads neither unknown nor stopped", () => {
    const [f] = facts({ heartbeats: [sessionBeat(1)], records: [headlessRecord()] });
    expect(f).toMatchObject({ unknown: false, stopped: false, headless: { name: "slice-T-2", live: true } });
    expect(run(workers([f])).workers[0]).toMatchObject({ state: "ok", action: "none" });
  });

  it("quiet past the limit with no final hand-off: a nudge naming its SendMessage name", () => {
    const f = facts({ heartbeats: [sessionBeat(25)], records: [headlessRecord()] });
    const w = run(workers(f)).workers[0];
    expect(w).toMatchObject({ state: "quiet", action: "nudge" });
    expect(w.reason).toMatch(/SendMessage to slice-T-2/);
  });

  it("still quiet after an unreplied nudge: the restart line names `risa slice T 2 --restart`", () => {
    const f = facts({ heartbeats: [sessionBeat(25)], records: [headlessRecord()] });
    const w = run(workers(f), { marks: { 2: [{ mark: "nudged", at: at(12) }] } }).workers[0];
    expect(w).toMatchObject({ state: "quiet", action: "restart" });
    // The tool command: `risa` in a project, the fixture config's in the tests.
    expect(w.reason).toContain(`restart with ${toolCmd.prd} slice T 2 --restart`);
  });

  it("a headless record with `ended` and no hand-off reads handoff-missing with a restart (RISA-2752)", () => {
    const [f] = facts({ records: [headlessRecord({ ended: at(3) })] });
    expect(f).toMatchObject({ unknown: false, stopped: true });
    expect(run(workers([f])).workers[0]).toMatchObject({ state: "handoff-missing", action: "restart" });
  });

  it("a subagent slice (no record) reads as before", () => {
    const sub = {
      session: "prd-T",
      pid: 7,
      agent: "a1",
      worktree: "T-2",
      firstAt: at(60),
      lastStart: at(25),
      lastEnd: at(25),
      stoppedAt: null,
      running: {},
    };
    // The orchestrator's own session heartbeat naming the worktree isn't the slice's agent.
    const orch = { ...sessionBeat(1), session: "prd-T" };
    const [f] = facts({ heartbeats: [sub] });
    expect(f).toMatchObject({ unknown: false, stopped: false, headless: null });
    const w = run(workers([f])).workers[0];
    expect(w).toMatchObject({ state: "quiet", action: "nudge" });
    expect(w.reason).not.toMatch(/SendMessage|--restart/);
    expect(facts({ heartbeats: [orch] })[0].unknown).toBe(true);
    const stopped = facts({ heartbeats: [{ ...sub, stoppedAt: at(20) }] })[0];
    expect(stopped.stopped).toBe(true);
  });
});

describe("a live headless slice with no heartbeat yet (RISA-2679, RISA-2093)", () => {
  // Its base commit 3h old, the clocks last reset by a sleep 9h ago.
  const read = (startedMin) => {
    const f = factsOf({
      worktrees: [{ ...tree, lastCommitAt: at(180) }],
      heartbeats: [],
      leases: [],
      processes: [],
      records: [headlessRecord({ started: at(startedMin) })],
      now: NOW,
    });
    return run(workers(f), { clockFrom: NOW - 9 * 60 * M }).workers[0];
  };

  it("started 5 minutes ago: ok, neither quiet nor no-progress", () => {
    expect(read(5)).toMatchObject({ state: "ok", action: "none" });
  });

  it("started 3h ago with no calls: quiet since the session's start", () => {
    expect(read(180)).toMatchObject({ state: "quiet", since: at(180) });
  });
});

describe("a working in-session agent over an ended headless record (RISA-2778)", () => {
  // The slice respawned `--continue` as the orchestrator's subagent in the same worktree.
  const sub = (extra = {}) => ({
    session: "prd-T",
    pid: 7,
    agent: "a1",
    worktree: "T-2",
    firstAt: at(10),
    lastStart: at(2),
    lastEnd: at(2),
    stoppedAt: null,
    running: {},
    ...extra,
  });
  const gone = [headlessRecord({ ended: at(30) }), { ...headlessRecord(), live: false }];
  const read = (record, beat) => run(workers(facts({ heartbeats: [beat], records: [record] }))).workers[0];

  it("reads neither handoff-missing nor stopped while it works, no restart line", () => {
    for (const record of gone) {
      const w = read(record, sub());
      expect(w).toMatchObject({ state: "ok", action: "none" });
      expect(w.reason).not.toMatch(/--restart|--continue/);
    }
  });

  it("its long call reads busy, not quiet; a child left in the worktree is still not its command", () => {
    const call = { c1: { tool: "Bash", command: "pnpm check", at: at(25) } };
    const child = {
      pid: 77,
      cwd: tree.dir,
      command: "node /x/loops/message.mjs messages --wait",
      ageSeconds: 600,
    };
    for (const record of gone) {
      const [f] = factsOf({
        worktrees: [tree],
        heartbeats: [sub({ lastStart: at(25), lastEnd: at(26), running: call })],
        leases: [],
        processes: [child],
        records: [record],
        now: NOW,
      });
      const w = run(workers([f])).workers[0];
      expect(w).toMatchObject({ state: "ok", action: "none" });
      expect(w.reason).toMatch(/pnpm check/);
    }
  });

  it("once its stop is recorded with nothing after it: handoff-missing with a restart, as before", () => {
    for (const record of gone)
      expect(read(record, sub({ stoppedAt: at(1) }))).toMatchObject({
        state: "handoff-missing",
        action: "restart",
      });
    // Its record live: as before.
    const live = workers(
      facts({ heartbeats: [sessionBeat(1), sub({ stoppedAt: at(1) })], records: [headlessRecord()] }),
    );
    expect(run(live).workers[0]).toMatchObject({ state: "ok", action: "none" });
  });
});

describe("a message waiting for a handed-off headless slice (RISA-3078)", () => {
  // Handed off 30 minutes ago, its hand-off raised, idle since.
  const idle = (record = headlessRecord(), unread = { 2: at(15) }) =>
    workers(
      facts({ heartbeats: record.live ? [sessionBeat(30)] : [], records: [record] }),
      { 2: final(30) },
      unread,
    );
  const raised = { handoffsRaised: { 2: at(30) } };

  it("live, idle, a message unread past the unread age: a nudge naming its SendMessage, once", () => {
    const w = run(idle(), raised).workers[0];
    expect(w.action).toBe("nudge");
    expect(w.reason).toMatch(/SendMessage to slice-T-2/);
    const after = run(idle(), { ...raised, marks: { 2: [{ mark: "nudged", at: at(5) }] } });
    expect(after.workers[0].action).toBe("none");
    // Unread under the unread age: not yet.
    expect(run(idle(headlessRecord(), { 2: at(2) }), raised).workers[0].action).toBe("none");
  });

  it("merged (its hand-off's head and its branch in the PRD branch) still reads as nudge", () => {
    const f = facts({ heartbeats: [sessionBeat(30)], records: [headlessRecord()] });
    const merged = (unread) =>
      watchFacts({
        topic: "T",
        facts: f,
        plan: {},
        asks: [],
        handoffs: { 2: final(30) },
        handoffsMerged: { 2: true },
        branchesMerged: { 2: true },
        unread,
      }).workers;
    expect(run(merged({ 2: at(15) }), raised).workers[0].action).toBe("nudge");
    expect(run(merged({}), raised).workers[0].action).toBe("none");
  });

  it("a fix round's plain-text stop after a raised hand-off, merged or not, still reads as nudge", () => {
    const f = facts({ heartbeats: [sessionBeat(20)], records: [headlessRecord()] });
    const stop = { ...final(20), firstFinalAt: at(60), text: "Fixed the blocker." };
    const read = (unread, merged) =>
      run(
        watchFacts({
          topic: "T",
          facts: f,
          plan: {},
          asks: [],
          handoffs: { 2: stop },
          handoffsMerged: { 2: merged },
          branchesMerged: { 2: merged },
          unread,
        }).workers,
        { handoffsRaised: { 2: at(60) } },
      ).workers[0].action;
    for (const merged of [false, true]) {
      expect(read({ 2: at(15) }, merged)).toBe("nudge");
      expect(read({}, merged)).toBe("none");
    }
  });

  it("with no unread message it reads as before", () => {
    expect(run(idle(headlessRecord(), {}), raised).workers[0]).toMatchObject({
      state: "quiet",
      action: "none",
    });
  });

  it("ended (its record `ended`, or its pid gone without it), a message unread: stopped, restart once (RISA-3016)", () => {
    for (const ended of [headlessRecord({ ended: at(20) }), { ...headlessRecord(), live: false }]) {
      const w = run(idle(ended), raised).workers[0];
      expect(w).toMatchObject({ state: "stopped", action: "restart" });
      expect(w.reason).toContain(`${toolCmd.prd} slice T 2 --restart`);
      // No unread message: nothing to restart for; restarted after the message: not again.
      expect(run(idle(ended, {}), raised).workers[0]).toMatchObject({ state: "stopped", action: "none" });
      const marks = { 2: [{ mark: "restarted", at: at(5) }] };
      expect(run(idle(ended), { ...raised, marks }).workers[0].action).toBe("none");
    }
  });
});

describe("a headless session gone from the daemon, a child of it still running (RISA-3453)", () => {
  const record = { ...headlessRecord().record, bgId: "b1", started: at(90) };
  // Its pid still runs: a husk kept by the `messages --wait` it left.
  const pidRuns = () => ({ state: "running", proc: { startedMs: Date.parse(record.started) } });
  const daemon = (state) => () => (state === "live" ? { state, pid: 42 } : { state });
  const child = {
    pid: 77,
    cwd: tree.dir,
    command: "node /x/v0.20.3/loops/message.mjs messages --wait --main /m",
    ageSeconds: 600,
  };
  const read = (state) => {
    const live = recordLive(record, { now: NOW, daemon: daemon(state), probe: pidRuns });
    const f = factsOf({
      worktrees: [tree],
      heartbeats: live ? [sessionBeat(30)] : [],
      leases: [],
      processes: [child],
      records: [{ name: "slice-T-2", record, live }],
      now: NOW,
    });
    // Handed off, a fix request unread in its mailbox.
    return run(workers(f, { 2: final(30) }, { 2: at(15) }), { handoffsRaised: { 2: at(30) } }).workers[0];
  };

  it("no daemon row: stopped with its restart line, not ok running the child", () => {
    const w = read("gone");
    expect(w).toMatchObject({ state: "stopped", action: "restart" });
    expect(w.reason).toContain(`${toolCmd.prd} slice T 2 --restart`);
  });

  it("its daemon row there: ok running the child, as before", () => {
    expect(read("live")).toMatchObject({ state: "ok", action: "none" });
  });

  it("a failed daemon read goes by its pid", () => {
    expect(read("unknown")).toMatchObject({ state: "ok" });
  });
});

describe("the command", () => {
  let root, loops, sessions, watchDir;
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
  const watch = (...args) =>
    spawnSync("node", [join(HERE, "commands", "watch-front.ts"), "T", ...args], {
      encoding: "utf8",
      env: env(),
    });
  const handoffFile = () => join(root, "main", ".loops", ".handoffs", "T", "2.json");
  const writeHandoff = (body) => {
    mkdirSync(dirname(handoffFile()), { recursive: true });
    writeFileSync(handoffFile(), JSON.stringify(body));
  };

  beforeAll(() => {
    root = realpathSync(tempDir("watch-headless-"));
    loops = join(root, "main", ".loops");
    sessions = join(loops, ".sessions");
    watchDir = join(root, "watch");
    mkdirSync(sessions, { recursive: true });
    const dir = join(loops, "T-2");
    gitInit(["-q", "-b", "slice/T/2", dir]);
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
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("--handoff exits 1 with none; --wait returns 0 on a new final hand-off, then --handoff 2 prints it", () => {
    const none = watch("--handoff", "2");
    expect(none.status).toBe(1);
    expect(none.stderr).toMatch(/T-2 has no hand-off/);
    // A --wait with nothing to act on: --timeout 0 reads once, as every poll does, and exits
    // 75; a longer timeout only repeats that reading on unchanged files (RISA-3852).
    expect(watch("--wait", "--timeout", "0").status).toBe(75);
    writeHandoff({
      at: new Date().toISOString(),
      head: "abc123",
      sessionId: "s1",
      text: "Hand-off: slice 2\n\nbuilt it",
      final: false,
    });
    expect(watch("--wait", "--timeout", "0").status).toBe(75);
    const atFinal = new Date().toISOString();
    writeHandoff({
      at: atFinal,
      head: "def456",
      sessionId: "s1",
      text: "Hand-off: slice 2\n\nbuilt it",
      final: true,
    });
    const woke = watch("--wait", "--json", "--timeout", "30");
    expect(woke.status).toBe(0);
    expect(JSON.parse(woke.stdout).workers).toEqual([
      expect.objectContaining({ name: "T-2", action: "handoff" }),
    ]);
    const state = JSON.parse(readFileSync(join(watchDir, "T", "state.json"), "utf8"));
    expect(state.handoffs).toEqual({ 2: atFinal });
    // Raised: --wait doesn't return on it again.
    expect(watch("--wait", "--timeout", "0").status).toBe(75);
    const shown = watch("--handoff", "2");
    expect(shown.status).toBe(0);
    expect(shown.stdout).toContain(`at: ${atFinal}`);
    expect(shown.stdout).toContain("head: def456");
    expect(shown.stdout).toContain("Hand-off: slice 2\n\nbuilt it");
  });

  it("a slice whose record is marked rotating is left alone within the grace, restarted past it (RISA-3511)", () => {
    rmSync(handoffFile(), { force: true });
    const read = (min, extra = {}) => {
      const ago = (m) => new Date(Date.now() - m * M).toISOString();
      const record = { ...headlessRecord().record, ended: ago(min), rotating: true, rotatingAt: ago(min) };
      writeFileSync(join(sessions, "slice-T-2.json"), JSON.stringify({ ...record, ...extra }));
      return JSON.parse(watch("--json").stdout).workers[0];
    };
    expect(read(1)).toMatchObject({ state: "ok", action: "none" });
    expect(read(1, { rotating: undefined })).toMatchObject({ state: "handoff-missing", action: "restart" });
    expect(read(6)).toMatchObject({ state: "handoff-missing", action: "restart" });
  });
});
