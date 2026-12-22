// `risa job`: the pure parts, then starting, waiting and stopping, against a temp RISA_JOBS_DIR
// with short shell commands as jobs (no Claude session, no real records).
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scaledWait } from "../test-support/test-limits.mjs";
import { spawnGroup } from "../test-support/test-temp.mjs";
import { describe, expect, it, vi } from "vitest";
import {
  JobRefusal,
  exitOf,
  jobState,
  newId,
  readRecord,
  runnerAlive,
  runnerCmdOf,
  runnerRead,
  startLimit,
  writeRecord,
} from "../jobs/door.ts";
import { idNameOf, ownerOf } from "../shared/checkout.ts";
import { lostRerun, spawnRunner } from "./job.ts";
import { tick, tickActions } from "./job-tick.ts";
import { CLI, cli, dir, env, held, letGo, live, startJob, until, useJobs } from "./job-fixture.ts";

useJobs();

describe("jobState", () => {
  it("reads each ended state as written, and running only while its runner lives", () => {
    for (const state of ["done", "failed", "stopped"]) {
      expect(jobState({ state }, false)).toBe(state);
      expect(jobState({ state }, true)).toBe(state);
    }
    expect(jobState({ state: "running" }, true)).toBe("running");
    expect(jobState({ state: "running" }, false)).toBe("lost");
  });

  it("reads a gone runner's job by the exit its command wrote, else lost (RISA-4407)", () => {
    expect(jobState({ state: "running", commandExit: 0 }, false)).toBe("done");
    expect(jobState({ state: "running", commandExit: 2 }, false)).toBe("failed");
    expect(jobState({ state: "running", commandExit: 0 }, true)).toBe("running");
    expect(exitOf({ exit: undefined, signal: null, commandExit: 2 })).toBe(2);
    expect(lostRerun({ cmd: ["risa", "land", "fixes-bug"] }).landing).toBe(true);
    expect(lostRerun({ cmd: ["risa", "check"] }).landing).toBe(false);
  });

  it("names a landing only as the command itself, and quotes a rerun's args (RISA-4512)", () => {
    expect(lostRerun({ cmd: ["echo", "risa", "land"] }).landing).toBe(false);
    const { words } = lostRerun({ cmd: ["bash", "-c", "echo 'a b'"] });
    const r = spawnSync("bash", ["-c", `printf '%s\\n' ${words}`], { encoding: "utf8" }); // raw-child: bash reads the words back and exits before the call returns
    expect(r.stdout).toBe("bash\n-c\necho 'a b'\n");
  });

  it("reads lost for a runner that is gone and for a reused pid", () => {
    const started = new Date(Date.now() - 60_000).toISOString();
    const gone = spawnSync("true").pid;
    expect(runnerAlive({ runnerPid: gone, runnerCmd: "job.mjs supervise x", started })).toBe(false);
    // A live pid whose command line isn't the runner's: reused.
    expect(runnerAlive({ runnerPid: process.pid, runnerCmd: "job.mjs supervise nope", started })).toBe(false);
    expect(runnerAlive({ runnerPid: process.pid, runnerCmd: "node", started })).toBe(true);
  });

  it("reads alive a runner an older release started, by the command its record stored", () => {
    const started = new Date(Date.now() - 60_000).toISOString();
    const old = spawnGroup(
      "node",
      ["-e", "setInterval(() => {}, 1000)", "/h/loops/dispatch/job.mjs", "supervise", "sample-old"],
      { stdio: "ignore" },
    );
    expect(runnerRead({ runnerPid: old.pid, runnerCmd: "job.mjs supervise sample-old", started })).toBe(
      "alive",
    );
    expect(runnerCmdOf("sample-new")).toBe("job.ts supervise sample-new");
  });
});

