// Starting, waiting on and stopping a job (RISA-4773), for callers in this process; command.ts gives
// the same to a shell. runner.ts runs the command.
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync } from "node:fs";
import { cleanUp } from "./clean-up.ts";
import { callerIdName, callerOwner, checkoutOf, headCommit } from "../shared/checkout.ts";
import { rerunWords } from "../shared/rerun-words.ts";
import {
  JOB_BEGUN,
  JobRefusal,
  LIVE_STATES,
  begunPath,
  groupLive,
  isTwin,
  jobFolder,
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
  sleep,
  settledOf,
  tailLines,
  waitExitOf,
  writeRecord,
} from "./record.ts";
import type { JobRecord, OwnRecord } from "./record.ts";
import { beginLimit, kill, killGrace, pollMs, spawnRunner, stopped } from "./runner.ts";
import { stopWait } from "./waits.ts";

/** Where a call is made from. */
export type Place = { env: Record<string, string | undefined>; cwd: string };
/** What to do about a lost job, in its caller's words; null: jobs' own. */
export type LostWords = (record: { cmd?: string[]; shown?: string[] }) => string | null;

/** `waitJob`'s exit when its timeout passes first. */
export const TIMEOUT_EXIT = 75;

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
  /**
   * The command says itself when it has begun, by writing the file JOB_BEGUN names in its environment: the
   * start returns then, not before, and throws if the command failed first. Not with AT, whose start is later;
   * never with REARM, which would start it again on whatever is there by then.
   */
  begins?: boolean;
  /** How long (ms) the caller waits for that: past it the start returns all the same, `late`. */
  within?: number;
  /** Told as a start with BEGINS starts to wait. */
  onBegin?: () => void;
};

/** The log's last lines a start that failed before it began is refused with. */
const REFUSAL_LINES = 30;

/**
 * True once job ID's command has said it began, or ended well without; false once WITHIN ms pass first.
 * Throws where it ended otherwise, or hasn't begun at beginLimit: it is then stopped, where it is this call's OWN.
 */
function untilBegun(dir: string, id: string, { env, cwd }: Place, own: boolean, within = Infinity): boolean {
  const began = () => existsSync(begunPath(dir, id));
  const refusal = (what: string) => {
    const said = tailLines(logPath(dir, id), REFUSAL_LINES).join("\n");
    return new JobRefusal(`job ${id}: ${what}${said ? `:\n${said}` : ""}`);
  };
  const [from, limit] = [Date.now(), beginLimit(env)];
  for (const poll = Math.min(pollMs(env), 200); !began(); sleep(poll)) {
    const record = readRecord(dir, id);
    const state = record ? jobState(record) : "lost";
    if (state === "done") return true;
    // A last look: it may have begun, or its end been written, as its runner went (RISA-5513).
    if (began()) continue;
    if (state === "lost") {
      const again = readRecord(dir, id);
      if (again && jobState(again) !== "lost") continue;
    }
    if (LIVE_STATES.includes(state)) {
      const waited = Date.now() - from;
      if (waited >= limit) {
        if (own) stopJob(id, { env, cwd, out: () => {} });
        throw refusal(`not begun after ${limit / 1000} s${own ? ", so stopped" : ""}`);
      }
      if (waited >= within) return false;
      continue;
    }
    // Its command outlives a lost runner: ended, so that what was refused doesn't go on unseen.
    if (state === "lost") stopJob(id, { env, cwd, out: () => {} });
    throw refusal(`${state} before it began`);
  }
  return true;
}

/**
 * Starts a job: its record, then its detached runner; returns its id once the runner has written
 * its pid. With no AT and no REARM a running twin (`isTwin`) is given instead, `attached`, and
 * nothing starts (RISA-1443). `late`: its command hadn't begun WITHIN the time given.
 */
export function startJob(job: NewJob, { env, cwd }: Place): { id: string; attached: boolean; late?: true } {
  const { then = "", at = null, rearm = false, shown, onBegin, within } = job;
  if (job.begins && rearm)
    throw new JobRefusal("--rearm: this command holds what it finds as it begins, so run it again yourself");
  const begins = job.begins && !at;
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
      .find((r: JobRecord) => jobState(r) === "running");
    if (twin) {
      // One an older release started has no folder to say so in.
      const waits = begins && existsSync(jobFolder(dir, twin.id));
      const late = waits && !untilBegun(dir, twin.id, { env, cwd }, false, within);
      return { id: twin.id, attached: true, ...(late && { late }) };
    }
  }
  const { kind, about } = job;
  const data = job.data && made(job.data);
  const label = job.label || (shown ?? cmd).join(" ").slice(0, 60);
  const onLost = job.onLost && made(job.onLost);
  const now = new Date();
  // Before its record: a twin that finds the record looks for the folder.
  if (begins) mkdirSync(jobFolder(dir, id), { recursive: true });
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
  spawnRunner(dir, id, begins ? { ...env, [JOB_BEGUN]: begunPath(dir, id) } : env, cwd);
  if (begins) {
    onBegin?.();
    if (!untilBegun(dir, id, { env, cwd }, true, within)) return { id, attached: false, late: true };
  }
  return { id, attached: false };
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
    onTimeout = () => {},
  }: Place & {
    out: (s: string | Uint8Array) => void;
    err: (s: string) => void;
    timeout?: number;
    lostWords?: LostWords;
    /** Told when TIMEOUT passed first: the exit is then the wait's own, not the job's (which may be 75 too). */
    onTimeout?: () => void;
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
  /** The exit of the ended job; a failed one's is the last line said too, as a pipe after the wait (`| tail`) hides it (RISA-4736). */
  const ended = (...of: Parameters<typeof waitExitOf>): number => {
    const code = waitExitOf(...of);
    if (code) err(`job ${id}: ${of[1]}, exit ${code}`);
    return code;
  };
  for (;;) {
    const record = readRecord(dir, id);
    const state = record ? jobState(record) : "lost";
    drain();
    if (!record || state === "lost") {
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
          onTimeout();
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
      if (settledOf(record)) return ended(record, state);
      if (!runnerAlive(record)) {
        const again = readRecord(dir, id);
        if (again && settledOf(again)) continue;
        err(`job ${id}: its follow-up was cut off (the runner, pid ${record.runnerPid ?? "?"}, is gone)`);
        return ended(record, state);
      }
    }
    if (Date.now() >= deadline) {
      out(`job ${id} still running: risa job wait ${id} again\n`);
      onTimeout();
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
