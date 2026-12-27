// test-temp.mjs (RISA-1274): a test's dir is removed even when the test fails, a
// dead owner's dirs are swept, and a group run leaves no child behind, even past its
// limit or when the process that ran it is killed.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { scaledWait } from "./test-limits.mjs";
import {
  alive,
  removeTemp,
  runGroup,
  runShort,
  spawnGroup,
  sweep,
  tempDir,
  testTempDir,
} from "./test-temp.mjs";
import { childEnv } from "./test-env.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// A wait on a child's end, scaled for the load (test-limits.mjs), as rotate-fixture.mjs's.
const until = async (ok, ms = 5000) => {
  for (const end = Date.now() + scaledWait(ms); Date.now() < end && !ok();) await wait(50);
  return ok();
};

describe("testTempDir", () => {
  let failed = "";
  it.fails("a test that fails still has its dir removed", () => {
    failed = testTempDir("risa-temp-fail-");
    writeFileSync(join(failed, "f"), "x");
    expect(existsSync(failed)).toBe(true);
    throw new Error("this test fails on purpose");
  });

  it("removed the failed test's dir when it finished", () => {
    expect(failed).toMatch(new RegExp(`risa-temp-fail-rt${process.pid}-`));
    expect(existsSync(failed)).toBe(false);
  });
});

// RISA-4079: the global onTestFinished names the case that started last, so a concurrent
// case's dir went when the other case ended, while its own case still read it.
describe("testTempDir under it.concurrent", () => {
  let bStarted, bEnded, aMade;
  const started = new Promise((r) => (bStarted = r));
  const ended = new Promise((r) => (bEnded = r));
  const made = new Promise((r) => (aMade = r));
  const dirs = { hooked: "", bare: "", other: "" };

  it.concurrent("keeps its dirs past the other case's end", async ({ expect, onTestFinished }) => {
    await started;
    dirs.hooked = testTempDir("risa-temp-own-", { onFinished: onTestFinished });
    dirs.bare = testTempDir("risa-temp-bare-");
    aMade();
    await ended;
    expect(existsSync(dirs.hooked)).toBe(true);
    expect(existsSync(dirs.bare)).toBe(true);
  });

  it.concurrent("ends first, its own dir with it", async ({ onTestFinished }) => {
    onTestFinished(() => bEnded());
    dirs.other = testTempDir("risa-temp-other-", { onFinished: onTestFinished });
    bStarted();
    await made;
  });

  it("removed every dir once its case ended", () => {
    for (const dir of Object.values(dirs)) {
      expect(dir).toMatch(new RegExp(`rt${process.pid}-`));
      expect(existsSync(dir)).toBe(false);
    }
  });
});

describe("testTempDir outside a test", () => {
  // A describe body runs at collection, with no case running.
  let error;
  try {
    testTempDir("risa-temp-none-");
  } catch (e) {
    error = e;
  }

  it("refuses plainly, making no dir", () => {
    expect(error?.message).toMatch(/needs a running test to end with/);
  });
});

// RISA-3509, RISA-3578: Vitest's static list took each testTempDir(...) for a case named
// after its prefix and listed describe.each's cases once, as "%s".
describe("vitest list", () => {
  const ROOT = join(HERE, "../..");
  const VITEST = join(ROOT, "node_modules/.bin/vitest");
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("VITEST")));

  it(
    "lists only a file's cases, each expanded, and a run still removes the case's dir",
    () => {
      const dir = testTempDir("risa-temp-list-");
      writeFileSync(
        join(dir, "vitest.config.mjs"),
        `import { listByRunning } from ${JSON.stringify(join(HERE, "list-collect.ts"))};
      export default { plugins: [listByRunning()], test: { include: ["*.test.mjs"] } };`,
      );
      writeFileSync(
        join(dir, "throwaway.test.mjs"),
        `import { writeFileSync } from "node:fs";
      import { describe, expect, it } from "vitest";
      import { testTempDir } from ${JSON.stringify(join(HERE, "test-temp.mjs"))};
      describe("outer", () => {
        it("makes a dir", () => {
          const made = testTempDir("risa-temp-listed-");
          writeFileSync(${JSON.stringify(join(dir, "made"))}, made);
          expect(made).toBeTruthy();
        });
      });
      describe.each(["a", "b"])("each %s", () => {
        it("case", () => {});
      });`,
      );
      const vitest = (...args) =>
        runGroup(VITEST, args, {
          cwd: dir,
          env,
          encoding: "utf8",
          limit: Math.ceil(scaledWait(60_000) / 1000),
        });
      const list = vitest("list");
      expect(list.status).toBe(0);
      expect(list.stdout.trim().split("\n").sort()).toEqual([
        "throwaway.test.mjs > each a > case",
        "throwaway.test.mjs > each b > case",
        "throwaway.test.mjs > outer > makes a dir",
      ]);
      expect(vitest("run").status).toBe(0);
      const made = readFileSync(join(dir, "made"), "utf8");
      expect(made).toMatch(/risa-temp-listed-rt\d+-/);
      expect(existsSync(made)).toBe(false);
    },
    scaledWait(60_000),
  );
});

