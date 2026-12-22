// The machine's processes, for any context: the process table, a pid's state, start and working
// folder, and the ending of a process tree. Nothing here knows whose program a process is
// (loops/providers/ does).
import { execFileSync, spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename } from "node:path";

/** A process table: pid to its parent and command line. */
export type ProcTable = Map<number, { ppid: number; args: string }>;

/** ps -A's pid, ppid and command lines. */
export function processTable(): ProcTable {
  const out = execFileSync("ps", ["-A", "-o", "pid=", "-o", "ppid=", "-o", "args="], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const table: ProcTable = new Map();
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) table.set(Number(m[1]), { ppid: Number(m[2]), args: m[3] as string });
  }
  return table;
}

/** Whether a ps command line runs NAME: as the command, or as the script of an interpreter. */
export function runs(args: string, name: string): boolean {
  const words = (args ?? "").trim().split(/\s+/).slice(0, 2);
  return words.some((w) => basename(w) === name);
}

/** A process's start, as ps gives it. */
export type Proc = { startedMs: number };

export type ProcessState =
  { state: "running"; proc: Proc } | { state: "gone" } | { state: "unknown"; cause: string };

/** What execFileSync throws when ps fails. */
type PsError = { status?: number; stdout?: unknown; code?: string; signal?: string };

