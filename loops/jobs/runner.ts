// A job's runner (RISA-4773): the detached process (`job.ts supervise <id>`) that starts the
// command, waits for it, writes its end and runs the follow-up, so what started the job may end,
// rotate or crash. Its record is record.ts's; what starts, waits on and stops it is control.ts.
//
// A waiting record's runner sleeps until `at`, rechecking the record every RISA_JOB_POLL_MS (1000),
// so a stop ends it. A TERM is passed to the command's process group, KILLed past the kill grace
// (`jobs.killGraceSeconds`; RISA_JOB_KILL_GRACE stands in for it in tests).
//
// The follow-up (`then.cmd`): once the command ends and its result is written, the runner runs it
// with `bash -c` in the job's cwd, with RISA_JOB_ID, RISA_JOB_EXIT (the command's exit, as a wait
// gives it) and RISA_JOB_LOG set; a line `--- then: <cmd>` and its output go to the log, then its
// exit to `then.exit`. It runs whatever the command's exit (a caller guards with
// `[ "$RISA_JOB_EXIT" = 0 ] && <cmd>`), and not after a stop (RISA-1723). The state is the
// command's alone. Because the runner runs it, it happens though the caller has gone.
//
// A wait's runner (`watch`): ended by a TERM, or its poll by a signal, with no stop stamped on the
// record (a machine's shutdown), it writes no end and runs no follow-up, so the tick re-arms it;
// one starting on a stamped record writes it stopped and runs nothing; one no longer the record's
// (`runnerPid`: a re-arm took it over) writes nothing (RISA-1708).
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { settingOf } from "../config/setting.ts";
import { readLoad } from "../shared/load.ts";
import { cleanUp } from "./clean-up.ts";
import {
  JobRefusal,
  LIVE_STATES,
  exitOf,
  exitPath,
  jobsDir,
  logPath,
  noFolder,
  patchRecord,
  readRecord,
  runnerCmdOf,
  runnerRead,
  sleep,
  startGrace,
  startLimit,
} from "./record.ts";
import type { JobRecord, OwnRecord } from "./record.ts";

type Env = Record<string, string | undefined>;

/** The command file a runner runs under: `job.ts`, the name `runnerCmdOf` knows a runner by. */
const ENTRY = fileURLToPath(new URL("./job.ts", import.meta.url));

/** Sends SIG to PID (a group: a negative one), quietly. */
export const kill = (pid: number, sig: NodeJS.Signals) => {
  try {
    process.kill(pid, sig);
  } catch {
    // fallback: it is gone already
  }
};

/** A record's end as stopped, now. */
export const stopped = (signal: string | null = null): Partial<OwnRecord> => ({
  state: "stopped",
  ended: new Date().toISOString(),
  exit: null,
  signal,
});

/** A positive number from V, else FALLBACK. */
const numberOr = (v: string | undefined, fallback: () => number) => {
  const n = Number(v);
  return v && Number.isFinite(n) && n >= 0 ? n : fallback();
};

/** How long (ms) a stopped job's command has from the TERM to the KILL. */
export const killGrace = (env: Env, cwd: string) =>
  numberOr(env.RISA_JOB_KILL_GRACE, () => settingOf("jobs.killGraceSeconds", env, cwd)) * 1000;

/** How long (ms) a start waits for a command that says itself when it has begun. */
export const beginLimit = (env: Env) => numberOr(env.RISA_JOB_BEGIN_LIMIT, () => 300) * 1000;

/** How often (ms) a wait looks at its job, and a waiting runner at its record. */
export const pollMs = (env: Env) => numberOr(env.RISA_JOB_POLL_MS, () => 1000);

/**
 * The wrapper a command job runs in (not a wait's), a node script (`node -e`, its args
 * the exit file and the command): the command, then its exit (128 + a signal's number)
 * written to the file whether or not the runner still lives; a command killed by a signal
 * kills the wrapper by the same signal, its default action restored first (Node ignores
 * SIGPIPE and SIGXFSZ and takes SIGUSR1 for its inspector: adding and removing a listener
 * resets them), so the runner reads it as before. A file that can't be written (a full
 * disk, the folder gone) is only said, never changing the end (RISA-4536). A plain
 * exit 129-192 stays that exit (bash's `$?` can't tell them apart: an exit 147 sent
 * itself SIGSTOP, RISA-4512). A stop's TERM (or an INT) to the group is caught, not
 * obeyed, while the command runs, so the wrapper outlives the command's own cleanup and
 * the runner's KILL waits for the command or RISA_JOB_KILL_GRACE, as unwrapped. A command
 * that can't start exits 127 (126 when not executable), as bash's did. The command is told the wrapper's
 * pid, the job's process group, in RISA_JOB_GROUP (lease-run.sh ends what is left in it).
 */
