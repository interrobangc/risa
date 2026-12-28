// The dispatcher (`pnpm prd dispatch`: dispatch.mjs): its pure parts, one tick
// per action, and the load gate and rules through a tick, on the throwaway repo
// dispatch-fixture.mjs sets up. Its other tests are split by group so Vitest's
// workers spread them: dispatch-{code,lock,deaths,requests,keep-alive,
// stuck-decision,stuck-tick,drain}.test.mjs.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { relativeImports } from "../test-support/test-backlog-files.mjs";
import { runGroup } from "../test-support/test-temp.mjs";
import { MAX_REOPENS } from "../scheduling/pick-facts.ts";
import { ROTATING_GRACE_MS } from "../sessions/door.ts";
import {
  PICKUP_EVERY_S,
  TIDY_EVERY_MS,
  answerAction,
  pickupDue,
  pickupEvery,
  sessionLine,
  tidyDue,
} from "../dispatch.mjs";
import {
  root,
  main,
  loops,
  sessions,
  asks,
  calls,
  openCalls,
  ok,
  okRun,
  dstate,
  logText,
  setRows,
  setClock,
  deadRecord,
  worktree,
  useDispatchRepo,
  askFile,
  T0,
  until,
} from "./dispatch-fixture.mjs";
import { parse } from "./args.ts";
import { prdCapOf } from "./state.ts";
import { waveMinOf, writeGo } from "../scheduling/door.ts";
import { workSwitch } from "../config/machine.ts";

useDispatchRepo();

/** One tick's result as fields (`dispatch --json`): the pick, caps, load, work switch, drain, swap. */
const result = (args = ["--once"], extra) => JSON.parse(ok([...args, "--json"], extra));
const dry = (extra) => result(["--dry-run"], extra);
/** The topics the pick passed over. */
const passed = (res) => res.pick.reasons.map((x) => x.topic).filter(Boolean);

describe("the pure parts", () => {
  it("reads a reopen ask's answer", () => {
    expect(answerAction("reopen again")).toBe("reset");
    expect(answerAction("1")).toBe("reset");
    expect(answerAction("Reopen it")).toBe("reset");
    expect(answerAction("hold the topic")).toBe("hold");
    expect(answerAction("hold")).toBe("hold");
    expect(answerAction("2")).toBe("hold");
    expect(answerAction("no idea")).toBeNull();
    expect(answerAction(null)).toBeNull();
  });

  it("tidies only on an idle, unpaused tick six hours after the last", () => {
    const idle = { action: "none", paused: false };
    expect(tidyDue({ lastTidy: 0 }, TIDY_EVERY_MS, idle)).toBe(true);
    expect(tidyDue({ lastTidy: 0 }, TIDY_EVERY_MS - 1, idle)).toBe(false);
    expect(tidyDue({ lastTidy: 0 }, TIDY_EVERY_MS, { action: "start", paused: false })).toBe(false);
    expect(tidyDue({ lastTidy: 0 }, TIDY_EVERY_MS, { action: "none", paused: true })).toBe(false);
    expect(tidyDue({}, TIDY_EVERY_MS, idle)).toBe(false);
  });

  it("picks up once a period, never paused or off; RISA_PICKUP_EVERY sets the period", () => {
    const every = pickupEvery(undefined);
    expect(every).toBe(PICKUP_EVERY_S * 1000);
    expect(pickupEvery("60")).toBe(60_000);
    expect(pickupEvery("nope")).toBe(every);
    expect(pickupEvery("off")).toBeNull();
    expect(pickupDue({}, 0, { paused: false, everyMs: every })).toBe(true);
    expect(pickupDue({ lastPickup: 0 }, every - 1, { paused: false, everyMs: every })).toBe(false);
    expect(pickupDue({ lastPickup: 0 }, every, { paused: false, everyMs: every })).toBe(true);
    expect(pickupDue({}, 0, { paused: true, everyMs: every })).toBe(false);
    expect(pickupDue({}, 0, { paused: false, everyMs: null })).toBe(false);
  });

  it("builds the run-through, managed session lines, with no item ids", () => {
    expect(sessionLine({ kind: "plan", topic: "t", dir: "/l/plan-t", wrapper: "/b/session.sh" })).toBe(
      `cd /l/plan-t && /b/session.sh plan-t --auto --managed -- --model opus --remote-control plan-t "$(/b/prompt.sh plan t --auto)"`,
    );
    expect(sessionLine({ kind: "prd", topic: "t", dir: "/l/t", wrapper: "/b/session.sh" })).toBe(
      `cd /l/t && /b/session.sh prd-t --auto --managed -- --model opus --remote-control prd-t "$(/b/prompt.sh orchestrator t --auto)"`,
    );
  });
});

