// Starting and stopping a job from this process: a command made from the job's id, and
// the caller's clean-up of a job whose runner can't.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dir, env, live, until, useJobs } from "./job-fixture.ts";
import { startJob, stopJob } from "./control.ts";
import { JOB_BEGUN, JobRefusal, readRecord, runnerAlive } from "./record.ts";

useJobs();

describe("a caller's clean-up (onLost)", () => {
  /** A job sleeping, started with a clean-up that adds a line to `cleaned`; its id. @param {string} [more] */
  const started = (more = "") => {
    const line = `echo "$RISA_JOB_ID $1" >> "${join(dir, "cleaned")}"; echo swept; ${more}`;
    const { id } = startJob(
      {
        cmd: (id) => ["bash", "-c", `echo ${id}; trap '' TERM; while :; do sleep 0.1; done`],
        onLost: (id) => ["bash", "-c", line, "_", id],
      },
      { env, cwd: dir },
    );
    return id;
  };
  const cleaned = () => (existsSync(join(dir, "cleaned")) ? readFileSync(join(dir, "cleaned"), "utf8") : "");
  /** Stops ID; what it said. @param {string} id @param {object} [over] */
  const stop = (id, over = {}) => {
    let said = "";
    stopJob(id, { env: { ...env, ...over }, cwd: dir, out: (s) => (said += s) });
    return said;
  };

  it("runs when a stopped job was lost, its command ended too", async () => {
    const id = started();
    const record = readRecord(dir, id);
    process.kill(record.runnerPid, "SIGKILL");
    await until(() => !runnerAlive(record));
    expect(stop(id)).toBe(`job ${id}: swept\njob ${id}: stopped\n`);
    expect(cleaned()).toBe(`${id} ${id}\n`);
    expect(live(-record.pid)).toBe(false);
  });

  it("runs when a live runner's job had to be killed past the grace, and not after one that ended on the TERM", async () => {
    const id = started();
    await until(() => readFileSync(join(dir, `${id}.log`), "utf8").includes(id));
    expect(stop(id, { RISA_JOB_KILL_GRACE: "1" })).toBe(`job ${id}: swept\njob ${id}: stopped\n`);
    const quick = startJob(
      { cmd: ["sleep", "30"], onLost: ["touch", join(dir, "swept-quick")] },
      { env, cwd: dir },
    );
    expect(stop(quick.id)).toBe(`job ${quick.id}: stopped\n`);
    expect(existsSync(join(dir, "swept-quick"))).toBe(false);
  });

  it("runs once when the command is killed by someone else, its runner alive", async () => {
    const id = started();
    const record = readRecord(dir, id);
    process.kill(-record.pid, "SIGKILL");
    await until(() => readRecord(dir, id).state === "failed");
    expect(cleaned()).toBe(`${id} ${id}\n`);
    expect(readFileSync(join(dir, `${id}.log`), "utf8")).toContain("--- swept\n");
  });

  it("runs again while it exits 75, and says so when it fails", async () => {
    const id = started(`[ "$(wc -l < "${join(dir, "cleaned")}")" -ge 2 ] || exit 75; exit 3`);
    const record = readRecord(dir, id);
    process.kill(record.runnerPid, "SIGKILL");
    await until(() => !runnerAlive(record));
    expect(stop(id)).toMatch(/clean-up didn't finish \(exit 3\)/);
    expect(cleaned()).toBe(`${id} ${id}\n`.repeat(2));
  });
});

describe("a command that says itself when it has begun (begins)", () => {
  /** @param {string} line @param {object} [more] */
  const begins = (line, more = {}) =>
    startJob({ cmd: ["bash", "-c", line], begins: true, ...more }, { env, cwd: dir });
  const SAYS = `touch "$${JOB_BEGUN}"`;

  it("is started once it has said so, not before, and a twin of it as well", () => {
    const line = `sleep 0.5; touch "${join(dir, "did")}"; ${SAYS}; sleep 60`;
    /** @type {string[]} */ const told = [];
    const { id } = begins(line, { onBegin: (/** @type {string} */ i) => told.push(i) });
    expect([existsSync(join(dir, "did")), told]).toEqual([true, [id]]);
    expect(begins(line)).toEqual({ id, attached: true });
  });

  it("that fails first is a start refused, with its last words; one that ends well isn't", () => {
    expect(() => begins("echo 'commit your work first'; exit 1")).toThrow(JobRefusal);
    expect(() => begins("echo 'commit your work first'; exit 1")).toThrow("commit your work first");
    expect(() => begins("kill -9 $$")).toThrow("failed before it began");
    expect(readRecord(dir, begins("true").id).state).toBe("done");
  });

  it("whose runner is killed first is a start refused, the command ended with it", () => {
    // The command kills the runner, its parent's parent, as a crash would.
    const line = `echo $$ > "${join(dir, "pid")}"; kill -9 $(ps -o ppid= -p $PPID); sleep 60`;
    expect(() => begins(line)).toThrow("lost before it began");
    expect(live(Number(readFileSync(join(dir, "pid"), "utf8")))).toBe(false);
  });

  it("whose twin was started with no word of its beginning is attached at once", () => {
    const cmd = ["sleep", "60"];
    const { id } = startJob({ cmd }, { env, cwd: dir });
    expect(startJob({ cmd, begins: true }, { env, cwd: dir })).toEqual({ id, attached: true });
  });

  it("set for a later time is started at once", () => {
    const at = new Date(Date.now() + 3_600_000).toISOString();
    const { id } = begins("exit 1", { at });
    expect(readRecord(dir, id).state).toBe("waiting");
  });
});
