// Temp dirs and child processes a test file can't leave behind (RISA-1274). On
// 2026-11-30 the temp folder held about 1,940 test dirs and two check-run.sh fixtures
// that had run for two days: a hook registered inside a test body never runs, a dir
// made inline was never removed, and a worker killed mid-run (a stopped check) skips
// its afterEach and orphans whatever spawnSync was waiting on.
//
// - tempDir(prefix): a dir in the OS temp folder, <prefix>rt<pid>-XXXXXX, owned by
//   this process: removeTemp removes it, else this process's exit does, else (the
//   process was killed first) the next test process that loads this module does: the
//   sweep removes each tagged dir whose owner pid is gone.
// - testTempDir(prefix): one test's dir, removed when that test finishes, pass or fail.
// - copyFixture(template, prefix, repos): a tempDir holding a copy of a fixture dir
//   built once per file, each named repo's .git/config moved to the copy's paths, so a
//   test starts from a fresh fixture without paying its git commands again (RISA-2560).
// - runGroup(cmd, args, opts): spawnSync in a process group of its own, with a time
//   limit (opts.limit seconds, default 120). When it returns the whole group is
//   killed, so a child it left in the background can't outlive the test; a watchdog
//   inside the group kills it at the limit even when this process dies first.
//   opts.hold keeps the group alive for the caller to inspect; r.stopGroup() ends it
//   (this process's exit does too). Neither the wrapper shell nor a bash -c the
//   caller runs reads an rc file (RISA-1415): bash -c with a socket on stdin and no
//   SHLVL takes itself for an ssh session and sources ~/.bashrc, which can rewrite
//   PATH. The wrapper runs with --norc --noprofile, and the env gets SHLVL=1 unless
//   the caller's env sets it.
// - spawnGroup(cmd, args, opts): the same, but spawn's: returns the running child
//   (child.stopGroup() kills its group), the group killed when the test that made
//   it finishes, at this process's exit, or by the watchdog at opts.limit seconds
//   (default 120) when this process was killed first (RISA-1572). A concurrent test
//   passes its context's hook as opts.onFinished: Vitest's global onTestFinished names
//   the test that started last, so another case's end killed this one's group
//   (RISA-2241).
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";

const TAG = /^.+-rt(\d+)-[A-Za-z0-9]{6}$/;
const dirs = new Set();
const groups = new Set();

/** Whether PID is a live process (one we may not signal is live too). */
export const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === "EPERM";
  }
};

/** A temp dir this process owns: <prefix>rt<pid>-XXXXXX in the OS temp folder. */
export function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), `${prefix}rt${process.pid}-`));
  dirs.add(dir);
  return dir;
}

/** Remove a dir tempDir made (or any path), quietly. */
export function removeTemp(dir) {
  dirs.delete(dir);
  rmSync(dir, { recursive: true, force: true });
}

/**
 * A copy of TEMPLATE (a fixture dir built once) in a new tempDir, realpath'd; in each of
 * REPOS (paths in it), .git/config's mentions of TEMPLATE name the copy instead.
 * @param {string} template @param {string} prefix @param {string[]} [repos]
 */
export function copyFixture(template, prefix, repos = []) {
  const dir = realpathSync(tempDir(prefix));
  cpSync(template, dir, { recursive: true });
  for (const repo of repos) {
    const config = join(dir, repo, ".git", "config");
    writeFileSync(config, readFileSync(config, "utf8").replaceAll(template, dir));
  }
  return dir;
}

/** A temp dir for the running test, removed when it finishes, failed or not. */
export function testTempDir(prefix) {
  const dir = tempDir(prefix);
  onTestFinished(() => removeTemp(dir));
  return dir;
}

/** Remove the tagged temp dirs in DIR (the OS temp folder) whose owner is gone; returns them. */
export function sweep(dir = tmpdir()) {
  const gone = [];
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return gone;
  }
  for (const name of names) {
    const pid = Number(name.match(TAG)?.[1]);
    if (!pid || pid === process.pid || alive(pid)) continue;
    rmSync(join(dir, name), { recursive: true, force: true });
    gone.push(name);
  }
  return gone;
}

const killGroup = (pgid) => {
  groups.delete(pgid);
  try {
    process.kill(-pgid, "SIGKILL");
  } catch {
    // Already gone.
  }
};

// The command runs as the group's leader; the watchdog's stdio is closed so
// spawnSync never waits on it.
const WRAP = '( sleep "$1"; kill -KILL -- -$$ ) </dev/null >/dev/null 2>&1 & shift; exec "$@"';

/**
 * spawnSync CMD ARGS in a process group of its own, at most opts.limit seconds;
 * the group is killed when it returns unless opts.hold (then r.stopGroup()).
 * @param {string} cmd
 * @param {string[]} args
 * @param {import("node:child_process").SpawnSyncOptions & { limit?: number, hold?: boolean }} [opts]
 */
export function runGroup(cmd, args = [], opts = {}) {
  const { limit = 120, hold = false, env = process.env, ...rest } = opts;
  const r = spawnSync(
    "bash",
    ["--norc", "--noprofile", "-c", WRAP, "risa-test-group", String(limit + 5), cmd, ...args],
    {
      ...rest,
      env: env.SHLVL === undefined ? { ...env, SHLVL: "1" } : env,
      detached: true,
      timeout: limit * 1000,
      killSignal: "SIGKILL",
    },
  );
  const pgid = r.pid;
  const stopGroup = () => pgid && killGroup(pgid);
  if (hold && pgid) groups.add(pgid);
  else stopGroup();
  return Object.assign(r, { stopGroup });
}

/**
 * spawn CMD ARGS detached in a process group of its own; returns the child. The
 * group is killed at opts.limit seconds by a watchdog inside it, when the running
 * test finishes, at this process's exit, or by child.stopGroup().
 * @param {string} cmd
 * @param {string[]} args
 * @param {import("node:child_process").SpawnOptions & { limit?: number, onFinished?: (fn: () => void) => void }} [opts]
 */
export function spawnGroup(cmd, args = [], opts = {}) {
  const { limit = 120, env = process.env, onFinished = onTestFinished, ...rest } = opts;
  const child = spawn(
    "bash",
    ["--norc", "--noprofile", "-c", WRAP, "risa-test-group", String(limit), cmd, ...args],
    {
      ...rest,
      env: env.SHLVL === undefined ? { ...env, SHLVL: "1" } : env,
      detached: true,
    },
  );
  const pgid = child.pid;
  if (pgid) groups.add(pgid);
  const stopGroup = () => pgid && killGroup(pgid);
  try {
    onFinished(stopGroup);
  } catch {
    // Not inside a test: the exit hook and the watchdog stand.
  }
  return Object.assign(child, { stopGroup });
}

process.on("exit", () => {
  for (const pgid of [...groups]) killGroup(pgid);
  for (const dir of [...dirs]) removeTemp(dir);
});

sweep();
