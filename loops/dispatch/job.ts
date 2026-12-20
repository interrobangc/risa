// Jobs: a long command that outlives the session that started it (RISA-913). This
// module alone reads and writes the records and logs, `<main checkout>/.loops/.jobs/`
// (`RISA_JOBS_DIR` moves them): `<id>.json` (written atomically: a temp file, then a
// rename) and `<id>.log`. The command runs under a runner of its own (`job.ts
// supervise <id>`, spawned detached), so a session's end, rotation or crash doesn't
// cut it off; the next session under the same owner, in the same checkout, finds it with
// `list --mine` and re-attaches with `wait`.
//
//   risa job start [--label L] [--then "<cmd>"] [--at <time>] [--rearm] -- <cmd…>
//                                          writes the record, starts the runner, prints the id;
//                                          --then runs whatever the command's exit (guard
//                                          with `[ "$RISA_JOB_EXIT" = 0 ] && <cmd>`), not
//                                          after `stop`;
//                                          --at (HH:MM today or tomorrow, an ISO time, +<n>m)
//                                          writes it waiting until then; --rearm lets `tick`
//                                          start it again, once, after its runner was lost;
//                                          a running twin (same owner, checkout, cwd and
//                                          command exactly, the same --then, no --at or
//                                          --rearm) starts nothing: it prints
//                                          `job <id> (already running: attached)` (stderr)
//                                          and the twin's id (RISA-1443)
//   risa job run [--label L] [--then "<cmd>"] [--at <time>] [--rearm] [--timeout S] -- <cmd…>
//                                          start, then wait (for run_in_background): prints
//                                          `job <id>` first on stdout (and stderr, as
//                                          before), then the log; on a running twin, waits
//                                          on it as `wait <id>` does; --then as start's;
//                                          --timeout as `wait`'s: past S seconds the
//                                          still-running line, exit 75, the job runs on
//   risa job wait <id> [--timeout S]       prints the log from its start and follows it until
//                                          the job ends (and its follow-up, if any); exits with
//                                          its code (a signal: 128 + its number), 1 on a lost
//                                          job (and a failed one with no code above 0), 75 on
//                                          the timeout
//   risa job list [--mine] [--all] [--json [--tail <n>]] [--id <id>…]
//                                          id, state, age, checkout, label: running,
//                                          waiting and lost jobs, then a count of the ended
//                                          ones hidden (--all: every one, ended included);
//                                          --mine: the caller's owner's, started in the
//                                          caller's checkout; --json the same records;
//                                          --id (repeatable): only those jobs, ended ones
//                                          too, each record read alone (RISA-2159);
//                                          --tail N (with --json, N a positive integer, else
//                                          exit 2): each record gains `tail`, its log's last
//                                          N lines, ANSI escapes stripped, read from the end
//                                          ([] with no log); a waiting one carries `at`
//                                          (RISA-2369)
//   risa job show <id>                     the record's fields (the follow-up and its exit
//                                          too) and the log's last 30 lines
//   risa job stop <id>                     TERM the job's process group, KILL after
//                                          RISA_JOB_KILL_GRACE seconds (10); state stopped (a
//                                          waiting one ends before it runs anything; an agent
//                                          job's session is stopped too). A wait is stamped
//                                          `watch.stopAsked` first, and stamped and signalled
//                                          again while a re-arm slipped in under the stop
//   risa job agent [--label L] [--model M] [--role R] [--then "<cmd>"] -- "<prompt>"
//                                          (job-agent.ts) side work as a side session
//                                          (side-<id>, model default sonnet; planner, skeptic
//                                          and review roles opus; --model wins) in a terminal tab
//                                          with Remote Control, under a runner; prints the id:
//                                          wait for its result with `risa job wait <id>` (its
//                                          final message, in the log). Refused where no tab opens
//   risa job watch --for <condition> --tell <role> [--label L] [--note "<text>"] [-- <command…>]
//                                          a wait (RISA-1708, job-watch.ts declares it): a
//                                          re-arm job whose command polls the condition and
//                                          whose follow-up tells the role; runs from the main
//                                          checkout (its id named after the declarer's
//                                          worktree; a `cmd` condition runs in the declaring
//                                          worktree: poll --cwd); a live twin (same condition,
//                                          role, note and worktree) starts nothing. Prints the id, then the
//                                          line naming the wait to run in the background
//   risa job watch --stop-for <session>    stops each live wait that tells SESSION (`prd-<topic>`,
//                                          `plan-<topic>`, `backlog`); prints its line per wait
//   risa job watch --stop-from <worktree>  stops each live wait declared in WORKTREE (its
//                                          record's `checkout`, exactly); commands/rm.sh runs both
//   risa job tick [--drain <state>] [--codex-drain <state>] [--dry-run]
//                                          (job-tick.ts) re-arms a waiting job whose runner is
//                                          gone and a lost --rearm one, reports a lost one (a
//                                          lost agent job's side session stopped first); one
//                                          line an action (the dispatcher runs it each tick);
//                                          a wait is re-armed every time, never reported
//                                          lost, and told if its tell didn't run
//
// The owner is RISA_SESSION_NAME, else the worktree's name, else `main`. Slice agents
// share their orchestrator's session name, so `--mine` also needs the record's
// `checkout` (its checkout's top, a realpath; an older record's `cwd`) to be the
// caller's (RISA-1327). The id is named after the linked worktree it started in, else
// the owner, so a slice's job reads its own name, not its orchestrator's (RISA-1361).
// States:
// waiting (its runner sleeps until `at`, then sets running), running, done (exit 0),
// failed, stopped, lost (a waiting or running record whose runner's pid is gone or
// reused: alive means live with `runnerCmd` in its command line, as lease.sh guards a
// reused pid). `wait` polls every RISA_JOB_POLL_MS (1000), as a waiting runner rechecks
// its record (so a `stop` ends it).
//
// A wait (`watch`) ends `stopped` only through `stop`, which stamps it first: its runner,
// TERMed or finding its poll ended by a signal with no stamp on the record (a machine
// shutdown), writes no end and runs no follow-up, so the tick re-arms it; a runner
// starting on a stamped record writes it stopped and runs nothing; a runner no longer
// the record's (`runnerPid`, a re-arm took it over) writes nothing (RISA-1708).
//
// The follow-up (`--then`, kept as `then.cmd`): once the command ends and its result is
// written, the runner runs it with `bash -c` in the job's cwd, with RISA_JOB_ID,
// RISA_JOB_EXIT (the command's exit, as `wait` gives it) and RISA_JOB_LOG set; a line
// `--- then: <cmd>` and its output go to the log, then its exit to `then.exit`. It
// runs whatever the command's exit, a failure too (guard with
// `[ "$RISA_JOB_EXIT" = 0 ] && <cmd>`); not after `stop` (RISA-1723). The state is the
// command's alone; a stopped job runs none. Because the runner runs it, it
// happens even when the session that started the job has gone.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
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
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { constants } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startAgent, stopLostAgent, stopSide, superviseAgent } from "./job-agent.ts";
import { parseAt, tick } from "./job-tick.ts";
import { declare, live as liveWait, sameWatch, told } from "./job-watch-rules.ts";
import { loadScale, readLoad } from "./load-gate.ts";
import { gitCommonDir } from "./tick-reads.ts";
const require = createRequire(import.meta.url);
/**
 * The tooling run's record (tooling-record.mjs, which reads the config), loaded when a
 * command job starts: null where only the job modules are copied (the dispatch fixture),
 * and then nothing records; a module there that won't load throws (RISA-2432). Required,
 * not imported at the top: context.ts requires the job modules, which a top-level await
 * would refuse.
 */
