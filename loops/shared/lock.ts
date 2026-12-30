// A lock on this machine: a directory its caller names, made atomically. A module holds one
// with withLock; a shell (lib.sh with_backlog_lock) makes a free one itself, and takes one that
// stands with this file's command, `take <dir> [what]`, so there is one set of rules:
//
//   - a lock older than 30 s is from a crashed writer and is taken over; but one a module holds
//     (withLock) names its holder in an owner file (holder.<pid>), and while that process runs the
//     lock is its own, however old: a slow writer is never joined by a second (RISA-5185). The
//     holder is that process only if it is at least as old as the owner file (each age on its
//     own clock): a number taken by a later process, after a restart of the machine or not,
//     names nobody (processes.ts holds the rule, writerOf). A process that is there and that `ps`
//     can't read is not known gone, and keeps its lock; one signal 0 can't find is gone, whatever
//     `ps` does (RISA-5212). A waiter that gives up names the holder's pid, and why it couldn't
//     be read. Where the kernel keeps a process's start that no clock step moves (Linux), the
//     owner file holds its holder's, and the holder is the process that still has it, whatever
//     the clocks say (RISA-5213). A limit: a holder is read by its pid, which means that
//     process only in its own pid namespace, so a lock folder is never shared between a
//     container and its host (the other side's holder reads as gone, and its lock is taken
//     after 30 s; RISA-5215);
//   - the takeover is made under a guard (`<lock>.takeover`, also a directory):
//     only the guard's holder re-checks the lock and replaces a still-stale one,
//     so of two waiters on one stale lock exactly one takes it and the other
//     waits again (RISA-367, RISA-989);
//   - the guard is made whole, never empty: a fresh directory holding one owner
//     file unique to its taker, renamed into place (a rename lands only where no
//     guard is, or where an empty one is left);
//   - a guard whose owner file is older than 10 s and whose taker (the pid it
//     names, owner.<pid>.…) is gone is a crashed taker's and is removed: that
//     owner file first, then the guard only if it is empty. A fresh guard made
//     meanwhile holds another owner file, so a slower waiter's removal never
//     takes it (RISA-1211); a live taker's guard stands however old it looks
//     (RISA-1286);
//   - ages are on the filesystem's clock (a probe's mtime), not the system's;
//   - a waiter gives up after 20 s (WAIT_MS; `opts.waitMs` for another bound), and
//     `opts.onWait` hears of a wait past 5 s, so a held lock is never a silent one (RISA-4556).
import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { type Probe, type Start, nameWriter, writerOf } from "./processes.ts";

/** A lock this old whose holder isn't known to run is a crashed one's. */
export const STALE_MS = 30_000;
const GUARD_STALE_MS = 10_000;
const WAIT_MS = 20_000;
/** A wait this long (or half a shorter bound) is told to `onWait`. */
const NOTICE_MS = 5_000;

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** The error a waiter throws when the lock stays held; the caller supplies its class. */
const lockedError = (Err: new (msg: string) => Error, lockDir: string, what: string, reads?: Reads) => {
  const holder = liveHolder(lockDir, reads);
  const unread = holder?.unread ? `, which couldn't be read: ${holder.unread}` : "";
  const by = holder ? `, held by pid ${holder.pid}${unread}` : "";
  return new Err(`${what} is locked (${lockDir}${by}); try again`);
};

/**
 * Now on the filesystem's clock: a probe's mtime, written beside `path`; the
 * system clock when it can't be written (RISA-1210).
 */
export function fsNow(path: string): number {
  const probe = `${path}.clock.${process.pid}`; // beside path, never in a guard
  try {
    writeFileSync(probe, "");
    return statSync(probe).mtimeMs;
  } catch {
    return Date.now();
  } finally {
    rmSync(probe, { force: true });
  }
}

/**
 * True when `path` exists and is older than `ms`, on the filesystem's own clock:
 * a file clock behind the system's can't make a live guard look a crashed
 * taker's and let two takers in (RISA-1210). The clock probe goes beside
 * `probeAt` (default `path`), so a guard's owner file is judged without a probe
 * landing in the guard.
 */