describe("one tick per action", () => {
  it("start: makes the PRD worktree, writes a managed record, starts a run-through orchestrator in the background", () => {
    setRows([{ topic: "a", state: "planned" }]);
    expect(result(["--once"], { STUB_NEW_MAKE: "1" }).pick).toMatchObject({ action: "start", topic: "a" });
    expect(calls("new")).toEqual(["prd a"]);
    // session.sh's arguments (the prompt stub prints nothing); no tab.
    expect(calls("session")).toEqual([
      "prd-a --auto --managed --headless -- --model opus --remote-control prd-a ",
    ]);
    expect(openCalls()).toEqual([]);
    expect(JSON.parse(readFileSync(join(sessions, "prd-a.json"), "utf8"))).toMatchObject({
      kind: "prd",
      topic: "a",
      managed: true,
      auto: true,
    });
    expect(logText()).toMatch(/^\S+Z /);
  });

  it("plan: makes the plan worktree and opens a managed, run-through planner with no item ids", () => {
    setRows([{ topic: "p", state: "to-write", waiting: 4 }]);
    expect(result(["--once"], { STUB_NEW_MAKE: "1" }).pick).toMatchObject({ action: "plan", topic: "p" });
    expect(calls("new")).toEqual(["plan p"]);
    const [start] = calls("session");
    expect(start).toBe("plan-p --auto --managed --headless -- --model opus --remote-control plan-p ");
    expect(start).not.toMatch(/B-\d/);
  });

  it("plan: a design-fable row's planner opens on Fable", () => {
    setRows([{ topic: "pd", state: "to-write", waiting: 1, flags: ["design-fable", "design"] }]);
    ok(["--once"], { STUB_NEW_MAKE: "1" });
    expect(calls("session")[0]).toContain("--model fable --remote-control plan-pd ");
  });

  it("the PRD cap defaults to four, and RISA_MAX_PRDS overrides it", () => {
    // The cap's value is prdCapOf's, in process; the dry run shows a tick reads it and holds a
    // start at it (a dispatcher run is seconds of children, RISA-3644).
    const capFile = join(loops, ".prd-cap");
    expect(prdCapOf(capFile, {}).cap).toBe(4);
    expect(prdCapOf(capFile, { RISA_MAX_PRDS: "5" }).cap).toBe(5);
    const names = ["w", "x", "y"];
    for (const n of names) worktree(n, `prd/${n}`);
    setRows([...names.map((topic) => ({ topic, state: "running" })), { topic: "a", state: "planned" }]);
    expect(dry({ RISA_MAX_PRDS: "3" })).toMatchObject({ pick: { action: "none" }, caps: { prds: 3 } });
  });

  // One dispatcher run a case: each is seconds of node and git starts, 10 s and more at a
  // load of 10-15, against the case's 20 s (RISA-4400).
  it("--cap stores the PRD cap and posts a notice", () => {
    ok(["--cap", "2"]);
    expect(readFileSync(join(loops, ".prd-cap"), "utf8")).toBe("2\n");
    expect(readdirSync(join(loops, ".notices")).length).toBeGreaterThan(0);
    for (const bad of ["0", "20", "two", ""]) expect(() => parse(["--cap", bad])).toThrow();
  });

  it("a stored cap is read every tick over RISA_MAX_PRDS, and lowering it ends nothing", () => {
    const names = ["w", "x", "y"];
    for (const n of names) worktree(n, `prd/${n}`);
    setRows([...names.map((topic) => ({ topic, state: "running" })), { topic: "a", state: "planned" }]);
    writeFileSync(join(loops, ".prd-cap"), "2\n");
    // The running three stay, and no start.
    expect(dry({ RISA_MAX_PRDS: "6" })).toMatchObject({ pick: { action: "none" }, caps: { prds: 2 } });
    expect(calls("rm")).toEqual([]);
  });

  it("--cap default clears the stored cap", () => {
    // Raised or cleared, the stored cap is prdCapOf's read, in process: the case above
    // shows a tick reads it (each dispatcher run is seconds of children, RISA-3644).
    writeFileSync(join(loops, ".prd-cap"), "2\n");
    ok(["--cap", "default"]);
    expect(existsSync(join(loops, ".prd-cap"))).toBe(false);
    expect(prdCapOf(join(loops, ".prd-cap"), { RISA_MAX_PRDS: "3" })).toMatchObject({ cap: 3 });
  });

  it("a failed worktree opens nothing", () => {
    setRows([{ topic: "a", state: "planned" }]);
    expect(result(["--once"], { STUB_NEW_FAIL: "1" }).pick).toMatchObject({ action: "start", topic: "a" });
    expect(calls("new")).toEqual(["prd a"]);
    expect(openCalls()).toEqual([]);
    expect(existsSync(join(sessions, "prd-a.json"))).toBe(false);
    // It failed before making the worktree: nothing to remove.
    expect(calls("rm")).toEqual([]);
  });

  it("a start whose launch fails leaves no record and no worktree, and counts once (B-468, RISA-4112)", () => {
    setRows([{ topic: "a", state: "planned" }]);
    ok(["--once"], { STUB_NEW_MAKE: "1", STUB_SESSION_FAIL: "1" });
    expect(calls("rm")).toEqual(["a --no-registry"]);
    expect(existsSync(join(loops, "a"))).toBe(false);
    expect(existsSync(join(sessions, "prd-a.json"))).toBe(false);
    expect(dstate().reopens).toEqual({ "prd-a": 1 });
    // One line for the failed launch, after the commands/new.sh line.
    expect(
      logText()
        .split("\n")
        .filter((l) => l.includes("prd-a")),
    ).toHaveLength(1);
  });

  it("a start after a failed launch starts afresh, no reopen, and clears its count (B-468, RISA-4112)", () => {
    // The failed launch's count, as the case above leaves it.
    writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ reopens: { "prd-a": 1 } }));
    setRows([{ topic: "a", state: "planned" }]);
    expect(result(["--once"], { STUB_NEW_MAKE: "1" }).pick).toMatchObject({ action: "start", topic: "a" });
    expect(calls("new")).toEqual(["prd a"]);
    expect(calls("session")).toEqual([expect.stringMatching(/^prd-a --auto --managed --headless -- /)]);
    expect(dstate().reopens ?? {}).toEqual({});
  });

  it("a planner whose launch fails doesn't hold the planner slot", () => {
    setRows([
      { topic: "p", state: "to-write", waiting: 2 },
      { topic: "q", state: "to-write", waiting: 2 },
    ]);
    ok(["--once"], { STUB_NEW_MAKE: "1", STUB_SESSION_FAIL: "1" });
    expect(calls("rm")).toEqual(["plan-p --no-registry"]);
    expect(existsSync(join(loops, "plan-p"))).toBe(false);
    expect(existsSync(join(sessions, "plan-p.json"))).toBe(false);
    expect(dstate()).toMatchObject({ planRestarts: { p: 1 }, codexFailed: { "plan-p": expect.any(String) } });
  });

  it("after a planner's failed launch, another may be planned: none is reopened", () => {
    setRows([
      { topic: "p", state: "to-write", waiting: 2 },
      { topic: "q", state: "to-write", waiting: 2 },
    ]);
    // The state the failed launch leaves (the case above).
    writeFileSync(
      join(loops, ".dispatch.json"),
      JSON.stringify({ planRestarts: { p: 1 }, codexFailed: { "plan-p": "headless: plan-p didn't start" } }),
    );
    // Here p again, by row order.
    expect(dry().pick).toMatchObject({ action: "plan", topic: "p" });
  });

  // RISA-4117: a reopen whose opener keeps failing (an untrusted folder, a daemon down) counts as
  // a death does, so it ends in one ask, not a retry every tick; one that opens clears the count.
  it("a reopen that keeps failing stops at MAX_REOPENS and files one ask; one that opens resets the count", () => {
    worktree("a", "prd/a");
    deadRecord("prd-a");
    setRows([{ topic: "a", state: "running" }]);
    // Its last try before the limit, written (each tick is seconds of node children).
    writeFileSync(join(loops, ".dispatch.json"), JSON.stringify({ reopens: { "prd-a": MAX_REOPENS - 1 } }));
    const fails = { STUB_OPEN_FAIL: "a" };
    expect(result(["--once"], fails).pick).toMatchObject({ action: "reopen", session: "prd-a" });
    expect(dstate().reopens).toEqual({ "prd-a": MAX_REOPENS });
    expect(result(["--once"], fails).pick).toMatchObject({ action: "ask", session: "prd-a" });
    expect(openCalls()).toHaveLength(1);
    expect(readdirSync(asks).filter((f) => f.endsWith(".json"))).toHaveLength(1);
    expect(existsSync(join(loops, "a"))).toBe(true);
  });

  it("a reopen that opens after a failed one clears the failures' count before its own", () => {
    worktree("a", "prd/a");
    deadRecord("prd-a");
    setRows([{ topic: "a", state: "running" }]);
    writeFileSync(
      join(loops, ".dispatch.json"),
      JSON.stringify({
        reopens: { "prd-a": MAX_REOPENS - 1 },
        codexFailed: { "prd-a": "its reopen failed" },
      }),
    );
    expect(result().pick).toMatchObject({ action: "reopen", session: "prd-a" });
    expect(dstate().reopens).toEqual({ "prd-a": 1 });
    expect(dstate().codexFailed ?? {}).toEqual({});
  });

  it("reopen: the opener in the background, counted", () => {
    worktree("a", "prd/a");
    deadRecord("prd-a");
    setRows([{ topic: "a", state: "running" }]);
    expect(result().pick).toMatchObject({ action: "reopen", session: "prd-a" });
    expect(openCalls()).toEqual([["a"]]);
    expect(dstate().reopens).toEqual({ "prd-a": 1 });
  });

  it("leaves a record marked rotating under five minutes ago (its mtime)", () => {
    worktree("a", "prd/a");
    deadRecord("prd-a", { rotating: true });
    setRows([{ topic: "a", state: "running" }]);
    setClock(Math.floor(Date.now() / 1000));
    const rotating = result();
    expect(rotating.pick.action).toBe("none");
    expect(passed(rotating)).toEqual(["a"]);
    expect(openCalls()).toEqual([]);
  });

  it("reopens a record marked rotating over five minutes ago (its mtime)", () => {
    worktree("a", "prd/a");
    deadRecord("prd-a", { rotating: true });
    setRows([{ topic: "a", state: "running" }]);
    setClock(Math.floor(Date.now() / 1000));
    const old = new Date(Date.now() - ROTATING_GRACE_MS - 60_000);
    utimesSync(join(sessions, "prd-a.json"), old, old);
    expect(result().pick).toMatchObject({ action: "reopen", session: "prd-a" });
    expect(openCalls()).toEqual([["a"]]);
  });

  it("leaves a worktree opened by hand alone, and logs why", () => {
    worktree("a", "prd/a");
    deadRecord("prd-a", { managed: false });
    setRows([{ topic: "a", state: "running" }]);
    const res = result();
    expect(res.pick.action).toBe("none");
    expect(passed(res)).toEqual(["a"]);
    expect(openCalls()).toEqual([]);
    expect(dstate().reopens ?? {}).toEqual({});
  });

  it("the work switch off starts and plans nothing; RISA_WORK_SELF=1 lifts it for that process", () => {
    setRows([
      { topic: "a", state: "planned" },
      { topic: "p", state: "to-write", waiting: 2 },
    ]);
    const machine = join(root, "machine.json");
    writeFileSync(machine, JSON.stringify({ repos: [{ path: main, work: false }] }));
    const off = result(["--once"], { RISA_MACHINE_CONFIG: machine });
    expect(off).toMatchObject({ pick: { action: "none" }, work: { on: false } });
    expect(passed(off)).toEqual(["a", "p"]);
    expect(calls("new")).toEqual([]);
    expect(openCalls()).toEqual([]);
    // RISA_WORK_SELF=1 is workSwitch's, in process: the tick above reads the same switch.
    expect(workSwitch({ main, env: { RISA_MACHINE_CONFIG: machine, RISA_WORK_SELF: "1" } }).on).toBe(true);
    // A bad machine config: nothing started.
    writeFileSync(machine, JSON.stringify({ repos: [{ path: "repo", work: "no" }] }));
    ok(["--once"], { RISA_MACHINE_CONFIG: machine });
    expect(calls("new")).toEqual([]);
  });

  it("--dry-run prints the pick and writes and opens nothing", () => {
    setRows([
      { topic: "a", state: "planned" },
      { topic: "b", state: "planned" },
    ]);
    // The whole command, its flags with it: every other tick here runs in the test's process.
    const res = JSON.parse(okRun(["--dry-run", "--json"], { RISA_ITERM_APP: join(root, "nowhere") }));
    expect(res.pick).toMatchObject({ action: "start", topic: "a" });
    expect(passed(res)).toEqual(["b"]);
    expect(calls("new")).toEqual([]);
    expect(openCalls()).toEqual([]);
    for (const f of [".dispatch.json", ".dispatch.log", ".dispatch.lock"])
      expect(existsSync(join(loops, f))).toBe(false);
    expect(existsSync(sessions)).toBe(false);
  });

  it("--dry-run prints a hold's date and reason beside it; a bare hold as before (RISA-986)", () => {
    setRows([
      { topic: "a", state: "planned" },
      { topic: "h", state: "hold", flags: ["hold"], held: { date: "2026-11-21", why: "waits on the user" } },
      { topic: "k", state: "hold", flags: ["hold"] },
    ]);
    const { reasons } = dry().pick;
    expect(reasons.find((x) => x.topic === "h")?.held).toEqual({
      date: "2026-11-21",
      why: "waits on the user",
    });
    expect(reasons.find((x) => x.topic === "k")).not.toHaveProperty("held");
  });

  it("runs with no terminal tab: no refusal, the start goes ahead (RISA-4083)", () => {
    setRows([{ topic: "a", state: "planned" }]);
    ok(["--once"], { RISA_ITERM_APP: join(root, "nowhere") });
    expect(calls("new")).toEqual(["prd a"]);
  });

  it("a commands/new.sh that fails after making the worktree removes it: no slot held at the next tick (B-452)", () => {
    setRows([{ topic: "a", state: "planned" }]);
    ok(["--once"], { STUB_NEW_MAKE: "1", STUB_NEW_FAIL_AFTER: "1" });
    // Forced (a half setup holds no work) and with the registry row left alone.
    expect(calls("rm")).toEqual(["a --no-registry --force"]);
    expect(existsSync(join(loops, "a"))).toBe(false);
    expect(existsSync(join(sessions, "prd-a.json"))).toBe(false);
    expect(openCalls()).toEqual([]);
    expect(
      logText()
        .split("\n")
        .filter((l) => l.includes("new.sh")),
    ).toHaveLength(1);
    // No slot taken: no worktree (above), so the next tick starts a afresh; the failure counts
    // toward MAX_REOPENS as a failed launch does (RISA-4460).
    expect(dstate()).toMatchObject({ reopens: { "prd-a": 1 }, codexFailed: { "prd-a": expect.any(String) } });
  });

  it("a planner whose commands/new.sh fails after making its worktree doesn't hold the planner slot (B-452)", () => {
    setRows([{ topic: "p", state: "to-write", waiting: 2 }]);
    ok(["--once"], { STUB_NEW_MAKE: "1", STUB_NEW_FAIL_AFTER: "1" });
    expect(calls("rm")).toEqual(["plan-p --no-registry --force"]);
    expect(existsSync(join(loops, "plan-p"))).toBe(false);
    expect(existsSync(join(sessions, "plan-p.json"))).toBe(false);
    expect(dstate()).toMatchObject({ planRestarts: { p: 1 }, codexFailed: { "plan-p": expect.any(String) } });
  });
});

