// A job's record (RISA-4773): its type, its files, its reader and atomic writer, and what can be
// told from it: its state, its runner, its exit. The folder is `<main checkout>/.loops/.jobs/`
// (`RISA_JOBS_DIR` moves it): `<id>.json`, `<id>.log` and `<id>.exit`, and `<id>.d/`, its caller's. Other contexts read it
// through door.ts.
//
// States: waiting (its runner sleeps until `at`), running, done (exit 0), failed, stopped, lost
// (a waiting or running record whose runner's pid is gone or reused, with no exit written).
//
// No lock guards a record: a write is an atomic rename, and a writer reads it again before it acts.
//
// `kind`, `about`, `shown` and `data` are the caller's: kept and printed, never acted on.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { constants } from "node:os";
import { join, resolve } from "node:path";
import { settingOf } from "../config/setting.ts";
import { mainCheckout } from "../shared/checkout.ts";
import type { KeptFolder } from "../shared/kept-files.ts";
import { processLive } from "../shared/live.ts";
import { loadScale, readLoad } from "../shared/load.ts";

/** The states a record can read. */
export const STATES = ["waiting", "running", "done", "failed", "stopped", "lost"];
/** The states a job hasn't ended in (its runner lives, or is lost). */
export const LIVE_STATES = ["waiting", "running"];

/** A command this module refuses (usage, an unknown id): one line, exit 1. */
export class JobRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JobRefusal";
  }
}

/** A usage error (a bad option value): one line, exit 2. */
export class JobUsageError extends JobRefusal {
  exitCode: number;
  constructor(message: string) {
    super(message);
    this.name = "JobUsageError";
    this.exitCode = 2;
  }
}

// ---- pure ----------------------------------------------------------------------

/**
 * A record's state: its own, except a `waiting` or `running` one whose runner is gone
 * (or its pid reused) reads `lost`. ALIVE: whether its runner is there, looked at when not given.
 */
export function jobState(
  record: { state: string; commandExit?: number } & Partial<Parameters<typeof runnerRead>[0]>,
  alive?: boolean,
): string {
  if (!LIVE_STATES.includes(record.state)) return record.state;
  return (alive ?? runnerAlive({ started: "", ...record })) ? record.state : endOf(record);
}

/**
 * A live record's end once its runner is gone: `done` or `failed` by the exit its command
 * wrote itself (`commandExit`, the `<id>.exit` file readRecord folds in), so a runner cut
 * off with what opened it doesn't make finished work read lost (RISA-4407); else
 * `lost`.
 */
const endOf = (record: { commandExit?: number }) =>
  typeof record.commandExit !== "number" ? "lost" : record.commandExit === 0 ? "done" : "failed";

/**
 * A job's id: `<name>-<yyyymmdd-hhmmss>-<4 hex>` (local time; NAME is the linked
 * worktree's, else the owner, as `idNameOf` gives it; its characters outside
 * [A-Za-z0-9._-] become `-`).
 */
export function newId(owner: string, now: Date, hex: string = randomBytes(2).toString("hex")) {
  const p = (n: number) => String(n).padStart(2, "0");
  const day = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}`;
  const time = `${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `${owner.replace(/[^A-Za-z0-9._-]/g, "-")}-${day}-${time}-${hex}`;
}

/** A wait's own fields: its condition in its caller's words, when a stop was asked, when its lost runner's poll was ended. */
export type OwnWatch = { condition: string; stopAsked?: string; reapAt?: string };
const WATCH: Record<keyof Required<OwnWatch>, true> = { condition: true, stopAsked: true, reapAt: true };
export const OWN_WATCH_FIELDS = Object.keys(WATCH);

/**
 * The version of a record's shape, on each one written and on each `list --json` row: raised when a
 * field a reader has changes its meaning or goes.
 */
export const RECORD_FORMAT = 1;

