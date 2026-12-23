// The message watcher's lock, `.loops/.messages-watch.lock` in a main checkout: the pid of the one
// process that may pick up its mail (the watcher, a reader's pass or the mailbox move), taken
// exclusively; a dead holder's is taken over. Its readers are loaded by every session hook, so this
// file imports nothing but node's own.
import { mkdirSync, readFileSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Whether a pid is a live process. */
const alive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** The live pid a lock file names, or null (missing, unreadable, dead). */
export function liveHolder(file: string): number | null {
  try {
    const pid = Number(readFileSync(file, "utf8").trim());
    return alive(pid) ? pid : null;
  } catch {
    // fallback: no lock file, or one unreadable: no live holder
    return null;
  }
}

/** MAIN's pickup watcher's lock file: its pid while it runs. */
export const watchLockOf = (main: string): string => join(main, ".loops", ".messages-watch.lock");

/**
 * Takes LOCK for this process: true, or false when a live process holds it. A dead
 * holder's lock is taken over under a guard directory (`<lock>.takeover`, made
 * atomically), re-read under it, so of two takers exactly one wins.
 */
export function takeWatchLock(lock: string): boolean {
  const mine = `${process.pid}\n`;
  for (let tries = 0; tries < 50; tries++) {
    try {
      writeFileSync(lock, mine, { flag: "wx" });
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const holder = liveHolder(lock);
    if (holder && holder !== process.pid) return false;
    if (holder === process.pid) return true;
    const guard = `${lock}.takeover`;
    try {
      mkdirSync(guard);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try {
        if (Date.now() - statSync(guard).mtimeMs > 10_000) rmdirSync(guard);
      } catch {
        // fallback: its taker just finished
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      continue;
    }
    try {
      if (liveHolder(lock)) continue;
      try {
        unlinkSync(lock);
      } catch {
        // fallback: already gone
      }
    } finally {
      try {
        rmdirSync(guard);
      } catch {
        // fallback: gone
      }
    }
  }
  return false;
}

/** Lets LOCK go when it is this process's. */
export const releaseWatchLock = (lock: string): void => {
  try {
    if (Number(readFileSync(lock, "utf8").trim()) === process.pid) unlinkSync(lock);
  } catch {
    // fallback: gone
  }
};

/** Whether MAIN's pickup watcher is live (its lock names a live pid). */
export const watcherLive = (main: string): boolean => liveHolder(watchLockOf(main)) !== null;
