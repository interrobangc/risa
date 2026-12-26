// The set-up the `risa job` test files share: each file's temp RISA_JOBS_DIR, its CLI calls
// and its clean-up of the jobs it started.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { afterEach, beforeEach, expect } from "vitest";
import { readRecords } from "../jobs/door.ts";

export const CLI = new URL("../jobs/job.ts", import.meta.url).pathname;
export const RISA = new URL("../../bin/risa", import.meta.url).pathname;

export let dir: string;
export let env: Record<string, string | undefined>;

export const cli = (args: string[], extra = {}, cwd: string | undefined = undefined) => {
  const r = spawnSync("node", [CLI, ...args], { encoding: "utf8", env: { ...env, ...extra }, cwd });
  return { status: r.status, out: r.stdout, err: r.stderr.trim() };
};
export const startJob = (args: string[], extra = {}, cwd: string | undefined = undefined) => {
  const r = cli(["start", ...args], extra, cwd);
  expect(r.status, r.err).toBe(0);
  return r.out.trim();
};
export const live = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // fallback: no such process, so it isn't live
    return false;
  }
};
export const until = async (ok: () => boolean, ms = scaledWait(5000)) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25)))
    if (ok()) return;
  throw new Error("timed out");
};

/** The file whose coming lets a `held` job go: `letGo` writes it. */
export const goPath = () => join(dir, "go");
/** Shell words holding a job until `letGo` (or until the test's dir is gone), so no case races a sleep. */
export const held = () => `until [ -e "${goPath()}" ] || [ ! -d "${dir}" ]; do sleep 0.05; done`;
export const letGo = () => writeFileSync(goPath(), "");
/** A `--timeout` in seconds, scaled for the load. */
export const seconds = (s: number) => String(scaledWait(s * 1000) / 1000);

/** Gives each case its own jobs dir, and kills whatever its jobs left running. */
export const useJobs = () => {
  beforeEach(() => {
    dir = tempDir("risa-jobs-");
    env = { ...process.env, RISA_JOBS_DIR: dir, RISA_JOB_POLL_MS: "50", RISA_JOB_KILL_GRACE: "2" };
    // No session's shell: one that keeps the one wait is told of it on stderr (sessions/wait-words.ts).
    env = { ...env, RISA_SESSION_NAME: "", RISA_SESSION: "", RISA_SESSION_PID: "", RISA_NO_SESSION: "1" };
    delete env.RISA_SESSION_NAME;
  });
  afterEach(() => {
    for (const r of readRecords({ env, cwd: dir }))
      for (const pid of [r.pid && -r.pid, r.runnerPid])
        try {
          if (pid) process.kill(pid, "SIGKILL");
        } catch {
          // fallback: the job or its runner has already ended
        }
    removeTemp(dir);
  });
};