const EXIT_WRAPPER = `
const { spawnSync } = require("node:child_process");
const { renameSync, writeFileSync } = require("node:fs");
const { constants } = require("node:os");
const [f, cmd, ...args] = process.argv.slice(1);
const hold = () => {};
process.on("SIGTERM", hold);
process.on("SIGINT", hold);
const env = { ...process.env, RISA_JOB_GROUP: String(process.pid) };
const r = spawnSync(cmd, args, { stdio: "inherit", env });
const say = (line) => {
  try {
    process.stderr.write("risa-job: " + line + "\\n");
  } catch {
    // the log can't be written either (a full disk)
  }
};
if (r.error) say(cmd + ": " + r.error.message);
const n = r.signal ? constants.signals[r.signal] : 0;
const c = r.error ? (r.error.code === "EACCES" ? 126 : 127) : n ? 128 + n : (r.status ?? 1);
try {
  writeFileSync(f + ".tmp", c + "\\n");
  renameSync(f + ".tmp", f);
} catch (e) {
  say("its exit " + c + " wasn't written: " + e.message);
}
if (n) {
  try {
    process.on(r.signal, hold);
  } catch {
    // SIGKILL takes no listener, and needs none
  }
  process.removeAllListeners(r.signal);
  process.kill(process.pid, r.signal);
}
process.exit(c);
`;

/**
 * Takes the claim on runner PID's start of job ID, exclusively: the runner takes it to
 * write its start, `spawnRunner` to refuse it, so a start is one or the other, never both
 * (RISA-4649). False when the other holds it. Its holder drops it once the record is
 * written: whoever takes it next reads what was decided there.
 */
function claimStart(dir: string, id: string, pid: number) {
  try {
    closeSync(openSync(claimPath(dir, id, pid), "wx"));
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  }
}
const claimPath = (dir: string, id: string, pid: number) => join(dir, `.${id}.start.${pid}`);
const dropClaim = (dir: string, id: string, pid: number) => rmSync(claimPath(dir, id, pid), { force: true });

/** How often `spawnRunner` asks ps whether the runner it waits for has exited. */
const EXIT_LOOK_MS = 250;

/**
 * Spawns the detached runner for a record whose `runnerPid` is unset; returns once the
 * runner has written its pid, and a running one its command's too (start's, and
 * tick's re-arm). Refuses past LIMIT (`startLimit`, the load read again at each
 * look, as `runnerRead` does) when the runner hasn't written its start, or as soon as it has
 * exited. A refused runner never runs the command (RISA-4649): the refusal is written
 * under the start's claim, then that runner is killed. A runner that wrote its start by
 * the limit, or holds the claim to write it, has started.
 */
export function spawnRunner(
  dir: string,
  id: string,
  env: Env,
  cwd: string,
  { limit }: { limit?: () => number } = {},
) {
  const seconds = startGrace(env, cwd);
  const allowed = limit ?? (() => startLimit(readLoad(), seconds));
  const runner = spawn(process.execPath, [ENTRY, "supervise", id], {
    cwd,
    detached: true,
    stdio: "ignore",
    env: { ...env, RISA_JOBS_DIR: dir },
  });
  runner.on("error", () => {}); // a spawn that failed has no pid: refused below
  runner.unref();
  const log = `(log ${logPath(dir, id)})`;
  if (!runner.pid) {
    refuseStart(dir, id, null);
    throw new JobRefusal(`job ${id}: its runner couldn't be spawned ${log}`);
  }
  const pid = runner.pid;
  const self = { runnerPid: pid, runnerCmd: runnerCmdOf(id) };
  const from = Date.now();
  let look = from + EXIT_LOOK_MS;
  for (; ; sleep(20)) {
    // Looked at before the record: a runner that wrote its start and then ended did start.
    let gone = false;
    if (Date.now() >= look) {
      gone = runnerRead({ ...self, started: "" }) === "gone";
      look = Date.now() + EXIT_LOOK_MS;
    }
    const r = readRecord(dir, id);
    if (r?.runnerPid && (r.pid || r.state !== "running")) return;
    if (gone) {
      dropClaim(dir, id, pid);
      refuseStart(dir, id, pid);
      throw new JobRefusal(`job ${id}: its runner exited before it started the job ${log}`);
    }
    // A claim the runner holds is its start being written: looked at again.
    if (Date.now() - from < allowed() || !claimStart(dir, id, pid)) continue;
    try {
      if (readRecord(dir, id)?.runnerPid) return;
      refuseStart(dir, id, pid);
      runner.kill("SIGKILL"); // its exact process: unreaped, so its pid is no other's
    } finally {
      dropClaim(dir, id, pid);
    }
    throw new JobRefusal(
      `job ${id}: its runner didn't start within ${Math.round((Date.now() - from) / 1000)} s ${log}`,
    );
  }
}