describe("the load gate and the rules through a tick", () => {
  it("busy: starts and plans nothing, and logs why", () => {
    writeFileSync(join(root, "load"), "30 30 30");
    try {
      setRows([
        { topic: "a", state: "planned" },
        { topic: "p", state: "to-write", waiting: 2 },
      ]);
      const res = result();
      expect(res).toMatchObject({ pick: { action: "none" }, busy: { load: 30, threshold: 8 } });
      expect(passed(res)).toEqual(["a", "p"]);
      expect(calls("new")).toEqual([]);
    } finally {
      writeFileSync(join(root, "load"), "1 1 1");
    }
  });

  // The wave minimum's cases, one tick chain each: a node start per tick is slow on a
  // CI runner, and one case holding them all passed 20 s there (RISA-2896, RISA-2897).
  it("a fixes topic below the wave minimum doesn't hold back the next topic (RISA-1658)", () => {
    setRows([
      { topic: "fixes-a", state: "planned", flags: ["standing"], waiting: 1 },
      { topic: "b", state: "planned" },
    ]);
    expect(result().pick).toMatchObject({ action: "start", topic: "b" });
    expect(calls("new")).toEqual(["prd b"]);
  });

  it("the wave minimum is 3 by default, or RISA_FIXES_MIN, holding a fixes topic below it (RISA-1658)", () => {
    setRows([{ topic: "fixes-a", state: "planned", flags: ["standing"], waiting: 1 }]);
    const two = result(undefined, { RISA_FIXES_MIN: "2" });
    expect(two).toMatchObject({ pick: { action: "none" }, caps: { fixesMin: 2 } });
    expect(passed(two)).toEqual(["fixes-a"]);
    // The default is waveMinOf's, in process: the tick above reads the same.
    expect(waveMinOf(join(loops, ".wave-min"), {})).toEqual({ min: 3, from: "default" });
  });

  it("a fixes topic at the wave minimum starts (RISA-1658)", () => {
    setRows([{ topic: "fixes-a", state: "planned", flags: ["standing"], waiting: 1 }]);
    expect(result(undefined, { RISA_FIXES_MIN: "1" }).pick).toMatchObject({
      action: "start",
      topic: "fixes-a",
    });
    expect(calls("new")).toEqual(["prd fixes-a"]);
  });

  it("--wave-min stores the wave minimum (RISA-1658)", () => {
    ok(["--wave-min", "1"]);
    expect(readFileSync(join(loops, ".wave-min"), "utf8")).toBe("1\n");
  });

  it("a stored wave minimum, read every tick, wins over RISA_FIXES_MIN (RISA-1658)", () => {
    setRows([{ topic: "fixes-a", state: "planned", flags: ["standing"], waiting: 1 }]);
    writeFileSync(join(loops, ".wave-min"), "1\n");
    expect(dry({ RISA_FIXES_MIN: "2" })).toMatchObject({
      pick: { action: "start", topic: "fixes-a" },
      caps: { fixesMin: 1 },
    });
  });

  it("--wave-min default clears it (RISA-1658)", () => {
    writeFileSync(join(loops, ".wave-min"), "1\n");
    ok(["--wave-min", "default"]);
    expect(existsSync(join(loops, ".wave-min"))).toBe(false);
  });

  it("--wave-min takes 1 to 99 or default, nothing else (RISA-1658)", () => {
    for (const good of ["1", "99", "default"]) expect(parse(["--wave-min", good]).waveMin).toBe(good);
    for (const bad of ["0", "100", "two", ""]) expect(() => parse(["--wave-min", bad])).toThrow();
  });

  it("--wave-go records a go with who and why (RISA-1658)", () => {
    const goFile = join(loops, ".wave-go", "fixes-a.json");
    // A refused form is parse's, in process (the door exits 2 on what it throws).
    for (const args of [
      ["--wave-go", "fixes-a"],
      ["--wave-go", "fixes-a", "--by", "bot", "--why", "x"],
      ["--by", "user", "--why", "x"],
    ])
      expect(() => parse(args)).toThrow();
    ok(["--wave-go", "fixes-a", "--by", "coordinator", "--why", "a release waits on it"]);
    expect(JSON.parse(readFileSync(goFile, "utf8"))).toMatchObject({
      by: "coordinator",
      why: "a release waits on it",
    });
  });

  it("a wave go starts one wave below the wave minimum, and is spent (RISA-1658)", () => {
    setRows([{ topic: "fixes-a", state: "planned", flags: ["standing"], waiting: 1 }]);
    const goFile = join(loops, ".wave-go", "fixes-a.json");
    writeGo(join(loops, ".wave-go"), "fixes-a", { by: "user", why: "ship it", at: "2026-01-01T00:00:00Z" });
    expect(result(["--once"], { STUB_NEW_MAKE: "1" })).toMatchObject({
      pick: { action: "start", topic: "fixes-a" },
      caps: { fixesMin: 3 },
    });
    expect(existsSync(goFile)).toBe(false);
    expect(calls("new")).toEqual(["prd fixes-a"]);
  });

  it("a fixes topic whose waiting items the project files in a held topic starts only on a go, then spent (RISA-4233)", () => {
    setRows([
      {
        topic: "fixes-a",
        state: "planned",
        flags: ["standing"],
        waiting: 3,
        waitingIds: ["B-1", "B-2", "B-3"],
        redirect: "fixes-a-later",
      },
      { topic: "fixes-a-later", state: "hold", flags: ["hold"], waiting: 1 },
    ]);
    const res = result();
    expect(res.pick.action).toBe("none");
    expect(res.pick.reasons.find((r) => r.topic === "fixes-a").why).toContain("fixes-a-later");
    expect(calls("new")).toEqual([]);
    const goFile = join(loops, ".wave-go", "fixes-a.json");
    writeGo(join(loops, ".wave-go"), "fixes-a", { by: "user", why: "ship it", at: "2026-01-01T00:00:00Z" });
    expect(result(["--once"], { STUB_NEW_MAKE: "1" }).pick).toMatchObject({
      action: "start",
      topic: "fixes-a",
    });
    expect(existsSync(goFile)).toBe(false);
  });

  it("--wave-go <topic> none takes a go back (RISA-1658)", () => {
    const goFile = join(loops, ".wave-go", "fixes-a.json");
    writeGo(join(loops, ".wave-go"), "fixes-a", { by: "user", why: "ship it", at: "2026-01-01T00:00:00Z" });
    ok(["--wave-go", "fixes-a", "none"]);
    expect(existsSync(goFile)).toBe(false);
  });
});