describe("a runner's start", () => {
  /** @param {object} [over] */
  const unstarted = (over) => ({ runnerPid: null, started: new Date(0).toISOString(), ...over });

  it("has longer under load, and a record still starting reads alive as long (RISA-4395)", () => {
    const [idle, busy] = [startLimit(1), startLimit(35)];
    expect(busy).toBeGreaterThan(idle);
    const loadFile = join(dir, "load");
    vi.stubEnv("RISA_LOAD_FILE", loadFile);
    const ago = new Date(Date.now() - (idle + busy) / 2).toISOString();
    for (const [load, read] of /** @type {const} */ ([
      [35, "alive"],
      [1, "gone"],
    ])) {
      writeFileSync(loadFile, String(load));
      expect(runnerRead(unstarted({ started: ago }))).toBe(read);
      // A re-armed record starts again at its re-arm, however old it is.
      expect(runnerRead(unstarted({ rearmedAt: ago }))).toBe(read);
    }
    vi.unstubAllEnvs();
  });

  it("is refused once the runner has exited, its record's runner gone at once (RISA-4395)", () => {
    const id = "sample-dead-runner";
    const started = new Date().toISOString();
    writeRecord(dir, { ...unstarted({ started }), id, kind: "command", state: "running", cmd: ["true"] });
    // Node refuses the option and exits before the runner's first line.
    expect(() => spawnRunner(dir, id, { ...env, NODE_OPTIONS: "--no-such-option" }, dir)).toThrow(JobRefusal);
    const record = readRecord(dir, id);
    // Written only when the exit was seen, never when the limit passed.
    expect(record.runnerPid).toBeGreaterThan(0);
    expect(runnerRead(record)).toBe("gone");
  });

  /** A record not yet started whose command adds a line to the file `ran`. */
  const adds = (/** @type {string} */ id, over = {}) => {
    const ran = join(dir, "ran");
    const cmd = ["bash", "-c", `echo x >> "${ran}"`];
    const started = new Date().toISOString();
    writeRecord(dir, {
      ...unstarted({ started }),
      id,
      kind: "command",
      state: "running",
      cwd: dir,
      cmd,
      ...over,
    });
    return ran;
  };

  for (const [what, over, state] of /** @type {const} */ ([
    ["a first start, which ends", { rearm: true }, "stopped"],
    ["a re-arm, left to the tick", { rearmedAt: new Date().toISOString() }, "running"],
  ]))
    it(`refused at its limit never runs its command, also from a runner waking later: ${what} (RISA-4649)`, async () => {
      const id = "sample-slow-runner";
      const ran = adds(id, over);
      expect(() => spawnRunner(dir, id, env, dir, () => 0)).toThrow(JobRefusal);
      const record = readRecord(dir, id);
      expect(record.state).toBe(state);
      await until(() => runnerRead(record) === "gone");
      // A runner that gets to the refused record after all.
      expect(cli(["supervise", id]).status).toBe(0);
      expect(readRecord(dir, id)).toEqual(record);
      expect(existsSync(ran)).toBe(false);
    });

  it("written right at the limit counts as started, and runs its command once (RISA-4649)", async () => {
    const id = "sample-last-moment";
    const ran = adds(id);
    // The limit passes only once the runner has written its start, after this look's read.
    const limit = () => {
      const end = Date.now() + scaledWait(20_000);
      while (!readRecord(dir, id).runnerPid && Date.now() < end)
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      return 0;
    };
    spawnRunner(dir, id, env, dir, limit);
    await until(() => readRecord(dir, id).state === "done");
    expect(readFileSync(ran, "utf8")).toBe("x\n");
  });
});

describe("ownerOf and newId", () => {
  it("takes the session's name, else the worktree's, else main", () => {
    expect(ownerOf({ RISA_SESSION_NAME: "prd-x" }, "/r/.loops/x-1", "/r")).toBe("prd-x");
    expect(ownerOf({}, "/r/.loops/x-1", "/r")).toBe("x-1");
    expect(ownerOf({}, "/r", "/r")).toBe("main");
    expect(ownerOf({ RISA_SESSION_NAME: " " }, "/r", "/r")).toBe("main");
  });

  it("names the id after the linked worktree, else the owner (RISA-1361)", () => {
    expect(idNameOf({ RISA_SESSION_NAME: "prd-x" }, "/r/.loops/x-1", "/r")).toBe("x-1");
    expect(idNameOf({ RISA_SESSION_NAME: "prd-x" }, "/r", "/r")).toBe("prd-x");
    expect(idNameOf({}, "/r", "/r")).toBe("main");
  });

  it("is <owner>-<yyyymmdd-hhmmss>-<4 hex>", () => {
    expect(newId("prd-x", new Date(2026, 0, 2, 3, 4, 5), "beef")).toBe("prd-x-20260102-030405-beef");
    expect(newId("a/b c", new Date(2026, 0, 2, 3, 4, 5))).toMatch(/^a-b-c-20260102-030405-[0-9a-f]{4}$/);
  });

  it("exits with the code, else 128 + the signal", () => {
    expect(exitOf({ exit: 3, signal: null })).toBe(3);
    expect(exitOf({ exit: null, signal: "SIGTERM" })).toBe(143);
  });
});

