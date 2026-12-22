// Starting, waiting on and stopping a job (RISA-4773), for callers in this process; command.ts gives
// the same to a shell. runner.ts runs the command.
//
// `onLost`, a command the caller hands in, cleans up what a job leaves when its runner can't: run
// here when a stopped job was lost, or was killed past the grace, and by the tick for a lost one.
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";
import { callerIdName, callerOwner, checkoutOf, headCommit } from "../shared/checkout.ts";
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
import { kill, killGrace, pollMs, sleep, spawnRunner, stopped } from "./runner.ts";
import { stopWait } from "./waits.ts";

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

/** What a caller may hand in; CMD, ONLOST and DATA may be made from the new job's id. */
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
  data?: Record<string, unknown> | ((id: string) => Record<string, unknown>);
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
  const made = <T extends object>(v: T | ((id: string) => T)): T => (typeof v === "function" ? v(id) : v);
  const cmd = made(job.cmd);
  const owner = callerOwner(env, cwd);
  const checkout = checkoutOf(cwd);
  const head = headCommit(cwd);
  if (!at && !rearm) {
    const twin = readRecords(dir)
      .filter((r: JobRecord) => isTwin(r, { owner, checkout, cwd, cmd, then, head }))
      .find((r: JobRecord) => jobState(r, runnerAlive(r)) === "running");
    if (twin) return { id: twin.id, attached: true };
  }
  const { kind, about } = job;
  const data = job.data && made(job.data);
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
 * One run of RECORD's `onLost` in its folder (else here), its id, log and jobs folder in the
 * environment, for LIMITMS at most: the lines it printed, with one saying so when it failed, and
 * whether it asks to be run AGAIN. Nothing to run is done, with no line.
 */
export function cleanOnce(dir: string, record: JobRecord, env: Place["env"], limitMs = CLEAN_LIMIT_MS) {
  const [file, ...args] = record.onLost ?? [];
  if (!file) return { lines: [], again: false };
  const r = spawnSync(file, args, {
    cwd: existsSync(record.cwd) ? record.cwd : process.cwd(),
    env: { ...env, RISA_JOBS_DIR: dir, RISA_JOB_ID: record.id, RISA_JOB_LOG: logPath(dir, record.id) },
    encoding: "utf8",
    timeout: limitMs,
  });
  const lines = `${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n").filter((l) => l.trim());
  const again = r.status === CLEAN_AGAIN;
  if (r.status !== 0 && !again) {
    const how = r.error?.message ?? (r.status === null ? `ended by ${r.signal}` : `exit ${r.status}`);
    lines.push(`its clean-up didn't finish (${how})`);
  }
  return { lines, again };
}

/** `cleanOnce` again while it asks for it, a second apart, for CLEAN_LIMIT_MS in all; every line. */
function cleanUp(dir: string, record: JobRecord, env: Place["env"]): string[] {
  const lines: string[] = [];
  const until = Date.now() + CLEAN_LIMIT_MS;
  for (;;) {
    const ran = cleanOnce(dir, record, env, Math.max(1000, until - Date.now()));
    lines.push(...ran.lines);
    if (!ran.again) return lines;
    if (Date.now() + 1000 >= until) return [...lines, `its clean-up didn't finish (exit ${CLEAN_AGAIN})`];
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
