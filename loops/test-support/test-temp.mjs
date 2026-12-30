// Temp dirs and child processes a test file can't leave behind (RISA-1274). On
// 2026-11-30 the temp folder held about 1,940 test dirs and two check-run.sh fixtures
// that had run for two days: a hook registered inside a test body never runs, a dir
// made inline was never removed, and a worker killed mid-run (a stopped check) skips
// its afterEach and orphans whatever spawnSync was waiting on.
//
// - tempDir(prefix): a dir in the OS temp folder, <prefix>rt<pid>-XXXXXX, owned by
//   this process: removeTemp removes it, else this process's exit does, else (the
//   process was killed first) the next test process that loads this module does: the
//   sweep removes each tagged dir whose owner pid is gone, ending what still runs from it.
// - testTempDir(prefix, opts): one test's dir, removed when that test finishes, pass or
//   fail. Vitest's global onTestFinished names the case that started last, so under
//   it.concurrent it removed a dir while its own case still read it (RISA-4079). A
//   concurrent case passes its context's hook as opts.onFinished; without one, the dir
//   waits until every case running when it was made has ended (its own among them).
//   Outside a running case it throws.
// - copyFixture(template, prefix, repos): a tempDir holding a copy of a fixture dir
//   built once per file, each named repo's .git/config and worktrees moved to the copy's paths, so a
//   test starts from a fresh fixture without paying its git commands again (RISA-2560).
// - runGroup(cmd, args, opts): spawnSync in a process group of its own, with a time
//   limit (opts.limit seconds, default 120). When it returns the whole group is
//   killed, so a child it left in the background can't outlive the test; a watchdog
//   outside the group and the command's tree kills it at the limit even when this
//   process dies first.
//   opts.hold keeps the group alive for the caller to inspect; r.stopGroup() ends it
//   (this process's exit does too). Neither the wrapper shell nor a bash -c the
//   caller runs reads an rc file (RISA-1415): bash -c with a socket on stdin and
//   SHLVL unset or below 1 takes itself for an ssh session and sources ~/.bashrc,
//   which can rewrite PATH. The wrapper runs with --norc --noprofile, and the env of
//   all three helpers gets SHLVL=1 unless it holds 1 or more: a test run started in a
//   pipe or a subshell can inherit SHLVL=0 (RISA-4638).
// - runShort(cmd, args, opts): runGroup's light path for a short synchronous call
//   (a git command on a temp repo): no wrapper shell and no watchdog (RISA-3705).
// - spawnGroup(cmd, args, opts): the same, but spawn's: returns the running child
//   (child.stopGroup() kills its group), the group killed when the test that made
//   it finishes, at this process's exit, or by the watchdog at opts.limit seconds
//   (default 120) when this process was killed first (RISA-1572). A concurrent test
//   passes its context's hook as opts.onFinished: Vitest's global onTestFinished names
//   the test that started last, so another case's end killed this one's group
//   (RISA-2241).
import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TestRunner, onTestFinished } from "vitest";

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

/**
 * Remove a dir tempDir made (or any path), quietly when it is gone already. A write landing
 * in it as it goes (a late flush) fails the remove ENOTEMPTY, so it retries a few times, a
 * moment apart; still failing, it throws (RISA-4444).
 */