describe("the automatic swap at 99% (autoSwapDecision)", () => {
  /** @type {import("node:child_process").ChildProcess[]} */
  let procs = [];
  const usageDir = () => join(loops, ".usage");
  // Fictional account folders: the main one and the backup, neither Claude Code's default.
  const mainDir = () => join(root, "acct-main");
  const backupDir = () => join(root, "acct-backup");
  const stateFile = () => join(root, "account-state.json");
  const accountsEnv = (/** @type {any} */ current, /** @type {any[]} */ repos = []) => {
    const machine = join(root, "machine-accounts.json");
    writeFileSync(
      machine,
      JSON.stringify({
        repos,
        accounts: [
          { name: "main", dir: mainDir() },
          { name: "backup", dir: backupDir() },
        ],
        // The stop line under the swap line (99%), as before RISA-1402: the backup's exemption at the stop.
        usage: { stop: { fiveHour: 98 } },
      }),
    );
    writeFileSync(stateFile(), JSON.stringify(current));
    return { RISA_USAGE_WATCH: "", RISA_MACHINE_CONFIG: machine, RISA_ACCOUNT_STATE: stateFile() };
  };
  /** A current 5-hour reading of ACCOUNT's, from a session of its own. */
  const accountReading = (/** @type {string} */ name, /** @type {number} */ percent, account, extra = {}) => {
    mkdirSync(usageDir(), { recursive: true });
    writeFileSync(
      join(usageDir(), `${name}.json`),
      JSON.stringify({
        session: name,
        account,
        windows: {
          fiveHour: {
            percent,
            at: new Date(T0 * 1000).toISOString(),
            resetsAt: new Date((T0 + 3600) * 1000).toISOString(),
          },
        },
        ...extra,
      }),
    );
  };
  const readingOf = (/** @type {string} */ name) =>
    JSON.parse(readFileSync(join(usageDir(), `${name}.json`), "utf8"));
  const usageReports = () =>
    existsSync(asks)
      ? readdirSync(asks)
          .map((f) => askFile(f.replace(/\.json$/, "")))
          .filter((a) => a.session === "dispatch-usage")
      : [];
  /** A live session on a real process (a bash loop standing in for claude). */
  const liveSession = (/** @type {string} */ name, extra = {}) => {
    const child = spawn("bash", ["-c", "while :; do sleep 0.2; done"], { detached: true, stdio: "ignore" });
    procs.push(child);
    mkdirSync(sessions, { recursive: true });
    writeFileSync(
      join(sessions, `${name}.json`),
      JSON.stringify({ pid: child.pid, managed: true, started: new Date().toISOString(), ...extra }),
    );
    return child;
  };
  const gone = (/** @type {import("node:child_process").ChildProcess} */ c) =>
    c.exitCode !== null || c.signalCode !== null;
  /** A swap from main to backup a minute before the clock, its grace still running. */
  const swapped = () => ({
    account: "backup",
    from: "main",
    at: new Date((T0 - 60) * 1000).toISOString(),
    why: "test",
    auto: true,
  });

  beforeEach(() => {
    rmSync(usageDir(), { recursive: true, force: true });
    rmSync(stateFile(), { force: true });
  });
  afterEach(() => {
    for (const c of procs)
      try {
        process.kill(-(c.pid ?? 0), "SIGKILL");
      } catch {
        /* gone */
      }
    procs = [];
  });

  it("the current account at 99% with a second one listed: a usable backup drains, it doesn't limit", () => {
    accountReading("reader-main", 99, mainDir());
    setRows([{ topic: "a", state: "planned" }]);
    const env = accountsEnv({ account: "main" });
    expect(result(["--dry-run"], env)).toMatchObject({
      pick: { action: "none" },
      drain: "draining",
      swap: { to: "backup", from: "main" },
    });
    expect(JSON.parse(readFileSync(stateFile(), "utf8"))).toEqual({ account: "main" });
  });

  it("the current account at 99% with a second one listed: the state written with auto: true and one report; the next tick files none", () => {
    accountReading("reader-main", 99, mainDir());
    setRows([{ topic: "a", state: "planned" }]);
    const env = accountsEnv({ account: "main" });
    expect(result(["--once"], env)).toMatchObject({ swap: { to: "backup", from: "main" } });
    expect(JSON.parse(readFileSync(stateFile(), "utf8"))).toMatchObject({
      account: "backup",
      from: "main",
      auto: true,
      why: "main's 5h window at 99%, at or over the swap line 99% (automatic)",
      resetsAt: new Date((T0 + 3600) * 1000).toISOString(),
    });
    const reports = usageReports();
    expect(reports).toHaveLength(1);
    expect(calls("new")).toEqual([]);

    // The next tick: judged by backup (no reading: unknown, not draining), and no second swap or report.
    setClock(T0 + 60);
    expect(result(["--once"], env)).toMatchObject({ pick: { action: "start", topic: "a" }, swap: null });
    expect(calls("new")).toEqual(["prd a"]);
    expect(usageReports()).toHaveLength(1);
    expect(JSON.parse(readFileSync(stateFile(), "utf8"))).toMatchObject({ account: "backup", from: "main" });
  });

  it("no usable backup (the backup at its drain line): 99% limits as before, no swap", () => {
    accountReading("reader-main", 99, mainDir());
    accountReading("reader-backup", 98.5, backupDir());
    const env = accountsEnv({ account: "main" });
    expect(result(["--dry-run"], env)).toMatchObject({
      pick: { action: "none" },
      drain: "limited",
      swap: null,
    });
  });

  it("the swap's hold reaches the resume: a swap-marked session waits while another is still on the old account (RISA-1146)", () => {
    worktree("x", "prd/x");
    worktree("y", "prd/y");
    setRows([
      { topic: "x", state: "running" },
      { topic: "y", state: "running" },
    ]);
    const x = liveSession("prd-x", { kind: "prd", topic: "x" });
    accountReading("prd-x", 40, mainDir(), { pid: x.pid });
    deadRecord("prd-y", { kind: "prd", topic: "y" });
    accountReading("prd-y", 40, mainDir(), {
      stalled: {
        at: new Date((T0 - 30) * 1000).toISOString(),
        error: "swap",
        resetsAt: new Date((T0 - 30) * 1000).toISOString(),
        pid: 999_999,
      },
    });
    expect(result(["--once"], accountsEnv(swapped()))).toMatchObject({
      pick: { action: "none" },
      drain: "draining",
    });
    expect(openCalls()).toEqual([]);
    expect(gone(x)).toBe(false);
  });

  it("during a swap's grace an old-account session at 99% is left to hand off (RISA-1147)", () => {
    worktree("x", "prd/x");
    setRows([{ topic: "x", state: "running" }]);
    const x = liveSession("prd-x", { kind: "prd", topic: "x" });
    accountReading("prd-x", 99, mainDir(), { pid: x.pid });
    ok(["--once"], accountsEnv(swapped()));
    expect(gone(x)).toBe(false);
    expect(readingOf("prd-x").stalled).toBeUndefined();
  });

  it("during a swap's grace an old-account session at 100% is ended marked swap, not limited (RISA-1147)", async () => {
    worktree("x", "prd/x");
    setRows([{ topic: "x", state: "running" }]);
    const x = liveSession("prd-x", { kind: "prd", topic: "x" });
    accountReading("prd-x", 100, mainDir(), { pid: x.pid });
    ok(["--once"], accountsEnv(swapped()));
    await until(() => gone(x));
    expect(readingOf("prd-x")).toMatchObject({ account: mainDir(), stalled: { error: "swap", pid: x.pid } });
  });

  it("a first reading at 100% with a usable backup: the swap this tick, and the ended old-account session marked swap (RISA-1152)", async () => {
    worktree("x", "prd/x");
    setRows([{ topic: "x", state: "running" }]);
    const x = liveSession("prd-x", { kind: "prd", topic: "x" });
    accountReading("prd-x", 100, mainDir(), { pid: x.pid });
    expect(result(["--once"], accountsEnv({ account: "main" }))).toMatchObject({
      swap: { to: "backup", from: "main" },
    });
    await until(() => gone(x));
    expect(readingOf("prd-x")).toMatchObject({ account: mainDir(), stalled: { error: "swap", pid: x.pid } });
    expect(JSON.parse(readFileSync(stateFile(), "utf8"))).toMatchObject({
      account: "backup",
      from: "main",
      left: { main: new Date((T0 + 3600) * 1000).toISOString() },
    });
  });

  it("a session pinned to the old account at 98% during a swap is ended as limited, the backup no exemption (RISA-1155)", async () => {
    worktree("x", "prd/x");
    setRows([{ topic: "x", state: "running" }]);
    const x = liveSession("prd-x", { kind: "prd", topic: "x" });
    accountReading("prd-x", 98, mainDir(), { pid: x.pid });
    const env = accountsEnv(swapped(), [{ path: main, work: true, claudeConfigDir: mainDir() }]);
    ok(["--once"], env);
    await until(() => gone(x));
    expect(readingOf("prd-x")).toMatchObject({
      account: mainDir(),
      stalled: { error: "limited", pid: x.pid },
    });
  });

  it("RISA_CLAUDE_CONFIG_DIR set: the drain judges its folder, and no automatic swap (RISA-1148)", () => {
    accountReading("reader-main", 99, mainDir());
    accountReading("reader-backup", 20, backupDir());
    setRows([{ topic: "a", state: "planned" }]);
    const env = { ...accountsEnv({ account: "main" }), RISA_CLAUDE_CONFIG_DIR: backupDir() };
    expect(result(["--dry-run"], env)).toMatchObject({ pick: { action: "start", topic: "a" }, swap: null });
  });
});

