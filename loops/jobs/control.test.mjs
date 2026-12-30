// Starting and stopping a job from this process: a command made from the job's id, and
// the caller's clean-up of a job whose runner can't.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { lineWith } from "../test-support/line-with.ts";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { dir, env, goPath, held, live, seconds, until, useJobs } from "./job-fixture.ts";
import { scaledWait } from "../test-support/test-limits.mjs";
import { startJob, stopJob } from "./control.ts";
import { JOB_BEGUN, JobRefusal, readRecord, runnerAlive } from "./record.ts";

useJobs();

describe("a caller's clean-up (onLost)", () => {
  /** A job sleeping, started with a clean-up that adds a line to `cleaned`; its id. @param {string} [more] */
  const started = (more = "") => {
    const line = `echo "$RISA_JOB_ID $1" >> "${join(dir, "cleaned")}"; echo swept; ${more}`;
    const { id } = startJob(
      {
        cmd: (id) => ["bash", "-c", `echo ${id}; trap '' TERM; while [ -d "${dir}" ]; do sleep 0.1; done`],
        onLost: (id) => ["bash", "-c", line, "_", id],
      },
      { env, cwd: dir },
    );
    return id;
  };
  /** The job ignores the TERM: no case here waits to see it end by itself. */
  const SOON = { RISA_JOB_KILL_GRACE: "0.2" };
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
    expect(stop(id, SOON)).toMatch(new RegExp(`${id}: swept\\n.*${id}: stopped\\n$`));
    expect(cleaned()).toBe(`${id} ${id}\n`);
    expect(live(-record.pid)).toBe(false);
  });

  it("runs when a live runner's job had to be killed past the grace, and not after one that ended on the TERM", async () => {
    const id = started();
    await until(() => readFileSync(join(dir, `${id}.log`), "utf8").includes(id));
    expect(stop(id, SOON)).toMatch(new RegExp(`${id}: swept\\n.*${id}: stopped\\n$`));
    // A grace a slow machine can't outrun: past the usual 2 s its command would be killed, and swept.
    const patient = { RISA_JOB_KILL_GRACE: seconds(60) };
    const quick = startJob(
      { cmd: ["bash", "-c", "echo up; exec sleep 300"], onLost: ["touch", join(dir, "swept-quick")] },
      { env: { ...env, ...patient }, cwd: dir },
    );
    // Begun: a TERM between its wrapper's start and its own is taken by the wrapper alone.
    await until(() => readFileSync(join(dir, `${quick.id}.log`), "utf8").includes("up"));
    expect(stop(quick.id, patient)).toBe(`job ${quick.id}: stopped\n`);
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
    expect(stop(id, SOON)).toMatch(/clean-up.*\(exit 3\)/);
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
    let told = 0;
    const { id } = begins(line, { onBegin: () => told++ });
    expect([existsSync(join(dir, "did")), told]).toEqual([true, 1]);
    expect(begins(line)).toEqual({ id, attached: true });
  });

  it("that fails first is a start refused, with its last words; one that ends well isn't", () => {
    /** @type {unknown} */ let refused;
    try {
      begins("echo 'commit your work first'; exit 1");
    } catch (e) {
      refused = e;
    }
    expect(refused).toBeInstanceOf(JobRefusal);
    expect(String(refused)).toContain("commit your work");
    expect(() => begins("kill -9 $$")).toThrow("failed before it began");
    expect(readRecord(dir, begins("true").id).state).toBe("done");
  });

  it.each([
    ["well", 0, "done"],
    ["badly", 1, "failed before it began"],
  ])(
    "that ends %s between the look at its record and the one at its runner isn't lost",
    (_how, exit, told) => {
      // A look at the runner once the start waits lets the command end, and answers when it saw the runner go: the
      // record read just before still says running. Only the first look does: a later one, after the job's end was
      // written, would answer the race the case is about. One that gives up fails the case by name.
      const [bin, gone, gaveUp] = ["bin", "gone", "gave-up"].map((f) => join(dir, f));
      mkdirSync(bin);
      const seen = `if ! kill -0 "$3" 2>/dev/null || [[ $(/bin/ps -o stat= -p "$3") == Z* ]]`;
      const looks = Math.ceil(scaledWait(20_000) / 50);
      const wait = `for ((i = 0; i < ${looks}; i++)); do ${seen}; then touch "${gone}"; exec /bin/ps "$@"; fi; sleep 0.05; done`;
      const first = `mkdir "${join(dir, "looked")}" 2>/dev/null || exec /bin/ps "$@"`;
      const ps = `#!/bin/bash\n${first}\ntouch "${goPath()}"\n${wait}\ntouch "${gaveUp}"\nexec /bin/ps "$@"\n`;
      writeFileSync(join(bin, "ps"), ps, { mode: 0o755 });
      const onBegin = () => vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
      const start = () => begins(`${held()}; exit ${exit}`, { onBegin });
      try {
        if (exit) expect(start).toThrow(told);
        else expect(readRecord(dir, start().id).state).toBe(told);
      } finally {
        vi.unstubAllEnvs();
        expect(existsSync(gaveUp), "the look at the runner gave up before the runner went").toBe(false);
      }
      expect(existsSync(gone)).toBe(true);
    },
  );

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

  it("has its folder before its record, by which a twin knows to wait", () => {
    let id = "";
    const cmd = (/** @type {string} */ i) => {
      writeFileSync(join(dir, `${(id = i)}.d`), "in the folder's place");
      return ["true"];
    };
    expect(() => startJob({ cmd, begins: true }, { env, cwd: dir })).toThrow("EEXIST");
    expect(readRecord(dir, id)).toBeNull();
  });

  it("that never says so is stopped at the limit, and a twin's start refused with it left running", () => {
    const own = { ...env, RISA_JOB_BEGIN_LIMIT: "0.5" };
    const cmd = ["bash", "-c", `echo $$ > "${join(dir, "pid")}"; sleep 60`];
    expect(() => startJob({ cmd, begins: true }, { env: own, cwd: dir })).toThrow("so stopped");
    expect(live(Number(readFileSync(join(dir, "pid"), "utf8")))).toBe(false);
    const { id, late } = startJob({ cmd, begins: true, within: 300 }, { env, cwd: dir });
    expect(late).toBe(true);
    expect(() => startJob({ cmd, begins: true }, { env: own, cwd: dir })).toThrow(
      lineWith(/\bnot begun\b.*\b0\.5 s\b/),
    );
    expect(readRecord(dir, id).state).toBe("running");
  });

  it("is never one the tick starts again", () => {
    expect(() => begins("true", { rearm: true })).toThrow("--rearm");
  });

  it("set for a later time is started at once", () => {
    const at = new Date(Date.now() + 3_600_000).toISOString();
    const { id } = begins("exit 1", { at });
    expect(readRecord(dir, id).state).toBe("waiting");
  });
});
