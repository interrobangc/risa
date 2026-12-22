// Starting, waiting on and stopping a job (RISA-4773), for callers in this process; command.ts gives
// the same to a shell. runner.ts runs the command.
//
// A wait (`watch`) ends `stopped` only through `stopJob`, which stamps it `watch.stopAsked` first,
// and stamps and signals it again while a re-arm slipped in under the stop (RISA-1708).
//
// `onLost`, a command the caller hands in, cleans up what a job leaves when its runner can't: run
// here when a stopped job was lost, or was killed past the grace.
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";
import { callerIdName, callerOwner, checkoutOf } from "../shared/checkout.ts";
import {
  JobRefusal,
  LIVE_STATES,
  groupLive,
  isTwin,
  jobState,
  jobsDir,
  logPath,
  newId,
  newRecord,
  patchRecord,
  readRecord,
  readRecords,
  runnerAlive,
  runnerRead,
  settledOf,
  waitExitOf,
  writeRecord,
} from "./record.ts";
import type { JobRecord, OwnRecord } from "./record.ts";
import { killGrace, pollMs, sleep, spawnRunner } from "./runner.ts";

/** Where a call is made from. */
export type Place = { env: Record<string, string | undefined>; cwd: string };
/** What to do about a lost job, in its caller's words; null: jobs' own. */
export type LostWords = (record: { cmd?: string[]; shown?: string[] }) => string | null;

/** `waitJob`'s exit when its timeout passes first. */
export const TIMEOUT_EXIT = 75;
/** How long one run of a clean-up may take, and its exit when its work isn't done yet: run it again. */
const CLEAN_LIMIT_MS = 30_000;
const CLEAN_AGAIN = 75;