const toolingRecordModule = (): typeof import("../tooling-record.mjs") | null => {
  const file = fileURLToPath(new URL("../tooling-record.mjs", import.meta.url));
  return existsSync(file) ? require(file) : null;
};

const SELF = fileURLToPath(import.meta.url);
const USAGE =
  'usage: risa job start [--label L] [--then "<cmd>"] [--at <time>] [--rearm] -- <cmd…> | run [--label L] [--then "<cmd>"] [--at <time>] [--rearm] [--timeout S] -- <cmd…> | wait <id> [--timeout S] | list [--mine] [--all] [--json [--tail <n>]] [--id <id>…] | show <id> | stop <id> | watch --for <condition> --tell <role> [--label L] [--note "<text>"] [-- <command…>] | watch --stop-for <session> | watch --stop-from <worktree> | tick [--drain <state>] [--codex-drain <state>] [--dry-run] | agent [--label L] [--model M] [--then "<cmd>"] -- "<prompt>"';
/** The states a record can read. */
export const STATES = ["waiting", "running", "done", "failed", "stopped", "lost"];
/** The states a job hasn't ended in (its runner lives, or is lost). */
const LIVE_STATES = ["waiting", "running"];
/** `wait`'s exit when its timeout passes first. */
export const TIMEOUT_EXIT = 75;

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
 * (or its pid reused) reads `lost`.
 */
export const jobState = (record: { state: string; commandExit?: number }, runnerAlive: boolean) =>
  LIVE_STATES.includes(record.state) && !runnerAlive ? endOf(record) : record.state;

/**
 * A live record's end once its runner is gone: `done` or `failed` by the exit its command
 * wrote itself (`commandExit`, the `<id>.exit` file readRecord folds in), so a runner cut
 * off with its opener's session doesn't make finished work read lost (RISA-4407); else
 * `lost`.
 */
const endOf = (record: { commandExit?: number }) =>
  typeof record.commandExit !== "number" ? "lost" : record.commandExit === 0 ? "done" : "failed";

