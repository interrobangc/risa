// Waits (RISA-4773): a job that looks again and again until its check passes, then ends, its caller's
// follow-up run as any job's. A check is a time, or a command: exit 0 is met, its last line of output
// the result; anything else is not met yet. What is waited for, and who hears of it, is the caller's.
//
//   job.ts poll --at <ISO time>
//   job.ts poll [--cwd <dir>] -- <cmd…>
//       the wait's own command: checks every POLL_MS (RISA_WATCH_POLL_MS in tests), prints
//       `wait met: <result>` once met, in the wait's log for its follow-up to read, and exits 0. A check
//       still running after CHECK_LIMIT_MS is ended with its process group, and not met; one that has
//       exited is read at once, whatever it left running. Once the jobs folder (RISA_JOBS_DIR) is gone, the
//       record with it, nobody can hear of the wait: it ends, exit 1 (RISA-5870). What a check says on stderr, or why it
//       couldn't start or was ended, is logged when it changes, `check: ` before each line
//
// The record's `watch` holds the condition in the caller's words, and jobs' own stamps. A wait
// comes back however often its runner is lost. It ends `stopped` only through `stopWait`, which
// stamps it `watch.stopAsked` first, and stamps and signals it again while a re-arm slipped in
// under the stop: a poll ended by a signal with no stamp (a shutdown) stays for the tick (RISA-1708).
import { spawn } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { callerIdName, callerOwner, checkoutOf, headCommit, mainCheckout } from "../shared/checkout.ts";
import { TS_HOOK_ARGS } from "../shared/ts-hook-args.ts";
import type { Place } from "./control.ts";
import {
  JobRefusal,
  LIVE_STATES,
  groupLive,
  jobFolder,
  jobsDir,
  newId,
  newRecord,
  patchRecord,
  readRecord,
  runnerAlive,
  runnerRead,
  sleep,
  writeRecord,
} from "./record.ts";
import type { JobRecord, OwnWatch } from "./record.ts";
import { kill, spawnRunner, stopped } from "./runner.ts";

const ENTRY = fileURLToPath(new URL("./job.ts", import.meta.url));
/** How often a wait checks. */
const POLL_MS = 60_000;
/** How long one check may run. */
const CHECK_LIMIT_MS = 5 * 60_000;
/** How long an exited check's output is read on, when something it left running holds it open. */
const DRAIN_MS = 500;
/** The output of a check that is kept: its tail, this many characters. */
const OUT_CAP = 65_536;
/** How many lines of a check's stderr are logged: a crash's message is some way above its last one. */
const ERR_LINES = 20;
/** What a met wait's line in its log opens with. */
const MET = "wait met: ";

/** The result a met wait printed in its LOG, or null. */
export function resultOf(log: string): string | null {
  const line = log
    .split("\n")
    .filter((l) => l.startsWith(MET))
    .at(-1);
  return line === undefined ? null : line.slice(MET.length).trim();
}

/** What a wait checks: an ISO time, or a command in CWD (else the main checkout), which may be made from the job's folder for its caller's files. */
export type Check = { at: string } | { cmd: string[] | ((folder: string) => string[]); cwd?: string | null };

/** What a caller may hand in: the check, the condition in its own words, and what any job takes. */
export type NewWait = {
  check: Check;
  condition: string;
  /** The follow-up, a shell line. */
  then?: string;
  label: string;
  /** The caller's own, kept and printed but never acted on (newRecord). */
  about?: string;
  data?: Record<string, unknown>;
};

/**
 * Starts a wait: named, and owned, by where it is called from, but run from the main checkout, so
 * it outlives the caller's worktree. Returns its id once its runner has started.
 */
export function startWait({ check, ...wait }: NewWait, { env, cwd }: Place): string {
  const top = mainCheckout(cwd);
  if (!top) throw new JobRefusal("a wait needs a git repo to run from");
  const main = realpathSync(top);
  const dir = jobsDir(env, cwd);
  const now = new Date();
  const id = newId(callerIdName(env, cwd), now);
  const words =
    "at" in check
      ? ["--at", check.at]
      : [
          ...(check.cwd ? ["--cwd", check.cwd] : []),
          "--",
          ...(typeof check.cmd === "function" ? check.cmd(jobFolder(dir, id)) : check.cmd),
        ];
  writeRecord(
    dir,
    newRecord({
      id,
      label: wait.label,
      cmd: [process.execPath, ...TS_HOOK_ARGS, ENTRY, "poll", ...words],
      cwd: main,
      checkout: checkoutOf(cwd),
      owner: callerOwner(env, cwd),
      now,
      then: wait.then,
      rearm: true,
      head: headCommit(cwd),
      watch: { condition: wait.condition },
      about: wait.about,
      data: wait.data,
    }),
  );
  spawnRunner(dir, id, env, main);
  return id;
}

// ---- the poll ------------------------------------------------------------------

/**
 * One run of CMD in a process group of its own: its last line of output (`exit 0` with none) when it
 * exits 0, else null. LIMITMS, or calling what RUNNING is given, ends the group. A CWD that is gone
 * (a removed worktree) runs it here instead. SAID is given its stderr's last lines, or why it
 * couldn't start or was ended at the limit. It is over once CMD itself has exited: a process it
 * left running may hold its output open for good (RISA-4794).
 */
