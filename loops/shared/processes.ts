// The machine's processes, for any context: the process table, a pid's state, start and working
// folder, and the ending of a process tree. Nothing here knows whose program a process is
// (loops/providers/ does).
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

/** A process table: pid to its parent and command line. */
export type ProcTable = Map<number, { ppid: number; args: string }>;

/** How long one ps over every process may take: a hung one held the dispatcher's tick (RISA-5617). */
const PS_LIMIT_MS = 20_000;

/** ps -A's pid, ppid and command lines. Throws when ps fails, or gives no answer in PS_LIMIT_MS. */
export function processTable(): ProcTable {
  const out = execFileSync("ps", ["-A", "-o", "pid=", "-o", "ppid=", "-o", "args="], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: PS_LIMIT_MS,
    killSignal: "SIGKILL",
  });
  const table: ProcTable = new Map();
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) table.set(Number(m[1]), { ppid: Number(m[2]), args: m[3] as string });
  }
  return table;
}

/** PID's command line; null when ps can't say, or gives no answer in 5 s. */
export function commandLine(
  pid: number,
  ps = (args: string[]): string =>
    execFileSync("ps", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5_000,
      killSignal: "SIGKILL",
    }),
): string | null {
  try {
    return ps(["-ww", "-o", "args=", "-p", String(pid)]).trim() || null;
  } catch {
    // fallback: gone meanwhile, or a ps that failed: unknown, which the caller says
    return null;
  }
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

/** PID's start in epoch ms (`ps -o lstart=`), or null. In UTC: a local time names no offset, and one hour comes twice each autumn. */
export function startOf(pid: number): number | null {
  const r = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", TZ: "UTC0" },
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (r.status !== 0) return null;
  const ms = Date.parse(`${r.stdout.trim()} UTC`);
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
 * ppid chain, never by pattern. Null when sent, else what failed. TABLE stands in for ps (tests). SPARE, a process
 * under PID, and those between the two are left: they carry the end out, and end by themselves.
 */
export function terminateTree(
  pid: number,
  table: () => Map<number, { ppid: number }> = processTable,
  signal: NodeJS.Signals = "SIGTERM",
  spare?: number,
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
  const spared = new Set<number>();
  for (let p = spare; p && p !== pid && !spared.has(p); p = rows.get(p)?.ppid) spared.add(p);
  for (const p of tree.filter((t) => !spared.has(t)))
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

// ---- a file's writer --------------------------------------------------------
//
// Whether the process a file names by its pid is still the one that wrote it: a lock's holder
// (lock.ts, RISA-5185) and a foreground wait's mark (sessions/heard.ts, RISA-5210) are their
// writer's only while it runs, and a pid alone doesn't say so: a later process can have the number.
//
//   - signal 0 is asked first: a pid that isn't there wrote nothing that stands, and no `ps` runs;
//   - the writer is at least as old as its file, the file's age on the clock the caller gives (the
//     filesystem's, RISA-1210) and the process's from `ps`: a younger process took the number since;
//   - a process that is there and that `ps` can't read is `unknown`, with the cause: the caller says
//     what an unread writer keeps;
//   - where the kernel keeps a process's start that no clock step moves (Linux: its ticks since
//     boot, /proc/<pid>/stat), the writer puts its own in the file (nameWriter), and it is the
//     writer while the pid still has that start: no ages and no `ps`. Ages misjudge there once the
//     clock is stepped forward, since `ps`'s elapsed time doesn't follow the wall clock (RISA-5213).
//     A file with no start in it (macOS, where both ages move with one clock) is judged by ages,
//     as is one whose text can't be read, where no start is kept: its age needs no read of it
//     (RISA-5217). Where starts are kept, an unread file may hold one, and its writer is `unknown`.
//     The boot's id goes beside the ticks: a later boot's process can have both the pid and the
//     tick (RISA-5214). A process that is there and whose /proc entry can't be read (another
//     user's under hidepid) is `unknown` as one `ps` can't read is, never gone (RISA-5215);
//   - a pid means its process only in the writer's pid namespace: a file read from another (a
//     folder a container shares with its host) names nobody there, or somebody else. Not guarded.

/** How far before a process began, as ps tells it, what it did first may be dated: ps gives the start to the second, rounded late. */
export const START_ROUNDING_MS = 2_000;

/** ps gives a process's age in whole seconds: one this much younger than its file is still its writer. */
const START_SLACK_MS = 5_000;

/** How a process is read: processProbe, or a test's stand-in. */
export type Probe = (pid: number, now?: number) => ProcessState;

/** A file's writer: still `running`, `gone` (or its pid another's), or there and `unknown`: unread by ps, or its file unreadable. */
export type WriterState = { state: "running" } | { state: "gone" } | { state: "unknown"; cause: string };

/**
 * A process's start as the kernel keeps it, unmoved by a clock step: a string to compare (sameStart;
 * its ticks, then the boot's id where that is read), null when there is no such process, undefined
 * where none is kept, and `unread` with the cause for a process that is there and whose start, kept,
 * can't be read.
 */
export type Start = (pid: number) => string | null | undefined | { unread: string };

/** A start a file holds: its ticks, and the boot's id after a space where the writer read one. */
const START = /^\d+( \S+)?$/;

/**
 * Whether the start NAMED in a file is the start HAS: the same ticks, of the same boot (RISA-5214).
 * Where either has no boot id (an older release's file, or one that couldn't be read), the ticks say.
 */
export function sameStart(named: string, has: string): boolean {
  const [ticks, boot] = named.split(" ");
  const [hasTicks, hasBoot] = has.split(" ");
  return ticks === hasTicks && (!boot || !hasBoot || boot === hasBoot);
}

/**
 * The start in a /proc/<pid>/stat line STAT (field 22, in ticks since boot): null for a zombie, which
 * is gone as `ps` reads one; undefined when it can't be read there.
 */
export function startIn(stat: string): string | null | undefined {
  // Its command (field 2) may hold spaces and brackets: the fields are counted after its last one.
  const fields = stat
    .slice(stat.lastIndexOf(")") + 1)
    .trim()
    .split(/\s+/);
  if (fields[0] === "Z") return null;
  const start = fields[19];
  return start && /^\d+$/.test(start) ? start : undefined;
}

/** Where Linux keeps the id of this boot. */
const BOOT_ID = "/proc/sys/kernel/random/boot_id";

/**
 * PID's start from /proc (READ reads a file there; a test's stand-in): its ticks, with the boot's id
 * where that is read (RISA-5214). Null only for no process: none by signal 0 either (GONE), or a
 * zombie. A process that is there and whose entry can't be read (EACCES), or isn't shown (another
 * user's under hidepid), is `unread`, never gone: `ps` reads /proc too, so ages would call it gone
 * (RISA-5215). Undefined where there is no /proc at all.
 */
export function startFrom(
  pid: number,
  read: (path: string) => string,
  gone: (pid: number) => boolean = isGone,
): ReturnType<Start> {
  let stat: string;
  try {
    stat = read(`/proc/${pid}/stat`);
  } catch (e) {
    // fallback: no process, no /proc here, or an entry this user can't read: told apart here
    if (gone(pid)) return null;
    try {
      read("/proc/self/stat");
    } catch {
      // fallback: no /proc here: no start is kept
      return undefined;
    }
    return { unread: `/proc/${pid}/stat can't be read (${(e as NodeJS.ErrnoException).code})` };
  }
  const ticks = startIn(stat);
  if (!ticks) return ticks;
  let boot = "";
  try {
    boot = read(BOOT_ID).trim();
  } catch {
    // fallback: no boot id to read: the ticks alone, as before it was kept
  }
  return boot ? `${ticks} ${boot}` : ticks;
}

/** Linux's: /proc/<pid>/stat's start. Nowhere else is one kept. */
export const kernelStart: Start = (pid) => startFrom(pid, (path) => readFileSync(path, "utf8"));

/** Writes FILE as the process PID's, this one's by default, with its start where the kernel keeps one (START; a test's stand-in). */
export function nameWriter(file: string, start: Start = kernelStart, pid: number = process.pid): void {
  const own = start(pid);
  writeFileSync(file, typeof own === "string" ? own : "");
}

/**
 * The seams of a writer's read: PROBE reads a process, START reads the kernel's start, and FILENOW is
 * now on the clock the file's time is on (the system's by default; lock.ts's fsNow for the filesystem's).
 */
export type WriterOpts = { probe?: Probe; start?: Start; fileNow?: () => number };

/**
 * The state of FILE's writer, the process PID it names. A file that is gone has no writer.
 */
export function writerOf(file: string, pid: number, opts: WriterOpts = {}): WriterState {
  const { probe = processProbe, start = kernelStart, fileNow = Date.now } = opts;
  if (!Number.isInteger(pid) || pid <= 0 || isGone(pid)) return { state: "gone" };
  let written: number;
  try {
    written = statSync(file).mtimeMs;
  } catch (e) {
    // fallback: the file went meanwhile, and nothing of its writer's stands; one that can't be read says nothing of it
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { state: "gone" };
    return { state: "unknown", cause: `${file} can't be read (${(e as NodeJS.ErrnoException).code})` };
  }
  let named = "";
  let unread = "";
  try {
    named = readFileSync(file, "utf8").trim();
  } catch (e) {
    // fallback: gone meanwhile; else unread, and its age still says whose it is (RISA-5217)
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { state: "gone" };
    unread = `${file} can't be read (${(e as NodeJS.ErrnoException).code})`;
  }
  if (unread || START.test(named)) {
    const has = start(pid);
    if (has === null) return { state: "gone" };
    if (typeof has === "object") return { state: "unknown", cause: has.unread };
    // Where starts are kept, the unread file may hold one, and ages misjudge there after a clock step.
    if (has !== undefined && unread) return { state: "unknown", cause: unread };
    if (has !== undefined) return { state: sameStart(named, has) ? "running" : "gone" };
  }
  const now = Date.now();
  const read = probe(pid, now);
  if (read.state !== "running") return read;
  const fileAge = fileNow() - written;
  return fileAge <= now - read.proc.startedMs + START_SLACK_MS ? { state: "running" } : { state: "gone" };
}