function older(path: string, ms: number, probeAt = path): boolean {
  let mtime: number;
  try {
    mtime = statSync(path).mtimeMs;
  } catch {
    // fallback: gone: released meanwhile
    return false;
  }
  return fsNow(probeAt) - mtime > ms;
}

/** The guard's owner file name, unique to one taker. */
const OWNER = "owner.";

/**
 * Takes `guard`: the owner file name when this caller now holds it, null when
 * another taker's guard stands. Made whole in a directory of its own and renamed
 * into place, so a guard is never seen empty while held.
 */
function takeGuard(guard: string): string | null {
  const owner = `${OWNER}${process.pid}.${randomBytes(6).toString("hex")}`;
  const tmp = `${guard}.new.${owner}`;
  mkdirSync(tmp);
  try {
    writeFileSync(`${tmp}/${owner}`, "");
    renameSync(tmp, guard);
    return owner;
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true });
    if (["EEXIST", "ENOTEMPTY", "EPERM"].includes((e as NodeJS.ErrnoException).code as string)) return null;
    throw e;
  }
}

/** Drops `guard`'s `owner` file, then the guard if that left it empty. */
function dropGuard(guard: string, owner: string): void {
  try {
    unlinkSync(`${guard}/${owner}`);
  } catch {
    // fallback: not ours (any more): leave whatever stands
    return;
  }
  try {
    rmdirSync(guard);
  } catch {
    // fallback: gone, or a new taker's guard was renamed onto the empty one meanwhile
  }
}