describe("sweep", () => {
  const root = tempDir("risa-temp-sweep-");
  afterAll(() => removeTemp(root));

  it("removes a tagged dir whose owner pid is gone, and keeps a live owner's and untagged ones", () => {
    const dead = spawnSync("true").pid;
    expect(alive(dead)).toBe(false);
    for (const name of [`land-rt${dead}-AbC123`, `land-rt${process.pid}-AbC123`, "land-AbC123"])
      mkdirSync(join(root, name, "repo"), { recursive: true });
    expect(sweep(root)).toEqual([`land-rt${dead}-AbC123`]);
    expect(existsSync(join(root, `land-rt${process.pid}-AbC123`))).toBe(true);
    expect(existsSync(join(root, "land-AbC123"))).toBe(true);
  });

  /** A dead owner's dir under root. */
  const deadDir = (/** @type {string} */ name, prefix = "land") => {
    const dir = join(root, `${prefix}-rt${spawnSync("true").pid}-${name}`);
    mkdirSync(dir);
    return dir;
  };
  /** COMMAND left to pid 1 in a process group of its own, as a detached program's; its pid. */
  const leave = (/** @type {string} */ command, env = {}) => {
    const r = spawnSync("bash", ["-c", `set -m; ${command} >/dev/null 2>&1 & echo $!`], {
      encoding: "utf8",
      env: { ...process.env, ...env },
    });
    const pid = Number(r.stdout.trim());
    // Never 0 or 1: the clean-up below signals its group.
    if (!(pid > 1)) throw new Error(`nothing was left running: ${r.stderr}`);
    onTestFinished(() => endGroup(pid));
    return pid;
  };
  const endGroup = (/** @type {number} */ pid) => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== "ESRCH") throw e;
    }
  };

  it("ends what still runs from a dead owner's dir, its parent gone, and nothing with a live parent (RISA-5080)", async () => {
    const dir = deadDir("XyZ789");
    const script = join(dir, "stand-in.sh");
    writeFileSync(script, "sleep 30\n:\n");
    const held = spawnGroup("bash", [script], { stdio: "ignore" });
    onTestFinished(() => endGroup(/** @type {number} */ (held.pid)));
    const orphan = leave(`bash "${script}"`);
    expect(alive(orphan)).toBe(true);
    expect(sweep(root)).toContain(basename(dir));
    expect(await until(() => !alive(orphan))).toBe(true);
    expect(alive(/** @type {number} */ (held.pid))).toBe(true);
  });

  // procps cuts a line at an exported COLUMNS, into a pipe too; macOS's ps doesn't.
  it("finds what runs from a dir whose path is longer than COLUMNS (RISA-5598)", async () => {
    const dir = deadDir("LoN123", `land-${"long-".repeat(30)}`);
    const script = join(dir, "stand-in.sh");
    writeFileSync(script, "sleep 30\n:\n");
    vi.stubEnv("COLUMNS", "80");
    onTestFinished(() => void vi.unstubAllEnvs());
    const orphan = leave(`bash "${script}"`);
    expect(sweep(root)).toContain(basename(dir));
    expect(await until(() => !alive(orphan))).toBe(true);
  });

  it("ends a job's supervisor known by its environment alone, and the poll it started in a group of its own", async () => {
    const dir = deadDir("SuP456", "a land of spaces");
    const pidFile = join(dir, "poll.pid");
    const job = join(root, "job.mjs");
    writeFileSync(
      job,
      `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const poll = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
writeFileSync(process.env.RISA_JOBS_DIR + "/poll.pid", String(poll.pid));
setTimeout(() => {}, 30_000);
`,
    );
    const supervisor = leave(`"${process.execPath}" "${job}" supervise main-1`, { RISA_JOBS_DIR: dir });
    // Its environment names the dir as a folder's path does.
    expect(await until(() => existsSync(pidFile) && readFileSync(pidFile, "utf8") !== "", 10_000)).toBe(true);
    const poll = Number(readFileSync(pidFile, "utf8"));
    onTestFinished(() => endGroup(poll));
    sweep(root);
    expect(await until(() => !alive(supervisor) && !alive(poll))).toBe(true);
    expect(existsSync(dir)).toBe(false);
  });

  it("ends what a supervisor starts while its processes are being listed", async () => {
    const dir = deadDir("LaT456");
    const job = join(root, "late.mjs");
    // A new one every 30 ms, each in a group of its own, so any one listing misses the next. It all ends by
    // itself in half a minute, should this run be killed before its sweep.
    writeFileSync(
      job,
      `import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
const dir = process.env.RISA_JOBS_DIR;
setTimeout(() => process.exit(), 30_000);
let n = 0;
setInterval(() => {
  if (++n > 200) return;
  const poll = spawn("bash", ["-c", "sleep 30; :", dir + "/poll"], { detached: true, stdio: "ignore" });
  appendFileSync(dir + "/pids", poll.pid + "\\n");
}, 30);
`,
    );
    const supervisor = leave(`"${process.execPath}" "${job}" supervise main-2`, { RISA_JOBS_DIR: dir });
    const pids = () =>
      existsSync(join(dir, "pids"))
        ? readFileSync(join(dir, "pids"), "utf8").trim().split("\n").map(Number)
        : [];
    expect(await until(() => pids().length > 2, 10_000)).toBe(true);
    sweep(root);
    const ps = runShort("ps", ["-A", "-o", "pid=,args="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    expect([ps.error, ps.status], String(ps.stderr)).toEqual([undefined, 0]);
    const seen = String(ps.stdout)
      .split("\n")
      .filter((l) => l.includes(`${dir}/poll`));
    onTestFinished(() => seen.forEach((l) => endGroup(Number(l.trim().split(/\s+/)[0]))));
    expect(seen).toEqual([]);
    expect(alive(supervisor)).toBe(false);
  });

  it("keeps the dirs when what runs from them can't be read, or still runs, and says so", () => {
    const told = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => told.mockRestore());
    const dir = deadDir("KeP123");
    const unread = () => {
      throw new Error("no ps here");
    };
    expect(sweep(root, { end: unread })).toEqual([]);
    expect(told.mock.calls.join()).toContain("no ps here");
    expect(sweep(root, { end: (paths) => paths })).toEqual([]);
    expect(existsSync(dir)).toBe(true);
    expect(sweep(root)).toEqual([basename(dir)]);
  });
});