export function removeTemp(dir) {
  dirs.delete(dir);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

/**
 * End every process group with a process whose command line names DIR (a path under it):
 * a fixture's detached children, which no test waits on, still writing into DIR as it is
 * removed (RISA-4444). SIGKILL to each group, then a wait of up to WAIT_MS for them to be gone.
 * This process's own group is never signalled: its members found are killed one by one.
 * @param {string} dir @param {number} [waitMs]
 */
export async function stopGroupsUnder(dir, waitMs = 5000) {
  const ps = spawnSync("ps", ["-ww", "-A", "-o", "pid=,pgid=,args="], { encoding: "utf8" });
  const own = ps.stdout.match(new RegExp(`^\\s*${process.pid}\\s+(\\d+)`, "m"))?.[1];
  const groups = new Set();
  const pids = new Set();
  for (const line of ps.stdout.split("\n")) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (!m || !m[3].includes(`${dir}/`) || Number(m[1]) === process.pid) continue;
    if (m[2] === own) pids.add(Number(m[1]));
    else groups.add(Number(m[2]));
  }
  const signal = (/** @type {number} */ id) => {
    try {
      process.kill(id, "SIGKILL");
    } catch {
      // fallback: gone already
    }
  };
  for (const g of groups) signal(-g);
  for (const p of pids) signal(p);
  const end = Date.now() + waitMs;
  const left = () => [...[...groups].map((g) => -g), ...pids].filter(alive);
  // Async, so this process reaps a killed child of its own (a zombie answers kill 0).
  while (left().length && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
}

/**
 * A copy of TEMPLATE (a fixture dir built once) in a new tempDir, realpath'd; in each of
 * REPOS (paths in it), the mentions of TEMPLATE in .git/config and in both ends of its worktrees
 * under TEMPLATE name the copy instead.
 * @param {string} template @param {string} prefix @param {string[]} [repos]
 */
export function copyFixture(template, prefix, repos = []) {
  const dir = realpathSync(tempDir(prefix));
  cpSync(template, dir, { recursive: true });
  const move = (/** @type {string} */ file) => {
    const text = readFileSync(file, "utf8").replaceAll(template, dir);
    writeFileSync(file, text);
    return text;
  };
  for (const repo of repos) {
    move(join(dir, repo, ".git", "config"));
    const worktrees = join(dir, repo, ".git", "worktrees");
    for (const name of existsSync(worktrees) ? readdirSync(worktrees) : []) {
      const pointer = move(join(worktrees, name, "gitdir")).trim();
      if (pointer.startsWith(`${dir}/`)) move(pointer);
    }
  }
  return dir;
}

/**
 * The cases of FILE (a task tree) still running their body or hooks: a case's state turns
 * pass or fail before its finish hooks run, so each of these runs a hook added now.
 * @param {any} task @returns {any[]}
 */
const runningCases = (task) =>
  task.type === "test"
    ? task.result?.state === "run"
      ? [task]
      : []
    : (task.tasks ?? []).flatMap(runningCases);

/**
 * A temp dir for the running test, removed when it finishes, failed or not. A concurrent
 * case passes its context's onTestFinished as opts.onFinished; without it, the dir is
 * removed once every case running now has finished (RISA-4079).
 * @param {string} prefix
 * @param {{ onFinished?: (fn: () => void) => void }} [opts]
 */
export function testTempDir(prefix, opts = {}) {
  if (opts.onFinished) {
    const dir = tempDir(prefix);
    opts.onFinished(() => removeTemp(dir));
    return dir;
  }
  const current = TestRunner.getCurrentTest();
  const running = current ? runningCases(current.file) : [];
  if (running.length === 0)
    throw new Error(
      `testTempDir("${prefix}") needs a running test to end with; outside one, use tempDir and removeTemp`,
    );
  const dir = tempDir(prefix);
  if (running.length === 1) {
    onTestFinished(() => removeTemp(dir));
    return dir;
  }
  // Vitest's global hook would name the case that started last, not this one.
  let left = running.length;
  for (const test of running)
    test.context.onTestFinished(() => {
      if (--left === 0) removeTemp(dir);
    });
  return dir;
}

/**
 * ps ARGS's lines, a command line of several lines joined to its first; throws when ps fails. ARGS ask for
 * whole lines (`ww`): procps cuts them at an exported COLUMNS even into a pipe, which hid a long path (RISA-5598).
 * @param {string[]} args
 */
function psLines(args) {
  const ps = spawnSync("ps", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (ps.error || ps.status !== 0) throw ps.error ?? new Error(`ps exited ${ps.status}: ${ps.stderr}`);
  /** @type {string[]} */
  const lines = [];
  for (const line of ps.stdout.split("\n"))
    if (/^\s*\d+\s/.test(line) || !lines.length) lines.push(line);
    else lines[lines.length - 1] += ` ${line}`;
  return lines;
}

/**
 * The processes a dead owner left running from PATHS, each path to its pids (RISA-5080): an orphan (its
 * parent gone, so pid 1's) whose command line names a path under one, or a job's supervisor whose
 * environment does (its command line names no folder), and all it started. An agent's own process is
 * left alone: its prompt is its command line, and may name anything.
 * @param {string[]} paths
 */
function leftRunning(paths) {
  const rows = psLines(["-ww", "-A", "-o", "ppid=,pid=,pgid=,args="]).flatMap((line) => {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/);
    return m ? [{ ppid: Number(m[1]), pid: Number(m[2]), pgid: Number(m[3]), args: m[4] }] : [];
  });
  // The program, or the script an interpreter runs.
  const agent = (/** @type {string} */ args) =>
    args.split(/\s+/, 2).some((w) => /(^|\/)(claude|codex)(\.\w+)?$/.test(w));
  const orphans = rows.filter((r) => r.ppid === 1 && !agent(r.args));
  const supervisors = orphans.filter((r) => / supervise \S+$/.test(r.args)).map((r) => r.pid);
  /** @type {Map<number, string>} */
  const envs = new Map();
  for (const pid of supervisors)
    try {
      envs.set(pid, psLines(["eww", "-o", "pid=,command=", "-p", String(pid)]).join(" "));
    } catch (e) {
      // One that ended meanwhile has nothing to end.
      if (alive(pid)) throw e;
    }
  /** @type {Map<string, typeof rows>} */
  const found = new Map();
  for (const p of paths) {
    // A path under it, or the dir itself, which may hold spaces.
    const names = (/** @type {string} */ text) =>
      text.includes(`${p}/`) || text.includes(`${p} `) || text.endsWith(p);
    const mine = orphans.filter((r) => names(r.args) || names(envs.get(r.pid) ?? ""));
    for (const r of mine) mine.push(...rows.filter((c) => c.ppid === r.pid));
    if (mine.length) found.set(p, mine);
  }
  return found;
}

/** How long endLeft looks again for what still runs, ms. */
const END_MS = 5_000;

/**
 * Ends what still runs from PATHS (leftRunning) and returns the paths something still runs from, each
 * said on stderr. The processes are listed again until a listing finds none: one just listed may have
 * started another meanwhile. A process group goes only with its leader: another's may hold a live shell.
 * @param {string[]} paths
 */
function endLeft(paths) {
  /** @type {Map<number, string>} */
  const failed = new Map();
  const until = Date.now() + END_MS;
  let found = leftRunning(paths);
  while (found.size && Date.now() < until) {
    for (const r of [...found.values()].flat()) {
      const why = endProcess(r.pid === r.pgid ? -r.pid : r.pid);
      if (why) failed.set(r.pid, why);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    found = leftRunning([...found.keys()]);
  }
  for (const [path, rows] of found)
    console.error(`test-temp: ${path} is kept: still running from it: ${rows.map((r) => `pid ${r.pid} (${failed.get(r.pid) ?? "no answer to SIGKILL"})`).join(", ")}`); // prettier-ignore
  return [...found.keys()];
}

/** SIGKILL to TARGET (a pid, or a group's negated); why it couldn't be sent, "" when sent or already gone. @param {number} target */
function endProcess(target) {
  try {
    process.kill(target, "SIGKILL");
    return "";
  } catch (e) {
    const { code, message } = /** @type {NodeJS.ErrnoException} */ (e);
    return code === "ESRCH" ? "" : message;
  }
}

/**
 * Remove the tagged temp dirs in DIR (the OS temp folder) whose owner is gone, what still runs
 * from them ended first; returns them. One something still runs from is kept, and all are when the
 * processes can't be read (END stands in for that): the dir is what names the survivors.
 */
export function sweep(dir = tmpdir(), { end = endLeft } = {}) {
  /** @type {string[]} */
  let gone = [];
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return gone;
  }
  for (const name of names) {
    const pid = Number(name.match(TAG)?.[1]);
    if (!pid || pid === process.pid || alive(pid)) continue;
    gone.push(name);
  }
  if (!gone.length) return gone;
  try {
    const held = end(gone.map((name) => join(dir, name)));
    gone = gone.filter((name) => !held.includes(join(dir, name)));
  } catch (e) {
    console.error(`test-temp: ${gone.length} dead runs' temp dirs are kept: what still runs from them can't be read: ${e}`); // prettier-ignore
    return [];
  }
  for (const name of gone) rmSync(join(dir, name), { recursive: true, force: true });
  return gone;
}

const killGroup = (pgid) => {
  groups.delete(pgid);
  try {
    process.kill(-pgid, "SIGKILL");
  } catch {
    // fallback: already gone
  }
};

// The command runs as the group's leader (the wrapper execs it). The watchdog runs in
// a process group of its own (set -m gives the foreground subshell one), forked from a
// subshell that exits at once, so it is no child of the command either: a signal to the
// command's group (kill -INT -pid, as Ctrl-C) leaves it be, where its sleep ending used
// to kill the group before the command's trap ran (RISA-2145), and util-linux script(1),
// which waits on every child, isn't held to the limit (RISA-2857). It polls the group
// each second and leaves once the group is gone, so it never outlives the group by more
// than that and never signals a group that reuses the number. Outliving it, it must not
// look like the command: it runs in / and execs a bash of its own, whose arguments are
// just the limit and the group (a forked subshell keeps the wrapper's, the command's
// paths, which a ps reader such as tidy's took for a process running from them). Its
// stdio is closed so spawnSync never waits on it. Given a file ($2), a command that can't be
// started has its exit (126 or 127) written there: by the exit alone it reads as a command that
// ran and ended so (RISA-5773).
const WATCH =
  "end=$((SECONDS + $1)); while kill -0 -- -$2; do " +
  "if ((SECONDS >= end)); then kill -KILL -- -$2; exit; fi; sleep 1; done";
const WRAP =
  `set -m; ( cd / && exec "$BASH" --norc --noprofile -c '${WATCH}' risa-test-watchdog "$1" $$ & ) ` +
  '</dev/null >/dev/null 2>&1; set +m; told=$2; shift 2; [[ -z $told ]] || shopt -s execfail; exec "$@"; ' +
  'c=$?; echo "$c" >"$told"; exit "$c"';

/**
 * ENV with SHLVL=1 unless its own is a whole number of 1 or more, so a bash -c run with it
 * and a socket on stdin sources no ~/.bashrc (RISA-1415, RISA-4638).
 * @param {NodeJS.ProcessEnv} env
 */
const nestedShellEnv = (env) => {
  const level = Number(env.SHLVL);
  return Number.isInteger(level) && level >= 1 ? env : { ...env, SHLVL: "1" };
};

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
    ["--norc", "--noprofile", "-c", WRAP, "risa-test-group", String(limit + 5), "", cmd, ...args],
    {
      ...rest,
      env: nestedShellEnv(env),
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
 * runGroup's light path for a short synchronous call, a git command on a temp repo
 * (RISA-3705): runGroup's two bash processes and watchdog cost about 32 ms a call
 * against about 8 ms for the command alone. CMD runs straight from spawnSync, in a
 * session and process group of its own (no terminal to prompt on), killed at
 * opts.limit seconds (default 30), and the group is killed when it returns, so a
 * child it left in the background (a timed-out call's too) can't outlive it. With
 * no watchdog, a killed test is covered by the pipes: stdio is always piped to this
 * process, so once it dies the command reads EOF and dies on its next write. A
 * command that can run long, wait on something or stay silent takes runGroup.
 * @param {string} cmd
 * @param {string[]} args
 * @param {Omit<import("node:child_process").SpawnSyncOptions, "stdio"> & { limit?: number }} [opts]
 */
export function runShort(cmd, args = [], opts = {}) {
  const { limit = 30, env = process.env, ...rest } = opts;
  const r = spawnSync(cmd, args, {
    ...rest,
    env: nestedShellEnv(env),
    stdio: "pipe",
    detached: true,
    timeout: limit * 1000,
    killSignal: "SIGKILL",
  });
  if (r.pid) killGroup(r.pid);
  return r;
}

/**
 * spawn CMD ARGS detached in a process group of its own; returns the child. The
 * group is killed at opts.limit seconds by a watchdog outside it, when the running
 * test finishes, at this process's exit, or by child.stopGroup(). A command that can't be started
 * ends as a shell's does, 126 or 127; opts.unstarted, a path, then holds that exit, and else isn't made.
 * @param {string} cmd
 * @param {string[]} args
 * @param {import("node:child_process").SpawnOptions & { limit?: number, unstarted?: string, onFinished?: (fn: () => void) => void }} [opts]
 */
export function spawnGroup(cmd, args = [], opts = {}) {
  const { limit = 120, env = process.env, unstarted = "", onFinished = onTestFinished, ...rest } = opts;
  const child = spawn(
    "bash",
    ["--norc", "--noprofile", "-c", WRAP, "risa-test-group", String(limit), unstarted, cmd, ...args],
    {
      ...rest,
      env: nestedShellEnv(env),
      detached: true,
    },
  );
  const pgid = child.pid;
  if (pgid) groups.add(pgid);
  const stopGroup = () => pgid && killGroup(pgid);
  try {
    onFinished(stopGroup);
  } catch {
    // fallback: not inside a test: the exit hook and the watchdog stand
  }
  return Object.assign(child, { stopGroup });
}

process.on("exit", () => {
  for (const pgid of [...groups]) killGroup(pgid);
  for (const dir of [...dirs]) removeTemp(dir);
});

sweep();
