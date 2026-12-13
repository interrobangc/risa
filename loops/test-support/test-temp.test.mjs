// test-temp.mjs (RISA-1274): a test's dir is removed even when the test fails, a
// dead owner's dirs are swept, and a group run leaves no child behind, even past its
// limit or when the process that ran it is killed.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { alive, removeTemp, runGroup, spawnGroup, sweep, tempDir, testTempDir } from "./test-temp.mjs";

const HERE = new URL(".", import.meta.url).pathname;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ok, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end && !ok();) await wait(50);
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

  it("ends the group at its limit when the process that ran it is killed", async () => {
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
  }, 30_000);

  // RISA-1415: bash -c with a socket on stdin and no SHLVL sources ~/.bashrc.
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

    for (const [name, cmd, args] of [
      ["a bash -c the caller runs", "bash", ["-c", "echo $PATH"]],
      ["the wrapper alone", "printenv", ["PATH"]],
    ])
      // spawnSync's default stdin pipe is a Unix socket pair.
      it(`in ${name}, with stdin a socket`, () => {
        const HOME = home();
        const r = runGroup(cmd, args, { env: { PATH, HOME }, encoding: "utf8" });
        expect(r.stdout).toBe(`${PATH}\n`);
        expect(existsSync(join(HOME, "marker"))).toBe(false);
      });

    it("keeps a caller's SHLVL", () => {
      const r = runGroup("printenv", ["SHLVL"], {
        env: { PATH, HOME: home(), SHLVL: "7" },
        encoding: "utf8",
      });
      expect(r.stdout).toBe("7\n");
    });
  });
});

describe("spawnGroup", () => {
  it("returns the running child, and its watchdog kills the group past its limit", async () => {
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
  }, 15_000);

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