/**
 * Writes a refused start on job ID's record, unless a runner wrote its own: RUNNERPID, so
 * that runner, waking, runs nothing (`claimRecord`), and a first start's end, `stopped`, so
 * the tick never re-arms what its caller was told didn't start. A re-arm's stays live
 * and so reads lost at once: the tick's to try again or report.
 */
function refuseStart(dir: string, id: string, runnerPid: number | null) {
  const r = readRecord(dir, id);
  if (!r || r.runnerPid) return;
  patchRecord(dir, id, {
    ...(runnerPid ? { runnerPid, runnerCmd: runnerCmdOf(id) } : {}),
    ...(r.rearmedAt ? {} : stopped()),
  });
}

/**
 * The runner's start, written on job ID's record under its claim: the record, or null when
 * the start was refused or another runner has the record (nothing is to run).
 */
export function claimRecord(dir: string, id: string): JobRecord | null {
  if (!claimStart(dir, id, process.pid)) return null;
  try {
    const r = readRecord(dir, id);
    if (!r) throw new JobRefusal(`no job ${id}`);
    if (r.runnerPid || !LIVE_STATES.includes(r.state)) return null;
    const mine = { runnerPid: process.pid, runnerCmd: runnerCmdOf(id) };
    // A wait being stopped (`stop` stamped it) runs nothing, also when a re-arm started it.
    return patchRecord(dir, id, r.watch?.stopAsked ? { ...mine, ...stopped() } : mine);
  } finally {
    dropClaim(dir, id, process.pid);
  }
}

/**
 * The runner: a waiting record's first sleeps until its `at` (rechecking the record, so
 * a `stop` ends it), then is set running; the command in its own process group, its
 * output appended to the log; a TERM is passed to the group (KILL after the grace); the
 * result is written on exit, then the follow-up (if any, and not stopped) runs and its
 * exit is written.
 */
export function supervise(id: string, env: Env) {
  const dir = jobsDir(env, process.cwd());
  const first = claimRecord(dir, id);
  if (!first) return process.exit(0);
  const log = openSync(logPath(dir, id), "a");
  const close = () => {
    closeSync(log);
    process.exit(0);
  };
  if (first.state === "stopped") {
    writeFileSync(log, `--- stopped: a stop was asked before its runner started\n`, { flag: "a" });
    return close();
  }
  let waiting = first.state === "waiting";
  let onTerm: (() => void) | null = null;
  process.on("SIGTERM", () => {
    if (waiting) {
      waiting = false;
      patchRecord(dir, id, stopped());
      return close();
    }
    onTerm?.();
  });
  process.on("SIGHUP", () => {});
  process.on("SIGINT", () => {});
  const poll = pollMs(env);
  const due = () => {
    if (!waiting) return;
    const r = readRecord(dir, id);
    if (!r || r.state !== "waiting") return close();
    const left = Date.parse(r.at ?? "") - Date.now();
    if (left > 0) return void setTimeout(due, Math.min(poll, left));
    waiting = false;
    const running = patchRecord(dir, id, { state: "running" });
    onTerm = runCommand(id, env, dir, log, running, close);
  };
  if (waiting) due();
  else onTerm = runCommand(id, env, dir, log, first, close);
}

/**
 * A job's end: its RESULT written with `ended`, then its follow-up (if any, and not
 * stopped) run and its exit written, then CLOSE; returns the follow-up's pid, else null
 *.
 */