describe("the door", () => {
  const here = join(import.meta.dirname, "..");

  it("prints its help", () => {
    const r = runGroup("node", ["loops/dispatch.mjs", "--help"], { cwd: join(here, ".."), encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).not.toBe("");
  });

  it("exports every name a loops/ module imports from it", async () => {
    const door = join(here, "dispatch.mjs");
    /** @type {string[]} */
    const files = [];
    const walk = (/** @type {string} */ dir) => {
      for (const f of readdirSync(dir, { withFileTypes: true })) {
        if (f.isDirectory()) {
          if (f.name !== "node_modules" && !f.name.startsWith(".")) walk(join(dir, f.name));
        } else if (/\.(mjs|ts|js)$/.test(f.name)) files.push(join(dir, f.name));
      }
    };
    walk(here);
    // Static `import { a, b as c } from "<door>"` and `const { a, b: c } = await import(<door>)`,
    // the latter by path or through the fixtures' scripts("dispatch.mjs").
    const forms = [
      /import\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g,
      /const\s*\{([^}]*)\}\s*=\s*await\s+import\(\s*(?:"([^"]+)"|scripts\("(dispatch\.mjs)"\))\s*\)/g,
    ];
    /** @type {Map<string, string>} */
    const used = new Map();
    for (const file of files) {
      const code = readFileSync(file, "utf8");
      for (const form of forms)
        for (const m of code.matchAll(form)) {
          const spec = m[2] ?? (m[3] ? "./dispatch.mjs" : "");
          const target = m[3] ? door : resolve(join(file, ".."), spec);
          if (!spec.startsWith(".") || target !== door) continue;
          for (const part of m[1].split(",")) {
            const name = part
              .trim()
              .split(/\s+as\s+|\s*:\s*/)[0]
              .trim();
            if (name && !name.startsWith("type ")) used.set(name, file.slice(here.length + 1));
          }
        }
    }
    expect(used.size).toBeGreaterThan(10);
    const names = new Set(Object.keys(await import("../dispatch.mjs")));
    const missing = [...used].filter(([n]) => !names.has(n)).map(([n, f]) => `${n} (${f})`);
    expect(missing, `imported from loops/dispatch.mjs but not exported:\n${missing.join("\n")}`).toEqual([]);
  });

  it("resolves every relative import of loops/dispatch/", () => {
    const dir = join(here, "dispatch");
    if (!existsSync(dir)) return;
    const missing = [];
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      if (!f.isFile()) continue;
      for (const spec of relativeImports(join(dir, f.name))) {
        if (!existsSync(resolve(dir, spec))) missing.push(`${f.name} -> ${spec}`);
      }
    }
    expect(missing, `imports that resolve to no file:\n${missing.join("\n")}`).toEqual([]);
  });

  it("the door declares nothing: imports, re-exports and the entry guard only", () => {
    const code = readFileSync(join(here, "dispatch.mjs"), "utf8")
      .replace(/^#!.*\n/, "")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    const rest = code
      .replace(/^\s*import\s[\s\S]*?\sfrom\s*"[^"]+";/gm, "")
      .replace(/^\s*export\s[\s\S]*?\sfrom\s*"[^"]+";/gm, "")
      .replace(/^\s*if \(isMain\(import\.meta\.url\)\) runMain\(\);/m, "")
      .trim();
    const names = [...code.matchAll(/\b(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/g)].map(
      (m) => m[1],
    );
    const dir = join(here, "dispatch");
    const from =
      names
        .map((n) =>
          readdirSync(dir).find((f) =>
            new RegExp(`\\b(?:function\\*?|const|let|class|type)\\s+${n.replace("$", "\\$")}\\b`).test(
              readFileSync(join(dir, f), "utf8"),
            ),
          ),
        )
        .find(Boolean) ?? "main.ts";
    expect(
      rest,
      `loops/dispatch.mjs declares nothing: the dispatcher's code lives in loops/dispatch/. A merge most likely put code back from loops/dispatch/${from}: re-apply the change there and take it out of the door`,
    ).toBe("");
  });
});