/** A record's own fields: what jobs writes, and the caller's it only keeps and prints. The one list of them (RISA-4778). */
export type OwnRecord = {
  /** Missing on a record from before it was kept. */
  format?: number;
  id: string;
  /** The caller's word for it (`command` unless it gives one). */
  kind: string;
  label: string;
  cmd: string[];
  cwd: string;
  /** The top of the checkout it was started in, a realpath. */
  checkout?: string | null;
  owner: string;
  /** The checkout's commit at start (null outside a repo): a twin is one made at the same commit (RISA-1488). */
  head?: string | null;
  started: string;
  ended?: string;
  state: string;
  /** The ISO time a waiting one starts. */
  at?: string;
  runnerPid: number | null;
  runnerCmd: string | null;
  pid: number | null;
  exit?: number | null;
  signal?: string | null;
  /** The follow-up and its exit; a wait's failed one is run again: how often, and when that was given up. */
  then?: { cmd: string; exit?: number; tries?: number; gaveUp?: string };
  watch?: OwnWatch;
  /** The tick may start it again, once; whether and when it did. */
  rearm?: boolean;
  rearmed?: boolean;
  rearmedAt?: string;
  /**
   * When the tick took it for lost and began its clean-up, which may end the command: the exit that
   * writes is the clean-up's doing, so it is lost whatever its exit file says from then on.
   */
  lostAt?: string;
  /** Why it is lost, as first told: a tick that must tell it again says the same (RISA-4810). */
  lostWhy?: string;
  /** Someone was told of its loss or failure. */
  reported?: unknown;
  /** The caller's clean-up, run when the job is lost. */
  onLost?: string[];
  /** The caller's: the list's parentheses, the command as typed, any fields. */
  about?: string;
  shown?: string[];
  data?: Record<string, unknown>;
};

/** Every field of OwnRecord: one missing here fails the type check. */
const OWN: Record<keyof Required<OwnRecord>, true> = {
  ...{ id: true, kind: true, label: true, cmd: true, cwd: true, checkout: true, owner: true, head: true },
  ...{ started: true, ended: true, state: true, at: true, runnerPid: true, runnerCmd: true, pid: true },
  ...{ exit: true, signal: true, then: true, watch: true, rearm: true, rearmed: true, rearmedAt: true },
  ...{
    format: true,
    lostAt: true,
    lostWhy: true,
    reported: true,
    onLost: true,
    about: true,
    shown: true,
    data: true,
  },
};
export const OWN_RECORD_FIELDS = Object.keys(OWN);

/** FIELDS less those not given. */
const given = <T extends object>(fields: T): T =>
  Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as T;

/**
 * A new record, before its runner starts; THEN, a follow-up, is kept as `then.cmd`; AT
 * (an ISO time) writes it `waiting` until then; REARM lets the tick start it again once.
 */
export const newRecord = ({
  id,
  now,
  then,
  at,
  rearm,
  head = null,
  watch,
  kind = "command",
  about,
  onLost,
  ...rest
}: Pick<OwnRecord, "id" | "label" | "cmd" | "cwd" | "owner"> &
  Partial<Pick<OwnRecord, "checkout" | "head" | "kind" | "about" | "shown" | "data" | "onLost">> & {
    now: Date;
    then?: string;
    at?: string | null;
    rearm?: boolean;
    watch?: OwnRecord["watch"] | null;
  }): OwnRecord =>
  given<OwnRecord>({
    format: RECORD_FORMAT,
    id,
    kind,
    label: rest.label,
    cmd: rest.cmd,
    cwd: rest.cwd,
    checkout: rest.checkout,
    owner: rest.owner,
    head,
    started: now.toISOString(),
    runnerPid: null,
    runnerCmd: null,
    pid: null,
    state: at ? "waiting" : "running",
    at: at || undefined,
    rearm: rearm || undefined,
    then: then ? { cmd: then } : undefined,
    watch: watch ?? undefined,
    onLost,
    about: about || undefined,
    shown: rest.shown,
    data: rest.data,
  });

/**
 * Whether `wait` is done with an ended record: it has no follow-up, it was stopped (so
 * runs none), or its follow-up's exit is written.
 */
export const settledOf = (record: { state: string; then?: { cmd: string; exit?: number } }) =>
  !record.then || record.state === "stopped" || typeof record.then.exit === "number";

/**
 * Whether nothing of an ended record is left to run: it is settled, or its follow-up was cut off
 * with its runner. ALIVE: whether the runner is there, looked at when it matters and isn't given.
 */
export const followUpOver = (
  record: Parameters<typeof settledOf>[0] & Parameters<typeof runnerRead>[0],
  alive?: boolean,
) => settledOf(record) || !(alive ?? runnerAlive(record));

/** What the runner's command line holds (a reused pid's won't). */
export const runnerCmdOf = (id: string) => `job.ts supervise ${id}`;

/**
 * The exit `wait` gives for an ended record: its code, else 128 + its signal's number,
 * else 1; a `failed` one never 0 (1 then), so a background waiter never reads a red run
 * as green (RISA-4429).
 */
