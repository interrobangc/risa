// `risa job`: the pure parts, then the CLI against a temp RISA_JOBS_DIR with short
// shell commands as jobs (no Claude session, no real records).
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { copyLoops } from "../test-support/test-loops-files.mjs";
import { join } from "node:path";
import { removeTemp, runGroup, spawnGroup, tempDir } from "../test-support/test-temp.mjs";
import { scaledWait } from "../test-support/test-limits.mjs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  exitOf,
  idNameOf,
  isTwin,
  jobState,
  newId,
  ownerOf,
  readRecord,
  readRecords,
  runnerAlive,
  tailLines,
  writeRecord,
} from "./job.mjs";

const CLI = new URL("./job.mjs", import.meta.url).pathname;
const RISA = new URL("../../bin/risa", import.meta.url).pathname;

/** @type {string} */ let dir;
/** @type {Record<string, string | undefined>} */ let env;

const cli = (/** @type {string[]} */ args, extra = {}, /** @type {string | undefined} */ cwd = undefined) => {
  const r = spawnSync("node", [CLI, ...args], { encoding: "utf8", env: { ...env, ...extra }, cwd });
  return { status: r.status, out: r.stdout, err: r.stderr.trim() };
};
const startJob = (
  /** @type {string[]} */ args,
  extra = {},
  /** @type {string | undefined} */ cwd = undefined,
) => {
  const r = cli(["start", ...args], extra, cwd);
  expect(r.status, r.err).toBe(0);
  return r.out.trim();
};
const live = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (/** @type {() => boolean} */ ok, ms = scaledWait(5000)) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25)))
    if (ok()) return;
  throw new Error("timed out");
};

/** Shell words holding a job until `letGo` (or until the test's dir is gone), so no case races a sleep. */
const held = () => `until [ -e "${dir}/go" ] || [ ! -d "${dir}" ]; do sleep 0.05; done`;
const letGo = () => writeFileSync(join(dir, "go"), "");
/** A `--timeout` in seconds, scaled for the load. */
const seconds = (/** @type {number} */ s) => String(scaledWait(s * 1000) / 1000);