describe("risa job", () => {
  it("starts at once, and wait prints the log and exits with the job's code", () => {
    // The job ends only on the go file: start returning while it runs is starting at once.
    const go = join(dir, "go");
    const id = startJob(["--", "bash", "-c", `echo hi; until [ -e "${go}" ]; do sleep 0.05; done; exit 3`]);
    expect(id).toMatch(/-\d{8}-\d{6}-[0-9a-f]{4}$/);
    expect(readRecord(dir, id).state).toBe("running");
    writeFileSync(go, "");
    const w = cli(["wait", id]);
    expect(w.out).toBe("hi\n");
    expect(w.status).toBe(3);
    expect(readRecord(dir, id)).toMatchObject({ state: "failed", exit: 3, kind: "command" });
    expect(cli(["show", id]).out).toMatch(/state: failed[\s\S]*last 1 lines\nhi\n$/);
  });

  it("outlives the process that started it", async () => {
    const idFile = join(dir, "id");
    const starter = spawn(
      "bash",
      ["-c", `node ${CLI} start -- bash -c '${held()}; echo finished' > ${idFile}; sleep 30`],
      { detached: true, stdio: "ignore", env },
    );
    await until(() => existsSync(idFile) && readFileSync(idFile, "utf8").includes("\n"));
    process.kill(-(/** @type {number} */ (starter.pid)), "SIGKILL");
    letGo();
    const id = readFileSync(idFile, "utf8").trim();
    const w = cli(["wait", id]);
    expect(w.out).toBe("finished\n");
    expect(w.status).toBe(0);
    expect(readRecord(dir, id)).toMatchObject({ state: "done", exit: 0 });
  });

  it("reads done when its runner is cut off but its command then ends 0; lost with no exit (RISA-4407)", async () => {
    const finishes = startJob(["--", "bash", "-c", held()]);
    const vanishes = startJob(["--", "bash", "-c", `${held()}; true`]);
    const [a, b] = [readRecord(dir, finishes), readRecord(dir, vanishes)];
    process.kill(a.runnerPid, "SIGKILL");
    process.kill(b.runnerPid, "SIGKILL");
    // The second's command dies with no exit written: its runner vanished without one.
    process.kill(-b.pid, "SIGKILL");
    await until(() => !runnerAlive(a) && !runnerAlive(b) && !live(b.pid));
    letGo();
    await until(() => !live(a.pid));
    const jobs = JSON.parse(cli(["list", "--json", "--all"]).out);
    expect(jobs.find((j) => j.id === finishes).state).toBe("done");
    expect(jobs.find((j) => j.id === vanishes).state).toBe("lost");
    expect(cli(["wait", finishes]).status).toBe(0);
    expect(cli(["wait", vanishes]).status).toBe(1);
  });

  it("the tick neither re-arms nor reports a job whose command wrote its exit (RISA-4407)", () => {
    const dead = { now: 0, alive: () => false, groupAlive: () => false };
    const rec = (/** @type {object} */ o) => ({ id: "j", kind: "command", state: "running", pid: 42, ...o });
    for (const commandExit of [0, 2]) {
      expect(tickActions([rec({ rearm: true, commandExit })], dead)).toEqual([]);
      expect(tickActions([rec({ commandExit })], dead)).toEqual([]);
    }
    expect(tickActions([rec({ rearm: true })], dead).map((a) => a.type)).toEqual(["rearm"]);
    expect(tickActions([rec({})], dead).map((a) => a.type)).toEqual(["report"]);
    // Through the tick itself: the exit file on disk keeps a --rearm job from running again.
    const id = "sample-cut-off";
    writeRecord(dir, { ...rec({ id, rearm: true, cmd: ["true"], started: new Date().toISOString() }) });
    writeFileSync(join(dir, `${id}.exit`), "0\n");
    const lines = [];
    tick([], env, dir, (s) => lines.push(s), { alive: () => false, groupAlive: () => false, bootAt: null });
    expect(lines.some((l) => l.includes(id))).toBe(false);
    expect(readRecord(dir, id)).toMatchObject({ state: "running", commandExit: 0 });
    expect(readRecord(dir, id).rearmed).toBeUndefined();
  });

  it("a command's plain exit 147 ends it failed with that exit, no signal sent itself (RISA-4512)", () => {
    // 128 + SIGSTOP's number: 147 on Linux, 145 on macOS.
    for (const code of [145, 147]) {
      const id = startJob(["--", "bash", "-c", `exit ${code}`]);
      expect(cli(["wait", id]).status).toBe(code);
      expect(readRecord(dir, id)).toMatchObject({ state: "failed", exit: code, signal: null });
    }
  });

  it("a command's exit survives an exit file that can't be written (RISA-4536)", () => {
    // The command puts a folder where its wrapper writes the file.
    const id = startJob([
      "--",
      "bash",
      "-c",
      `for j in "${dir}"/*.json; do mkdir "\${j%.json}.exit.tmp"; done; exit 3`,
    ]);
    expect(cli(["wait", id]).status).toBe(3);
    expect(existsSync(join(dir, `${id}.exit`))).toBe(false);
    expect(readRecord(dir, id)).toMatchObject({ state: "failed", exit: 3, signal: null });
  });

  it("a death by a signal Node takes for itself is recorded as that signal (RISA-4536)", () => {
    for (const signal of ["SIGPIPE", "SIGUSR1"]) {
      const id = startJob(["--", "bash", "-c", `kill -s ${signal.slice(3)} $$`]);
      cli(["wait", id]);
      expect(readRecord(dir, id)).toMatchObject({ state: "failed", exit: null, signal });
    }
  });

  it("wait reads the end a gone runner's command wrote, and the record carries it ended (RISA-4512)", () => {
    const id = "sample-recovered";
    const started = new Date(Date.now() - 60_000).toISOString();
    writeRecord(dir, {
      id,
      kind: "command",
      state: "running",
      cmd: ["true"],
      cwd: dir,
      started,
      runnerPid: null,
    });
    writeFileSync(join(dir, `${id}.exit`), "3\n");
    const w = cli(["wait", id]);
    expect(w.status).toBe(3);
    expect(w.err).not.toMatch(/lost/);
    expect(Date.parse(readRecord(dir, id).ended)).toBeGreaterThan(Date.parse(started));
  });

  it("wait exits non-zero on a failed job, never 0, and 0 on a done one (RISA-4429)", () => {
    const started = new Date().toISOString();
    const rec = { kind: "command", cmd: ["true"], cwd: dir, started, ended: started, signal: null };
    writeRecord(dir, { ...rec, id: "sample-failed", state: "failed", exit: 0 });
    writeRecord(dir, { ...rec, id: "sample-done", state: "done", exit: 0 });
    expect(cli(["wait", "sample-failed"]).status).not.toBe(0);
    expect(cli(["wait", "sample-done"]).status).toBe(0);
  });

  it("stop lets the command's own cleanup finish within the grace (RISA-4407)", async () => {
    const ready = join(dir, "ready");
    const cleaned = join(dir, "cleaned");
    const id = startJob([
      "--",
      "bash",
      "-c",
      `trap 'sleep 0.5; echo ok > "${cleaned}"; exit 0' TERM; touch "${ready}"; sleep 30 & wait`,
    ]);
    await until(() => existsSync(ready));
    expect(cli(["stop", id]).status).toBe(0);
    expect(readFileSync(cleaned, "utf8")).toBe("ok\n");
    expect(readRecord(dir, id).state).toBe("stopped");
  });

  it("reads lost once its runner is killed, and wait exits 1", async () => {
    const id = startJob(["--", "sleep", "30"]);
    const record = readRecord(dir, id);
    process.kill(record.runnerPid, "SIGKILL");
    // Lost once the runner is gone, not after a fixed pause (RISA-2874).
    await until(() => !runnerAlive(record));
    const jobs = JSON.parse(cli(["list", "--json"]).out);
    expect(jobs.find((j) => j.id === id).state).toBe("lost");
    const w = cli(["wait", id]);
    expect(w.status).toBe(1);
    expect(w.err).toMatch(/lost/);
  });

  it.each([
    ["fails", "exit 1"],
    ["is killed", "kill -9 $$"],
    ["can't read the arguments", 'echo "S (node)"'],
  ])(
    "a live runner whose ps %s isn't lost: wait goes on to the job's code (RISA-2874)",
    async (_, answer) => {
      const bin = join(dir, "bin");
      const calls = join(dir, "ps.calls");
      const go = join(dir, "go");
      mkdirSync(bin);
      writeFileSync(join(bin, "ps"), `#!/bin/sh\necho x >> "${calls}"\n${answer}\n`);
      chmodSync(join(bin, "ps"), 0o755);
      const PATH = `${bin}:${process.env.PATH}`;
      const id = startJob(["--", "bash", "-c", `until [ -e "${go}" ]; do sleep 0.05; done; exit 3`]);
      const jobs = JSON.parse(cli(["list", "--json"], { PATH }).out);
      expect(jobs.find((/** @type {any} */ j) => j.id === id).state).toBe("running");
      rmSync(calls);
      const w = spawnGroup("node", [CLI, "wait", id], { env: { ...env, PATH }, stdio: "ignore" });
      const code = new Promise((r) => w.on("exit", r));
      // The job ends only once the wait has asked ps twice and gone on.
      await until(
        () => w.exitCode !== null || (existsSync(calls) && readFileSync(calls, "utf8").length >= 4),
      );
      writeFileSync(go, "");
      expect(await code).toBe(3);
    },
  );

  it("reads lost for a pid another process now holds, wait exits 1, and stop leaves that process be", () => {
    const id = startJob(["--", "sleep", "30"]);
    const record = readRecord(dir, id);
    const other = spawnGroup("sleep", ["30"], { stdio: "ignore" });
    process.kill(record.runnerPid, "SIGKILL");
    writeRecord(dir, { ...record, runnerPid: other.pid });
    const w = cli(["wait", id]);
    expect(w.status).toBe(1);
    expect(w.err).toMatch(/lost/);
    // With no answer from ps the pid may be the runner's or not: stop ends the command only.
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "ps"), "#!/bin/sh\nexit 1\n");
    chmodSync(join(bin, "ps"), 0o755);
    cli(["stop", id], { PATH: `${bin}:${process.env.PATH}` });
    expect(live(-record.pid)).toBe(false);
    expect(readRecord(dir, id).state).toBe("stopped");
    expect(live(/** @type {number} */ (other.pid))).toBe(true);
    expect(other.signalCode).toBeNull();
  });

  it("stop ends the job and its children within the grace", () => {
    const id = startJob(["--", "bash", "-c", "sleep 30 & sleep 30; wait"]);
    const { pid } = readRecord(dir, id);
    const r = cli(["stop", id]);
    expect(r.status).toBe(0);
    expect(r.out).toBe(`job ${id}: stopped\n`);
    expect(live(-pid)).toBe(false);
    // Ended on the TERM it was passed, not the KILL after the grace.
    expect(readRecord(dir, id)).toMatchObject({ state: "stopped", signal: "SIGTERM" });
  });

  it("wait --timeout says a running job still runs and exits 75; an ended one as before (RISA-1450)", async () => {
    const id = startJob(["--", "bash", "-c", "echo started; sleep 30"]);
    await until(() => readFileSync(join(dir, `${id}.log`), "utf8") === "started\n");
    const w = cli(["wait", id, "--timeout", "1"]);
    expect(w.status).toBe(75);
    expect(w.out).toBe(`started\njob ${id} still running: risa job wait ${id} again\n`);
    expect(readRecord(dir, id).state).toBe("running");
    const ended = startJob(["--", "bash", "-c", "echo hi; exit 3"]);
    expect(cli(["wait", ended]).status).toBe(3);
    const again = cli(["wait", ended, "--timeout", "1"]);
    expect(again.out).toBe("hi\n");
    expect(again.status).toBe(3);
  });
});