export const waitExitOf = (record: Parameters<typeof exitOf>[0], state: string) => {
  const code = exitOf(record);
  return state === "failed" && code === 0 ? 1 : code;
};

/**
 * The exit an ended record gives: its code, else 128 + its signal's number, else 1.
 */
export function exitOf(record: { exit?: number | null; signal?: string | null; commandExit?: number }) {
  if (typeof record.exit === "number") return record.exit;
  if (!record.signal && typeof record.commandExit === "number") return record.commandExit;
  const n = record.signal ? constants.signals[record.signal as NodeJS.Signals] : undefined;
  return n ? 128 + n : 1;
}

/**
 * Whether `list` shows a job: every one with ALL, else running, waiting and lost ones
 * (a lost one needs attention) and an ended one whose follow-up still runs (unsettled,
 * its runner alive: `wait` still blocks on it); a settled one is history (RISA-1956).
 */
export function listed(
  job: Parameters<typeof settledOf>[0] & Parameters<typeof runnerAlive>[0] & { state: string },
  all: boolean,
) {
  if (all || [...LIVE_STATES, "lost"].includes(job.state)) return true;
  return !followUpOver(job);
}

/** Whether job R is over: ended, its follow-up with it, or lost for good. */
export const jobOver = (r: JobRecord): boolean => {
  const state = jobState(r);
  if (state === "lost") return !comesBack(r);
  return !["waiting", "running"].includes(state) && followUpOver(r);
};

/**
 * Whether the tick starts R again under its id once its runner is lost (and its command's
 * group dead): a waiting job, a wait not asked to stop, or a `rearm` one not yet re-armed.
 */
export function comesBack(r: {
  state?: string;
  watch?: { stopAsked?: unknown } | null;
  rearm?: boolean;
  rearmed?: unknown;
}): boolean {
  if (r.watch) return !r.watch.stopAsked;
  return r.state === "waiting" || Boolean(r.rearm && !r.rearmed);
}

/**
 * Whether a record is a live wait: a watch record reading `running`, or `lost` (its
 * runner is gone and the tick is about to re-arm it), with no `watch.stopAsked`. STATE
 * is the record's read state (jobState). The one rule for which waits are live.
 */
export const liveWait = (record: { watch?: { stopAsked?: unknown } } | null | undefined, state: string) =>
  Boolean(record?.watch) && !record?.watch?.stopAsked && (state === "running" || state === "lost");

/**
 * Whether RECORD is a twin of a new job: one of the same owner, checkout,
 * cwd and `head` commit (a record from before `head` was kept matches only a job with
 * none: RISA-1488), the same command exactly and the same follow-up, with no `at` or
 * `rearm`. Pure; the caller checks it is still running.
 */
export function isTwin(
  record: JobRecord,
  {
    owner,
    checkout,
    cwd,
    cmd,
    then,
    head = null,
  }: {
    owner: string;
    checkout: string | null;
    cwd: string;
    cmd: string[];
    then: string;
    head?: string | null;
  },
) {
  return (
    record.owner === owner &&
    (record.checkout ?? null) === checkout &&
    (record.head ?? null) === head &&
    record.cwd === cwd &&
    !record.at &&
    !record.rearm &&
    (record.then?.cmd ?? "") === then &&
    Array.isArray(record.cmd) &&
    record.cmd.length === cmd.length &&
    record.cmd.every((a: string, k: number) => a === cmd[k])
  );
}

// ---- the folder and its records ----------------------------------------------------

/**
 * Whether a record was started in CHECKOUT: its `checkout`, else (a record from before
 * it was kept) its `cwd`, is that checkout's top.
 */
export function inCheckout(record: { checkout?: string | null; cwd?: string }, checkout: string | null) {
  if (!checkout) return false;
  if (record.checkout) return record.checkout === checkout;
  try {
    return Boolean(record.cwd) && realpathSync(record.cwd as string) === checkout;
  } catch {
    // fallback: its folder is gone, so it is no checkout's
    return false;
  }
}

/** The records' folder: RISA_JOBS_DIR, else `<main>/.loops/.jobs`. */
export function jobsDir(env: Record<string, string | undefined>, cwd: string) {
  if (env.RISA_JOBS_DIR) return resolve(cwd, env.RISA_JOBS_DIR);
  const main = mainCheckout(cwd);
  if (!main) throw new JobRefusal("not in a git repo, and RISA_JOBS_DIR is unset");
  return join(main, ".loops", ".jobs");
}

