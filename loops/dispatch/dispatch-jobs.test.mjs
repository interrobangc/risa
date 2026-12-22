// The dispatcher's job tick (RISA-1202): dispatch.mjs on dispatch-fixture.mjs's throwaway
// repo runs `job.ts tick` each tick, against a temp RISA_JOBS_DIR holding short shell
// commands as jobs (no Claude session).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { jobsIn } from "../test-support/job-record.ts";
import { readRecord } from "../jobs/door.ts";
import { HERE, loops, ok, until, useDispatchRepo } from "./dispatch-fixture.mjs";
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
    const { runnerPid, pid } = readRecord(jobsIn(jobs), id);
    kill(runnerPid);
    kill(-pid);
    // Both gone (reaped), so the tick reads the job lost, not still running.
    await until(() => !there(runnerPid) && !there(-pid));

    const out = ok(["--once"], extra);
    expect(out).toMatch(new RegExp(`jobs: job tick: re-armed ${id}: lost`));
    await until(() => readRecord(jobsIn(jobs), id)?.state === "done");
    expect(readRecord(jobsIn(jobs), id)).toMatchObject({ state: "done", rearmed: true });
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

  it("a job a live lander names outlives its keep, one no lander names doesn't", () => {
    const lander = join(root, "lander");
    mkdirSync(lander);
    writeFileSync(join(lander, "loaf.json"), JSON.stringify({ topic: "loaf", wave: 3 }));
    writeFileSync(join(lander, "loaf.jobs"), "j-named\n");
    const ended = new Date(Date.now() - 30 * 86_400_000).toISOString();
    for (const id of ["j-named", "j-old"]) lostRecord(id, { state: "done", exit: 0, started: ended, ended });
    const out = ok(["--once"], { ...extra, RISA_LANDER_DIR: lander });
    expect(out).toMatch(/jobs: job tick: pruned 1 ended/);
    expect(existsSync(join(jobs, "j-named.json"))).toBe(true);
    expect(existsSync(join(jobs, "j-old.json"))).toBe(false);
  });

  it("a failing job tick is one line, and the tick carries on", () => {
    writeFileSync(join(jobs, "x"), "");
    const out = ok(["--once"], { ...extra, RISA_JOBS_DIR: join(jobs, "x") });
    expect(out).toMatch(/jobs: the job tick failed \(exit 1\): /);
  });
});
