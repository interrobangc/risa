// A launch ends the earlier session it supersedes (RISA-1249): a start or reopen of a
// topic whose earlier orchestrator is still live (its worktree gone, or a claude its dead
// record no longer names) ends that one first, and waits a tick while it is mid-call.
// Ticks on dispatch-fixture.mjs's throwaway repo; the earlier "claude" is a node process
// named as the fixture's claude (CLAUDE), so nothing real is started or ended.
// A test waits for that process's end on its exit event, not by polling its pid (RISA-1487).
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { processOf } from "../shared/processes.ts";
import { isLive } from "../sessions/liveness.ts";
import { readRecords } from "../sessions/record.ts";
import {
  CLAUDE,
  calls,
  deadRecord,
  loops,
  ok,
  openCalls,
  root,
  sessions,
  setRows,
  until,
  useDispatchRepo,
  worktree,
} from "./dispatch-fixture.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";

useDispatchRepo();

const alive = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** The process table's lines for PIDS (state, age, command), for a wait's failure. */
const psOf = (/** @type {number[]} */ pids) =>
  spawnSync("ps", ["-o", "pid=,ppid=,stat=,etime=,command=", "-p", pids.join(",")], {
    encoding: "utf8",
  }).stdout.trim() || "(none in the process table)";
/**
 * Waits for CHILD's exit event (node reaps it first, so no zombie lingers), within 10 s
 * scaled for the load (test-limits.mjs), else fails with what the process table shows.
 * For a wrapper, PID is the process it waits on: the wrapper exits only once that has.
 */
const ended = async (
  /** @type {import("node:child_process").ChildProcess} */ child,
  /** @type {number} */ pid = /** @type {number} */ (child.pid),
) => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const bound = scaledWait(10_000);
  /** @type {NodeJS.Timeout | undefined} */ let timer;
  const exited = new Promise((r) => child.once("exit", () => r(true)));
  const late = new Promise((r) => (timer = setTimeout(() => r(false), bound)));
  const done = await Promise.race([exited, late]);
  clearTimeout(timer);
  if (!done)
    throw new Error(
      `pid ${pid} hadn't ended ${bound} ms after the TERM (wrapper ${child.pid}):\n${psOf([pid, /** @type {number} */ (child.pid)])}`,
    );
};
/** @type {number[]} */
let spawned = [];
const old = () => join(root, "old");
const heartbeats = () => join(loops, ".heartbeat");

beforeEach(() => {
  spawned = [];
  rmSync(heartbeats(), { recursive: true, force: true });
  mkdirSync(old(), { recursive: true });
  // Named as the fixture's claude (RISA_CLAUDE_BIN's basename), so the process table reads it as one.
  // Its folder gone, so is its test, and it ends (RISA-6083).
  writeFileSync(
    join(old(), CLAUDE),
    'setInterval(() => require("node:fs").existsSync(__dirname) || process.exit(), 1000);\n',
  );
  writeFileSync(
    join(old(), "session.sh"),
    `node "${join(old(), CLAUDE)}" &\necho $! > "${join(old(), "child")}"\nwait\n`,
  );
});
afterEach(() => {
  for (const pid of spawned)
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* gone */
    }
});

/** A live earlier session: a claude (its process returned), its pid recorded in prd-a's live record. */
const liveRecorded = () => {
  const c = spawn("node", [join(old(), CLAUDE)], { stdio: "ignore", detached: true });
  spawned.push(/** @type {number} */ (c.pid));
  mkdirSync(sessions, { recursive: true });
  writeFileSync(
    join(sessions, "prd-a.json"),
    JSON.stringify({
      pid: c.pid,
      started: new Date().toISOString(),
      kind: "prd",
      topic: "a",
      managed: true,
      dir: join(loops, "a"),
    }),
  );
  return c;
};
/** A heartbeat of SESSION's PID, mid-call when TOOL is given. */
const heartbeat = (/** @type {number} */ pid, /** @type {string | null} */ tool) => {
  mkdirSync(join(heartbeats(), "prd-a"), { recursive: true });
  writeFileSync(
    join(heartbeats(), "prd-a", `${pid}.json`),
    JSON.stringify({ pid, firstAt: new Date().toISOString(), running: tool ? { t1: { tool } } : {} }),
  );
};
/** The live sessions recorded for topic a: the lane count's reading. */
const liveForA = () =>
  readRecords(sessions).filter(
    ({ record }) => record.topic === "a" && isLive(record, processOf(record.pid ?? 0)),
  );

