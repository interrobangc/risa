// A launch ends the earlier session it supersedes (RISA-1249): a start or reopen of a
// topic whose earlier orchestrator is still live (its worktree gone, or a claude its dead
// record no longer names) ends that one first, and waits a tick while it is mid-call.
// Ticks on dispatch-fixture.mjs's throwaway repo; the earlier "claude" is a node process
// named as the fixture's claude (claude-stub), so nothing real is started or ended.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isLive, processOf, readRecords } from "./sessions.mjs";
import {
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

useDispatchRepo();

const alive = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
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
  writeFileSync(join(old(), "claude-stub"), "setInterval(() => {}, 1000);\n");
  writeFileSync(
    join(old(), "session.sh"),
    `node "${join(old(), "claude-stub")}" &\necho $! > "${join(old(), "child")}"\nwait\n`,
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

/** A live earlier session: a claude, its pid recorded in prd-a's live record. */
const liveRecorded = () => {
  const c = spawn("node", [join(old(), "claude-stub")], { stdio: "ignore", detached: true });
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
  return /** @type {number} */ (c.pid);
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

describe("a launch ends the earlier session it supersedes (RISA-1249)", () => {
  it("a start of a topic whose earlier orchestrator is live and idle ends it, records its end, and opens one", async () => {
    setRows([{ topic: "a", state: "planned" }]);
    const pid = liveRecorded();
    heartbeat(pid, null);
    expect(liveForA()).toHaveLength(1);

    const out = ok();
    expect(out).toContain(`prd-a: ended the earlier prd-a (pid ${pid}, TERM): superseded by this launch`);
    await until(() => !alive(pid));
    const record = JSON.parse(readFileSync(join(sessions, "prd-a.json"), "utf8"));
    expect(record).toMatchObject({ exit: "superseded", managed: true, topic: "a" });
    expect(record.ended).toBeTruthy();
    expect(calls("new")).toEqual(["prd a"]);
    expect(openCalls()).toHaveLength(1);
    // The earlier one no longer counts: the lane holds only the session just opened.
    expect(liveForA()).toHaveLength(0);
  });

  it("a busy earlier session isn't ended that tick: the launch waits, then goes once it is idle", async () => {
    setRows([{ topic: "a", state: "planned" }]);
    const pid = liveRecorded();
    heartbeat(pid, "Bash");

    const out = ok();
    expect(out).toContain(`prd-a: waits a tick: the earlier prd-a is mid-call (pid ${pid} is running Bash)`);
    expect(alive(pid)).toBe(true);
    expect(calls("new")).toEqual([]);
    expect(openCalls()).toEqual([]);

    heartbeat(pid, null);
    expect(ok()).toContain(`ended the earlier prd-a (pid ${pid}, TERM)`);
    await until(() => !alive(pid));
    expect(calls("new")).toEqual(["prd a"]);
    expect(openCalls()).toHaveLength(1);
  });

  it("a reopen ends a live claude under session.sh prd-a that the dead record no longer names", async () => {
    worktree("a", "prd/a");
    deadRecord("prd-a", { kind: "prd", topic: "a" });
    setRows([{ topic: "a", state: "running" }]);
    const wrapper = spawn("bash", [join(old(), "session.sh"), "prd-a"], { stdio: "ignore", detached: true });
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
    await until(() => !alive(child));
    expect(openCalls()).toEqual([["a", "--background"]]);
    // The dead record keeps its own pid: the ended mark is written only for the pid it names.
    expect(JSON.parse(readFileSync(join(sessions, "prd-a.json"), "utf8")).exit).toBeUndefined();
  });
});