describe("runGroup", () => {
  const pidOf = (file) => Number(readFileSync(file, "utf8").trim());

  it("kills a background child the command left behind", async () => {
    const dir = testTempDir("risa-temp-group-");
    const file = join(dir, "pid");
    const r = runGroup("bash", ["-c", `sleep 300 >/dev/null 2>&1 & echo $! > "${file}"; echo done`], {
      encoding: "utf8",
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("done\n");
    expect(await until(() => !alive(pidOf(file)))).toBe(true);
  });

  it("stops the whole group at its limit", async () => {
    const dir = testTempDir("risa-temp-group-");
    const file = join(dir, "pid");
    const r = runGroup("bash", ["-c", `sleep 300 & echo $! > "${file}"; wait`], { limit: 1 });
    expect(r.error?.message).toMatch(/ETIMEDOUT/);
    expect(await until(() => !alive(pidOf(file)))).toBe(true);
  });

  it("holds the group for the caller until stopGroup", async () => {
    const dir = testTempDir("risa-temp-group-");
    const file = join(dir, "pid");
    const r = runGroup("bash", ["-c", `sleep 300 >/dev/null 2>&1 & echo $! > "${file}"`], { hold: true });
    try {
      expect(alive(pidOf(file))).toBe(true);
    } finally {
      r.stopGroup();
    }
    expect(await until(() => !alive(pidOf(file)))).toBe(true);
  });

  it(
    "ends the group at its limit when the process that ran it is killed",
    async () => {
      const dir = testTempDir("risa-temp-group-");
      const file = join(dir, "pid");
      const script = `import { runGroup } from ${JSON.stringify(join(HERE, "test-temp.mjs"))};
      runGroup("bash", ["-c", 'sleep 300 & echo $! > "$0"; wait', ${JSON.stringify(file)}], { limit: 1 });`;
      const owner = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: "ignore" });
      expect(await until(() => existsSync(file) && readFileSync(file, "utf8").trim() !== "")).toBe(true);
      owner.kill("SIGKILL");
      const child = pidOf(file);
      expect(alive(child)).toBe(true);
      // The watchdog's limit is the run's plus 5 s.
      expect(await until(() => !alive(child), 15_000)).toBe(true);
    },
    scaledWait(30_000),
  );
});