/** commands/new.sh's stand-in makes the worktree: a start launches in it. */
const MAKES = { STUB_NEW_MAKE: "1" };

describe("a launch ends the earlier session it supersedes (RISA-1249)", () => {
  it("a start of a topic whose earlier orchestrator is live and idle ends it, records its end, and starts one", async () => {
    setRows([{ topic: "a", state: "planned" }]);
    const claude = liveRecorded();
    const pid = /** @type {number} */ (claude.pid);
    heartbeat(pid, null);
    expect(liveForA()).toHaveLength(1);

    const out = ok(["--once"], MAKES);
    expect(out).toContain(`prd-a: ended the earlier prd-a (pid ${pid}, TERM): superseded by this launch`);
    await ended(claude);
    const record = JSON.parse(readFileSync(join(sessions, "prd-a.json"), "utf8"));
    expect(record).toMatchObject({ exit: "superseded", managed: true, topic: "a" });
    expect(record.ended).toBeTruthy();
    expect(calls("new")).toEqual(["prd a"]);
    expect(calls("session")).toHaveLength(1);
    expect(openCalls()).toEqual([]);
    // The earlier one no longer counts: the lane holds only the session just started.
    expect(liveForA()).toHaveLength(0);
  });

  it("a busy earlier session isn't ended that tick: the launch waits, then goes once it is idle", async () => {
    setRows([{ topic: "a", state: "planned" }]);
    const claude = liveRecorded();
    const pid = /** @type {number} */ (claude.pid);
    heartbeat(pid, "Bash");

    const out = ok(["--once"], MAKES);
    expect(out).toContain(`prd-a: waits a tick: the earlier prd-a is mid-call (pid ${pid} is running Bash)`);
    expect(alive(pid)).toBe(true);
    expect(calls("new")).toEqual([]);
    expect(calls("session")).toEqual([]);

    heartbeat(pid, null);
    expect(ok(["--once"], MAKES)).toContain(`ended the earlier prd-a (pid ${pid}, TERM)`);
    await ended(claude);
    expect(calls("new")).toEqual(["prd a"]);
    expect(calls("session")).toHaveLength(1);
  });

  it("a reopen ends a live claude under session.sh prd-a that the dead record no longer names", async () => {
    worktree("a", "prd/a");
    deadRecord("prd-a", { kind: "prd", topic: "a" });
    setRows([{ topic: "a", state: "running" }]);
    // It works in the topic's worktree, as a real session does: one in another project isn't ended (RISA-1506).
    const wrapper = spawn("bash", [join(old(), "session.sh"), "prd-a"], {
      cwd: join(loops, "a"),
      stdio: "ignore",
      detached: true,
    });
    spawned.push(/** @type {number} */ (wrapper.pid));
    await until(() => {
      try {
        return Number(readFileSync(join(old(), "child"), "utf8")) > 0;
      } catch {
        return false;
      }
    });
    const child = Number(readFileSync(join(old(), "child"), "utf8"));
    spawned.push(child);

    const out = ok();
    expect(out).toContain(`prd-a: ended the earlier prd-a (pid ${child}, TERM)`);
    // The wrapper's `wait` returns, and the wrapper exits, only once the claude has ended.
    await ended(wrapper, child);
    expect(alive(child)).toBe(false);
    expect(openCalls()).toEqual([["a"]]);
    // The dead record keeps its own pid: the ended mark is written only for the pid it names.
    expect(JSON.parse(readFileSync(join(sessions, "prd-a.json"), "utf8")).exit).toBeUndefined();
  });
});