/** A word as the shell reads it back: bare when plain, else single-quoted. */
const shellWord = (w: string) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`);

/**
 * What a lost job reruns: LANDING, whether it was a landing (`risa land` as the command
 * itself, not a word in another's args), which resumes instead; WORDS, its command
 * shell-quoted, empty with none (RISA-4407, RISA-4512).
 */
export function lostRerun(record: { cmd?: string[] }) {
  const cmd = record.cmd ?? [];
  return {
    landing: /(^|\/)risa$/.test(cmd[0] ?? "") && cmd[1] === "land",
    words: cmd.map(shellWord).join(" "),
  };
}

/** The words saying what to run for a lost job, whose work can't be told (`lostRerun`). */
export function lostNext(record: { cmd?: string[] }) {
  const { landing, words } = lostRerun(record);
  if (landing) return "risa land --resume";
  return words ? `rerun it (risa job run -- ${words})` : "rerun it";
}

/**
 * Whose job it is: the session's name, else the worktree's (CWD is the checkout's top,
 * MAIN the main checkout's), else `main`.
 */
export function ownerOf(env: Record<string, string | undefined>, cwd: string, main: string) {
  const name = env.RISA_SESSION_NAME?.trim();
  if (name) return name;
  if (cwd && main && resolve(cwd) !== resolve(main)) return basename(cwd);
  return "main";
}

/**
 * What a job's id is named after: the linked worktree's name when CWD (the checkout's
 * top) is one (not MAIN), else the owner (RISA-1361).
 */
export function idNameOf(env: Record<string, string | undefined>, cwd: string, main: string) {
  if (cwd && main && resolve(cwd) !== resolve(main)) return basename(cwd);
  return ownerOf(env, cwd, main);
}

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

/**
 * A new record, before its runner starts; THEN, a follow-up, is kept as `then.cmd`; AT
 * (an ISO time) writes it `waiting` until then; REARM lets `tick` start it again once.
 * HEAD is the checkout's commit at start (null outside a repo), so a twin is one made
 * at the same commit (RISA-1488). WATCH and TOPIC, a wait's (job-watch.ts declare), are kept.
 */
export const newRecord = ({
  id,
  label,
  cmd,
  cwd,
  owner,
  now,
  then,
  at,
  rearm,
  head = null,
  watch,
  topic,
}: {
  id: string;
  label: string;
  cmd: string[];
  cwd: string;
  owner: string;
  now: Date;
  then?: string;
  at?: string | null;
  rearm?: boolean;
  head?: string | null;
  watch?: object | null;
  topic?: string | null;
}) => ({
  id,
  kind: "command",
  label,
  cmd,
  cwd,
  owner,
  head,
  started: now.toISOString(),
  runnerPid: null,
  runnerCmd: null,
  pid: null,
  state: at ? "waiting" : "running",
  ...(at ? { at } : {}),
  ...(rearm ? { rearm: true } : {}),
  ...(then ? { then: { cmd: then } } : {}),
  ...(watch ? { watch } : {}),
  ...(topic ? { topic } : {}),
});

/**
 * Whether `wait` is done with an ended record: it has no follow-up, it was stopped (so
 * runs none), or its follow-up's exit is written.
 */
export const settledOf = (record: { state: string; then?: { cmd: string; exit?: number } }) =>
  !record.then || record.state === "stopped" || typeof record.then.exit === "number";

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

/** A short age: 42s, 5m, 3h, 2d. */
export function ageOf(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 48 * 3600) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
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
  return !settledOf(job) && runnerAlive(job);
}

// ---- the folder and its records ----------------------------------------------------

/** The main checkout of the repo CWD is in, or null outside one: one read a dispatcher tick (RISA-4427). */
export function mainCheckout(cwd: string) {
  const common = gitCommonDir(cwd);
  return common === null ? null : dirname(common);
}

/** The checkout CWD is in (its top), or null. */
function checkoutTop(cwd: string) {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** The commit CWD's checkout has checked out (`HEAD`), or null outside a repo. */
export function headOf(cwd: string) {
  const r = spawnSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** The checkout CWD is in (its top, a realpath), or null. */
export function checkoutOf(cwd: string) {
  const top = checkoutTop(cwd);
  return top ? realpathSync(top) : null;
}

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

/** The caller's owner. */
export function callerOwner(env: Record<string, string | undefined>, cwd: string) {
  const top = checkoutTop(cwd);
  const main = mainCheckout(cwd);
  return ownerOf(env, top ? realpathSync(top) : "", main ? realpathSync(main) : "");
}

/** The name the caller's job ids take. */
export function callerIdName(env: Record<string, string | undefined>, cwd: string) {
  const top = checkoutTop(cwd);
  const main = mainCheckout(cwd);
  return idNameOf(env, top ? realpathSync(top) : "", main ? realpathSync(main) : "");
}

const recordPath = (dir: string, id: string) => join(dir, `${id}.json`);
export const logPath = (dir: string, id: string) => join(dir, `${id}.log`);
/** The exit a command job's wrapper writes in its own group, outliving the runner (RISA-4407). */
export const exitPath = (dir: string, id: string) => join(dir, `${id}.exit`);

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
 * that can't start exits 127 (126 when not executable), as bash's did.
 */
const EXIT_WRAPPER = `
const { spawnSync } = require("node:child_process");
const { renameSync, writeFileSync } = require("node:fs");
const { constants } = require("node:os");
const [f, cmd, ...args] = process.argv.slice(1);
const hold = () => {};
process.on("SIGTERM", hold);
process.on("SIGINT", hold);
const r = spawnSync(cmd, args, { stdio: "inherit" });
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
 * A record as read back: the JSON `start` or a runner wrote (`newRecord`'s fields, an agent
 * job's, a wait's, the runner's own), so any other field may be there.
 */
export type JobRecord = {
  id: string;
  state: string;
  started: string;
  checkout?: string | null;
  cwd: string;
  [field: string]: any;
};

/** A record, or null when it is missing or unreadable. */
export function readRecord(dir: string, id: string) {
  let record;
  try {
    record = JSON.parse(readFileSync(recordPath(dir, id), "utf8"));
  } catch {
    return null;
  }
  if (!record || !LIVE_STATES.includes(record.state)) return record;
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

/** Writes a record atomically: a temp file in the folder, then a rename. */
export function writeRecord(dir: string, record: { id: string; [key: string]: unknown }) {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${record.id}.json.${process.pid}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(tmp, recordPath(dir, record.id));
}

/** Every record in the folder, oldest first (an agent job's `<id>.result.json` is none). */
export function readRecords(dir: string) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f: string) => f.endsWith(".json") && !f.startsWith(".") && !f.endsWith(".result.json"))
    .map((f: string) => readRecord(dir, f.slice(0, -5)))
    .filter(Boolean)
    .sort((a: JobRecord, b: JobRecord) => String(a.started).localeCompare(String(b.started)));
}

/** Whether PID is a live process. */
const live = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** Whether process group PGID has a member left. */
export const groupLive = (pgid: number | null | undefined) => Boolean(pgid && pgid > 0 && live(-pgid));

/** How long a runner has to write its pid on a quiet machine: starts took 5-18 s at loads of 14-35. */
const START_MS = 20_000;

/** How long a runner has to start, grown with the LOAD: `spawnRunner`'s wait and `runnerRead`'s grace (RISA-4395). */
export const startLimit = (load: number | null = readLoad()) => START_MS * loadScale(load);