// RISA-1415, RISA-4638: bash -c with a socket on stdin and SHLVL unset or 0 sources ~/.bashrc.
describe("reads no rc file", () => {
  const PATH = "/usr/bin:/bin";
  const home = () => {
    const dir = testTempDir("risa-temp-rc-");
    writeFileSync(
      join(dir, ".bashrc"),
      `export PATH="/risa-rc-marker:$PATH"\ntouch "${join(dir, "marker")}"\n`,
    );
    writeFileSync(join(dir, ".bash_profile"), `. "${join(dir, ".bashrc")}"\n`);
    return dir;
  };

  // Each returns the command's stdout; the default stdin pipe is a Unix socket pair.
  const helpers = {
    runGroup: (cmd, args, env) => runGroup(cmd, args, { env, encoding: "utf8" }).stdout,
    runShort: (cmd, args, env) => runShort(cmd, args, { env, encoding: "utf8" }).stdout,
    spawnGroup: async (cmd, args, env) => {
      const child = spawnGroup(cmd, args, { env, limit: 30 });
      let out = "";
      child.stdout?.on("data", (d) => (out += d));
      await new Promise((r) => child.once("close", r));
      return out;
    },
  };

  it("in runGroup's wrapper alone, with stdin a socket", () => {
    const HOME = home();
    const r = runGroup("printenv", ["PATH"], { env: childEnv({ PATH, HOME }), encoding: "utf8" });
    expect(r.stdout).toBe(`${PATH}\n`);
    expect(existsSync(join(HOME, "marker"))).toBe(false);
  });

  describe.each(Object.entries(helpers))("%s", (_name, run) => {
    it.each([
      ["no SHLVL", {}],
      ["SHLVL=0", { SHLVL: "0" }],
    ])("in a bash -c given %s, with stdin a socket", async (_case, level) => {
      const HOME = home();
      expect(await run("bash", ["-c", "echo $PATH"], childEnv({ PATH, HOME, ...level }))).toBe(`${PATH}\n`);
      expect(existsSync(join(HOME, "marker"))).toBe(false);
    });

    it("keeps a caller's SHLVL of 1 or more", async () => {
      expect(await run("printenv", ["SHLVL"], childEnv({ PATH, HOME: home(), SHLVL: "7" }))).toBe("7\n");
    });
  });
});

// RISA-3705: runGroup's wrapper and watchdog cost a short git call about four times its own time.
describe("runShort", () => {
  // A git alias's sh is git's child, so its $PPID is git, the group's leader.
  const alias = (cmd) => ["-c", `alias.probe=!${cmd}`, "probe"];

  it("runs a git call with no wrapper watching its group", () => {
    const r = runShort("git", alias('echo "$PPID"; ps -A -o command='), { encoding: "utf8" });
    expect(r.status).toBe(0);
    const [pid, ...rows] = r.stdout.trim().split("\n");
    expect(Number(pid)).toBe(r.pid);
    expect(rows.filter((row) => row.includes("risa-test-watchdog") && row.endsWith(` ${pid}`))).toEqual([]);
  });

  it("kills a call past its limit and leaves no child", async () => {
    const dir = testTempDir("risa-temp-short-");
    const file = join(dir, "pid");
    const r = runShort("git", alias(`sleep 300 & echo $! > "${file}"; wait`), { limit: 1 });
    expect(r.error?.message).toMatch(/ETIMEDOUT/);
    expect(await until(() => !alive(Number(readFileSync(file, "utf8").trim())))).toBe(true);
  });
});

