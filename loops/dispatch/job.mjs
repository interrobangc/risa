// Jobs: a long command that outlives the session that started it (RISA-913). This
// module alone reads and writes the records and logs, `<main checkout>/.loops/.jobs/`
// (`RISA_JOBS_DIR` moves them): `<id>.json` (written atomically: a temp file, then a
// rename) and `<id>.log`. The command runs under a runner of its own (`job.mjs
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
//                                          job, 75 on the timeout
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
//                                          (job-agent.mjs) side work as a side session
//                                          (side-<id>, model default opus) in a terminal tab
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
//                                          `risa job wait <id>` line to run in the background
//   risa job watch --stop-for <session>    stops each live wait that tells SESSION (`prd-<topic>`,
//                                          `plan-<topic>`, `backlog`); prints its line per wait
//   risa job watch --stop-from <worktree>  stops each live wait declared in WORKTREE (its
//                                          record's `checkout`, exactly); commands/rm.sh runs both
//   risa job tick [--drain <state>] [--dry-run]
//                                          (job-tick.mjs) re-arms a waiting job whose runner is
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
  writeFileSync,
} from "node:fs";
import { constants } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startAgent, stopLostAgent, stopSide, superviseAgent } from "./job-agent.mjs";
import { parseAt, tick } from "./job-tick.mjs";
import { declare, live as liveWait, sameWatch, told } from "./job-watch-rules.mjs";
const require = createRequire(import.meta.url);
/**
 * The tooling run's record (tooling-record.mjs, which reads the config), loaded when a
 * command job starts: null where only the job modules are copied (the dispatch fixture),
 * and then nothing records; a module there that won't load throws (RISA-2432). Required,
 * not imported at the top: context.mjs requires the job modules, which a top-level await
 * would refuse.
 * @returns {typeof import("../tooling-record.mjs") | null}
 */
const toolingRecordModule = () => {
  const file = fileURLToPath(new URL("../tooling-record.mjs", import.meta.url));
  return existsSync(file) ? require(file) : null;
};

const SELF = fileURLToPath(import.meta.url);
const USAGE =
  'usage: risa job start [--label L] [--then "<cmd>"] [--at <time>] [--rearm] -- <cmd…> | run [--label L] [--then "<cmd>"] [--at <time>] [--rearm] [--timeout S] -- <cmd…> | wait <id> [--timeout S] | list [--mine] [--all] [--json [--tail <n>]] [--id <id>…] | show <id> | stop <id> | watch --for <condition> --tell <role> [--label L] [--note "<text>"] [-- <command…>] | watch --stop-for <session> | watch --stop-from <worktree> | tick [--drain <state>] [--dry-run] | agent [--label L] [--model M] [--then "<cmd>"] -- "<prompt>"';
/** The states a record can read. */
export const STATES = ["waiting", "running", "done", "failed", "stopped", "lost"];
/** The states a job hasn't ended in (its runner lives, or is lost). */
const LIVE_STATES = ["waiting", "running"];
/** `wait`'s exit when its timeout passes first. */
export const TIMEOUT_EXIT = 75;

/** A command this module refuses (usage, an unknown id): one line, exit 1. */
export class JobRefusal extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "JobRefusal";
  }
}

/** A usage error (a bad option value): one line, exit 2. */
export class JobUsageError extends JobRefusal {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "JobUsageError";
    this.exitCode = 2;
  }
}

// ---- pure ----------------------------------------------------------------------

/**
 * A record's state: its own, except a `waiting` or `running` one whose runner is gone
 * (or its pid reused) reads `lost`.
 * @param {{ state: string }} record @param {boolean} runnerAlive
 */
export const jobState = (record, runnerAlive) =>
  LIVE_STATES.includes(record.state) && !runnerAlive ? "lost" : record.state;

/**
 * Whose job it is: the session's name, else the worktree's (CWD is the checkout's top,
 * MAIN the main checkout's), else `main`.
 * @param {Record<string, string | undefined>} env @param {string} cwd @param {string} main
 */