/**
 * What can be told of a record's runner: `alive`, its pid live with `runnerCmd` in its
 * command line; `gone`, no such pid, a zombie or exiting one, or another process's;
 * `unknown`, the pid live but ps gave no command line (it couldn't start or was killed on
 * a busy machine, failed, or printed only the name in brackets, as macOS does when it
 * can't read the arguments) (RISA-2874). A record not yet given its runner (the few
 * moments `start` or a re-arm waits) is alive for `startLimit`.
 */
export function runnerRead({
  runnerPid,
  runnerCmd,
  started,
  rearmedAt,
}: {
  runnerPid?: number | null;
  runnerCmd?: string | null;
  started: string;
  rearmedAt?: string;
}): "alive" | "gone" | "unknown" {
  if (!runnerPid) return Date.now() - Date.parse(rearmedAt ?? started) < startLimit() ? "alive" : "gone";
  if (!live(runnerPid)) return "gone";
  if (!runnerCmd) return "alive";
  const r = spawnSync("ps", ["-ww", "-p", String(runnerPid), "-o", "stat=", "-o", "command="], {
    encoding: "utf8",
  });
  const [, stat = "", command = ""] = /^\s*(\S+)\s+(\S.*)$/s.exec(r.stdout ?? "") ?? [];
  // Looked at again: ps also fails for a pid that ended since the first look.
  if (r.status !== 0 || !command) return live(runnerPid) ? "unknown" : "gone";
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
const withState = (record: JobRecord): JobRecord => ({
  ...record,
  state: jobState(record, runnerAlive(record)),
});

/** Blocks for MS. */
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** A positive number from ENV's NAME, else FALLBACK. */
const numberOr = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return v && Number.isFinite(n) && n >= 0 ? n : fallback;
};

// ---- the commands -------------------------------------------------------------------

/**
 * Whether RECORD is a twin of a new job: a command job of the same owner, checkout,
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
    record.kind === "command" &&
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

/**
 * An unknown option's refusal: `--timeout` names `job run` and `job wait`, the
 * subcommands that take it (RISA-1466); any other gives the usage.
 */
export function unknownOption(option: string, usage: string) {
  if (option === "--timeout")
    return `unknown option --timeout: --timeout belongs to job run and job wait <id>`;
  return `unknown option ${option}; ${usage}`;
}

/**
 * `start`: the record, the detached runner; returns the id once the runner has
 * written its pid (`attached`: a running twin's id instead, nothing started).
 */
export function startOrAttach(
  args: string[],
  env: Record<string, string | undefined>,
  cwd: string,
): { id: string; attached: boolean } {
  let label = "";
  let then = "";
  let at: string | null = null;
  let rearm = false;
  let i = 0;
  for (; i < args.length && args[i] !== "--"; i++) {
    if (args[i] === "--label" && i + 1 < args.length) label = args[++i];
    else if (args[i] === "--then" && i + 1 < args.length) then = args[++i];
    else if (args[i] === "--at" && i + 1 < args.length) {
      const text = args[++i];
      at = parseAt(text, new Date());
      if (!at) throw new JobRefusal(`--at ${text}: give HH:MM, an ISO time or +<n>m`);
    } else if (args[i] === "--rearm") rearm = true;
    else throw new JobRefusal(unknownOption(args[i], USAGE));
  }
  const cmd = args.slice(i + 1);
  if (i >= args.length || !cmd.length) throw new JobRefusal(`give a command after --; ${USAGE}`);
  const dir = jobsDir(env, cwd);
  const owner = callerOwner(env, cwd);
  const checkout = checkoutOf(cwd);
  const head = headOf(cwd);
  if (!at && !rearm) {
    const twin = readRecords(dir)
      .filter((r: JobRecord) => isTwin(r, { owner, checkout, cwd, cmd, then, head }))
      .find((r: JobRecord) => jobState(r, runnerAlive(r)) === "running");
    if (twin) return { id: twin.id, attached: true };
  }
  const id = newId(callerIdName(env, cwd), new Date());
  writeRecord(dir, {
    ...newRecord({
      id,
      label: label || cmd.join(" ").slice(0, 60),
      cmd,
      cwd,
      owner,
      now: new Date(),
      then,
      at,
      rearm,
      head,
    }),
    checkout,
  });
  spawnRunner(dir, id, env, cwd);
  return { id, attached: false };
}

