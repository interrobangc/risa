// The lease files themselves (RISA-4798): records, slot folders, mutex folders, and which recorded
// processes run. leases.ts reads and lets go of leases through it, lease-take.ts takes them.
//
// A release older than this one reads and writes the same files, so their format, names and the 30 s
// after which a mutex is stale never change.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { processLive } from "../shared/live.ts";

export type Env = Record<string, string | undefined>;

/** A slot with no name file is being taken for this long; after it, its taker died. */
const TAKING_MS = 60_000;
/** A mutex older than this was left by a killed process. */
const MUTEX_STALE_MS = 30_000;
const PS_LIMIT_MS = 10_000;

const errorCode = (e: unknown) => (e as NodeJS.ErrnoException).code;
const isGone = (e: unknown) => ["ENOENT", "ENOTDIR"].includes(errorCode(e) ?? "");

/** What READ answers, or GONE's value when the file or folder isn't there (another process's to remove). */
export function unlessGone<T, G>(read: () => T, gone: G): T | G {
  try {
    return read();
  } catch (e) {
    if (isGone(e)) return gone;
    throw e;
  }
}

/** The names in DIR, in order; none when it isn't there. */
export const namesIn = (dir: string): string[] => unlessGone(() => readdirSync(dir).sort(), []);
export const slotsIn = (dir: string): string[] =>
  namesIn(dir)
    .filter((n) => /^\d+$/.test(n))
    .sort((a, b) => Number(a) - Number(b));

export const nameFile = (dir: string) => join(dir, "name");
export const linesOf = (file: string): string[] | null =>
  unlessGone(() => readFileSync(file, "utf8").split("\n"), null);

export type Fields = Record<string, string>;
/** LINES' key=value pairs, a later one winning, quotes dropped. */
export function fieldsOf(lines: string[]): Fields {
  const out: Fields = {};
  for (const line of lines) {
    const at = line.indexOf("=");
    if (at > 0) out[line.slice(0, at)] = line.slice(at + 1).replaceAll('"', "");
  }
  return out;
}
/** The record in DIR's name file, or null when it has none. */
export const readFields = (dir: string): Fields | null => {
  const lines = linesOf(nameFile(dir));
  return lines && fieldsOf(lines);
};

export const numberOf = (value: string | undefined): number | null =>
  value && /^\d+$/.test(value) && Number(value) > 0 ? Number(value) : null;

/** A record's text: a line for each of FIELDS that has a value, in their order. */
export const recordText = (fields: Record<string, string | number | null | undefined>): string =>
  Object.entries(fields)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([k, v]) => `${k}=${String(v).replaceAll("\n", " ")}\n`)
    .join("");

/** Writes TEXT as DIR's record in one step, making DIR. */
export function writeRecord(dir: string, text: string): void {
  mkdirSync(dir, { recursive: true });
  const tmp = `${nameFile(dir)}.tmp.${process.pid}`;
  writeFileSync(tmp, text);
  renameSync(tmp, nameFile(dir));
}

/**
 * Writes TEXT as the record of slot folder DIR for process PID; false when the slot is another's or
 * gone. The first write links the record in, which fails when another's is there; only a record
 * of PID's own is written over. Two takers once shared one slot (B-867): a take-over removed one
 * just made, a second taker made it again, and both wrote the one temp file.
 */
export function writeHolder(dir: string, pid: number, text: string): boolean {
  const tmp = `${nameFile(dir)}.tmp.${process.pid}`;
  const owner = () => numberOf(readFields(dir)?.pid);
  const wrote = unlessGone(() => (writeFileSync(tmp, text), true), false);
  if (!wrote) return false;
  if (!existsSync(nameFile(dir))) {
    try {
      linkSync(tmp, nameFile(dir));
    } catch (e) {
      if (errorCode(e) !== "EEXIST" && !isGone(e)) throw e;
    }
  } else if (owner() === pid) unlessGone(() => renameSync(tmp, nameFile(dir)), undefined);
  rmSync(tmp, { force: true });
  return owner() === pid;
}

/** A running process, as ps prints it. */
type Running = { start: string; command: string };

/** How long a process ps has shown is known by its pid alone. */
const KNOWN_MS = 60_000;

/** What ps says of the processes asked about, each read once until `fresh`. */
export class Processes {
  #read = new Map<number, Running | null>();
  #at = new Map<number, number>();
  #failed = false;

  /** PID as ps prints it, null when it isn't running. */
  get(pid: number): Running | null {
    this.read([pid]);
    return this.#read.get(pid) ?? null;
  }

  /** Whether ps couldn't run, which says nothing of who is alive. */
  get failed(): boolean {
    return this.#failed;
  }

  /**
   * Forgets what may have changed: all but KEEP's, and those of processes that still run and were
   * read in the last minute. So a wait's polls cost no ps, and a pid used again is told within that minute.
   */
  fresh(keep: number): void {
    this.#failed = false;
    for (const [pid, seen] of this.#read) {
      const known = seen && Date.now() - this.#at.get(pid)! < KNOWN_MS && processLive(pid);
      if (pid !== keep && !known) this.#read.delete(pid);
    }
  }