/** Whether the taker an owner file name names (owner.<pid>.…) is still running. */
function ownerAlive(name: string): boolean {
  const pid = Number(name.slice(OWNER.length).split(".")[0]);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Removes `guard` when its owner file is older than GUARD_STALE_MS and its taker
 * is gone (a crashed taker's), by that owner file's name: a guard made since
 * holds another, so it is never the one removed (RISA-1211). A live taker's
 * guard stands however old it looks: one stalled past GUARD_STALE_MS between its
 * check and its replace would otherwise have a live lock replaced under it
 * (RISA-1286). An empty guard is left: the next taker's rename replaces it.
 */
function clearStaleGuard(guard: string, onGuardStale?: () => void): void {
  let names: string[];
  try {
    names = readdirSync(guard);
  } catch {
    // fallback: gone: released meanwhile
    return;
  }
  for (const name of names.filter((n) => n.startsWith(OWNER))) {
    if (!older(`${guard}/${name}`, GUARD_STALE_MS, guard) || ownerAlive(name)) continue;
    onGuardStale?.();
    dropGuard(guard, name);
  }
}

/** A lock's file naming the process that holds it. */
const HOLDER = "holder.";

/** How a named holder's process is read: `ps` and the kernel's start, or a test's stand-ins. */
type Reads = { probe?: Probe; start?: Start };

/** A lock's running holder: its pid, and why `ps` couldn't read it when it couldn't. */
type Holder = { pid: number; unread?: string };

/**
 * The process LOCKDIR names as its holder, when it still runs; null for a lock naming none (a
 * shell's), one whose holder is gone, and one whose number a later process has (writerOf: the holder
 * is at least as old as its file, or has the start the file holds). A process that is there and that
 * READS's probe can't read isn't known to be gone: it holds, and the cause is given (RISA-5212).
 */
function liveHolder(lockDir: string, reads: Reads = {}): Holder | null {
  try {
    for (const name of readdirSync(lockDir).filter((n: string) => n.startsWith(HOLDER))) {
      const pid = Number(name.slice(HOLDER.length));
      const writer = writerOf(`${lockDir}/${name}`, pid, { ...reads, fileNow: () => fsNow(lockDir) });
      if (writer.state === "running") return { pid };
      if (writer.state === "unknown") return { pid, unread: writer.cause };
    }
  } catch {
    // fallback: gone, released meanwhile: no holder
  }
  return null;
}

/** Whether LOCKDIR is a crashed writer's: older than STALE_MS, and no running holder named. */
const stale = (lockDir: string, reads?: Reads): boolean =>
  older(lockDir, STALE_MS) && liveHolder(lockDir, reads) === null;

/** The class a timeout throws, and the seams a test lines waiters up with. */
export interface LockOpts {
  Error?: new (msg: string) => Error;
  onStale?: () => void;
  onGuardStale?: () => void;
  onTaking?: () => void;
  /** What the lock guards, as the timeout's error names it (default: it). */
  what?: string;
  /** How long a waiter waits before it gives up (default WAIT_MS). */
  waitMs?: number;
  /** Called once, when the wait passes NOTICE_MS (or half of waitMs). */
  onWait?: () => void;
  /** How a named holder's process is read (default processProbe; a test's stand-in). */
  probe?: Probe;
  /** How a process's start is read from the kernel (default kernelStart; a test's stand-in). */
  start?: Start;
}

/** True when this caller now holds `lockDir`, taken over from a stale holder under the guard. */
function takeStale(lockDir: string, opts: LockOpts): boolean {
  const guard = `${lockDir}.takeover`;
  const owner = takeGuard(guard);
  if (!owner) {
    clearStaleGuard(guard, opts.onGuardStale);
    return false;
  }
  let taken = false;
  try {
    // Re-checked under the guard: another waiter may have taken it fresh since.
    if (stale(lockDir, opts)) {
      opts.onTaking?.();
      rmSync(lockDir, { recursive: true, force: true });
      try {
        mkdirSync(lockDir);
        taken = true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      }
    }
  } finally {
    dropGuard(guard, owner);
  }
  return taken;
}

/**
 * Takes `lockDir`, or throws once the wait is over; the caller removes it. It names
 * no holder: past STALE_MS it is another's to take, whoever holds it.
 * `opts.Error` is the class a waiter's timeout throws. Seams a test lines
 * waiters up with: `opts.onStale` runs when a waiter has judged the lock stale,
 * before its takeover; `opts.onGuardStale` when it has judged a guard a crashed
 * taker's, before it removes it; `opts.onTaking` under the guard, just before
 * the stale lock is replaced.
 */
function takeLock(lockDir: string, opts: LockOpts = {}): void {
  const { waitMs = WAIT_MS } = opts;
  const start = Date.now();
  let told = false;
  for (;;) {
    try {
      mkdirSync(lockDir);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    if (stale(lockDir, opts)) {
      opts.onStale?.();
      if (takeStale(lockDir, opts)) break;
    }
    const waited = Date.now() - start;
    // Told before the give-up: on a loaded machine one sleep can pass both.
    if (!told && waited > Math.min(NOTICE_MS, waitMs / 2)) {
      told = true;
      opts.onWait?.();
    }
    if (waited > waitMs) throw lockedError(opts.Error ?? Error, lockDir, opts.what ?? "it", opts);
    sleep(150);
  }
}

/** Run `fn` under `lockDir` (takeLock, with its OPTS), dropping it after, however `fn` ends. */
export function withLock<T>(lockDir: string, fn: () => T, opts: LockOpts = {}): T {
  takeLock(lockDir, opts);
  try {
    try {
      nameWriter(`${lockDir}/${HOLDER}${process.pid}`, opts.start);
    } catch {
      // fallback: a lock that can't name its holder is held by the 30 s rule, as a shell's is
    }
    return fn();
  } finally {
    rmSync(lockDir, { recursive: true, force: true });
  }
}

// ---- the command ------------------------------------------------------------

/** Whether this file is what node runs. */
const isMain = (): boolean => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    // fallback: no such script (node -e, a loader): imported, not run
    return false;
  }
};

/** `take <dir> [what]`: 0 once taken, 1 with one line when it stays held. */
function command([verb, dir, what]: string[]): number {
  if (dir && verb === "take") {
    try {
      takeLock(dir, { what });
      return 0;
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e));
      return 1;
    }
  }
  console.error("usage: lock.ts take <dir> [what]");
  return 2;
}

if (isMain()) process.exitCode = command(process.argv.slice(2));
