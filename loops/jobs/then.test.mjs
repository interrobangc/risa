// `risa job --then`: the follow-up the runner runs once the command ends, against a
// temp RISA_JOBS_DIR with short shell commands as jobs.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { removeTemp, tempDir } from "../test-support/test-temp.mjs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scaledWait } from "../test-support/test-limits.mjs";
import { newRecord, readRecord, readRecords, settledOf } from "./record.ts";

const CLI = new URL("./job.ts", import.meta.url).pathname;

/** @type {string} */ let dir;
/** @type {Record<string, string | undefined>} */ let env;

const cli = (/** @type {string[]} */ args) => {
  const r = spawnSync("node", [CLI, ...args], { encoding: "utf8", env });
  return { status: r.status, out: r.stdout, err: r.stderr.trim() };
};
const startJob = (/** @type {string[]} */ args) => {
  const r = cli(["start", ...args]);
  expect(r.status, r.err).toBe(0);
  return r.out.trim();
};
const until = async (/** @type {() => boolean} */ ok, ms = scaledWait(5000)) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25)))
    if (ok()) return;
  throw new Error("timed out");
};

beforeEach(() => {
  dir = tempDir("risa-jobs-then-");
  env = { ...process.env, RISA_JOBS_DIR: dir, RISA_JOB_POLL_MS: "50", RISA_JOB_KILL_GRACE: "2" };
  delete env.RISA_SESSION_NAME;
});
afterEach(() => {
  for (const r of readRecords(dir))
    for (const pid of [r.pid && -r.pid, r.runnerPid])
      try {
        if (pid) process.kill(pid, "SIGKILL");
      } catch {
        // gone
      }
  removeTemp(dir);
});

describe("the record's follow-up", () => {
  it("keeps --then as then.cmd, and wait settles once its exit is written", () => {
    const base = { id: "x", label: "x", cmd: ["true"], cwd: "/", owner: "main", now: new Date() };
    expect(newRecord(base)).not.toHaveProperty("then");
    expect(newRecord({ ...base, then: "echo hi" }).then).toEqual({ cmd: "echo hi" });
    expect(settledOf({ state: "done" })).toBe(true);
    expect(settledOf({ state: "done", then: { cmd: "x" } })).toBe(false);
    expect(settledOf({ state: "stopped", then: { cmd: "x" } })).toBe(true);
    expect(settledOf({ state: "failed", then: { cmd: "x", exit: 0 } })).toBe(true);
  });
});

describe("risa job --then", () => {
  it("runs the follow-up with the job's exit and id; the state is the command's", () => {
    const file = join(dir, "exit");
    const idFile = join(dir, "id");
    const then = `echo "$RISA_JOB_EXIT" > ${file}; echo "$RISA_JOB_ID" > ${idFile}; sleep 0.3; echo followed`;
    const id = startJob(["--then", then, "--", "bash", "-c", "echo ran; exit 4"]);
    const w = cli(["wait", id]);
    expect(w.status).toBe(4);
    // wait returned only after the follow-up ran: its output and its exit are there.
    expect(w.out).toBe(`ran\n--- then: ${then}\nfollowed\n`);
    expect(readFileSync(file, "utf8")).toBe("4\n");
    expect(readFileSync(idFile, "utf8").trim()).toBe(id);
    expect(readRecord(dir, id)).toMatchObject({ state: "failed", exit: 4, then: { cmd: then, exit: 0 } });
    expect(cli(["show", id]).out).toMatch(/then: .*followed\nthen\.exit: 0\n/);
  });

  it("runs the follow-up after a failure too; the documented guard skips it (RISA-1723)", () => {
    const ok = join(dir, "ok");
    const id = startJob(["--then", `[ "$RISA_JOB_EXIT" = 0 ] && touch ${ok}`, "--", "bash", "-c", "exit 4"]);
    expect(cli(["wait", id]).status).toBe(4);
    expect(readRecord(dir, id).then.exit).toBe(1);
    expect(existsSync(ok)).toBe(false);
  });

  it("keeps a command's done when its follow-up exits 2", () => {
    const id = startJob(["--then", "exit 2", "--", "true"]);
    expect(cli(["wait", id]).status).toBe(0);
    expect(readRecord(dir, id)).toMatchObject({ state: "done", exit: 0, then: { exit: 2 } });
  });

  it("runs no follow-up for a stopped job", () => {
    const file = join(dir, "ran");
    const id = startJob(["--then", `touch ${file}`, "--", "sleep", "30"]);
    expect(cli(["stop", id]).status).toBe(0);
    spawnSync("sleep", ["0.3"]);
    expect(existsSync(file)).toBe(false);
    const r = readRecord(dir, id);
    expect(r.state).toBe("stopped");
    expect(r.then).toEqual({ cmd: `touch ${file}` });
    expect(cli(["wait", id]).out).not.toContain("--- then:");
    expect(cli(["show", id]).out).toContain("then.exit: none (stopped)");
  });

  it("runs the follow-up when the process that started the job is killed first", async () => {
    const file = join(dir, "exit");
    const idFile = join(dir, "id");
    const starter = spawn(
      "bash",
      [
        "-c",
        `node ${CLI} start --then 'echo "$RISA_JOB_EXIT" > ${file}' -- bash -c "sleep 1; exit 5" > ${idFile}; sleep 30`,
      ],
      { detached: true, stdio: "ignore", env },
    );
    await until(() => existsSync(idFile) && readFileSync(idFile, "utf8").includes("\n"));
    process.kill(-(/** @type {number} */ (starter.pid)), "SIGKILL");
    const id = readFileSync(idFile, "utf8").trim();
    expect(cli(["wait", id]).status).toBe(5);
    expect(readFileSync(file, "utf8")).toBe("5\n");
    expect(readRecord(dir, id)).toMatchObject({ state: "failed", then: { exit: 0 } });
  });
});