  /** Reads those of PIDS not read yet, with one ps for them all. */
  read(pids: number[]): void {
    const unread = pids.filter((p) => !this.#read.has(p));
    if (!unread.length) return;
    const r = spawnSync("ps", ["-p", unread.join(","), "-o", "pid=", "-o", "lstart=", "-o", "command="], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
      stdio: ["ignore", "pipe", "ignore"],
      timeout: PS_LIMIT_MS,
      maxBuffer: 64 * 1024 * 1024,
    });
    // Exit 1 is ps's word that some of the pids don't run; any other failure says nothing of them (RISA-5858).
    const why =
      r.error?.message ?? (r.status === 0 || r.status === 1 ? "" : (r.signal ?? `exit ${r.status}`));
    if (why) {
      console.error(`leases: ps failed, so every recorded pid that runs counts as its holder: ${why}`);
      this.#failed = true;
      return;
    }
    for (const pid of unread) {
      this.#read.set(pid, null);
      this.#at.set(pid, Date.now());
    }
    for (const line of r.stdout.split("\n")) {
      const m = /^\s*(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/.exec(line);
      if (m) this.#read.set(Number(m[1]), { start: m.slice(2, 7).join(" "), command: m[7]! });
    }
  }
}

/**
 * The liveness rule for RECORDS, from one ps: a record's pid runs, and with the start time
 * (pstart) and the piece of the command line (cmd) it recorded, a reused pid isn't it (RISA-1486).
 * One that recorded neither is judged by its pid alone.
 */
export function livenessOf(records: Fields[], processes = new Processes()): (record: Fields) => boolean {
  const pidOf = (f: Fields) => numberOf(f.pid);
  const pids = new Set(records.flatMap((f) => ((f.cmd || f.pstart) && pidOf(f)) || []));
  processes.read([...pids].filter(processLive));
  return (f) => {
    const pid = pidOf(f);
    if (!pid || !processLive(pid)) return false;
    if ((!f.cmd && !f.pstart) || processes.failed) return true;
    const found = processes.get(pid);
    return !!found && (!f.pstart || found.start === f.pstart) && (!f.cmd || found.command.includes(f.cmd));
  };
}

/** Whether slot folder DIR, with no name file, was made just now; null when it's gone. */
export const beingTaken = (dir: string): boolean | null =>
  unlessGone(() => Date.now() - statSync(dir).mtimeMs < TAKING_MS, null);

/** Whether the lease in slot folder DIR has a live holder, read now. */
export function holderAlive(dir: string): boolean {
  const fields = readFields(dir);
  return fields ? livenessOf([fields])(fields) : beingTaken(dir) === true;
}

/** Makes folder DIR, or answers false when it is there: the exclusive act a take and a mutex rest on. */
export function makeDir(dir: string): boolean {
  try {
    mkdirSync(dir);
    return true;
  } catch (e) {
    if (errorCode(e) === "EEXIST") return false;
    throw e;
  }
}
/** Makes folder DIR in one still there; false when that one is gone: a slot its holder let go of isn't made again. */
export function makeOrKeep(dir: string): boolean {
  try {
    makeDir(dir);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw e;
  }
}

/** Removes the empty folder DIR; one already gone, or not empty, stays as it is. */
export function dropMutex(dir: string): void {
  try {
    rmdirSync(dir);
  } catch (e) {
    if (!isGone(e) && errorCode(e) !== "ENOTEMPTY") throw e;
  }
}
/** Whether folder DIR is older than a mutex is held; one whose age can't be read isn't (RISA-1841). */
const isStale = (dir: string): boolean => {
  const since = unlessGone(() => statSync(dir).mtimeMs, null);
  return since !== null && Date.now() - since > MUTEX_STALE_MS;
};
/** Takes the mutex folder DIR, one a killed process left included; false while another holds it. */
export function takeMutex(dir: string): boolean {
  if (makeDir(dir)) return true;
  if (isStale(dir)) dropMutex(dir);
  return makeDir(dir);
}

/**
 * Takes the mutex folder DIR that says who holds it, as the file DIR/<pid>. One whose process is
 * gone is taken over at once; one that names nobody, or whose pid runs as another process, once it
 * is stale (RISA-3893). Only the taker that removes the file removes the folder, and a new
 * holder's file has another name, so nobody removes a live one's mutex.
 */
export function takeOwnedMutex(dir: string): boolean {
  if (!makeDir(dir)) {
    const holder = namesIn(dir).at(-1);
    if ((!holder || processLive(Number(holder))) && !isStale(dir)) return false;
    if (holder && !unlessGone(() => (rmSync(join(dir, holder)), true), false)) return false;
    dropMutex(dir);
    if (!makeDir(dir)) return false;
  }
  return unlessGone(() => (writeFileSync(join(dir, String(process.pid)), ""), true), false);
}
export function dropOwnedMutex(dir: string): void {
  rmSync(join(dir, String(process.pid)), { force: true });
  dropMutex(dir);
}

/** The mutex folder of GROUP in the kind's folder DIR: held by one of the group that looks for its lease, joins or lets go. */
export const groupMutex = (dir: string, group: string): string =>
  join(dir, `.group-${group.replace(/[^A-Za-z0-9._-]/g, "_")}`);

/** Stands still for MS: for the short acts, which have nothing else to do. */
export const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Where a test may stop a take or a release: each stands for a race once hit. */
export type TestPoint = "write" | "mark" | "release" | "drop" | "hand" | "over";
const HOOK_MS = 30_000;

/** The marker a test set for POINT (RISA_LEASE_TEST_PAUSE=<point>:<marker>, or a marker alone for a claim's). */
export function testMarker(point: TestPoint | "claim", env: Env = process.env): string | null {
  const hook = env.RISA_LEASE_TEST_PAUSE;
  if (!hook) return null;
  const [, at, marker] = /^(write|mark|release|drop|hand|over):(.*)$/.exec(hook) ?? [null, "claim", hook];
  return at === point ? marker! : null;
}

/** Tests only: at POINT, touches its marker, then stands still until <marker>.go is there. */
export function testPause(point: TestPoint, env: Env = process.env): void {
  const marker = testMarker(point, env);
  if (marker === null) return;
  writeFileSync(marker, "");
  for (const end = Date.now() + HOOK_MS; Date.now() < end && !existsSync(`${marker}.go`);) pause(50);
}