const passed = (
  cmd: string[],
  cwd: string,
  limitMs: number,
  running: (end: () => void) => void,
  said: (lines: string) => void,
): Promise<string | null> =>
  new Promise((resolve) => {
    let out = "";
    let err = "";
    let over = false;
    const child = spawn(cmd[0], cmd.slice(1), {
      cwd: existsSync(cwd) ? cwd : process.cwd(),
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const done = (result: string | null) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      running(() => {});
      child.stdout.destroy();
      child.stderr.destroy();
      const lines = err.trim().split("\n").slice(-ERR_LINES);
      if (lines[0]) said(lines.map((l) => `check: ${l}\n`).join(""));
      resolve(result);
    };
    const end = () => {
      if (child.pid) kill(-child.pid, "SIGKILL");
      done(null);
    };
    const timer = setTimeout(() => {
      err += `\nended: it still ran after ${limitMs / 1000} s`;
      end();
    }, limitMs);
    running(end);
    child.stdout.on("data", (d: Uint8Array) => {
      out = (out + d).slice(-OUT_CAP);
    });
    child.stderr.on("data", (d: Uint8Array) => {
      err = (err + d).slice(-OUT_CAP);
    });
    child.on("error", (e: Error) => {
      err = e.message;
      done(null);
    });
    child.on("exit", (code: number | null) => {
      const read = () => {
        const lines = out.split("\n").filter((l) => l.trim());
        done(code === 0 ? (lines.at(-1) ?? "exit 0") : null);
      };
      child.on("close", read);
      setTimeout(read, DRAIN_MS);
    });
  });

/**
 * Checks CHECK every INTERVALMS until it is met, then prints the result's line: true. False, and no line, once
 * HEARD says that nobody can hear of it. ONCHECK is handed each check's end.
 */
export async function poll(
  check: { at: string } | { cmd: string[]; cwd?: string },
  {
    intervalMs = POLL_MS,
    limitMs = CHECK_LIMIT_MS,
    onCheck = () => {},
    heard = () => true,
    out = (s: string) => void process.stdout.write(s),
  }: {
    intervalMs?: number;
    limitMs?: number;
    onCheck?: (end: () => void) => void;
    heard?: () => boolean;
    out?: (s: string) => void;
  } = {},
): Promise<boolean> {
  let told = "";
  const said = (lines: string) => {
    if (lines !== told) out(lines);
    told = lines;
  };
  const look = async () =>
    "at" in check
      ? Date.now() >= Date.parse(check.at)
        ? check.at
        : null
      : passed(check.cmd, check.cwd ?? process.cwd(), limitMs, onCheck, said);
  let result = await look();
  for (; result === null; result = await look()) {
    await new Promise((r) => setTimeout(r, intervalMs));
    if (!heard()) return false;
  }
  out(`${MET}${result.replace(/\s+/g, " ").trim()}\n`);
  return true;
}

/** Tells whether no folder is at PATH now: nothing, or something else in its place. A look that fails for another reason says it isn't so, and why on stderr, once until that changes. */
function absence(path: string): () => boolean {
  let told = "";
  return () => {
    try {
      const there = statSync(path);
      told = "";
      return !there.isDirectory();
    } catch (e) {
      const { code, message } = e as NodeJS.ErrnoException;
      if (code === "ENOENT" || code === "ENOTDIR") return true;
      if (message !== told) console.error(`job: a wait can't look at its jobs folder: ${message}`);
      told = message;
      return false;
    }
  };
}

/** `poll`, as a process: a signal ends the running check's group, then this. Its exit code. */
export async function pollCommand(args: string[], env: Place["env"] = process.env): Promise<number> {
  const usage = "usage: job.ts poll --at <ISO time> | poll [--cwd <dir>] -- <cmd…>";
  const [cwd, rest] = args[0] === "--cwd" ? [args[1], args.slice(2)] : [undefined, args];
  const [word, ...cmd] = rest;
  if (!cmd.length || (word !== "--" && word !== "--at")) throw new JobRefusal(usage);
  let end = () => {};
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
    process.once(sig, () => {
      end();
      process.kill(process.pid, sig);
    });
  const every = Number(env.RISA_WATCH_POLL_MS);
  const gone = env.RISA_JOBS_DIR ? absence(env.RISA_JOBS_DIR) : () => false;
  const met = await poll(word === "--at" ? { at: cmd[0] } : { cmd, cwd }, {
    onCheck: (e) => (end = e),
    heard: () => !gone(),
    ...(every > 0 ? { intervalMs: every } : {}),
  });
  return met ? 0 : 1;
}

// ---- the stop --------------------------------------------------------------------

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
export function stopWait(
  dir: string,
  id: string,
  grace: number,
  out: (s: string) => void,
  hooks: { afterSignal?: () => void },
) {
  const at = new Date().toISOString();
  /** R's wait with the stop asked for, when that was first asked. */
  const stamped = ({ watch }: JobRecord): OwnWatch => ({ condition: "", stopAsked: at, ...watch });
  const runners: Set<number> = new Set();
  const groups: Set<number> = new Set();
  const signalled: Set<number> = new Set();
  let hooked = false;
  let quietSince: number | null = null;
  const deadline = Date.now() + grace;
  for (;;) {
    let r = readRecord(dir, id);
    if (!r) break;
    if (!r.watch?.stopAsked) r = patchRecord(dir, id, { watch: stamped(r) });
    if (r.pid) groups.add(r.pid);
    const runner = r.runnerPid ? runnerRead(r) : "gone";
    const runnerUp = runner !== "gone";
    const alive = runner === "alive" ? r.runnerPid : null;
    if (alive) runners.add(alive);
    const groupUp = [...groups].some((g) => groupLive(g));
    if (!LIVE_STATES.includes(r.state) && !runnerUp && !groupUp) return out(`job ${id}: ${r.state}\n`);
    if (alive && !signalled.has(alive)) {
      signalled.add(alive);
      kill(alive, "SIGTERM");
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
    patchRecord(dir, id, { ...stopped(), watch: stamped(r) });
  } else if (r && !r.watch?.stopAsked) patchRecord(dir, id, { watch: stamped(r) });
  out(`job ${id}: stopped\n`);
}