const recordPath = (dir: string, id: string) => join(dir, `${id}.json`);
export const logPath = (dir: string, id: string) => join(dir, `${id}.log`);
/** The exit a command job's wrapper writes in its own group, outliving the runner (RISA-4407). */
export const exitPath = (dir: string, id: string) => join(dir, `${id}.exit`);
/** The folder of job ID its caller may keep files in: jobs never reads it, and prunes it with the job. */
export const jobFolder = (dir: string, id: string) => join(dir, `${id}.d`);
/** Names, in the environment of a command started with `begins`, the file it writes once it has begun. */
export const JOB_BEGUN = "RISA_JOB_BEGUN";
export const begunPath = (dir: string, id: string) => join(jobFolder(dir, id), "begun");

/**
 * A record as read back: its own fields, and `commandExit`, the exit its command wrote when its
 * runner is gone. A caller's facts are under its `data`; no other field is known.
 */
export type JobRecord = OwnRecord & { commandExit?: number };

/** Record ID as its file has it, or null when it is missing or unreadable (UNREAD hears why it couldn't be read). */
function fileRecord(dir: string, id: string, unread: (why: unknown) => void): JobRecord | null {
  try {
    return JSON.parse(readFileSync(recordPath(dir, id), "utf8"));
  } catch (e) {
    // fallback: no record, as the caller is told
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") unread(e);
    return null;
  }
}

/** A record, or null when it is missing or unreadable (UNREAD hears why it couldn't be read). */
export const readRecord = (
  dir: string,
  id: string,
  unread: (why: unknown) => void = () => {},
): JobRecord | null => withExit(dir, id, fileRecord(dir, id, unread));

/** RECORD, job ID's, with the exit its command wrote when it reads live: read each time, whoever keeps the record. */
function withExit(dir: string, id: string, record: JobRecord | null): JobRecord | null {
  if (!record || !LIVE_STATES.includes(record.state) || record.lostAt) return record;
  try {
    const exit = Number.parseInt(readFileSync(exitPath(dir, id), "utf8"), 10);
    if (!Number.isInteger(exit)) return record;
    // Its end is the exit file's write, so `oldJobs` and the tidy age it from its end,
    // not its start (RISA-4512).
    const ended = record.ended ?? statSync(exitPath(dir, id)).mtime.toISOString();
    return { ...record, commandExit: exit, ended };
  } catch {
    return record;
  }
}

/** Writes a record atomically: a temp file in the folder, then a rename. */
export function writeRecord(dir: string, record: { id: string; [key: string]: unknown }) {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${record.id}.json.${process.pid}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(tmp, recordPath(dir, record.id));
}

/** Job ID's record read again and written with FIELDS over it; what was written. */
export function patchRecord(dir: string, id: string, fields: Partial<OwnRecord>): JobRecord {
  const record = { ...readRecord(dir, id), ...fields } as JobRecord;
  writeRecord(dir, record);
  return record;
}

/** Whether no folder is at PATH: nothing, or something else in its place. Throws when it can't be looked at. */
export const noFolder = (path: string): boolean => !statSync(path, { throwIfNoEntry: false })?.isDirectory();

/**
 * Every record in the folder, oldest first: a file whose `id` isn't its name (a caller's own) is none. UNREAD hears
 * the id of each file that is there and gives no record. KEPT: the caller's own reader, which opens a file again only
 * once it changed (its records are frozen).
 */
export function readRecords(
  dir: string,
  unread: (id: string) => void = () => {},
  kept?: KeptFolder<JobRecord>,
): JobRecord[] {
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir).filter((f: string) => f.endsWith(".json") && !f.startsWith("."));
  const read = (f: string) => fileRecord(dir, f.slice(0, -5), () => {});
  const records = kept ? kept(dir, files, read) : files.map(read);
  return files
    .flatMap((f: string, i: number) => {
      const id = f.slice(0, -5);
      const record = withExit(dir, id, records[i]);
      if (!record && existsSync(recordPath(dir, id))) unread(id);
      return record?.id === id ? [record] : [];
    })
    .sort((a: JobRecord, b: JobRecord) => String(a.started).localeCompare(String(b.started)));
}

/** Blocks for MS. */
export const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Whether process group PGID has a member left. */
export const groupLive = (pgid: number | null | undefined) => Boolean(pgid && pgid > 0 && processLive(-pgid));