/** A word as the shell reads it back: bare when plain, else single-quoted. */
const shellWord = (w: string) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`);

/** The words saying to run a lost job's command again, as it was typed. */
export function rerunWords(record: { cmd?: string[]; shown?: string[] }) {
  const words = (record.shown ?? record.cmd ?? []).map(shellWord).join(" ");
  return words ? `rerun it (risa job run -- ${words})` : "rerun it";
}

/** The commit CWD's checkout has checked out (`HEAD`), or null outside a repo. */
function headOf(cwd: string) {
  const r = spawnSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

/**
 * `--at`'s time as an ISO string: `HH:MM` today (tomorrow when already past), an ISO
 * time, or `+<n>m` from NOW; null when unreadable.
 */
export function parseAt(text: string, now: Date) {
  const t = String(text ?? "").trim();
  const rel = /^\+(\d+)m$/.exec(t);
  if (rel) return new Date(now.getTime() + Number(rel[1]) * 60_000).toISOString();
  const clock = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (clock) {
    const [h, m] = [Number(clock[1]), Number(clock[2])];
    if (h > 23 || m > 59) return null;
    const at = new Date(now);
    at.setHours(h, m, 0, 0);
    if (at.getTime() < now.getTime()) at.setDate(at.getDate() + 1);
    return at.toISOString();
  }
  if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(t)) return null;
  const ms = Date.parse(t);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** What a caller may hand in; CMD and ONLOST may be made from the new job's id. */
export type NewJob = {
  cmd: string[] | ((id: string) => string[]);
  label?: string;
  /** The follow-up, a shell line. */
  then?: string;
  /** An ISO time to wait for (parseAt). */
  at?: string | null;
  /** Let the tick start it again, once, after its runner was lost. */
  rearm?: boolean;
  /** The clean-up when the job is lost: exits 75 to be run again. */
  onLost?: string[] | ((id: string) => string[]);
  /** The caller's own, kept and printed but never acted on (newRecord). */
  kind?: string;
  about?: string;
  shown?: string[];
  data?: Record<string, unknown>;
};

/**
 * Starts a job: its record, then its detached runner; returns its id once the runner has written
 * its pid. With no AT and no REARM a running twin (`isTwin`) is given instead, `attached`, and
 * nothing starts (RISA-1443).
 */
export function startJob(job: NewJob, { env, cwd }: Place): { id: string; attached: boolean } {
  const { then = "", at = null, rearm = false, shown } = job;
  const dir = jobsDir(env, cwd);
  const id = newId(callerIdName(env, cwd), new Date());
  const made = (v: string[] | ((id: string) => string[])) => (typeof v === "function" ? v(id) : v);
  const cmd = made(job.cmd);
  const owner = callerOwner(env, cwd);
  const checkout = checkoutOf(cwd);
  const head = headOf(cwd);
  if (!at && !rearm) {
    const twin = readRecords(dir)
      .filter((r: JobRecord) => isTwin(r, { owner, checkout, cwd, cmd, then, head }))
      .find((r: JobRecord) => jobState(r, runnerAlive(r)) === "running");
    if (twin) return { id: twin.id, attached: true };
  }
  const { kind, about, data } = job;
  const label = job.label || (shown ?? cmd).join(" ").slice(0, 60);
  const onLost = job.onLost && made(job.onLost);
  const now = new Date();
  writeRecord(
    dir,
    newRecord({
      id,
      label,
      cmd,
      cwd,
      checkout,
      owner,
      now,
      then,
      at,
      rearm,
      head,
      kind,
      about,
      shown,
      data,
      onLost,
    }),
  );
  spawnRunner(dir, id, env, cwd);
  return { id, attached: false };
}

/**
 * Runs RECORD's `onLost` in its folder (else here), its id, log and jobs folder in the
 * environment, again while it exits CLEAN_AGAIN, a second apart, for CLEAN_LIMIT_MS in all;
 * the lines it printed, with one saying so when it didn't finish. None with nothing to run.
 */
function cleanUp(dir: string, record: JobRecord, env: Place["env"]): string[] {
  const [file, ...args] = record.onLost ?? [];
  if (!file) return [];
  const cwd = existsSync(record.cwd) ? record.cwd : process.cwd();
  const lines: string[] = [];
  const until = Date.now() + CLEAN_LIMIT_MS;
  for (;;) {
    const r = spawnSync(file, args, {
      cwd,
      env: { ...env, RISA_JOBS_DIR: dir, RISA_JOB_ID: record.id, RISA_JOB_LOG: logPath(dir, record.id) },
      encoding: "utf8",
      timeout: Math.max(1000, until - Date.now()),
    });
    lines.push(...`${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n").filter((l) => l.trim()));
    if (r.status === 0) return lines;
    if (r.status !== CLEAN_AGAIN || Date.now() + 1000 >= until) {
      const how = r.error?.message ?? (r.status === null ? `ended by ${r.signal}` : `exit ${r.status}`);
      return [...lines, `its clean-up didn't finish (${how})`];
    }
    sleep(1000);
  }
}

/**
 * Prints job ID's log from its start and follows it until the job ends (and its follow-up, if any);
 * returns its exit code (1 lost, TIMEOUT_EXIT once TIMEOUT ms pass, after a still-running line).
 * LOSTWORDS gives a caller's own words for what to do about a lost job; else `rerunWords`.
 */