/** The branch CWD's checkout has checked out, or null (detached, outside a repo). */
function branchOf(cwd: string) {
  const r = spawnSync("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

/**
 * `watch`: a wait (job-watch.ts `declare`). Attaches to a live twin (`sameWatch`: same
 * condition, role and note, also one whose runner is lost), else writes the record (its
 * id, owner and checkout the declarer's, as `start`'s; its `cwd` the main checkout) and
 * starts its runner there, so removing the declarer's worktree leaves the wait running.
 */
export function startWatch(
  args: string[],
  env: Record<string, string | undefined>,
  cwd: string,
): { id: string; attached: boolean } {
  const top = mainCheckout(cwd);
  if (!top) throw new JobRefusal("job watch: not in a git repo");
  const main = realpathSync(top);
  const head = headOf(cwd);
  const checkout = checkoutOf(cwd);
  const d = declare(args, { main, checkout, branch: branchOf(cwd), head });
  const dir = jobsDir(env, cwd);
  const twin = readRecords(dir).find((r: JobRecord) => sameWatch(r, jobState(r, runnerAlive(r)), d));
  if (twin) return { id: twin.id, attached: true };
  const id = newId(callerIdName(env, cwd), new Date());
  writeRecord(dir, {
    ...newRecord({
      id,
      label: d.label,
      cmd: d.cmd,
      cwd: d.cwd,
      owner: callerOwner(env, cwd),
      now: new Date(),
      then: d.then,
      rearm: d.rearm,
      head,
      watch: d.watch,
      topic: d.topic ?? null,
    }),
    checkout,
  });
  spawnRunner(dir, id, env, d.cwd);
  return { id, attached: false };
}

/** `start` without the attach flag: the id. */
export const start = (args: string[], env: Record<string, string | undefined>, cwd: string) =>
  startOrAttach(args, env, cwd).id;

/** The line naming an attached twin. */
const attachedLine = (id: string) => `job ${id} (already running: attached)`;

/** How often `spawnRunner` asks ps whether the runner it waits for has exited. */
const EXIT_LOOK_MS = 250;

/**
 * Spawns the detached runner for a record whose `runnerPid` is unset; returns once the
 * runner has written its pid, and a running one its command's too (start's, and
 * tick's re-arm). Refuses past LIMIT (`startLimit`, read again at each look as
 * `runnerRead` does) when the runner hasn't written its start, or as soon as it has
 * exited. A refused runner never runs the command (RISA-4649): the refusal is written
 * under the start's claim, then that runner is killed. A runner that wrote its start by
 * the limit, or holds the claim to write it, has started.
 */
export function spawnRunner(
  dir: string,
  id: string,
  env: Record<string, string | undefined>,
  cwd: string,
  limit: () => number = startLimit,
) {
  const runner = spawn(process.execPath, [SELF, "supervise", id], {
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
    if (Date.now() - from < limit() || !claimStart(dir, id, pid)) continue;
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
  const ended = { state: "stopped", ended: new Date().toISOString(), exit: null, signal: null };
  writeRecord(dir, {
    ...r,
    ...(runnerPid ? { runnerPid, runnerCmd: runnerCmdOf(id) } : {}),
    ...(r.rearmedAt ? {} : ended),
  });
}

/**
 * The runner's start, written on job ID's record under its claim: the record, or null when
 * the start was refused or another runner has the record (nothing is to run).
 */
function claimRecord(dir: string, id: string): JobRecord | null {
  if (!claimStart(dir, id, process.pid)) return null;
  try {
    const r = readRecord(dir, id);
    if (!r) throw new JobRefusal(`no job ${id}`);
    if (r.runnerPid || !LIVE_STATES.includes(r.state)) return null;
    const mine = { ...r, runnerPid: process.pid, runnerCmd: runnerCmdOf(id) };
    // A wait being stopped (`stop` stamped it) runs nothing, also when a re-arm started it.
    const stopped = { state: "stopped", ended: new Date().toISOString(), exit: null, signal: null };
    const record = r.watch?.stopAsked ? { ...mine, ...stopped } : mine;
    writeRecord(dir, record);
    return record;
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
export function supervise(id: string, env: Record<string, string | undefined>) {
  const dir = jobsDir(env, process.cwd());
  const first = claimRecord(dir, id);
  if (!first) return process.exit(0);
  if (first.kind === "agent") return superviseAgent(first, env);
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
      const r = readRecord(dir, id);
      writeRecord(dir, { ...r, state: "stopped", ended: new Date().toISOString(), exit: null, signal: null });
      return close();
    }
    onTerm?.();
  });
  process.on("SIGHUP", () => {});
  process.on("SIGINT", () => {});
  const poll = numberOr(env.RISA_JOB_POLL_MS, 1000);
  const due = () => {
    if (!waiting) return;
    const r = readRecord(dir, id);
    if (!r || r.state !== "waiting") return close();
    const left = Date.parse(r.at ?? "") - Date.now();
    if (left > 0) return void setTimeout(due, Math.min(poll, left));
    waiting = false;
    const running = { ...r, state: "running" };
    writeRecord(dir, running);
    onTerm = runCommand(id, env, dir, log, running, close);
  };
  if (waiting) due();
  else onTerm = runCommand(id, env, dir, log, first, close);
}

/**
 * A job's end: its RESULT written with `ended`, then its follow-up (if any, and not
 * stopped) run and its exit written, then CLOSE; returns the follow-up's pid, else null
 * (the command runner's and the agent runner's).
 */
export function finishJob(
  id: string,
  env: Record<string, string | undefined>,
  dir: string,
  log: number,
  result: object,
  close: () => void,
): number | null {
  const done = { ...readRecord(dir, id), ...result, ended: new Date().toISOString() };
  writeRecord(dir, done);
  if (!done.then?.cmd || done.state === "stopped") {
    close();
    return null;
  }
  let written = false;
  const exited = (exit: number) => {
    if (written) return;
    written = true;
    const r = readRecord(dir, id);
    writeRecord(dir, { ...r, then: { ...r.then, exit } });
    close();
  };
  writeFileSync(log, `--- then: ${done.then.cmd}\n`, { flag: "a" });
  const f = spawn("bash", ["-c", done.then.cmd], {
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
function runCommand(
  id: string,
  env: Record<string, string | undefined>,
  dir: string,
  log: number,
  record: JobRecord,
  close: () => void,
) {
  const grace = numberOr(env.RISA_JOB_KILL_GRACE, 10) * 1000;
  let stopping = false;
  let ended = false;
  let thenPid: number | undefined;
  let killer: NodeJS.Timeout | undefined;
  const end = (result: object) => {
    if (ended) return;
    ended = true;
    if (killer) clearTimeout(killer);
    thenPid = finishJob(id, env, dir, log, result, close) ?? undefined;
  };
  // The project's tooling tests (or check) as a job: their end records what they passed,
  // by the worktree's tree, for land's tooling gate (tooling-record.mjs, RISA-2374).
  // A module that won't load fails the job, named in its log (RISA-2432); the record's
  // own words go to the log too: the runner has no stderr.
  const say = (line: string) => writeFileSync(log, `${line}\n`, { flag: "a" });
  let toolingRecord: typeof import("../tooling-record.mjs") | null = null;
  try {
    toolingRecord = record.watch ? null : toolingRecordModule();
  } catch (e) {
    say(`job: loops/tooling-record.mjs didn't load: ${e instanceof Error ? e.message : e}`);
    end({ state: "failed", exit: 1, signal: null });
    return () => {};
  }
  const tooling = toolingRecord?.toolingRunStart(record.cmd, record.cwd, env, say) ?? null;
  let toolingEnded = false;
  const toolingEnd = (code: number | null) => {
    if (!tooling || toolingEnded) return;
    toolingEnded = true;
    toolingRecord?.toolingRunEnd(tooling, code, say);
  };
  let child;
  rmSync(exitPath(dir, id), { force: true });
  const [file, ...rest] = record.watch
    ? record.cmd
    : [process.execPath, "-e", EXIT_WRAPPER, exitPath(dir, id), ...record.cmd];
  try {
    child = spawn(file, rest, {
      cwd: record.cwd,
      detached: true,
      stdio: ["ignore", log, log],
      env: tooling ? { ...env, RISA_CHECK_CAPPED: tooling.capped } : env,
    });
  } catch (e) {
    toolingEnd(127);
    throw e;
  }
  child.on("error", (e: Error) => {
    say(`job: ${e.message}`);
    toolingEnd(127);
    end({ state: "failed", exit: 127, signal: null });
  });
  const pid = child.pid ?? null;
  writeRecord(dir, { ...readRecord(dir, id), pid });
  const signalGroup = (sig: NodeJS.Signals) => {
    try {
      if (pid) process.kill(-pid, sig);
    } catch {
      // the group is gone
    }
  };
  child.on("exit", (code: number | null, signal: NodeJS.Signals | null) => {
    if (stopping) signalGroup("SIGKILL");
    if (record.watch) {
      // A wait: a runner a re-arm took over, or a TERM or a signal to its poll with no
      // stop stamp (a shutdown), leaves the record running for the tick to re-arm.
      const now = readRecord(dir, id);
      const superseded = now?.runnerPid && now.runnerPid !== process.pid;
      const stamped = Boolean(now?.watch?.stopAsked);
      if (superseded || ((stopping || signal) && !stamped)) {
        ended = true;
        if (killer) clearTimeout(killer);
        return close();
      }
      if (stamped && (stopping || signal)) return end({ state: "stopped", exit: code, signal });
    }
    toolingEnd(stopping ? null : code);
    end({ state: stopping ? "stopped" : code === 0 ? "done" : "failed", exit: code, signal });
  });
  return () => {
    if (thenPid) {
      try {
        process.kill(-thenPid, "SIGTERM");
      } catch {
        // the follow-up is gone
      }
      return;
    }
    stopping = true;
    signalGroup("SIGTERM");
    killer ??= setTimeout(() => signalGroup("SIGKILL"), grace);
  };
}

/**
 * `wait`: prints the log from its start, follows it until the job ends; returns the
 * exit code (the job's, 1 lost, 75 on the timeout, after a still-running line).
 */
export function wait(
  args: string[],
  env: Record<string, string | undefined>,
  cwd: string,
  out: (s: string | Uint8Array) => void,
  err: (s: string) => void,
) {
  const id = args[0];
  if (!id || id.startsWith("-")) throw new JobRefusal(USAGE);
  let timeout = Infinity;
  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--timeout" && i + 1 < args.length) timeout = Number(args[++i]) * 1000;
    else throw new JobRefusal(`unknown option ${args[i]}; ${USAGE}`);
  }
  const dir = jobsDir(env, cwd);
  if (!readRecord(dir, id)) throw new JobRefusal(`no job ${id} in ${dir}`);
  const poll = numberOr(env.RISA_JOB_POLL_MS, 1000);
  const deadline = Date.now() + timeout;
  let offset = 0;
  let restarting = false;
  const buf = Buffer.alloc(64 * 1024);
  const drain = () => {
    let fd;
    try {
      fd = openSync(logPath(dir, id), "r");
    } catch {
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
      // A wait's lost runner is the tick's to restart (dispatch/job-tick.ts): keep waiting.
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
        `job ${id}: lost (its runner, pid ${record?.runnerPid ?? "?"}, is gone, its end unknown): ${lostNext(record ?? {})}; the log is ${logPath(dir, id)}`,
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
 * `list`: one line a job (id, state, age, checkout, label), or the records as JSON;
 * `--mine` keeps the caller's owner's jobs started in the caller's checkout. The
 * checkout reads as its folder's name, `main` for the main checkout.
 */
export function list(
  args: string[],
  env: Record<string, string | undefined>,
  cwd: string,
  out: (s: string) => void,
) {
  const flags = new Set();
  const ids: string[] = [];
  let tail: number | null = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--id" && i + 1 < args.length) ids.push(args[++i]);
    else if (a === "--tail") {
      const n = args[++i] ?? "";
      if (!/^[1-9][0-9]*$/.test(n)) throw new JobUsageError(`--tail ${n}: give a positive integer; ${USAGE}`);
      tail = Number(n);
    } else if (["--mine", "--all", "--json"].includes(a)) flags.add(a);
    else throw new JobRefusal(`unknown option ${a}; ${USAGE}`);
  }
  if (tail !== null && !flags.has("--json")) throw new JobUsageError(`--tail needs --json; ${USAGE}`);
  const dir = jobsDir(env, cwd);
  const mine = flags.has("--mine");
  const owner = mine ? callerOwner(env, cwd) : null;
  const checkout = mine ? checkoutOf(cwd) : null;
  const now = Date.now();
  // --id reads only the named records, never the whole folder (RISA-2159); a missing one is left out.
  const records = ids.length
    ? [...new Set(ids)]
        .filter((id) => /^[A-Za-z0-9._-]+$/.test(id) && !id.startsWith("."))
        .map((id) => readRecord(dir, id))
        .filter(Boolean)
    : readRecords(dir);
  const theirs = records
    .map(withState)
    .filter((j: JobRecord) => !mine || (j.owner === owner && inCheckout(j, checkout)));
  const jobs = theirs.filter((j: JobRecord) => listed(j, ids.length > 0 || flags.has("--all")));
  if (flags.has("--json")) {
    const n = tail;
    const shown =
      n === null ? jobs : jobs.map((j: JobRecord) => ({ ...j, tail: tailLines(logPath(dir, j.id), n) }));
    return out(`${JSON.stringify(shown, null, 2)}\n`);
  }
  const main = mainCheckout(cwd);
  const mainReal = main ? realpathSync(main) : null;
  for (const j of jobs) {
    const state = j.state === "waiting" ? `waiting until ${j.at}` : j.state;
    const where = j.checkout ?? j.cwd ?? "";
    const name = where && where === mainReal ? "main" : basename(where) || "?";
    const wait = j.watch ? `  (for ${j.watch.condition}, tell ${j.watch.tell})` : "";
    out(`${j.id}  ${state}  ${ageOf(now - Date.parse(j.started))}  ${name}  ${j.label}${wait}\n`);
  }
  const hidden = theirs.length - jobs.length;
  if (hidden) out(`${hidden} ended: risa job list${mine ? " --mine" : ""} --all lists them\n`);
}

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

/** `show`: the record's fields and the log's last 30 lines. */
export function show(
  args: string[],
  env: Record<string, string | undefined>,
  cwd: string,
  out: (s: string) => void,
) {
  const id = args[0];
  if (!id || args.length > 1) throw new JobRefusal(USAGE);
  const dir = jobsDir(env, cwd);
  const record = readRecord(dir, id);
  if (!record) throw new JobRefusal(`no job ${id} in ${dir}`);
  for (const [k, v] of Object.entries(withState(record))) {
    if (k === "then") {
      out(`then: ${v.cmd}\n`);
      out(
        `then.exit: ${typeof v.exit === "number" ? v.exit : record.state === "stopped" ? "none (stopped)" : "pending"}\n`,
      );
    } else if (k === "watch" && v && typeof v === "object")
      for (const [wk, wv] of Object.entries(v)) out(`watch.${wk}: ${String(wv)}\n`);
    else out(`${k}: ${Array.isArray(v) ? JSON.stringify(v) : String(v)}\n`);
  }
  const log = logPath(dir, id);
  out(`log: ${log}\n`);
  let text = "";
  try {
    text = readFileSync(log, "utf8");
  } catch {
    // no output yet
  }
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines.length) out(`----- last ${Math.min(30, lines.length)} lines\n${lines.slice(-30).join("\n")}\n`);
}

/** Sends SIG to PID (a group: a negative one), quietly. */
const kill = (pid: number, sig: NodeJS.Signals) => {
  try {
    process.kill(pid, sig);
  } catch {
    // gone
  }
};

/** A record ended `stopped` now (STAMP, a wait's stop stamp, kept). */
const stoppedRecord = (r: JobRecord, signal: string | null) => ({
  ...r,
  state: "stopped",
  ended: new Date().toISOString(),
  exit: null,
  signal,
});

/**
 * `stop`: TERM to the runner (which passes it to the job's group), KILL to the group
 * after the grace; a lost job's group is signalled here (a lost agent job's side session stopped,
 * job-agent.ts stopLostAgent) and its record written. A wait
 * goes through `stopWatch`. HOOKS.afterSignal runs once after the first signal (tests).
 */
export function stop(
  args: string[],
  env: Record<string, string | undefined>,
  cwd: string,
  out: (s: string) => void,
  hooks: { afterSignal?: () => void } = {},
) {
  const id = args[0];
  if (!id || args.length > 1) throw new JobRefusal(USAGE);
  const dir = jobsDir(env, cwd);
  const record = readRecord(dir, id);
  if (!record) throw new JobRefusal(`no job ${id} in ${dir}`);
  const runner = runnerRead(record);
  const state = jobState(record, runner !== "gone");
  if (!["waiting", "running", "lost"].includes(state)) return out(`job ${id}: already ${state}\n`);
  const grace = numberOr(env.RISA_JOB_KILL_GRACE, 10) * 1000;
  if (record.watch) return stopWatch(dir, id, grace, out, hooks);
  // A lost agent job's side session has no runner to stop it (RISA-2178).
  if (state === "lost" && record.kind === "agent")
    for (const line of stopLostAgent(record, env).stopped) out(`job ${id}: ${line}\n`);
  if (runner === "alive" && record.runnerPid) kill(record.runnerPid, "SIGTERM");
  else if (record.pid) kill(-record.pid, "SIGTERM");
  /** The record once it has ended and its group is empty, else null. */
  const settled = () => {
    const r = readRecord(dir, id);
    return r && !LIVE_STATES.includes(r.state) && !groupLive(record.pid) ? r : null;
  };
  for (const [ms, then] of [
    [grace, "SIGKILL"],
    [2000, null],
  ] as const) {
    for (const until = Date.now() + ms; Date.now() < until; sleep(50)) {
      const r = settled();
      if (r) return out(`job ${id}: ${r.state}\n`);
      if (state === "lost" && !groupLive(record.pid)) break;
    }
    if (then && record.pid) kill(-record.pid, then);
  }
  if (record.runnerPid && runnerRead(record) === "alive") kill(record.runnerPid, "SIGKILL");
  const r = readRecord(dir, id);
  if (r && LIVE_STATES.includes(r.state)) writeRecord(dir, stoppedRecord(r, "SIGKILL"));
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
function stopWatch(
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
      r = { ...r, watch: { ...r.watch, stopAsked: at } };
      writeRecord(dir, r);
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
    writeRecord(
      dir,
      stoppedRecord({ ...r, watch: { ...r.watch, stopAsked: r.watch?.stopAsked ?? at } }, null),
    );
  } else if (r && !r.watch?.stopAsked) writeRecord(dir, { ...r, watch: { ...r.watch, stopAsked: at } });
  out(`job ${id}: stopped\n`);
}

/**
 * `watch --stop-for <session>` / `--stop-from <worktree>`: stops each live wait that
 * tells SESSION (job-watch `told`), or whose record's `checkout` is WORKTREE exactly (a
 * realpath when it exists); `stop` prints a line for each.
 */
export function stopWatches(
  args: string[],
  env: Record<string, string | undefined>,
  cwd: string,
  out: (s: string) => void,
) {
  const [flag, value] = args;
  if (!value || args.length > 2) throw new JobRefusal(USAGE);
  const dir = jobsDir(env, cwd);
  const stateOf = (r: JobRecord) => jobState(r, runnerAlive(r));
  const records = readRecords(dir);
  let picked;
  if (flag === "--stop-for") picked = told(records, value, stateOf);
  else {
    let where = resolve(cwd, value);
    try {
      where = realpathSync(where);
    } catch {
      // gone already: its path as given
    }
    picked = records.filter((r: JobRecord) => r.watch && r.checkout === where && liveWait(r, stateOf(r)));
  }
  for (const r of picked) stop([r.id], env, cwd, out);
}

/**
 * `run`'s `--timeout S` (before `--`), taken out for the wait it runs; the rest go to
 * `startOrAttach`, which refuses it for `start`.
 */
export function runTimeout(args: string[]): { rest: string[]; timeout: string | null } {
  let timeout: string | null = null;
  const rest = [];
  let i = 0;
  for (; i < args.length && args[i] !== "--"; i++) {
    if (args[i] === "--timeout" && i + 1 < args.length) {
      timeout = args[++i];
      if (!(Number(timeout) > 0)) throw new JobRefusal(`--timeout ${timeout}: give seconds, above 0`);
    } else if (["--label", "--then", "--at"].includes(args[i]) && i + 1 < args.length)
      rest.push(args[i], args[++i]);
    else rest.push(args[i]);
  }
  return { rest: [...rest, ...args.slice(i)], timeout };
}

/** Whether the caller keeps the one wait (sessions/wait-words.ts); never where only the job modules are copied. */
function oneWait(env: Record<string, string | undefined>, cwd: string): boolean {
  const file = fileURLToPath(new URL("../sessions/wait-words.ts", import.meta.url));
  if (!existsSync(file)) return false;
  return (require(file) as typeof import("../sessions/wait-words.ts")).keepsOneWait(env, cwd);
}

/** The CLI: returns the exit code (wait's own; else 0). */
export function job(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
  cwd: string = process.cwd(),
) {
  const out = (s: string | Uint8Array) => process.stdout.write(s);
  const err = (s: string) => console.error(s);
  const [sub, ...args] = argv;
  switch (sub) {
    case "start": {
      const { id, attached } = startOrAttach(args, env, cwd);
      if (attached) err(attachedLine(id));
      out(`${id}\n`);
      if (oneWait(env, cwd)) err("run `risa wait any` in the background");
      return 0;
    }
    case "agent":
      out(`${startAgent(args, env, cwd)}\n`);
      return 0;
    case "run": {
      const { rest, timeout } = runTimeout(args);
      const { id, attached } = startOrAttach(rest, env, cwd);
      // The id first on stdout too, before the wait's log: a caller keeping only stdout
      // (`| tail`, a task's output) can `wait` on it at once (RISA-1629, RISA-1616).
      out(`job ${id}\n`);
      err(attached ? attachedLine(id) : `job ${id}`);
      return wait(timeout === null ? [id] : [id, "--timeout", timeout], env, cwd, out, err);
    }
    case "watch": {
      if (args[0] === "--stop-for" || args[0] === "--stop-from") {
        stopWatches(args, env, cwd, out);
        return 0;
      }
      const { id, attached } = startWatch(args, env, cwd);
      if (attached) err(attachedLine(id));
      out(`${id}\nrun \`risa ${oneWait(env, cwd) ? "wait any" : `job wait ${id}`}\` in the background\n`);
      return 0;
    }
    case "wait":
      return wait(args, env, cwd, out, err);
    case "list":
      list(args, env, cwd, out);
      return 0;
    case "show":
      show(args, env, cwd, out);
      return 0;
    case "stop": {
      const was = args[0] ? readRecord(jobsDir(env, cwd), args[0]) : null;
      const live = was && ["waiting", "running"].includes(jobState(was, runnerAlive(was)));
      stop(args, env, cwd, out);
      // An agent job's runner stops its side session as it ends; one it couldn't (killed
      // past the grace) is stopped here, whatever its stage. A lost one's `stop` did.
      const r = args[0] ? readRecord(jobsDir(env, cwd), args[0]) : null;
      if (live && r?.kind === "agent" && r.session)
        for (const line of stopSide(r, env)) out(`job ${r.id}: ${line}\n`);
      return 0;
    }
    case "tick":
      return tick(args, env, cwd, out);
    default:
      throw new JobRefusal(sub ? `unknown subcommand ${sub}; ${USAGE}` : USAGE);
  }
}

// ---- CLI ---------------------------------------------------------------------

const isMain = () => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(SELF);
  } catch {
    return false;
  }
};

if (isMain()) {
  const argv = process.argv.slice(2);
  try {
    if (argv[0] === "supervise" && argv[1]) supervise(argv[1], process.env);
    else {
      const code = job(argv);
      process.stdout.write("", () => process.exit(code));
    }
  } catch (e) {
    if (!(e instanceof JobRefusal)) throw e;
    console.error(`job: ${e.message}`);
    process.exit(e instanceof JobUsageError ? e.exitCode : 1);
  }
}