/** ps with ARGS, its stdout (throws as execFileSync does). */
const runPs = (args: string[]): string =>
  execFileSync("ps", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

/** ps's etime ([[dd-]hh:]mm:ss) in seconds, or null when it doesn't parse. */
export function parseEtime(s: string | undefined): number | null {
  const m = /^\s*(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s*$/.exec(s ?? "");
  if (!m) return null;
  const [, d = "0", h = "0", mi, se] = m;
  return ((Number(d) * 24 + Number(h)) * 60 + Number(mi)) * 60 + Number(se);
}

/**
 * One `ps` row's STAT and ETIME read as a process's state (RISA-3045: processProbe and
 * processesOf share it): a zombie is `gone`; a missing stat or an unreadable etime is
 * `unknown`; else `running`, its start NOW less the elapsed time.
 */
export function psRowState(stat: string | undefined, etime: string | undefined, now: number): ProcessState {
  if (!stat) return { state: "unknown", cause: "ps gave a row with no state" };
  if (stat.startsWith("Z")) return { state: "gone" };
  const secs = parseEtime(etime);
  if (secs === null) return { state: "unknown", cause: `ps gave an unreadable elapsed time (${etime})` };
  return { state: "running", proc: { startedMs: now - secs * 1000 } };
}

/**
 * PID's state by one `ps` read, telling a gone process from a read that failed (RISA-2803):
 * `running` with its start time; `gone` when ps finds no such pid (its exit 1 with no output)
 * or a zombie; `unknown` with the CAUSE when ps itself failed (not spawned, killed, timed out,
 * another exit) or its output can't be read. processOf is its running case (null otherwise).
 * PS runs ps (a test's stand-in).
 */
export function processProbe(
  pid: number,
  now = Date.now(),
  ps: (args: string[]) => string = runPs,
): ProcessState {
  if (!pid) return { state: "gone" };
  let out;
  try {
    out = ps(["-o", "stat=", "-o", "etime=", "-p", String(pid)]).trim();
  } catch (e) {
    const err = e as PsError | undefined;
    if (err?.status === 1 && !String(err.stdout ?? "").trim()) return { state: "gone" };
    const how = err?.code ?? (err?.signal ? `signal ${err.signal}` : `exit ${err?.status}`);
    return { state: "unknown", cause: `ps failed (${how})` };
  }
  if (!out) return { state: "gone" };
  const [stat, etime] = out.split(/\s+/);
  return psRowState(stat, etime, now);
}

/** The process PID, with its start time, or null when it doesn't exist (or is a zombie). */
export function processOf(pid: number, now = Date.now()): Proc | null {
  const p = processProbe(pid, now);
  return p.state === "running" ? p.proc : null;
}

/** The highest pid the platform gives (macOS's PID_MAX, Linux's PID_MAX_LIMIT); else none. */
export const platformMaxPid = (platform = process.platform) =>
  platform === "darwin" ? 99_999 : platform === "linux" ? 4_194_304 : Number.MAX_SAFE_INTEGER;

/**
 * PIDS's processes from one ps call, as processOf finds each (RISA-2985: the asks relay
 * the console polls ran one ps per record, ~200 a run): a Map of pid to its process for
 * those running; a pid missing or a zombie is absent. Null when ps fails other than by
 * missing pids (exit 1, whose stdout still lists the found ones) or a line doesn't parse:
 * the caller probes each with processOf. PS runs ps, as processProbe's does. A pid over
 * MAXPID, the platform's highest, is dropped before the call: it can't be live here, and
 * macOS's ps, given one, prints no rows and exits 1, every pid in the batch read as gone
 * (RISA-3093).
 */
export function processesOf(
  pids: number[],
  now = Date.now(),
  ps: (args: string[]) => string = runPs,
  maxPid = platformMaxPid(),
): Map<number, Proc> | null {
  const list = [...new Set(pids.map(Number).filter((p) => Number.isInteger(p) && p > 0 && p <= maxPid))];
  const found = new Map<number, Proc>();
  if (!list.length) return found;
  let out;
  try {
    out = ps(["-o", "pid=", "-o", "stat=", "-o", "etime=", "-p", list.join(",")]);
  } catch (e) {
    const err = e as PsError | undefined;
    if (err?.status !== 1) return null;
    out = String(err.stdout ?? "");
  }
  for (const line of out.split("\n")) {
    const [pid, stat, etime] = line.trim().split(/\s+/);
    if (!pid) continue;
    const row = psRowState(stat, etime, now);
    if (row.state === "unknown" || !Number.isInteger(Number(pid))) return null;
    if (row.state === "running") found.set(Number(pid), row.proc);
  }
  return found;
}

/** PID's start in epoch ms (`ps -o lstart=`), or null. */
export function startOf(pid: number): number | null {
  const r = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", TZ: process.env.TZ },
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (r.status !== 0) return null;
  const ms = Date.parse(r.stdout.trim());
  return Number.isNaN(ms) ? null : ms;
}

/** Whether no process has PID now; one we may not signal is there. */
export function isGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** How long one lsof may take: about 0.4 s for 19 claudes at load 15 (RISA-3804: it had no limit). */
const LSOF_LIMIT_MS = 10_000;

/** Each pid's working directory; null: unread. A pid that is gone is left out. */
export type CwdsRead = (pids: number[]) => Map<number, string | null>;

/**
 * The working directories (real paths) of PIDS, from /proc, else one lsof for them all. null: it
 * couldn't be read (lsof timed out, failed or left the pid out), which is never "not there". A pid
 * whose process is gone is left out.
 */
export function cwdsOf(
  pids: number[],
  { timeoutMs = LSOF_LIMIT_MS }: { timeoutMs?: number } = {},
): Map<number, string | null> {
  const found = new Map<number, string>();
  for (const pid of pids)
    try {
      found.set(pid, realpathSync(`/proc/${pid}/cwd`));
    } catch {
      // fallback: not Linux (no /proc), or the process is gone: lsof answers
    }
  const rest = pids.filter((pid) => !found.has(pid));
  // An empty -p would list every process.
  if (rest.length) {
    let out = "";
    try {
      // No host or port names, and none of the kernel calls that can block.
      out = execFileSync("lsof", ["-nPbw", "-a", "-p", rest.join(","), "-d", "cwd", "-Fn"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: timeoutMs,
        killSignal: "SIGKILL",
      });
    } catch (e) {
      const err = e as { status?: number; stdout?: unknown; message?: string } | undefined;
      // lsof's exit 1 is a pid gone (or one it may not read), the others still printed: anything else is a failed read.
      if (err?.status === 1) out = String(err.stdout ?? "");
      else console.error(`sessions: reading the directory of pid ${rest.join(", ")} failed: ${err?.message}`);
    }
    let pid = 0;
    for (const line of out.split("\n")) {
      if (line[0] === "p") pid = Number(line.slice(1));
      // Linux's lsof names a folder it may not read by its /proc link: unread.
      else if (line[0] === "n" && pid && !unreadName(line.slice(1))) {
        const cwd = line.slice(1);
        try {
          found.set(pid, realpathSync(cwd));
        } catch {
          // fallback: a cwd that no longer resolves (deleted) stands as lsof gave it
          found.set(pid, cwd);
        }
      }
    }
  }
  const cwds = new Map<number, string | null>();
  for (const pid of pids) {
    const cwd = found.get(pid);
    if (cwd !== undefined) cwds.set(pid, cwd);
    else if (!isGone(pid)) cwds.set(pid, null);
  }
  return cwds;
}

/** Whether lsof's NAME for a cwd is its "couldn't read it" (`/proc/7/cwd (readlink: Permission denied)`). */
export const unreadName = (name: string): boolean => /^\/proc\/\d+\/cwd(?: \(|$)/.test(name);

/** PID's working directory (its real path), or null when it can't be read. */
export const cwdOf = (pid: number): string | null => cwdsOf([pid]).get(pid) ?? null;

/**
 * Those of PIDS working in DIR (a real path; their folder is DIR or under it), by pid, and UNREAD,
 * those whose folder couldn't be read: they may work in DIR, so a caller removes nothing on them.
 * One read (READ) serves them all (RISA-4588).
 */
export function workingIn(
  dir: string,
  pids: number[],
  read: CwdsRead = cwdsOf,
): { live: number[]; unread: number[] } {
  const root = dir.replace(/\/+$/, "");
  const out: { live: number[]; unread: number[] } = { live: [], unread: [] };
  if (!root) return out;
  for (const [pid, cwd] of read(pids)) {
    if (cwd === null) out.unread.push(pid);
    else if (cwd === root || cwd.startsWith(`${root}/`)) out.live.push(pid);
  }
  return out;
}

/**
 * SIGNAL (SIGTERM by default) to PID and its descendants, from one process table walked down the
 * ppid chain, never by pattern. Null when sent, else what failed. TABLE stands in for ps (tests).
 */
export function terminateTree(
  pid: number,
  table: () => Map<number, { ppid: number }> = processTable,
  signal: NodeJS.Signals = "SIGTERM",
): string | null {
  let rows;
  try {
    rows = table();
  } catch (e) {
    return `reading the process table failed: ${(e as Error)?.message ?? e}`;
  }
  const children = new Map<number, number[]>();
  for (const [p, { ppid }] of rows) children.set(ppid, [...(children.get(ppid) ?? []), p]);
  const tree = [pid];
  for (let i = 0; i < tree.length; i++)
    for (const c of children.get(tree[i] as number) ?? []) if (!tree.includes(c)) tree.push(c);
  for (const p of tree)
    try {
      process.kill(p, signal);
    } catch (e) {
      // A process gone meanwhile is stopped; any other failure is said.
      if ((e as NodeJS.ErrnoException).code !== "ESRCH")
        return `signalling pid ${p} failed: ${(e as Error).message}`;
    }
  return null;
}

export const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** The deadline RISA_HEADLESS_WAIT sets from now. */
export const waitDeadline = (): number => {
  const secs = Number(process.env.RISA_HEADLESS_WAIT ?? 30);
  return Date.now() + (Number.isFinite(secs) && secs >= 0 ? secs : 30) * 1000;
};
