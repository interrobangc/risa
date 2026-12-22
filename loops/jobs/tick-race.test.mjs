// `risa job tick` against a job that ends between the tick's read and its act
// (RISA-1282): the runner writes `done` or `failed` and exits after the tick read the
// record as running. The tick runs in-process against a temp RISA_JOBS_DIR, its runner probe a stub that, for the race,
// writes the record's end the moment the tick probes it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readRecord, readRecords, writeRecord } from "./record.ts";
import { tick } from "./tick.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

/** @type {string} */ let root;
/** @type {string} */ let dir;
/** @type {Record<string, string | undefined>} */ let env;

const kill = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // gone
  }
};
const sleep = (/** @type {number} */ ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** Notes in `told` each job it is told of. */
const ON_LOST = () => `echo "$RISA_JOB_EVENT $RISA_JOB_ID" >> "${join(root, "told")}"`;
const reports = () =>
  existsSync(join(root, "told")) ? readFileSync(join(root, "told"), "utf8").trim().split("\n") : [];

/** Writes a job read as running whose runner and command are gone. @param {object} o */
const lostJob = (o = {}) => {
  const id = "race-job";
  writeRecord(dir, {
    id,
    kind: "command",
    label: "race",
    owner: "test",
    cmd: ["bash", "-c", "echo again"],
    cwd: root,
    state: "running",
    started: new Date(Date.now() - 60_000).toISOString(),
    runnerPid: 999999,
    runnerCmd: null,
    pid: 999998,
    ...o,
  });
  writeFileSync(join(dir, `${id}.log`), "first\n");
  return id;
};

/** Runs the tick in-process; returns its output. @param {string[]} args @param {(r: any) => boolean} alive */
const runTick = (args, alive) => {
  let text = "";
  expect(
    tick(["--on-lost", ON_LOST(), ...args], env, root, (s) => (text += s), {
      alive,
      groupAlive: () => false,
    }),
  ).toBe(0);
  return text;
};

/** A runner probe that reads the runner gone and, on its first call, ends the job as STATE. @param {string} state */
const endsOnProbe = (state) => {
  let ended = false;
  return (/** @type {any} */ r) => {
    if (!ended) {
      ended = true;
      const now = readRecord(dir, r.id);
      writeRecord(dir, { ...now, state, exit: state === "done" ? 0 : 1, ended: new Date().toISOString() });
    }
    return false;
  };
};

beforeEach(() => {
  root = testTempDir("risa-jobs-race-");
  dir = join(root, "jobs");
  mkdirSync(dir);
  env = {
    ...process.env,
    RISA_JOBS_DIR: dir,
    RISA_JOB_POLL_MS: "50",
    RISA_JOB_KILL_GRACE: "2",
  };
});
afterEach(() => {
  for (const r of readRecords(dir)) {
    if (r.pid && r.pid !== 999998) kill(-r.pid);
    if (r.runnerPid && r.runnerPid !== 999999) kill(r.runnerPid);
  }
});

describe("job tick: a job that ends before the tick acts (RISA-1282)", () => {
  for (const state of ["done", "failed"]) {
    it(`neither reports nor re-arms a job that is ${state} by the time the tick acts`, () => {
      const id = lostJob();
      expect(runTick([], endsOnProbe(state))).toBe("");
      expect(reports()).toHaveLength(0);
      expect(readRecord(dir, id)).toMatchObject({ state });
      expect(readRecord(dir, id).reported).toBeUndefined();

      const again = lostJob({ rearm: true });
      expect(runTick([], endsOnProbe(state))).toBe("");
      expect(readRecord(dir, again)).toMatchObject({ state });
      expect(readRecord(dir, again).rearmed).toBeUndefined();
      expect(readFileSync(join(dir, `${again}.log`), "utf8")).toBe("first\n");
    });
  }

  it("a dry run says the job ended instead of what it would have done", () => {
    const id = lostJob({ rearm: true });
    expect(runTick(["--dry-run"], endsOnProbe("done"))).toBe(
      `job tick: won't re-arm ${id}: it ended (done) since the tick read it\n`,
    );
  });

  it("still reports a job that stays running with its runner gone", () => {
    const id = lostJob();
    expect(runTick([], () => false)).toMatch(new RegExp(`^job tick: reported ${id}: .*not --rearm`));
    expect(readRecord(dir, id)).toMatchObject({ state: "running", reported: true });
    expect(reports()).toEqual([`lost ${id}`]);
  });

  it("still re-arms a --rearm job that stays running with its runner gone", () => {
    const id = lostJob({ rearm: true });
    expect(runTick([], () => false)).toMatch(new RegExp(`^job tick: re-armed ${id}: `));
    for (const until = Date.now() + 10_000; Date.now() < until; sleep(50))
      if (readRecord(dir, id)?.state === "done") break;
    expect(readRecord(dir, id)).toMatchObject({ state: "done", rearmed: true });
    expect(readFileSync(join(dir, `${id}.log`), "utf8")).toMatch(/^first\n--- re-armed: .*\nagain\n$/);
  });
});