/** The seconds a runner has to write its pid on a quiet machine (starts took 5-18 s at loads of 14-35, hence 20). */
export const startGrace = (env: Record<string, string | undefined>, cwd: string): number =>
  settingOf("jobs.startGraceSeconds", env, cwd);

/** How long (ms) a runner has to start, SECONDS grown with the LOAD: `spawnRunner`'s wait and `runnerRead`'s grace (RISA-4395). */
export const startLimit = (
  load: number | null = readLoad(),
  seconds: number = startGrace(process.env, process.cwd()),
) => seconds * 1000 * loadScale(load);

/**
 * What can be told of a record's runner: `alive`, its pid live with `runnerCmd` in its
 * command line; `gone`, no such pid, a zombie or exiting one, or another process's;
 * `unknown`, the pid live but ps gave no command line (it couldn't start or was killed on
 * a busy machine, failed, or printed only the name in brackets, as macOS does when it
 * can't read the arguments) (RISA-2874). A record not yet given its runner (the few
 * moments `start` or a re-arm waits) is alive for `startLimit`. A ps that takes over TIMEOUT ms is killed: `unknown`.
 */
export function runnerRead(
  {
    runnerPid,
    runnerCmd,
    started,
    rearmedAt,
  }: {
    runnerPid?: number | null;
    runnerCmd?: string | null;
    started: string;
    rearmedAt?: string;
  },
  timeout?: number,
): "alive" | "gone" | "unknown" {
  if (!runnerPid) return Date.now() - Date.parse(rearmedAt ?? started) < startLimit() ? "alive" : "gone";
  if (!processLive(runnerPid)) return "gone";
  if (!runnerCmd) return "alive";
  const r = spawnSync("ps", ["-ww", "-p", String(runnerPid), "-o", "stat=", "-o", "command="], {
    encoding: "utf8",
    timeout,
    killSignal: "SIGKILL",
  });
  const [, stat = "", command = ""] = /^\s*(\S+)\s+(\S.*)$/s.exec(r.stdout ?? "") ?? [];
  // Looked at again: ps also fails for a pid that ended since the first look.
  if (r.status !== 0 || !command) return processLive(runnerPid) ? "unknown" : "gone";
  if (command.includes(runnerCmd)) return "alive";
  if (/^Z|E/.test(stat)) return "gone";
  return /^\(.*\)$/.test(command.trim()) ? "unknown" : "gone";
}

/**
 * Whether a record's runner counts as alive: all but one known gone, so a ps that can't
 * answer never reads a running job as lost. A signal to the runner needs `runnerRead`'s
 * `alive` instead: an unknown pid may be another process's.
 */
export const runnerAlive = (record: Parameters<typeof runnerRead>[0]) => runnerRead(record) !== "gone";

/** A record with its state read. */
export const withState = (record: JobRecord): JobRecord => ({
  ...record,
  state: jobState(record),
});

// eslint-disable-next-line no-control-regex -- the escape codes themselves (CSI, OSC, the two-byte ones)
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
/** The bytes `tailLines` reads per step from the log's end. */
const TAIL_CHUNK = 64 * 1024;

/**
 * The last N lines of the file at PATH, ANSI escapes stripped ([] with no file or an
 * empty one). Reads from the end a chunk at a time until N line ends are in, never the
 * whole of a large log (RISA-2369).
 */
export function tailLines(path: string, n: number): string[] {
  let fd;
  try {
    fd = openSync(path, "r");
  } catch {
    // fallback: no log yet
    return [];
  }
  try {
    const size = fstatSync(fd).size;
    const chunks: Uint8Array[] = [];
    let pos = size;
    let breaks = 0;
    // n + 1 line ends: the last one may end the file, and the line before the first kept one ends too.
    while (pos > 0 && breaks <= n) {
      const len = Math.min(TAIL_CHUNK, pos);
      pos -= len;
      const buf = Buffer.alloc(len);
      readSync(fd, buf, 0, len, pos);
      chunks.unshift(buf);
      for (const b of buf) if (b === 10) breaks++;
    }
    const lines = Buffer.concat(chunks).toString("utf8").split("\n");
    if (lines.at(-1) === "") lines.pop();
    if (pos > 0) lines.shift(); // a part line where the read began
    return lines.slice(-n).map((l: string) => l.replace(ANSI, "").replace(/\r$/, ""));
  } finally {
    closeSync(fd);
  }
}