export function ownerOf(env, cwd, main) {
  const name = env.RISA_SESSION_NAME?.trim();
  if (name) return name;
  if (cwd && main && resolve(cwd) !== resolve(main)) return basename(cwd);
  return "main";
}

/**
 * What a job's id is named after: the linked worktree's name when CWD (the checkout's
 * top) is one (not MAIN), else the owner (RISA-1361).
 * @param {Record<string, string | undefined>} env @param {string} cwd @param {string} main
 */
export function idNameOf(env, cwd, main) {
  if (cwd && main && resolve(cwd) !== resolve(main)) return basename(cwd);
  return ownerOf(env, cwd, main);
}

/**
 * A job's id: `<name>-<yyyymmdd-hhmmss>-<4 hex>` (local time; NAME is the linked
 * worktree's, else the owner, as `idNameOf` gives it; its characters outside
 * [A-Za-z0-9._-] become `-`).
 * @param {string} owner @param {Date} now @param {string} [hex]
 */
export function newId(owner, now, hex = randomBytes(2).toString("hex")) {
  const p = (/** @type {number} */ n) => String(n).padStart(2, "0");
  const day = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}`;
  const time = `${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `${owner.replace(/[^A-Za-z0-9._-]/g, "-")}-${day}-${time}-${hex}`;
}

/**
 * A new record, before its runner starts; THEN, a follow-up, is kept as `then.cmd`; AT
 * (an ISO time) writes it `waiting` until then; REARM lets `tick` start it again once.
 * HEAD is the checkout's commit at start (null outside a repo), so a twin is one made
 * at the same commit (RISA-1488). WATCH and TOPIC, a wait's (job-watch.ts declare), are kept.
 * @param {{ id: string, label: string, cmd: string[], cwd: string, owner: string, now: Date, then?: string, at?: string | null, rearm?: boolean, head?: string | null, watch?: object | null, topic?: string | null }} o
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
 * @param {{ state: string, then?: { cmd: string, exit?: number } }} record
 */
export const settledOf = (record) =>
  !record.then || record.state === "stopped" || typeof record.then.exit === "number";

/** What the runner's command line holds (a reused pid's won't). @param {string} id */
export const runnerCmdOf = (id) => `job.mjs supervise ${id}`;

/**
 * The exit `wait` gives for an ended record: its code, else 128 + its signal's number,
 * else 1.
 * @param {{ exit?: number | null, signal?: string | null }} record
 */
export function exitOf(record) {
  if (typeof record.exit === "number") return record.exit;
  const n = record.signal ? constants.signals[/** @type {NodeJS.Signals} */ (record.signal)] : undefined;
  return n ? 128 + n : 1;
}

