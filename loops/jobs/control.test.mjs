// Starting and stopping a job from this process: the time words, a command made from the job's id, and
// the caller's clean-up of a job whose runner can't.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dir, env, live, until, useJobs } from "../dispatch/job-fixture.ts";
import { parseAt, startJob, stopJob } from "./control.ts";
import { readRecord, runnerAlive } from "./record.ts";

useJobs();

describe("parseAt", () => {
  const now = new Date(2026, 5, 1, 12, 30, 0);
  it("reads +<n>m, HH:MM today or tomorrow, and an ISO time", () => {
    expect(parseAt("+0m", now)).toBe(now.toISOString());
    expect(parseAt("+15m", now)).toBe(new Date(2026, 5, 1, 12, 45).toISOString());
    expect(parseAt("13:05", now)).toBe(new Date(2026, 5, 1, 13, 5).toISOString());
    expect(parseAt("9:00", now)).toBe(new Date(2026, 5, 2, 9, 0).toISOString());
    expect(parseAt("2026-06-03T08:00:00Z", now)).toBe("2026-06-03T08:00:00.000Z");
  });
  it("is null for junk", () => {
    for (const junk of ["", "soon", "+5", "+5h", "25:00", "12:61", "tomorrow", "2026-13-40T99:00"])
      expect(parseAt(junk, now)).toBeNull();
  });
});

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

  it("runs again while it exits 75, and says so when it fails", async () => {
    const id = started(`[ "$(wc -l < "${join(dir, "cleaned")}")" -ge 2 ] || exit 75; exit 3`);
    const record = readRecord(dir, id);
    process.kill(record.runnerPid, "SIGKILL");
    await until(() => !runnerAlive(record));
    expect(stop(id)).toMatch(/clean-up didn't finish \(exit 3\)/);
    expect(cleaned()).toBe(`${id} ${id}\n`.repeat(2));
  });
});
