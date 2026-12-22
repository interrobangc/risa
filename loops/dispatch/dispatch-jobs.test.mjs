// The dispatcher's job tick (RISA-1202): dispatch.mjs on dispatch-fixture.mjs's throwaway
// repo runs `job.ts tick` each tick, against a temp RISA_JOBS_DIR holding short shell
// commands as jobs (no Claude session).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readRecord } from "../jobs/door.ts";
import { HERE, loops, ok, T0, until, useDispatchRepo } from "./dispatch-fixture.mjs";
import { tempDir } from "../test-support/test-temp.mjs";

useDispatchRepo();

/** @type {string} */ let root;
/** @type {string} */ let jobs;
/** @type {Record<string, string>} */ let extra;

/** The repo's own job CLI, on the temp folder. */
const job = (/** @type {string[]} */ args) => {
  const r = spawnSync("node", [join(HERE, "../commands/job-front.ts"), ...args], {
    encoding: "utf8",
    env: { ...process.env, ...extra },
  });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout.trim();
};
const kill = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // gone
  }
};
/** Whether a process (a group, for a negative PID) is still there. */
const there = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** A pid nothing runs under any more. */
const deadPid = () => /** @type {number} */ (spawnSync("true").pid);
/** A record a reboot left: running, its runner and command gone. */
const lostRecord = (/** @type {string} */ id, /** @type {Record<string, unknown>} */ more = {}) => {
  const pid = deadPid();
  writeFileSync(
    join(jobs, `${id}.json`),
    JSON.stringify({
      id,
      label: id,
      cmd: ["true"],
      cwd: root,
      owner: "main",
      started: new Date(Date.now() - 60_000).toISOString(),
      state: "running",
      runnerPid: pid,
      pid,
      ...more,
    }),
  );
  writeFileSync(join(jobs, `${id}.log`), "");
};

beforeEach(() => {
  root = tempDir("dispatch-jobs-");
  jobs = join(root, "jobs");
  const asks = join(root, "asks");
  mkdirSync(jobs);
  mkdirSync(asks);
  extra = { RISA_JOBS_DIR: jobs, RISA_ASKS_DIR: asks, RISA_JOB_POLL_MS: "50", RISA_SIGNAL: "off" };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the job tick", () => {
  it("re-arms a lost --rearm job, which runs to done, and logs it as jobs:", async () => {
    const mark = join(root, "ran-once");
    const id = job([
      "start",
      "--rearm",
      "--",
      "bash",
      "-c",
      `if [ -f ${mark} ]; then echo second; else touch ${mark}; sleep 30; fi`,
    ]);
    // The first run has made its mark: killed before its `touch` (a loaded machine's slow
    // bash start), the re-armed run would make it, sleep 30 s and end done with no
    // `second` inside the scaled wait below (RISA-1277).
    await until(() => existsSync(mark));
    const { runnerPid, pid } = readRecord(jobs, id);
    kill(runnerPid);
    kill(-pid);
    // Both gone (reaped), so the tick reads the job lost, not still running.
    await until(() => !there(runnerPid) && !there(-pid));

    const out = ok(["--once"], extra);
    expect(out).toMatch(new RegExp(`jobs: job tick: re-armed ${id}: lost`));
    await until(() => readRecord(jobs, id)?.state === "done");
    expect(readRecord(jobs, id)).toMatchObject({ state: "done", rearmed: true });
    expect(readFileSync(join(jobs, `${id}.log`), "utf8")).toMatch(/--- re-armed: .*\nsecond\n$/);
    // The tick is in the dispatcher's log too.
    expect(readFileSync(join(loops, ".dispatch.log"), "utf8")).toContain(`jobs: job tick: re-armed ${id}`);
    expect(ok(["--once"], extra)).not.toContain("jobs:");
  });

  it("a dry tick logs what it would do and changes nothing", () => {
    lostRecord("j-plain", { rearm: true });
    const before = readFileSync(join(jobs, "j-plain.json"), "utf8");
    const out = ok(["--dry-run"], extra);
    expect(out).toMatch(/jobs: job tick: would re-arm j-plain: lost/);
    expect(readFileSync(join(jobs, "j-plain.json"), "utf8")).toBe(before);
    expect(readFileSync(join(jobs, "j-plain.log"), "utf8")).toBe("");
  });

  it("a tick while limited passes --drain limited: a waiting agent job waits", () => {
    // A lost agent job is stopped whatever the drain (RISA-2178); a waiting one is held.
    lostRecord("j-agent", { kind: "agent", state: "waiting" });
    lostRecord("j-other");
    // Normal: the agent job would be re-armed.
    expect(ok(["--dry-run"], extra)).toMatch(/jobs: job tick: would re-arm j-agent/);
    // Limited (a current 5-hour reading at 99.7%): it waits; the tick still ran.
    const usage = join(loops, ".usage");
    mkdirSync(usage, { recursive: true });
    writeFileSync(
      join(usage, "reader.json"),
      JSON.stringify({
        session: "reader",
        windows: {
          fiveHour: {
            percent: 99.7,
            at: new Date(T0 * 1000).toISOString(),
            resetsAt: new Date((T0 + 3600) * 1000).toISOString(),
          },
        },
      }),
    );
    try {
      const out = ok(["--dry-run"], { ...extra, RISA_USAGE_WATCH: "" });
      expect(out).toMatch(/usage is limited/);
      expect(out).toMatch(/jobs: job tick: would report j-other/);
      expect(out).not.toContain("j-agent");
    } finally {
      rmSync(usage, { recursive: true, force: true });
    }
  });

  it("a failing job tick is one line, and the tick carries on", () => {
    writeFileSync(join(jobs, "x"), "");
    const out = ok(["--once"], { ...extra, RISA_JOBS_DIR: join(jobs, "x") });
    expect(out).toMatch(/jobs: the job tick failed \(exit 1\): /);
  });
});
