// `risa job tick` against a job that ends between the tick's read and its act
// (RISA-1282): the runner writes `done` or `failed` and exits after the tick read the
// record as running. The tick runs in-process against a temp RISA_JOBS_DIR (and
// RISA_ASKS_DIR, with stub notifiers), its runner probe a stub that, for the race,
// writes the record's end the moment the tick probes it.
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readRecord, readRecords, writeRecord } from "../jobs/door.ts";
import { tick } from "./job-tick.ts";
import { testTempDir } from "../test-support/test-temp.mjs";

/** @type {string} */ let root;
/** @type {string} */ let dir;
/** @type {string} */ let asks;
/** @type {Record<string, string | undefined>} */ let env;

const kill = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // gone
  }
};
const sleep = (/** @type {number} */ ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const reports = () =>
  readdirSync(asks, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".json"))
    .map((f) => readFileSync(join(asks, f), "utf8"))
    .filter((t) => t.includes('"report"'));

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
  expect(tick(args, env, root, (s) => (text += s), { alive, groupAlive: () => false })).toBe(0);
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
  asks = join(root, "asks");
  const stubs = join(root, "bin");
  for (const d of [dir, asks, join(root, "sessions"), stubs]) mkdirSync(d);
  for (const name of ["osascript", "notify-send"]) {
    writeFileSync(join(stubs, name), "#!/bin/sh\nexit 0\n");
    chmodSync(join(stubs, name), 0o755);
  }
  env = {
    ...process.env,
    PATH: `${stubs}:${process.env.PATH}`,
    RISA_JOBS_DIR: dir,
    RISA_ASKS_DIR: asks,
    RISA_SESSIONS_DIR: join(root, "sessions"),
    RISA_JOB_POLL_MS: "50",
    RISA_JOB_KILL_GRACE: "2",
    RISA_SIGNAL: "off",
  };
  for (const k of ["RISA_SESSION_NAME", "RISA_SESSION", "RISA_ASK_NOTIFY"]) delete env[k];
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
    expect(reports()).toHaveLength(1);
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