export function finishJob(
  id: string,
  env: Env,
  dir: string,
  log: number,
  result: Partial<OwnRecord>,
  close: () => void,
): number | null {
  const done = patchRecord(dir, id, { ...result, ended: new Date().toISOString() });
  const then = done.then;
  if (!then?.cmd || done.state === "stopped") {
    close();
    return null;
  }
  let written = false;
  const exited = (exit: number) => {
    if (written) return;
    written = true;
    patchRecord(dir, id, { then: { ...then, ...readRecord(dir, id)?.then, exit } });
    close();
  };
  writeFileSync(log, `--- then: ${then.cmd}\n`, { flag: "a" });
  const f = spawn("bash", ["-c", then.cmd], {
    cwd: done.cwd,
    detached: true,
    stdio: ["ignore", log, log],
    env: { ...env, RISA_JOB_ID: id, RISA_JOB_EXIT: String(exitOf(done)), RISA_JOB_LOG: logPath(dir, id) },
  });
  f.on("error", (e: Error) => {
    writeFileSync(log, `job: ${e.message}\n`, { flag: "a" });
    exited(127);
  });
  f.on("exit", (code: number | null, signal: NodeJS.Signals | null) =>
    exited(exitOf({ exit: code, signal })),
  );
  return f.pid ?? null;
}

/** The runner's command, once due: returns its TERM handler. */
function runCommand(id: string, env: Env, dir: string, log: number, record: JobRecord, close: () => void) {
  const grace = killGrace(env, record.cwd);
  let stopping = false;
  let ended = false;
  let thenPid: number | undefined;
  let killer: NodeJS.Timeout | undefined;
  const end = (result: Partial<OwnRecord>) => {
    if (ended) return;
    ended = true;
    if (killer) clearTimeout(killer);
    thenPid = finishJob(id, env, dir, log, result, close) ?? undefined;
  };
  const say = (line: string) => writeFileSync(log, `${line}\n`, { flag: "a" });
  rmSync(exitPath(dir, id), { force: true });
  const [file, ...rest] = record.watch
    ? record.cmd
    : [process.execPath, "-e", EXIT_WRAPPER, exitPath(dir, id), ...record.cmd];
  const child = spawn(file, rest, {
    cwd: record.cwd,
    detached: true,
    stdio: ["ignore", log, log],
    env,
  });
  child.on("error", (e: Error) => {
    say(`job: ${e.message}`);
    end({ state: "failed", exit: 127, signal: null });
  });
  const pid = child.pid ?? null;
  patchRecord(dir, id, { pid });
  const signalGroup = (sig: NodeJS.Signals) => {
    try {
      if (pid) process.kill(-pid, sig);
    } catch {
      // fallback: the group is gone
    }
  };
  child.on("exit", (code: number | null, signal: NodeJS.Signals | null) => {
    if (stopping) signalGroup("SIGKILL");
    if (record.watch) {
      // A wait: a runner a re-arm took over, or a TERM or a signal to its poll with no
      // stop stamp (a shutdown), leaves the record running for the tick to re-arm.
      const now = readRecord(dir, id);
      // The jobs folder gone, its poll ended by itself (waits.ts): there is no record to write an end on.
      const unheard = !existsSync(dir) || noFolder(dir);
      const superseded = now?.runnerPid && now.runnerPid !== process.pid;
      const stamped = Boolean(now?.watch?.stopAsked);
      if (unheard || superseded || ((stopping || signal) && !stamped)) {
        ended = true;
        if (killer) clearTimeout(killer);
        return close();
      }
      if (stamped && (stopping || signal)) return end({ state: "stopped", exit: code, signal });
    }
    // Killed by someone else, it cleaned nothing up itself.
    if (signal && !stopping) for (const line of cleanUp(dir, record, env)) say(`--- ${line}`);
    end({ state: stopping ? "stopped" : code === 0 ? "done" : "failed", exit: code, signal });
  });
  return () => {
    if (thenPid) {
      try {
        process.kill(-thenPid, "SIGTERM");
      } catch {
        // fallback: the follow-up is gone
      }
      return;
    }
    stopping = true;
    signalGroup("SIGTERM");
    killer ??= setTimeout(() => signalGroup("SIGKILL"), grace);
  };
}