beforeEach(() => {
  dir = tempDir("risa-jobs-");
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

describe("jobState", () => {
  it("reads each ended state as written, and running only while its runner lives", () => {
    for (const state of ["done", "failed", "stopped"]) {
      expect(jobState({ state }, false)).toBe(state);
      expect(jobState({ state }, true)).toBe(state);
    }
    expect(jobState({ state: "running" }, true)).toBe("running");
    expect(jobState({ state: "running" }, false)).toBe("lost");
  });

  it("reads lost for a runner that is gone and for a reused pid", () => {
    const started = new Date(Date.now() - 60_000).toISOString();
    const gone = spawnSync("true").pid;
    expect(runnerAlive({ runnerPid: gone, runnerCmd: "job.mjs supervise x", started })).toBe(false);
    // A live pid whose command line isn't the runner's: reused.
    expect(runnerAlive({ runnerPid: process.pid, runnerCmd: "job.mjs supervise nope", started })).toBe(false);
    expect(runnerAlive({ runnerPid: process.pid, runnerCmd: "node", started })).toBe(true);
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

  it("list shows running, waiting and lost jobs and counts the ended ones; --all shows them too (RISA-1956)", () => {
    const job = (/** @type {string[]} */ args, extra = {}) =>
      runGroup("node", [CLI, ...args], { encoding: "utf8", env: { ...env, ...extra } });
    const ended = (/** @type {string} */ code) => {
      const r = job(["run", "--", "bash", "-c", `exit ${code}`], { RISA_SESSION_NAME: "prd-a" });
      expect(r.status).toBe(Number(code));
      return String(r.stderr).trim().replace(/^job /, "");
    };
    const done = ended("0");
    const failed = ended("3");
    const running = String(job(["start", "--", "sleep", "30"], { RISA_SESSION_NAME: "prd-a" }).stdout).trim();
    expect(readRecord(dir, done).state).toBe("done");
    expect(readRecord(dir, failed).state).toBe("failed");
    const lines = (/** @type {string[]} */ args) =>
      String(job(["list", ...args], { RISA_SESSION_NAME: "prd-a" }).stdout)
        .split("\n")
        .filter(Boolean);
    const ids = (/** @type {string[]} */ args) =>
      lines(args)
        .map((l) => l.split(" ")[0])
        .sort();
    expect(lines([])).toEqual([
      expect.stringMatching(`^${running} `),
      "2 ended: risa job list --all lists them",
    ]);
    expect(lines(["--mine"])).toEqual([
      expect.stringMatching(`^${running} `),
      "2 ended: risa job list --mine --all lists them",
    ]);
    expect(ids(["--all"])).toEqual([done, failed, running].sort());
    expect(ids(["--mine", "--all"])).toEqual([done, failed, running].sort());
    const json = (/** @type {string[]} */ args) =>
      JSON.parse(String(job(["list", "--json", ...args]).stdout)).map(
        (/** @type {{ id: string }} */ j) => j.id,
      );
    expect(json([])).toEqual([running]);
    expect(json(["--all"]).sort()).toEqual([done, failed, running].sort());
  });

  it("list keeps an ended job while its follow-up still runs, until it settles (RISA-1956)", async () => {
    const job = (/** @type {string[]} */ args) => runGroup("node", [CLI, ...args], { encoding: "utf8", env });
    const marker = join(dir, "go");
    const id = String(
      job(["start", "--then", `while [ ! -f ${marker} ]; do sleep 0.05; done`, "--", "true"]).stdout,
    ).trim();
    await until(() => readRecord(dir, id)?.state === "done");
    expect(String(job(["list"]).stdout)).toContain(id);
    writeFileSync(marker, "");
    expect(job(["wait", id]).status).toBe(0);
    expect(readRecord(dir, id).then.exit).toBe(0);
    expect(String(job(["list"]).stdout)).toBe("1 ended: risa job list --all lists them\n");
  });

  it("list --mine shows only the caller's owner's jobs", () => {
    const mine = startJob(["--label", "mine", "--", "true"], { RISA_SESSION_NAME: "prd-a" });
    const theirs = startJob(["--", "true"], { RISA_SESSION_NAME: "prd-b" });
    const out = cli(["list", "--mine", "--all"], { RISA_SESSION_NAME: "prd-a" }).out;
    expect(out).toContain(mine);
    expect(out).toContain("mine");
    expect(out).not.toContain(theirs);
    expect(cli(["list", "--all"]).out).toContain(theirs);
  });

  it("list --mine keeps to the caller's checkout under a shared owner, and shows each job's checkout", () => {
    const root = tempDir("risa-jobs-checkouts-");
    const main = join(root, "main");
    mkdirSync(main);
    const git = (/** @type {string[]} */ args) =>
      expect(spawnSync("git", args, { cwd: main, encoding: "utf8" }).status).toBe(0);
    git(["init", "-q"]);
    git(["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "x"]);
    const [a, b] = ["fixes-1", "fixes-2"].map((n) => {
      git(["worktree", "add", "-q", "-b", n, join(root, n)]);
      return join(root, n);
    });
    const owner = { RISA_SESSION_NAME: "prd-fixes" };
    const inA = startJob(["--label", "slice check", "--", "true"], owner, a);
    const inB = startJob(["--label", "slice check", "--", "true"], owner, b);
    // The id names the slice's worktree; the owner stays the shared session name (RISA-1361).
    expect(inA).toMatch(/^fixes-1-\d{8}-\d{6}-[0-9a-f]{4}$/);
    expect(readRecord(dir, inA).owner).toBe("prd-fixes");
    const mineA = cli(["list", "--mine", "--all"], owner, a).out;
    expect(mineA).toContain(inA);
    expect(mineA).not.toContain(inB);
    expect(mineA).toMatch(/ {2}fixes-1 {2}slice check/);
    expect(cli(["list", "--mine", "--all"], owner, b).out).toContain(inB);
    expect(cli(["list", "--mine", "--all"], owner, b).out).not.toContain(inA);
    // A record from before `checkout` was kept matches on its cwd.
    const old = readRecord(dir, inA);
    delete old.checkout;
    writeRecord(dir, old);
    expect(cli(["list", "--mine", "--all"], owner, a).out).toContain(inA);
    expect(cli(["list", "--mine", "--all"], owner, b).out).not.toContain(inA);
    const all = cli(["list", "--all"], {}, a).out;
    expect(all).toMatch(/ {2}fixes-2 {2}slice check/);
    expect(startJob(["--label", "trunk", "--", "true"], owner, main)).toMatch(/^prd-fixes-\d{8}-/);
    expect(cli(["list", "--all"], {}, main).out).toMatch(/ {2}main {2}trunk/);
    expect(cli(["list", "--mine", "--all"], owner, main).out).not.toContain(inA);
    removeTemp(root);
  });

  it("a second run of a running command in the same checkout attaches to it (RISA-1443)", async () => {
    const marker = join(dir, "starts");
    const cmd = ["bash", "-c", `echo x >> ${marker}; echo hi; ${held()}; exit 4`];
    const first = startJob(["--label", "slice check", "--", ...cmd]);
    const t = cli(["start", "--", ...cmd]);
    expect(t.status).toBe(0);
    expect(t.out.trim()).toBe(first);
    expect(t.err).toBe(`job ${first} (already running: attached)`);
    const args = ["run", "--label", "slice check", "--timeout", seconds(10), "--", ...cmd];
    const r = spawnGroup("node", [CLI, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let [out, err] = ["", ""];
    r.stdout?.on("data", (d) => (out += d));
    r.stderr?.on("data", (d) => (err += d));
    const code = new Promise((done) => r.on("close", done));
    // The job ends only once the run has said which job it follows (RISA-3896).
    await until(() => err.includes("\n") || r.exitCode !== null);
    letGo();
    expect(await code).toBe(4);
    expect(err).toBe(`job ${first} (already running: attached)\n`);
    // The twin's id first on stdout, before its log (RISA-1629).
    expect(out).toBe(`job ${first}\nhi\n`);
    expect(readRecords(dir).map((j) => j.id)).toEqual([first]);
    expect(readFileSync(marker, "utf8")).toBe("x\n");
    // Ended: the same command starts a new job.
    const again = startJob(["--", ...cmd]);
    expect(again).not.toBe(first);
  });

  it("attaches only to a running twin made at the same commit (RISA-1488)", () => {
    const repo = tempDir("risa-jobs-head-");
    const git = (/** @type {string[]} */ args) =>
      expect(spawnSync("git", args, { cwd: repo, encoding: "utf8" }).status).toBe(0);
    const commit = () =>
      git([
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@example.com",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "x",
      ]);
    git(["init", "-q"]);
    commit();
    const cmd = ["bash", "-c", "sleep 30"];
    const atA = startJob(["--", ...cmd], {}, repo);
    const headA = spawnSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).stdout.trim();
    expect(readRecord(dir, atA).head).toBe(headA);
    const again = cli(["start", "--", ...cmd], {}, repo);
    expect(again.out.trim()).toBe(atA);
    expect(again.err).toBe(`job ${atA} (already running: attached)`);
    commit();
    const atB = cli(["start", "--", ...cmd], {}, repo);
    expect(atB.status, atB.err).toBe(0);
    expect(atB.out.trim()).not.toBe(atA);
    expect(atB.err).toBe("");
    expect(readRecords(dir).map((j) => j.id)).toEqual([atA, atB.out.trim()]);
    removeTemp(repo);
    const job = { owner: "main", checkout: null, cwd: "/", cmd: ["true"], then: "" };
    const record = { kind: "command", owner: "main", cwd: "/", cmd: ["true"] };
    expect(isTwin({ ...record, head: "a" }, { ...job, head: "b" })).toBe(false);
    expect(isTwin({ ...record, head: "a" }, { ...job, head: "a" })).toBe(true);
    expect(isTwin(record, { ...job, head: null })).toBe(true);
    expect(isTwin(record, { ...job, head: "a" })).toBe(false);
  });

  it("a different command, follow-up or --rearm starts its own job beside a running one", () => {
    const first = startJob(["--", "sleep", "30"]);
    const ids = [
      startJob(["--", "sleep", "31"]),
      startJob(["--then", "true", "--", "sleep", "30"]),
      startJob(["--rearm", "--", "sleep", "30"]),
    ];
    expect(new Set([first, ...ids]).size).toBe(4);
  });

  it("gives its usage on no or an unknown subcommand", () => {
    for (const args of [[], ["nope"], ["start", "true"]]) {
      const r = cli(args);
      expect(r.status).toBe(1);
      expect(r.err).toMatch(/usage: risa job/);
    }
  });

  it("wait with no or an empty id exits 1 with the usage on stderr, through bin/risa (RISA-1495)", () => {
    for (const args of [["job", "wait"], ["job", "wait", ""], ["job", "wait", "--timeout", "5"], ["job"]]) {
      const r = spawnSync(RISA, args, { encoding: "utf8", env });
      expect(r.status, args.join(" ")).toBe(1);
      expect(r.stderr).toMatch(/usage: risa job/);
      expect(r.stdout).toBe("");
    }
  });

  it("refuses --timeout on start and agent, naming job run and job wait, and writes no record (RISA-1466)", () => {
    for (const sub of ["start", "agent"]) {
      const r = cli([sub, "--timeout", "5", "--", "true"]);
      expect(r.status).toBe(1);
      expect(r.err).toMatch(/--timeout belongs to job run and job wait <id>/);
      expect(readdirSync(dir)).toEqual([]);
    }
    const bad = cli(["run", "--timeout", "soon", "--", "true"]);
    expect(bad.status).toBe(1);
    expect(bad.err).toMatch(/--timeout soon: give seconds/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("run --timeout says a running job still runs and exits 75; a later wait gets its code", () => {
    const r = cli([
      "run",
      "--label",
      "slow",
      "--timeout",
      seconds(1),
      "--",
      "bash",
      "-c",
      `echo started; ${held()}; exit 6`,
    ]);
    const id = r.err.replace(/^job /, "");
    expect(r.status).toBe(75);
    expect(r.out).toBe(`job ${id}\nstarted\njob ${id} still running: risa job wait ${id} again\n`);
    expect(readRecord(dir, id)).toMatchObject({ state: "running", label: "slow" });
    letGo();
    const w = cli(["wait", id]);
    expect(w.status).toBe(6);
    expect(w.out).toBe("started\n");
  });

  it("run --timeout on a quick command exits with its code", () => {
    const r = cli(["run", "--timeout", seconds(5), "--", "bash", "-c", "echo hi; exit 3"]);
    expect(r.status).toBe(3);
    expect(r.out).toBe(`${r.err}\nhi\n`);
  });

  it("run prints its id first on stdout, before the command's output, as well as on stderr (RISA-1629)", () => {
    const r = cli(["run", "--", "bash", "-c", "echo one; echo two; exit 5"]);
    expect(r.status).toBe(5);
    const [id] = readRecords(dir).map((j) => j.id);
    expect(r.out.split("\n")).toEqual([`job ${id}`, "one", "two", ""]);
    expect(r.err).toBe(`job ${id}`);
    expect(cli(["wait", id]).status).toBe(5);
  });

  it("runs through bin/risa", () => {
    const id = startJob(["--", "true"]);
    const r = spawnSync(RISA, ["job", "list", "--all"], { encoding: "utf8", env });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(id);
  });
});

describe("the tooling record's module (RISA-2432)", () => {
  it("a broken one fails the job, naming it; a missing one runs the job unrecorded", () => {
    const repo = join(dir, "copy");
    copyLoops(repo, { roots: ["loops/dispatch/job.mjs"] });
    const job = join(repo, "loops", "dispatch", "job.mjs");
    writeFileSync(join(repo, "loops", "tooling-record.mjs"), "export const broken = ;\n");
    const broken = spawnSync("node", [job, "run", "--", "true"], { encoding: "utf8", env });
    expect(broken.status, broken.stderr).not.toBe(0);
    expect(broken.stdout).toContain("tooling-record.mjs didn't load");
    rmSync(join(repo, "loops", "tooling-record.mjs"));
    const missing = spawnSync("node", [job, "run", "--", "true"], { encoding: "utf8", env });
    expect(missing.status, missing.stdout + missing.stderr).toBe(0);
  });
});

describe("job list --id (RISA-2159)", () => {
  /** Writes N ended records (a done job's), ids job-0000…; returns the ids. */
  const ended = (/** @type {number} */ n) =>
    Array.from({ length: n }, (_, i) => {
      const id = `loaf-1-20261204-0900${String(i).padStart(4, "0")}-ab${i % 10}`;
      writeRecord(dir, {
        id,
        kind: "command",
        label: `loaf check ${i}`,
        cmd: ["true"],
        cwd: dir,
        owner: "loaf-1",
        started: "2026-12-04T09:00:00.000Z",
        state: i === 7 ? "failed" : "done",
        exit: i === 7 ? 127 : 0,
        signal: null,
        ended: "2026-12-04T09:00:01.000Z",
      });
      return id;
    });

  it("prints only the named jobs, ended ones too, and skips one not there", () => {
    const ids = ended(5);
    const r = cli(["list", "--id", ids[1], "--id", ids[3]]);
    expect(r.status, r.err).toBe(0);
    expect(
      r.out
        .split("\n")
        .filter(Boolean)
        .map((l) => l.split(" ")[0]),
    ).toEqual([ids[1], ids[3]]);
    const json = JSON.parse(
      cli(["list", "--json", "--id", ids[3], "--id", "loaf-1-gone", "--id", "../x"]).out,
    );
    expect(json.map((/** @type {{ id: string }} */ j) => j.id)).toEqual([ids[3]]);
  });

  it("the lander reads only the jobs its wave names through it, and records them for the prune", async () => {
    const { defaultDeps, namedJobIds } = await import("./lander.ts");
    const ids = ended(400);
    const lander = join(dir, "lander");
    const at = { mainDir: dir, env: { ...env, RISA_CONFIG: "", RISA_LANDER_DIR: lander } };
    const real = defaultDeps(at);
    /** @type {string[][]} */
    const calls = [];
    const deps = defaultDeps({
      ...at,
      run: (/** @type {string[]} */ a, /** @type {any} */ o) => (calls.push(a), real.run(a, o)),
    });
    const wave = {
      jobs: { "check:1": { id: ids[7] } },
      slices: [{ reviewAgent: { id: ids[300] } }],
      exceptions: [],
    };
    const named = namedJobIds(wave);
    const list = deps.job.list(named, "loaf");
    expect(calls).toEqual([["job", "list", "--json", "--id", ids[7], "--id", ids[300]]]);
    expect(list.map((/** @type {{ id: string }} */ j) => j.id)).toEqual([ids[7], ids[300]]);
    expect(list[0]).toMatchObject({ state: "failed", exit: 127 });
    expect(readFileSync(join(lander, "loaf.jobs"), "utf8")).toBe(`${ids[7]}\n${ids[300]}\n`);
  }, 30_000);
});

describe("job list --json --tail (RISA-2369)", () => {
  const job = (/** @type {string[]} */ args) => {
    const r = runGroup("node", [CLI, ...args], { encoding: "utf8", env });
    return { status: r.status, out: String(r.stdout), err: String(r.stderr) };
  };
  const record = (/** @type {string} */ id) =>
    writeRecord(dir, {
      id,
      kind: "command",
      label: id,
      cmd: ["true"],
      cwd: dir,
      owner: "loaf-1",
      started: "2026-12-04T09:00:00.000Z",
      state: "done",
      exit: 0,
      signal: null,
      ended: "2026-12-04T09:00:01.000Z",
    });

  it("gives each job its log's last lines, ANSI stripped, [] with no log, and a waiting job its at", () => {
    record("loaf-1-20261204-090000-aaaa");
    record("loaf-1-20261204-090001-bbbb");
    writeFileSync(
      join(dir, "loaf-1-20261204-090000-aaaa.log"),
      "one\n\x1b[31mtwo\x1b[0m\n\x1b[1;32m✓ three\x1b[0m done\n",
    );
    const waiting = job(["start", "--at", "+60m", "--", "true"]);
    expect(waiting.status, waiting.err).toBe(0);
    const id = waiting.out.trim();
    const r = job(["list", "--json", "--all", "--tail", "2"]);
    expect(r.status, r.err).toBe(0);
    const byId = Object.fromEntries(JSON.parse(r.out).map((/** @type {any} */ j) => [j.id, j]));
    expect(byId["loaf-1-20261204-090000-aaaa"].tail).toEqual(["two", "✓ three done"]);
    expect(byId["loaf-1-20261204-090001-bbbb"].tail).toEqual([]);
    expect(byId[id]).toMatchObject({ state: "waiting", tail: [] });
    expect(Date.parse(byId[id].at)).toBeGreaterThan(Date.now());
    for (const j of JSON.parse(job(["list", "--json", "--all"]).out)) expect(j).not.toHaveProperty("tail");
    for (const bad of ["0", "x", "-1"]) expect(job(["list", "--json", "--tail", bad]).status).toBe(2);
    expect(job(["list", "--json", "--tail"]).status).toBe(2);
  });

  it("reads a log larger than its chunk from the end, whole lines only", () => {
    const log = join(dir, "big.log");
    const lines = Array.from({ length: 30_000 }, (_, i) => `line ${i} ${"é".repeat(i % 7)}`);
    writeFileSync(log, `${lines.join("\n")}\n`);
    expect(tailLines(log, 3)).toEqual(lines.slice(-3));
    expect(tailLines(log, 10_000)).toEqual(lines.slice(-10_000));
    writeFileSync(log, "a\nb");
    expect(tailLines(log, 5)).toEqual(["a", "b"]);
    writeFileSync(log, "");
    expect(tailLines(log, 5)).toEqual([]);
  });
});
