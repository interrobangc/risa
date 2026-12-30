// `pnpm prd down` then `pnpm prd recover` (down.sh, recover.sh): the down record,
// what each stops and starts and in what order, the dispatcher with them (stopped, restarted
// detached, waited for), the stack engine, --at and --wait. The throwaway repo and fakes are test-support/recover-fixture.mjs's.
// Tests ./recover.sh and ./down.sh through the front door (./cli.ts)
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  RECOVER,
  recover,
  okRecover,
  calls,
  put,
  drop,
  root,
  endDispatchers,
  main,
  loops,
  env,
  state,
  useRecoverRepo,
} from "../test-support/recover-fixture.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";
import { runGroup } from "../test-support/test-temp.mjs";

// One repo for the file, each case on what the one before left.
useRecoverRepo();
const allDown = () => {
  put("running", "");
  put("listen", "");
  drop("testdb-up", "engine-down");
};

describe("down and recover", () => {
  const record = () => join(loops, ".down.json");
  const lock = () => join(loops, ".dispatch.lock");
  // Everything recovery or down does to the machine, in order (not the read-only probes).
  // `marked` keeps the " (record)" mark: the record existed when the call was made.
  const effects = (marked = false) =>
    calls()
      .split("\n")
      .filter((l) =>
        /^(stack (start|stop) |test-db (up|down)( |$)|(serve|open|osascript|claude) |risa --no-pin dispatch --restart$)/.test(
          l,
        ),
      )
      .map((l) => (marked ? l : l.replace(/ \(record\)$/, "")));
  /** 12:00 UTC. */
  const NOON = Date.UTC(2026, 10, 19, 12, 0, 0) / 1000;
  const down = (extra = {}) => {
    const r = spawnSync(process.execPath, [join(main, "loops/commands/cli.ts"), "down"], {
      cwd: main,
      encoding: "utf8",
      env: { ...env, ...extra },
    });
    if (r.status !== 0) throw new Error(`down failed:\n${r.stdout}\n${r.stderr}`);
    return r.stdout;
  };
  it("under a test, down and recover refuse a checkout outside the run's temp folder (RISA-4205)", () => {
    // The fixture repo stands in for the live fleet: the run's temp folder named elsewhere.
    put("running", "sample-loop1\n");
    const elsewhere = { RISA_TEST_TEMP: join(root, "elsewhere") };
    const run = (cmd, args = []) =>
      runGroup(process.execPath, [join(main, "loops/commands/cli.ts"), cmd, ...args], {
        cwd: main,
        encoding: "utf8",
        env: { ...env, ...elsewhere },
      });
    for (const r of [run("down"), run("recover", ["--no-agent"])]) {
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/refusing to act on \S+ under a test: it is a real checkout.*RISA-4205/);
    }
    expect(effects()).toEqual([]);
    expect(existsSync(record())).toBe(false);
    put("running", "");
  });

  /** @type {(() => void)[]} */
  const afterStop = [];
  afterAll(() => {
    for (const stop of afterStop) stop();
  });
  // RISA-1171: the reopen runs a whole recover, then waits on the new dispatcher's
  // lock; in a loaded full run it outran the limit Vitest read at the run's start.
  // Its own limit is twice the base, scaled for the load read here.
  const REOPEN_LIMIT = scaledWait(2 * BASE.testTimeout);
  /**
   * A stand-in dispatcher: a process that only sleeps, its pid in the lock, in a
   * process group of its own that the file ends. Its parent is a subshell exec'd into
   * sleep, which never reaps it: once TERM ends it, it stays a zombie, which down's
   * every check reads as gone. A parent that reaped it could do so between pidAlive's
   * kill 0 and its ps, which then found no process and read it as alive: down said it
   * couldn't stop a dispatcher that had stopped (RISA-2600). `reap` ends the parent,
   * so the zombie is reaped; a dispatcher TERM didn't end lives on past it. Like a
   * killed dispatcher, it leaves its lock behind, the stale one recover then finds.
   */
  const fakeDispatcher = () => {
    const g = runGroup(
      "bash",
      [
        "-c",
        `( "${process.execPath}" -e "setInterval(() => {}, 1000)" </dev/null >/dev/null 2>&1 & echo $! $BASHPID; exec sleep 600 </dev/null >/dev/null 2>&1 ) &`,
      ],
      { encoding: "utf8", hold: true, limit: 60 },
    );
    afterStop.push(() => g.stopGroup());
    const [pid, parent] = String(g.stdout).trim().split(" ").map(Number);
    if (g.status !== 0 || !pid || !parent) throw new Error(`no fake dispatcher: ${g.stderr}`);
    writeFileSync(lock(), `${pid}\n`);
    return { pid, reap: () => process.kill(parent, "SIGKILL") };
  };
  const gone = (/** @type {number} */ pid) => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  };

  it("down writes the record first, then stops the dispatcher, servers, stacks and the test Postgres", async () => {
    // Up: t (prd), t-1 (merged) and t-2 (active) stacks, t's and t-2's servers, the test Postgres.
    put("running", "sample-loop1\nsample-loop2\nsample-loop3\n");
    put("testdb-up", "");
    put("listen", "6173\n6273\n");
    const { pid, reap } = fakeDispatcher();
    const out = down();
    expect(JSON.parse(readFileSync(record(), "utf8"))).toEqual({
      at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      stacks: ["t", "t-1", "t-2"],
      servers: ["t", "t-2"],
      testDb: true,
      dispatcher: true,
    });
    expect(effects(true)).toEqual([
      "serve t --stop (record)",
      "serve t-2 --stop (record)",
      "stack stop t (record)",
      "stack stop t-1 (record)",
      "stack stop t-2 (record)",
      "test-db down (record)",
    ]);
    expect(readFileSync(join(state, "running"), "utf8")).toBe("");
    expect(existsSync(join(state, "testdb-up"))).toBe(false);
    expect(readFileSync(join(state, "listen"), "utf8")).toBe("");
    expect(out).toMatch(/stopped stack t-2 \(sample-loop2, data kept\)/);
    expect(out).toMatch(/stopped dev server t\n/);
    expect(out).toMatch(/stopped the shared test Postgres/);
    expect(out).toContain(`stopped the dispatcher (pid ${pid})`);
    // Ended by down's TERM: reaped once its parent goes (one TERM missed would outlive it).
    reap();
    await vi.waitFor(() => expect(gone(pid)).toBe(true), { timeout: scaledWait(5_000), interval: 50 });
  });

  it("a second down stops nothing and keeps the record", () => {
    const before = JSON.parse(readFileSync(record(), "utf8"));
    expect(down()).toMatch(/nothing was running/);
    expect(effects()).toEqual([]);
    expect(JSON.parse(readFileSync(record(), "utf8"))).toMatchObject({
      stacks: before.stacks,
      servers: before.servers,
      testDb: true,
      dispatcher: true,
    });
  });

  it(
    "recover issues exactly the recorded starts in order, clears only stale locks, restarts the dispatcher detached, waits for its lock, then opens the agent and deletes the record",
    { timeout: REOPEN_LIMIT },
    () => {
      // A dead dispatcher's lock of this case's own, whatever the ones above left.
      writeFileSync(lock(), `${runGroup("true", []).pid}\n`);
      const out = okRecover([]);
      expect(effects()).toEqual([
        "test-db up",
        "stack start t",
        "stack start t-1",
        "stack start t-2",
        "serve t",
        "serve t-2",
        "risa --no-pin dispatch --restart",
        // The agent opened only once the new dispatcher held its lock.
        `claude --remote-control ${RECOVER} (agent) [dispatcher locked]`,
      ]);
      expect(out).toMatch(/• cleared stale lock \.loops\/\.dispatch\.lock/);
      expect(out).toMatch(/• the dispatcher \(it was running\)\n {2}running \(pid \d+\)/);
      expect(readFileSync(join(state, "dispatch-line"), "utf8").trim()).toBe(
        `${main} ${join(main, "bin/risa")} --no-pin dispatch --restart`,
      );
      // Risa's own call: never handed to a coordinator (sessions/hand-over.ts).
      expect(readFileSync(join(state, "dispatch-mark"), "utf8").trim()).toBe("1");
      const started = readFileSync(join(state, "dispatchers"), "utf8").trim().split("\n").at(0);
      expect(readFileSync(lock(), "utf8").trim()).toBe(started);
      expect(existsSync(join(loops, ".dispatch-intent.json"))).toBe(false);
      expect(existsSync(join(loops, ".recover.lock"))).toBe(false);
      expect(out).toMatch(/• stack t-2\n {2}up and migrated \(sample-loop2\)/);
      expect(existsSync(record())).toBe(false);
      expect(existsSync(join(loops, ".slots/9"))).toBe(false);
      expect(existsSync(join(loops, ".slots/1"))).toBe(true);
      expect(out).toMatch(/Merged slices to clean up[^\n]*\n {2}t-1\n {2}t-4\n/);
      expect(out).toMatch(/Sessions to carry on or reopen[^\n]*\n {2}prd-t {2}in \S+\/t\n {2}plan-u {2}in /);
      expect(out).toMatch(/Recovered\.$/m);
      // Last, the recovery agent in this terminal, in the main checkout, with its prompt.
      expect(out).toMatch(/Opening the recovery agent/);
      const [cwd, ...args] = readFileSync(join(state, "agent-args"), "utf8").split("\n");
      expect(cwd).toBe(main);
      expect(args.slice(0, 4)).toEqual(["--remote-control", RECOVER, "--name", RECOVER]);
      expect(args.join("\n")).toMatch(/ListAgents/);
      // Its settings take posted mail (RISA-4250).
      const settings = JSON.parse(readFileSync(join(state, "agent-settings"), "utf8"));
      expect(settings).toMatchObject({ crossSessionInbound: "accept", env: { RISA_INBOX_ACCEPT: "1" } });
      // Through the wrapper: recorded as a recovery session.
      const rec = JSON.parse(readFileSync(join(loops, ".sessions/recover.json"), "utf8"));
      expect(rec).toMatchObject({ kind: "recovery", exit: 0 });
    },
  );

  it("a second recover does nothing (with --no-agent, launches nothing)", () => {
    rmSync(join(state, "agent-args"));
    const held = readFileSync(lock(), "utf8");
    const out = okRecover(["--no-agent"]);
    expect(effects()).toEqual([]);
    expect(out).not.toMatch(/^• /m);
    expect(calls()).not.toMatch(/^(stack (start|up)|test-db up)( |$)/m);
    expect(out).toMatch(/Sessions to carry on or reopen/);
    expect(out).toMatch(/--no-agent: to message and reopen them/);
    expect(existsSync(join(state, "agent-args"))).toBe(false);
    // The dispatcher runs by now: not reopened.
    expect(readFileSync(lock(), "utf8")).toBe(held);
    endDispatchers();
    rmSync(lock(), { force: true });
  });

  // 04:00 in Los Angeles (PST): read as UTC, 04:12 would be 16 hours off.
  it("--at sleeps until that local time, then --wait probes claude every 10 minutes until one answers; then, with no record, it brings back only the prd and active stacks and the prd server, the stack engine first", () => {
    allDown();
    put("engine-down", ""); // the stackEngine hook starts it
    const clock = join(state, "clock");
    put("clock", String(NOON));
    put("claude-fails", "2");
    const out = okRecover(["--at=04:12", "--wait", "--no-agent"], {
      TZ: "America/Los_Angeles",
      RISA_CLOCK_FILE: clock,
    });
    expect(out).toMatch(/Waiting until 04:12 \(in 12m00s\)/);
    expect(out).toMatch(/a claude -p probe every 10m00s/);
    expect(out).toMatch(/probe 3: Claude answered/);
    expect(out).toMatch(/Sample engine isn't running: starting it/);
    expect(out).toMatch(/^• dev server t\n {2}t is running at http:\/\/localhost:6173$/m);
    const lines = calls()
      .split("\n")
      .filter((l) => /^(claude |sleep |stack engine start$|stack start |test-db up$|serve |risa )/.test(l));
    const probed = lines.indexOf("claude -p ok");
    const waits = lines.slice(0, probed).map((l) => Number(l.replace("sleep ", "")));
    expect(waits.reduce((a, b) => a + b, 0)).toBe(720);
    // At most 300 s a sleep: a laptop asleep doesn't count them, so the clock is read again.
    expect(Math.max(...waits)).toBeLessThanOrEqual(300);
    expect(lines.slice(probed)).toEqual([
      "claude -p ok",
      "sleep 600",
      "claude -p ok",
      "sleep 600",
      "claude -p ok",
      "stack engine start",
      "test-db up",
      "stack start t",
      "stack start t-2",
      "serve t",
    ]);
  });

  it("waits until tomorrow for a time that has passed, and refuses a step that isn't a whole number of seconds", () => {
    put("clock", String(NOON));
    const r = recover(["--at", "11:30"], {
      RISA_RECOVER_STEP_SECS: "0",
      RISA_CLOCK_FILE: join(state, "clock"),
    });
    expect(r.status).not.toBe(0);
    expect(r.stdout).toMatch(/Waiting until 11:30 \(in 23h30m\)/);
    expect(r.stderr).toMatch(/RISA_RECOVER_STEP_SECS must be a whole number/);
    expect(calls()).not.toMatch(/^sleep /m);
  });

  it("--wait stops with the reason when no account can be told, never waiting on it", () => {
    const r = recover(["--wait", "--no-agent"], { RISA_CLAUDE_CONFIG_DIR: "not/absolute" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/Claude can't be asked .*RISA_CLAUDE_CONFIG_DIR must be an absolute path/);
    expect(calls()).not.toMatch(/^(sleep|claude) /m);
  });
});