export function waitJob(
  id: string,
  {
    env,
    cwd,
    out,
    err,
    timeout = Infinity,
    lostWords = () => null,
  }: Place & {
    out: (s: string | Uint8Array) => void;
    err: (s: string) => void;
    timeout?: number;
    lostWords?: LostWords;
  },
): number {
  const dir = jobsDir(env, cwd);
  if (!readRecord(dir, id)) throw new JobRefusal(`no job ${id} in ${dir}`);
  const poll = pollMs(env);
  const deadline = Date.now() + timeout;
  let offset = 0;
  let restarting = false;
  const buf = Buffer.alloc(64 * 1024);
  const drain = () => {
    let fd;
    try {
      fd = openSync(logPath(dir, id), "r");
    } catch {
      // fallback: no log yet
      return;
    }
    try {
      if (fstatSync(fd).size < offset) offset = 0;
      for (let n; (n = readSync(fd, buf, 0, buf.length, offset)) > 0; offset += n) out(buf.subarray(0, n));
    } finally {
      closeSync(fd);
    }
  };
  for (;;) {
    const record = readRecord(dir, id);
    const state = record ? jobState(record, runnerAlive(record)) : "lost";
    drain();
    if (state === "lost") {
      // A last look: the runner may have written its result, or its command its exit,
      // as it went (RISA-4512).
      const again = readRecord(dir, id);
      if (again && (!LIVE_STATES.includes(again.state) || typeof again.commandExit === "number")) continue;
      // A wait's lost runner is the tick's to restart: keep waiting.
      if (record?.watch && !record.watch.stopAsked) {
        if (!restarting) err(`job ${id}: its runner is gone; the dispatcher restarts it`);
        restarting = true;
        if (Date.now() >= deadline) {
          out(`job ${id} still running: risa job wait ${id} again\n`);
          return TIMEOUT_EXIT;
        }
        sleep(Math.min(poll, Math.max(1, deadline - Date.now())));
        continue;
      }
      err(
        `job ${id}: lost (its runner, pid ${record?.runnerPid ?? "?"}, is gone, its end unknown): ${lostWords(record ?? {}) ?? rerunWords(record ?? {})}; the log is ${logPath(dir, id)}`,
      );
      return 1;
    }
    restarting = false;
    if (!LIVE_STATES.includes(state)) {
      if (settledOf(record)) return waitExitOf(record, state);
      if (!runnerAlive(record)) {
        const again = readRecord(dir, id);
        if (again && settledOf(again)) continue;
        err(`job ${id}: its follow-up was cut off (the runner, pid ${record.runnerPid ?? "?"}, is gone)`);
        return waitExitOf(record, state);
      }
    }
    if (Date.now() >= deadline) {
      out(`job ${id} still running: risa job wait ${id} again\n`);
      return TIMEOUT_EXIT;
    }
    sleep(Math.min(poll, Math.max(1, deadline - Date.now())));
  }
}

/** Sends SIG to PID (a group: a negative one), quietly. */
const kill = (pid: number, sig: NodeJS.Signals) => {
  try {
    process.kill(pid, sig);
  } catch {
    // fallback: it is gone already
  }
};

/** A record's end as stopped, now. */
const stopped = (signal: string | null): Partial<OwnRecord> => ({
  state: "stopped",
  ended: new Date().toISOString(),
  exit: null,
  signal,
});

/**
 * Stops job ID: TERM to the runner (which passes it to the job's group), KILL to the group after
 * the grace; a lost job's group is signalled here and its record written. A wait goes through
 * `stopWait`. The job's `onLost` clean-up runs when it was lost, or had to be killed past the
 * grace. AFTERSIGNAL runs once after a wait's first signal (tests).
 */
export function stopJob(
  id: string,
  { env, cwd, out, afterSignal }: Place & { out: (s: string) => void; afterSignal?: () => void },
) {
  const dir = jobsDir(env, cwd);
  const record = readRecord(dir, id);
  if (!record) throw new JobRefusal(`no job ${id} in ${dir}`);
  const runner = runnerRead(record);
  const state = jobState(record, runner !== "gone");
  if (![...LIVE_STATES, "lost"].includes(state)) return out(`job ${id}: already ${state}\n`);
  const grace = killGrace(env, cwd);
  if (record.watch) return stopWait(dir, id, grace, out, { afterSignal });
  const clean = () => {
    for (const line of cleanUp(dir, record, env)) out(`job ${id}: ${line}\n`);
  };
  if (state === "lost") clean();
  if (runner === "alive" && record.runnerPid) kill(record.runnerPid, "SIGTERM");
  else if (record.pid) kill(-record.pid, "SIGTERM");
  /** The record once it has ended and its group is empty, else null. */
  const settled = () => {
    const r = readRecord(dir, id);
    return r && !LIVE_STATES.includes(r.state) && !groupLive(record.pid) ? r : null;
  };
  let killed = false;
  for (const [ms, then] of [
    [grace, "SIGKILL"],
    [2000, null],
  ] as const) {
    for (const until = Date.now() + ms; Date.now() < until; sleep(50)) {
      const r = settled();
      if (r) {
        // Its runner may have sent the KILL first, at the same grace.
        if (state !== "lost" && (killed || r.signal === "SIGKILL")) clean();
        return out(`job ${id}: ${r.state}\n`);
      }
      if (state === "lost" && !groupLive(record.pid)) break;
    }
    if (then && record.pid) {
      kill(-record.pid, then);
      killed = true;
    }
  }
  if (record.runnerPid && runnerRead(record) === "alive") kill(record.runnerPid, "SIGKILL");
  if (state !== "lost") clean();
  const r = readRecord(dir, id);
  if (r && LIVE_STATES.includes(r.state)) patchRecord(dir, id, stopped("SIGKILL"));
  out(`job ${id}: stopped\n`);
}