describe("spawnGroup", () => {
  it(
    "returns the running child, and its watchdog kills the group past its limit",
    async () => {
      const dir = testTempDir("risa-temp-spawn-");
      const file = join(dir, "pid");
      const child = spawnGroup("bash", ["-c", `trap '' TERM; sleep 300 & echo $! > "${file}"; wait`], {
        limit: 1,
        stdio: "ignore",
      });
      const exit = new Promise((r) => child.once("exit", (code, signal) => r(signal)));
      expect(await until(() => existsSync(file) && readFileSync(file, "utf8").trim() !== "")).toBe(true);
      const worker = Number(readFileSync(file, "utf8").trim());
      expect(alive(child.pid)).toBe(true);
      expect(await exit).toBe("SIGKILL");
      expect(await until(() => !alive(worker))).toBe(true);
    },
    scaledWait(15_000),
  );

  // RISA-2145: the watchdog sat in the command's group, so a Ctrl-C to the group ended its
  // sleep and it SIGKILLed the group, racing the command's trap (about one run in five).
  it(
    "lets a SIGINT to the group reach the command's trap, twenty runs out of twenty",
    async () => {
      const run = () =>
        new Promise((resolve) => {
          const child = spawnGroup(
            "bash",
            ["-c", 'trap "exit 3" INT; echo ready; while :; do sleep 0.05; done'],
            { limit: 30, stdio: ["ignore", "pipe", "ignore"] },
          );
          child.stdout?.once("data", () => process.kill(-(/** @type {number} */ (child.pid)), "SIGINT"));
          child.once("exit", (code, signal) => resolve(code ?? signal));
        });
      expect(await Promise.all(Array.from({ length: 20 }, run))).toEqual(Array(20).fill(3));
    },
    scaledWait(30_000),
  );

  // RISA-2857: util-linux script(1) waits on every child, so a watchdog forked by the
  // command held a script-run case to its limit.
  it("keeps its watchdog out of the command's group and child tree", async () => {
    const child = spawnGroup("sleep", ["30"], { limit: 30, stdio: "ignore" });
    const pid = /** @type {number} */ (child.pid);
    const rows = () =>
      spawnSync("ps", ["-A", "-o", "pid=,ppid=,pgid=,command="], { encoding: "utf8" })
        .stdout.split("\n")
        .map((l) => l.trim().split(/\s+/))
        .map(([p, pp, pg, ...cmd]) => ({
          pid: Number(p),
          ppid: Number(pp),
          pgid: Number(pg),
          cmd: cmd.join(" "),
        }));
    // Its own command line and directory: a ps or cwd reader never takes it for the command.
    const watchdog = (r) =>
      r.cmd.includes("risa-test-watchdog") && r.cmd.endsWith(` ${pid}`) && !r.cmd.includes("sleep 30");
    // The wrapper forks the watchdog, then execs the command: the command's row can come
    // before the watchdog's (RISA-3687), so wait for both in one snapshot.
    let all = [];
    const up = () => {
      all = rows();
      return all.some((r) => r.pid === pid && r.cmd.startsWith("sleep")) && all.some(watchdog);
    };
    const seen = await until(up);
    child.stopGroup();
    expect(seen).toBe(true);
    expect(all.filter((r) => r.pid !== pid && (r.ppid === pid || r.pgid === pid))).toEqual([]);
  });

  it("ends the group at its limit when the process that spawned it is killed", async () => {
    const dir = testTempDir("risa-temp-spawn-");
    const file = join(dir, "pid");
    const script = `import { spawnGroup } from ${JSON.stringify(join(HERE, "test-temp.mjs"))};
      spawnGroup("bash", ["-c", 'sleep 300 & echo $! > "$0"; wait', ${JSON.stringify(file)}], { limit: 2, stdio: "ignore" });
      setInterval(() => {}, 1000);`;
    const owner = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: "ignore" });
    expect(await until(() => existsSync(file) && readFileSync(file, "utf8").trim() !== "")).toBe(true);
    owner.kill("SIGKILL");
    const worker = Number(readFileSync(file, "utf8").trim());
    expect(alive(worker)).toBe(true);
    expect(await until(() => !alive(worker), 10_000)).toBe(true);
  });

  // Vitest's global onTestFinished names the test that started last: a concurrent case's
  // group, spawned while another case ran, died when that case ended (RISA-2241). B's own
  // hook is registered first, so it runs last, after any hook the spawn put on B.
  describe.concurrent("a concurrent case's own hook", () => {
    let bStarted, bEnded, aSpawned;
    const started = new Promise((r) => (bStarted = r));
    const ended = new Promise((r) => (bEnded = r));
    const spawned = new Promise((r) => (aSpawned = r));
    // Running, not killed: a killed child stays a zombie (alive to kill -0) until reaped.
    const running = (pid) =>
      /^[^Z]/.test(spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim());

    it("keeps its group past another case's end", async ({ expect, onTestFinished }) => {
      await started;
      const child = spawnGroup("sleep", ["30"], { limit: 30, stdio: "ignore", onFinished: onTestFinished });
      aSpawned();
      await ended;
      expect(running(child.pid)).toBe(true);
    });

    it("ends while the other case's group runs", async ({ onTestFinished }) => {
      onTestFinished(() => bEnded());
      bStarted();
      await spawned;
    });
  });
});

it("tags its dirs in the OS temp folder", () => {
  const dir = tempDir("risa-temp-tag-");
  expect(dir.startsWith(tmpdir())).toBe(true);
  removeTemp(dir);
  expect(existsSync(dir)).toBe(false);
});
