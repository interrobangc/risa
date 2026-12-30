// `pnpm prd recover --unattended` (recover.sh): its own lock, the gated dispatcher
// and its kept intent, the agent as a background session, the reports it files, the
// migrate marker, and down --stay. Each run is dozens of node starts, so a case asks one run all it
// can answer; the rules behind them are ../build/recover-rules.test.mjs's and inventory.test.mjs's, on
// values. The throwaway repo and fakes are test-support/recover-fixture.mjs's.
// Tests ./recover.sh through the front door (./cli.ts)
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  RECOVER,
  DEAD_PID,
  recover,
  okRecover,
  calls,
  put,
  drop,
  endDispatchers,
  main,
  loops,
  log,
  env,
  state,
  useRecoverRepo,
} from "../test-support/recover-fixture.mjs";
import { BASE, scaledWait } from "../test-support/test-limits.mjs";

// RISA-1171: the reopen test runs recover twice, each waiting on the reopened
// dispatcher's lock; in a loaded full run it outran the limit Vitest read at the
// run's start. Its own limit is twice the base, scaled for the load read here.
const REOPEN_LIMIT = scaledWait(2 * BASE.testTimeout);

describe("recover unattended: the lock, the gated dispatcher, its intent, the migrate marker", () => {
  useRecoverRepo();
  /** The config a case changed, put back after it. */
  let was = "";
  afterEach(() => {
    if (was) writeFileSync(env.RISA_CONFIG, was);
    was = "";
  });
  const lock = () => join(loops, ".dispatch.lock");
  const intent = () => join(loops, ".dispatch-intent.json");
  const recoverLock = () => join(loops, ".recover.lock");
  const asks = () => join(loops, ".asks");
  const effects = () =>
    calls()
      .split("\n")
      .filter((l) =>
        /^(stack (start|stop) |test-db (up|down)( |$)|(serve|open|osascript|claude) |risa --no-pin dispatch --restart$)/.test(
          l,
        ),
      );
  const dispatches = () => effects().filter((l) => l.startsWith("risa --no-pin dispatch --restart"));
  const reports = () =>
    existsSync(asks())
      ? readdirSync(asks())
          .filter((f) => f.endsWith(".json"))
          .map((f) => JSON.parse(readFileSync(join(asks(), f), "utf8")))
      : [];
  const migrating = () => join(loops, ".migrate");
  /** The dispatcher died: its lock left by a dead pid, and nothing kept from an earlier case. */
  const crashed = () => {
    drop("engine-down");
    endDispatchers();
    writeFileSync(lock(), `${DEAD_PID}\n`);
    for (const f of [intent(), join(state, "dispatch-fails"), join(state, "agent-args")])
      rmSync(f, { force: true });
    rmSync(asks(), { recursive: true, force: true });
  };
  /** A cold boot after a crash: nothing up either. */
  const coldBoot = () => {
    crashed();
    put("running", "");
    put("listen", "");
    drop("testdb-up");
  };
  /** All but the dispatcher up: a run then starts no stack, server or test Postgres. */
  const allUp = () => {
    put("running", "sample-loop1\nsample-loop2\n");
    put("listen", "6173\n");
    put("testdb-up", "");
  };

  // What failed is listed, reported and fails the run, but holds neither the dispatcher nor the
  // recovery agent, a dead hand-opened session's included; only a lock or the dispatcher's own
  // intent does. RISA_RECOVER_REPORT=dispatcher keeps quiet for the dispatcher alone, never for these.
  it("a failed test Postgres and stack are listed and reported once, and hold neither the dispatcher nor the agent", () => {
    coldBoot();
    const sessions = join(loops, ".sessions");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, "prd-t.json"), JSON.stringify({ pid: DEAD_PID }));
    try {
      const r = recover(["--unattended"], {
        SAMPLE_STACK_FAIL: "test-db:up start:t",
        RISA_RECOVER_DISPATCH_SECS: "10",
        RISA_RECOVER_REPORT: "dispatcher",
      });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/Didn't recover:\n {2}test Postgres\n {2}stack t\n/);
      expect(r.stdout).not.toMatch(/Recovered\./);
      expect(r.stdout).not.toMatch(/the dispatcher: not reopened/);
      expect(dispatches()).toEqual(["risa --no-pin dispatch --restart"]);
      expect(existsSync(intent())).toBe(false);
      expect(r.stdout).not.toMatch(/Not opening the recovery agent/);
      expect(effects().some((l) => l.startsWith(`claude --remote-control ${RECOVER}`))).toBe(true);
      const got = reports();
      expect(got).toHaveLength(1);
      expect(got[0]).toMatchObject({ kind: "report", topic: "recover" });
      expect(got[0].text).toMatch(/recover --unattended stopped: didn't recover: test Postgres, stack t/);
      expect(existsSync(recoverLock())).toBe(false);
    } finally {
      rmSync(sessions, { recursive: true, force: true });
    }
  });

  // The first run is also the watchdog's with RISA_RECOVER_REPORT=dispatcher: the machine's own
  // incident names a dispatcher that is all that failed, so recover files nothing.
  it(
    "a failed reopen keeps the intent, opens no agent and files no report of its own; the next run retries it, and leaves the stacks no hook starts to the project",
    () => {
      crashed();
      allUp();
      put("dispatch-fails", "");
      let r = recover(["--unattended"], {
        RISA_RECOVER_REPORT: "dispatcher",
        RISA_RECOVER_DISPATCH_SECS: "0",
      });
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/didn't take its lock within 0s; its intent is kept/);
      expect(r.stderr).toMatch(/Didn't recover:\n {2}dispatcher\n/);
      expect(r.stderr).toMatch(/the dispatcher alone: the machine's incident reports it/);
      expect(reports()).toEqual([]);
      expect(dispatches()).toEqual(["risa --no-pin dispatch --restart"]);
      expect(effects().some((l) => l.startsWith("claude"))).toBe(false);
      expect(existsSync(intent())).toBe(true);
      expect(existsSync(lock())).toBe(false);

      // The lock is gone and there's no down record: the intent alone brings it back.
      rmSync(join(state, "dispatch-fails"));
      rmSync(log);
      // Stacks t and t-2 are down by now, in a project with no stackStart hook: no failure, and the
      // agent is told, in its opening and in the message it passes on (RISA-5725).
      put("running", "");
      was = readFileSync(env.RISA_CONFIG, "utf8");
      const raw = JSON.parse(was);
      delete raw.hooks.stackStart;
      writeFileSync(env.RISA_CONFIG, JSON.stringify(raw));
      r = recover(["--unattended"]);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toMatch(/stack t: .*stackStart.*stack up t\)/);
      expect(effects().filter((l) => l.startsWith("stack start"))).toEqual([]);
      expect(reports()).toEqual([]);
      const told = readFileSync(join(state, "agent-args"), "utf8");
      expect(told.split("stack t, stack t-2")).toHaveLength(3);
      expect(r.stdout).toMatch(/• the dispatcher \(it was running\)/);
      expect(dispatches()).toEqual(["risa --no-pin dispatch --restart"]);
      expect(effects().at(-1)).toBe(`claude --remote-control ${RECOVER} (agent) [dispatcher locked]`);
      expect(existsSync(intent())).toBe(false);
    },
    REOPEN_LIMIT,
  );

  it("by hand with all up: drops a kept intent, takes a dead holder's lock over and deletes the stay-down mark", () => {
    endDispatchers();
    allUp();
    const stay = join(loops, ".stay-down.json");
    writeFileSync(lock(), `${process.pid}\n`); // a dispatcher that runs
    writeFileSync(intent(), '{ "at": "2026-11-20T08:00:00Z" }\n');
    writeFileSync(recoverLock(), `${DEAD_PID}\n`);
    writeFileSync(stay, '{ "at": "2026-11-20T08:00:00Z", "why": "profiling" }\n');
    const out = okRecover(["--no-agent"]);
    expect(out).toMatch(/• the dispatcher runs: dropped its kept intent/);
    expect(out).toMatch(/deleted the stay-down mark/);
    expect(effects()).toEqual([]);
    expect(existsSync(intent())).toBe(false);
    expect(existsSync(recoverLock())).toBe(false);
    expect(existsSync(stay)).toBe(false);
    rmSync(lock());
  });

  it("a second recover exits without acting", () => {
    rmSync(asks(), { recursive: true, force: true });
    writeFileSync(recoverLock(), `${process.pid}\n`);
    try {
      const r = recover(["--unattended"]);
      expect(r.status).toBe(75);
      expect(r.stderr).toMatch(
        new RegExp(`another recover is running \\(pid ${process.pid}\\): nothing done`),
      );
      expect(calls()).toBe(""); // not even the inventory's engine status, nor a report
      expect(reports()).toEqual([]);
      expect(readFileSync(recoverLock(), "utf8").trim()).toBe(String(process.pid));
      expect(okRecover(["--dry-run"])).toMatch(
        new RegExp(`^recover: running \\(pid ${process.pid}\\)$`, "m"),
      );
    } finally {
      rmSync(recoverLock(), { force: true });
    }
  });

  it("--unattended needs no terminal: the agent starts in the background after the dispatcher holds its lock", () => {
    coldBoot();
    const r = spawnSync(process.execPath, [join(main, "loops/commands/cli.ts"), "recover", "--unattended"], {
      cwd: main,
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(
      /Starting the recovery agent \(claude --remote-control recover\) as a background session/,
    );
    expect(dispatches()).toEqual(["risa --no-pin dispatch --restart"]);
    // Started once the new dispatcher held its lock, as a background session in the main checkout.
    expect(effects().at(-1)).toBe(`claude --remote-control ${RECOVER} (agent) [dispatcher locked]`);
    const args = readFileSync(join(state, "agent-args"), "utf8").split("\n");
    expect(args[0]).toBe(main);
    expect(args[1]).toBe("--bg");
    expect(args).toContain("--remote-control");
    expect(args.join("\n")).toMatch(/You are the recovery agent/);
    expect(reports()).toEqual([]);
    expect(existsSync(recoverLock())).toBe(false);
    // The stacks it started had a migrate marker each, gone once they passed.
    expect(effects()).toEqual(expect.arrayContaining(["stack start t", "stack start t-2"]));
    expect(readdirSync(migrating())).toEqual([]);
  });

  it("--unattended reports a step that gives up, like the stack engine not starting", () => {
    coldBoot();
    put("engine-down", "");
    const r = recover(["--unattended"], { SAMPLE_STACK_FAIL: "engine:start" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/recover: Sample engine didn't start/);
    expect(effects()).toEqual(["osascript notify"]); // the report's: no stack, test Postgres, dispatcher or agent
    const got = reports();
    expect(got).toHaveLength(1);
    expect(got[0].text).toMatch(/stopped: recover: Sample engine didn't start/);
    drop("engine-down");
  });

  it("a migrate marker stands while a start runs, and stays after a failure only when a migrate was cut off", () => {
    endDispatchers();
    rmSync(lock(), { force: true });
    rmSync(intent(), { force: true });
    // t runs, its migrate cut off; t-2 is down, with no marker.
    put("running", "sample-loop1\n");
    put("testdb-up", "");
    put("listen", "6173\n");
    const [t, t2, gone] = ["t", "t-2", "gone-5"].map((n) => join(migrating(), n));
    mkdirSync(migrating(), { recursive: true });
    rmSync(t2, { force: true });
    writeFileSync(t, "2026-11-20T08:00:00Z\n");
    writeFileSync(gone, "2026-11-20T08:00:00Z\n");

    // A marked start that fails again leaves the marker for the next run, and so does one that
    // fails in its migrate. The marker whose worktree is gone is cleared.
    const r = recover(["--no-agent"], { SAMPLE_STACK_FAIL: "start:t migrate:t-2" });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/a migrate here was cut off \(started 2026-11-20T08:00:00Z\): rerunning it/);
    expect(existsSync(t)).toBe(true);
    expect(existsSync(t2)).toBe(true);
    expect(existsSync(gone)).toBe(false);

    // The rerun passes: t's marker goes. t-2, unmarked, fails before its migrate (the stack's start,
    // its database's wait): its marker stood during the call, and goes.
    rmSync(t2);
    rmSync(log);
    expect(recover(["--no-agent"], { SAMPLE_STACK_FAIL: "start:t-2", SAMPLE_STACK_MARK: t2 }).status).toBe(1);
    expect(effects().filter((l) => /^stack start/.test(l))).toEqual([
      "stack start t",
      "stack start t-2 (record)",
    ]);
    expect(existsSync(t)).toBe(false);
    expect(existsSync(t2)).toBe(false);
  });

  it("down --stay marks stay-down: --unattended then does nothing", () => {
    const stay = join(loops, ".stay-down.json");
    put("running", "");
    put("listen", "");
    endDispatchers();
    rmSync(lock(), { force: true });
    const d = spawnSync(
      process.execPath,
      [join(main, "loops/commands/cli.ts"), "down", "--stay", "profiling"],
      {
        cwd: main,
        encoding: "utf8",
        env,
      },
    );
    expect(d.status).toBe(0);
    expect(d.stdout).toMatch(/Down, and staying down/);
    expect(JSON.parse(readFileSync(stay, "utf8"))).toEqual({ at: expect.any(String), why: "profiling" });
    rmSync(log);
    const r = recover(["--unattended"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/stay-down .*: nothing done/);
    expect(calls()).toBe("");
    expect(existsSync(stay)).toBe(true);
    rmSync(stay);
    rmSync(join(loops, ".down.json"), { force: true });
  });
});