/** A short age: 42s, 5m, 3h, 2d. @param {number} ms */
export function ageOf(ms) {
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
 * @param {Parameters<typeof settledOf>[0] & Parameters<typeof runnerAlive>[0] & { state: string }} job @param {boolean} all
 */
export function listed(job, all) {
  if (all || [...LIVE_STATES, "lost"].includes(job.state)) return true;
  return !settledOf(job) && runnerAlive(job);
}

// ---- the folder and its records ----------------------------------------------------

/** The main checkout of the repo CWD is in, or null outside one. @param {string} cwd */
export function mainCheckout(cwd) {
  const r = spawnSync("git", ["rev-parse", "--git-common-dir"], { cwd, encoding: "utf8" });
  if (r.status !== 0) return null;
  const common = r.stdout.trim();
  return dirname(isAbsolute(common) ? common : resolve(cwd, common));
}

/** The checkout CWD is in (its top), or null. @param {string} cwd */
function checkoutTop(cwd) {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** The commit CWD's checkout has checked out (`HEAD`), or null outside a repo. @param {string} cwd */
export function headOf(cwd) {
  const r = spawnSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** The checkout CWD is in (its top, a realpath), or null. @param {string} cwd */
export function checkoutOf(cwd) {
  const top = checkoutTop(cwd);
  return top ? realpathSync(top) : null;
}

/**
 * Whether a record was started in CHECKOUT: its `checkout`, else (a record from before
 * it was kept) its `cwd`, is that checkout's top.
 * @param {{ checkout?: string | null, cwd?: string }} record @param {string | null} checkout
 */
export function inCheckout(record, checkout) {
  if (!checkout) return false;
  if (record.checkout) return record.checkout === checkout;
  try {
    return Boolean(record.cwd) && realpathSync(/** @type {string} */ (record.cwd)) === checkout;
  } catch {
    return false;
  }
}

/** The records' folder: RISA_JOBS_DIR, else `<main>/.loops/.jobs`. @param {Record<string, string | undefined>} env @param {string} cwd */
export function jobsDir(env, cwd) {
  if (env.RISA_JOBS_DIR) return resolve(cwd, env.RISA_JOBS_DIR);
  const main = mainCheckout(cwd);
  if (!main) throw new JobRefusal("not in a git repo, and RISA_JOBS_DIR is unset");
  return join(main, ".loops", ".jobs");
}

/** The caller's owner. @param {Record<string, string | undefined>} env @param {string} cwd */
export function callerOwner(env, cwd) {
  const top = checkoutTop(cwd);
  const main = mainCheckout(cwd);
  return ownerOf(env, top ? realpathSync(top) : "", main ? realpathSync(main) : "");
}

/** The name the caller's job ids take. @param {Record<string, string | undefined>} env @param {string} cwd */
export function callerIdName(env, cwd) {
  const top = checkoutTop(cwd);
  const main = mainCheckout(cwd);
  return idNameOf(env, top ? realpathSync(top) : "", main ? realpathSync(main) : "");
}

const recordPath = (/** @type {string} */ dir, /** @type {string} */ id) => join(dir, `${id}.json`);
export const logPath = (/** @type {string} */ dir, /** @type {string} */ id) => join(dir, `${id}.log`);

/** A record, or null when it is missing or unreadable. @param {string} dir @param {string} id */
export function readRecord(dir, id) {
  try {
    return JSON.parse(readFileSync(recordPath(dir, id), "utf8"));
  } catch {
    return null;
  }
}

/** Writes a record atomically: a temp file in the folder, then a rename. @param {string} dir @param {{ id: string }} record */
export function writeRecord(dir, record) {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${record.id}.json.${process.pid}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(tmp, recordPath(dir, record.id));
}

/** Every record in the folder, oldest first (an agent job's `<id>.result.json` is none). @param {string} dir */
export function readRecords(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json") && !f.startsWith(".") && !f.endsWith(".result.json"))
    .map((f) => readRecord(dir, f.slice(0, -5)))
    .filter(Boolean)
    .sort((a, b) => String(a.started).localeCompare(String(b.started)));
}

/** Whether PID is a live process. @param {number} pid */
const live = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === "EPERM";
  }
};

/** Whether process group PGID has a member left. @param {number | null | undefined} pgid */
export const groupLive = (pgid) => Boolean(pgid && pgid > 0 && live(-pgid));

/**
 * What can be told of a record's runner: `alive`, its pid live with `runnerCmd` in its
 * command line; `gone`, no such pid, a zombie or exiting one, or another process's;
 * `unknown`, the pid live but ps gave no command line (it couldn't start or was killed on
 * a busy machine, failed, or printed only the name in brackets, as macOS does when it
 * can't read the arguments) (RISA-2874). A record not yet given its runner (the few
 * moments `start` waits) is alive for 10 s.
 * @param {{ runnerPid?: number | null, runnerCmd?: string | null, started: string }} record
 * @returns {"alive" | "gone" | "unknown"}
 */
export function runnerRead({ runnerPid, runnerCmd, started }) {
  if (!runnerPid) return Date.now() - Date.parse(started) < 10_000 ? "alive" : "gone";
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
 * @param {Parameters<typeof runnerRead>[0]} record
 */
export const runnerAlive = (record) => runnerRead(record) !== "gone";

/** A record with its state read. @param {any} record */
const withState = (record) => ({ ...record, state: jobState(record, runnerAlive(record)) });

/** Blocks for MS. @param {number} ms */
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** A positive number from ENV's NAME, else FALLBACK. @param {string | undefined} v @param {number} fallback */
const numberOr = (v, fallback) => {
  const n = Number(v);
  return v && Number.isFinite(n) && n >= 0 ? n : fallback;
};

// ---- the commands -------------------------------------------------------------------

/**
 * Whether RECORD is a twin of a new job: a command job of the same owner, checkout,
 * cwd and `head` commit (a record from before `head` was kept matches only a job with
 * none: RISA-1488), the same command exactly and the same follow-up, with no `at` or
 * `rearm`. Pure; the caller checks it is still running.
 * @param {any} record
 * @param {{ owner: string, checkout: string | null, cwd: string, cmd: string[], then: string, head?: string | null }} job
 */
export function isTwin(record, { owner, checkout, cwd, cmd, then, head = null }) {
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
    record.cmd.every((/** @type {string} */ a, /** @type {number} */ k) => a === cmd[k])
  );
}

/**
 * An unknown option's refusal: `--timeout` names `job run` and `job wait`, the
 * subcommands that take it (RISA-1466); any other gives the usage.
 * @param {string} option @param {string} usage
 */
export function unknownOption(option, usage) {
  if (option === "--timeout")
    return `unknown option --timeout: --timeout belongs to job run and job wait <id>`;
  return `unknown option ${option}; ${usage}`;
}

/**
 * `start`: the record, the detached runner; returns the id once the runner has
 * written its pid (`attached`: a running twin's id instead, nothing started).
 * @param {string[]} args @param {Record<string, string | undefined>} env @param {string} cwd
 * @returns {{ id: string, attached: boolean }}
 */
export function startOrAttach(args, env, cwd) {
  let label = "";
  let then = "";
  /** @type {string | null} */ let at = null;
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
      .filter((r) => isTwin(r, { owner, checkout, cwd, cmd, then, head }))
      .find((r) => jobState(r, runnerAlive(r)) === "running");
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

/** The branch CWD's checkout has checked out, or null (detached, outside a repo). @param {string} cwd */
function branchOf(cwd) {
  const r = spawnSync("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

/**
 * `watch`: a wait (job-watch.ts `declare`). Attaches to a live twin (`sameWatch`: same
 * condition, role and note, also one whose runner is lost), else writes the record (its
 * id, owner and checkout the declarer's, as `start`'s; its `cwd` the main checkout) and
 * starts its runner there, so removing the declarer's worktree leaves the wait running.
 * @param {string[]} args @param {Record<string, string | undefined>} env @param {string} cwd
 * @returns {{ id: string, attached: boolean }}
 */
export function startWatch(args, env, cwd) {
  const top = mainCheckout(cwd);
  if (!top) throw new JobRefusal("job watch: not in a git repo");
  const main = realpathSync(top);
  const head = headOf(cwd);
  const checkout = checkoutOf(cwd);
  const d = declare(args, { main, checkout, branch: branchOf(cwd), head });
  const dir = jobsDir(env, cwd);
  const twin = readRecords(dir).find((r) => sameWatch(r, jobState(r, runnerAlive(r)), d));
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

/** `start` without the attach flag: the id. @param {string[]} args @param {Record<string, string | undefined>} env @param {string} cwd */
export const start = (args, env, cwd) => startOrAttach(args, env, cwd).id;

/** The line naming an attached twin. @param {string} id */
const attachedLine = (id) => `job ${id} (already running: attached)`;

/**
 * Spawns the detached runner for a record whose `runnerPid` is unset; returns once the
 * runner has written its pid, and a running one its command's too (start's, and
 * tick's re-arm).
 * @param {string} dir @param {string} id @param {Record<string, string | undefined>} env @param {string} cwd
 */
export function spawnRunner(dir, id, env, cwd) {
  const runner = spawn(process.execPath, [SELF, "supervise", id], {
    cwd,
    detached: true,
    stdio: "ignore",
    env: { ...env, RISA_JOBS_DIR: dir },
  });
  runner.unref();
  for (const until = Date.now() + 10_000; Date.now() < until; sleep(20)) {
    const r = readRecord(dir, id);
    if (r?.runnerPid && (r.pid || r.state !== "running")) return;
  }
  throw new JobRefusal(`job ${id}: its runner didn't start within 10 s (log ${logPath(dir, id)})`);
}

/**
 * The runner: a waiting record's first sleeps until its `at` (rechecking the record, so
 * a `stop` ends it), then is set running; the command in its own process group, its
 * output appended to the log; a TERM is passed to the group (KILL after the grace); the
 * result is written on exit, then the follow-up (if any, and not stopped) runs and its
 * exit is written.
 * @param {string} id @param {Record<string, string | undefined>} env
 */
export function supervise(id, env) {
  const dir = jobsDir(env, process.cwd());
  const first = readRecord(dir, id);
  if (!first) throw new JobRefusal(`no job ${id}`);
  if (first.kind === "agent") return superviseAgent(first, env);
  const log = openSync(logPath(dir, id), "a");
  const close = () => {
    closeSync(log);
    process.exit(0);
  };
  const fresh = readRecord(dir, id) ?? first;
  const mine = { ...fresh, runnerPid: process.pid, runnerCmd: runnerCmdOf(id) };
  // A wait being stopped (`stop` stamped it) runs nothing, also when a re-arm started it.
  if (fresh.watch?.stopAsked) {
    writeFileSync(log, `--- stopped: a stop was asked before its runner started\n`, { flag: "a" });
    writeRecord(dir, {
      ...mine,
      state: "stopped",
      ended: new Date().toISOString(),
      exit: null,
      signal: null,
    });
    return close();
  }
  writeRecord(dir, mine);
  let waiting = first.state === "waiting";
  /** @type {(() => void) | null} */ let onTerm = null;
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
  else onTerm = runCommand(id, env, dir, log, mine, close);
}

/**
 * A job's end: its RESULT written with `ended`, then its follow-up (if any, and not
 * stopped) run and its exit written, then CLOSE; returns the follow-up's pid, else null
 * (the command runner's and the agent runner's).
 * @param {string} id @param {Record<string, string | undefined>} env @param {string} dir
 * @param {number} log @param {object} result @param {() => void} close
 * @returns {number | null}
 */
export function finishJob(id, env, dir, log, result, close) {
  const done = { ...readRecord(dir, id), ...result, ended: new Date().toISOString() };
  writeRecord(dir, done);
  if (!done.then?.cmd || done.state === "stopped") {
    close();
    return null;
  }
  let written = false;
  const exited = (/** @type {number} */ exit) => {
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
  f.on("error", (e) => {
    writeFileSync(log, `job: ${e.message}\n`, { flag: "a" });
    exited(127);
  });
  f.on("exit", (code, signal) => exited(exitOf({ exit: code, signal })));
  return f.pid ?? null;
}

/**
 * The runner's command, once due: returns its TERM handler.
 * @param {string} id @param {Record<string, string | undefined>} env @param {string} dir
 * @param {number} log @param {any} record @param {() => void} close
 */
function runCommand(id, env, dir, log, record, close) {
  const grace = numberOr(env.RISA_JOB_KILL_GRACE, 10) * 1000;
  let stopping = false;
  let ended = false;
  /** @type {number | undefined} */ let thenPid;
  /** @type {NodeJS.Timeout | undefined} */ let killer;
  const end = (/** @type {object} */ result) => {
    if (ended) return;
    ended = true;
    if (killer) clearTimeout(killer);
    thenPid = finishJob(id, env, dir, log, result, close) ?? undefined;
  };
  // The project's tooling tests (or check) as a job: their end records what they passed,
  // by the worktree's tree, for land's tooling gate (tooling-record.mjs, RISA-2374).
  // A module that won't load fails the job, named in its log (RISA-2432); the record's
  // own words go to the log too: the runner has no stderr.
  const say = (/** @type {string} */ line) => writeFileSync(log, `${line}\n`, { flag: "a" });
  /** @type {typeof import("../tooling-record.mjs") | null} */ let toolingRecord = null;
  try {
    toolingRecord = record.watch ? null : toolingRecordModule();
  } catch (e) {
    say(`job: loops/tooling-record.mjs didn't load: ${e instanceof Error ? e.message : e}`);
    end({ state: "failed", exit: 1, signal: null });
    return () => {};
  }
  const tooling = toolingRecord?.toolingRunStart(record.cmd, record.cwd, env, say) ?? null;
  let toolingEnded = false;
  const toolingEnd = (/** @type {number | null} */ code) => {
    if (!tooling || toolingEnded) return;
    toolingEnded = true;
    toolingRecord?.toolingRunEnd(tooling, code, say);
  };
  let child;
  try {
    child = spawn(record.cmd[0], record.cmd.slice(1), {
      cwd: record.cwd,
      detached: true,
      stdio: ["ignore", log, log],
      env: tooling ? { ...env, RISA_CHECK_CAPPED: tooling.capped } : env,
    });
  } catch (e) {
    toolingEnd(127);
    throw e;
  }
  child.on("error", (e) => {
    say(`job: ${e.message}`);
    toolingEnd(127);
    end({ state: "failed", exit: 127, signal: null });
  });
  const pid = child.pid ?? null;
  writeRecord(dir, { ...readRecord(dir, id), pid });
  const signalGroup = (/** @type {NodeJS.Signals} */ sig) => {
    try {
      if (pid) process.kill(-pid, sig);
    } catch {
      // the group is gone
    }
  };
  child.on("exit", (code, signal) => {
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
 * @param {string[]} args @param {Record<string, string | undefined>} env @param {string} cwd
 * @param {(s: string | Uint8Array) => void} out @param {(s: string) => void} err
 */
export function wait(args, env, cwd, out, err) {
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
      // A last look: the runner may have written its result as it went.
      const again = readRecord(dir, id);
      if (again && !LIVE_STATES.includes(again.state)) continue;
      // A wait's lost runner is the tick's to restart (dispatch/job-tick.mjs): keep waiting.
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
        `job ${id}: lost (its runner, pid ${record?.runnerPid ?? "?"}, is gone); the log is ${logPath(dir, id)}`,
      );
      return 1;
    }
    restarting = false;
    if (!LIVE_STATES.includes(state)) {
      if (settledOf(record)) return exitOf(record);
      if (!runnerAlive(record)) {
        const again = readRecord(dir, id);
        if (again && settledOf(again)) continue;
        err(`job ${id}: its follow-up was cut off (the runner, pid ${record.runnerPid ?? "?"}, is gone)`);
        return exitOf(record);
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
 * @param {string[]} args @param {Record<string, string | undefined>} env @param {string} cwd @param {(s: string) => void} out
 */
export function list(args, env, cwd, out) {
  const flags = new Set();
  /** @type {string[]} */
  const ids = [];
  /** @type {number | null} */
  let tail = null;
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
    .filter((j) => !mine || (j.owner === owner && inCheckout(j, checkout)));
  const jobs = theirs.filter((j) => listed(j, ids.length > 0 || flags.has("--all")));
  if (flags.has("--json")) {
    const n = tail;
    const shown = n === null ? jobs : jobs.map((j) => ({ ...j, tail: tailLines(logPath(dir, j.id), n) }));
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
 * @param {string} path @param {number} n @returns {string[]}
 */
export function tailLines(path, n) {
  let fd;
  try {
    fd = openSync(path, "r");
  } catch {
    return [];
  }
  try {
    const size = fstatSync(fd).size;
    /** @type {Buffer[]} */
    const chunks = [];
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
    return lines.slice(-n).map((l) => l.replace(ANSI, "").replace(/\r$/, ""));
  } finally {
    closeSync(fd);
  }
}

/**
 * `show`: the record's fields and the log's last 30 lines.
 * @param {string[]} args @param {Record<string, string | undefined>} env @param {string} cwd @param {(s: string) => void} out
 */
export function show(args, env, cwd, out) {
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

/** Sends SIG to PID (a group: a negative one), quietly. @param {number} pid @param {NodeJS.Signals} sig */
const kill = (pid, sig) => {
  try {
    process.kill(pid, sig);
  } catch {
    // gone
  }
};

/** A record ended `stopped` now (STAMP, a wait's stop stamp, kept). @param {any} r @param {string | null} signal */
const stoppedRecord = (r, signal) => ({
  ...r,
  state: "stopped",
  ended: new Date().toISOString(),
  exit: null,
  signal,
});

/**
 * `stop`: TERM to the runner (which passes it to the job's group), KILL to the group
 * after the grace; a lost job's group is signalled here (a lost agent job's side session stopped,
 * job-agent.mjs stopLostAgent) and its record written. A wait
 * goes through `stopWatch`. HOOKS.afterSignal runs once after the first signal (tests).
 * @param {string[]} args @param {Record<string, string | undefined>} env @param {string} cwd @param {(s: string) => void} out
 * @param {{ afterSignal?: () => void }} [hooks]
 */
export function stop(args, env, cwd, out, hooks = {}) {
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
  for (const [ms, then] of /** @type {const} */ ([
    [grace, "SIGKILL"],
    [2000, null],
  ])) {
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
 * @param {string} dir @param {string} id @param {number} grace @param {(s: string) => void} out
 * @param {{ afterSignal?: () => void }} hooks
 */
function stopWatch(dir, id, grace, out, hooks) {
  const at = new Date().toISOString();
  /** @type {Set<number>} */ const runners = new Set();
  /** @type {Set<number>} */ const groups = new Set();
  /** @type {Set<number>} */ const signalled = new Set();
  let hooked = false;
  /** @type {number | null} */ let quietSince = null;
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
 * @param {string[]} args @param {Record<string, string | undefined>} env @param {string} cwd @param {(s: string) => void} out
 */
export function stopWatches(args, env, cwd, out) {
  const [flag, value] = args;
  if (!value || args.length > 2) throw new JobRefusal(USAGE);
  const dir = jobsDir(env, cwd);
  const stateOf = (/** @type {any} */ r) => jobState(r, runnerAlive(r));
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
    picked = records.filter((r) => r.watch && r.checkout === where && liveWait(r, stateOf(r)));
  }
  for (const r of picked) stop([r.id], env, cwd, out);
}

/**
 * `run`'s `--timeout S` (before `--`), taken out for the wait it runs; the rest go to
 * `startOrAttach`, which refuses it for `start`.
 * @param {string[]} args @returns {{ rest: string[], timeout: string | null }}
 */
export function runTimeout(args) {
  /** @type {string | null} */ let timeout = null;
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

/**
 * The CLI: returns the exit code (wait's own; else 0).
 * @param {string[]} argv @param {Record<string, string | undefined>} env @param {string} cwd
 */
export function job(argv, env = process.env, cwd = process.cwd()) {
  const out = (/** @type {string | Uint8Array} */ s) => process.stdout.write(s);
  const err = (/** @type {string} */ s) => console.error(s);
  const [sub, ...args] = argv;
  switch (sub) {
    case "start": {
      const { id, attached } = startOrAttach(args, env, cwd);
      if (attached) err(attachedLine(id));
      out(`${id}\n`);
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
      out(`${id}\nrun \`risa job wait ${id}\` in the background\n`);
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