/** How long a wait being stopped must read quiet (no runner, no group) before `stop` ends it itself. */
const QUIET_MS = 500;

/**
 * A wait's stop (RISA-1708): stamps `watch.stopAsked`, then TERMs its runner (a lost
 * one's group). Records have no lock, so a re-arm can slip in and write over the stamp:
 * each pass rereads the record, stamps it again when the stamp is gone, and TERMs each
 * runner (else group) not yet signalled, until it reads ended with no runner or group
 * alive. Past the grace (or with nothing alive for QUIET_MS) it KILLs what is left and
 * writes it stopped itself.
 */
function stopWait(
  dir: string,
  id: string,
  grace: number,
  out: (s: string) => void,
  hooks: { afterSignal?: () => void },
) {
  const at = new Date().toISOString();
  const runners: Set<number> = new Set();
  const groups: Set<number> = new Set();
  const signalled: Set<number> = new Set();
  let hooked = false;
  let quietSince: number | null = null;
  const deadline = Date.now() + grace;
  for (;;) {
    let r = readRecord(dir, id);
    if (!r) break;
    if (!r.watch?.stopAsked) {
      r = patchRecord(dir, id, { watch: { ...r.watch, stopAsked: at } });
    }
    if (r.pid) groups.add(r.pid);
    const runner = r.runnerPid ? runnerRead(r) : "gone";
    const runnerUp = runner !== "gone";
    if (runner === "alive") runners.add(r.runnerPid);
    const groupUp = [...groups].some((g) => groupLive(g));
    if (!LIVE_STATES.includes(r.state) && !runnerUp && !groupUp) return out(`job ${id}: ${r.state}\n`);
    if (runner === "alive" && !signalled.has(r.runnerPid)) {
      signalled.add(r.runnerPid);
      kill(r.runnerPid, "SIGTERM");
    } else if (!runnerUp && r.pid && groupLive(r.pid) && !signalled.has(-r.pid)) {
      signalled.add(-r.pid);
      kill(-r.pid, "SIGTERM");
    }
    if (signalled.size && !hooked) {
      hooked = true;
      hooks.afterSignal?.();
    }
    const quiet = !runnerUp && !groupUp && !(r.runnerPid === null && runnerAlive(r));
    quietSince = quiet ? (quietSince ?? Date.now()) : null;
    if (Date.now() >= deadline || (quietSince !== null && Date.now() - quietSince >= QUIET_MS)) break;
    sleep(50);
  }
  for (const g of groups) if (groupLive(g)) kill(-g, "SIGKILL");
  for (const p of runners) kill(p, "SIGKILL");
  const r = readRecord(dir, id);
  if (r && LIVE_STATES.includes(r.state)) {
    patchRecord(dir, id, { ...stopped(null), watch: { ...r.watch, stopAsked: r.watch?.stopAsked ?? at } });
  } else if (r && !r.watch?.stopAsked) patchRecord(dir, id, { watch: { ...r.watch, stopAsked: at } });
  out(`job ${id}: stopped\n`);
}
