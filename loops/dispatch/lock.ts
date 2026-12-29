// Taking the dispatcher's lock, and recover's (cut from state.ts): the takeover of a dead holder's under a
// guard. Reading a lock and stopping its holder are lock-holder.ts's.
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createWhole } from "../shared/create-whole.ts";
import { lockHolder } from "./lock-holder.ts";

/** How long a takeover guard's owner file may stand before it counts as a crashed taker's and is removed. */
export const TAKEOVER_STALE_MS = 10_000;
/** How long a taker waits for another's takeover guard before it gives up. */
const TAKEOVER_WAIT_MS = 2_000;
/** A takeover guard's owner file name starts so: `owner.<pid>.<random>`, unique to one taker. */
const GUARD_OWNER = "owner.";

/** Blocks for MS. */
export const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** `guard`'s entries, or null when it is gone. */
const guardNames = (guard: string) => {
  try {
    return readdirSync(guard);
  } catch (e) {
    // fallback: no guard stands
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`state: the guard ${guard} unreadable: ${(e as Error).message}`);
    return null;
  }
};

/**
 * Now on the filesystem's clock: a probe's mtime, written beside `path`; the
 * process clock when it can't be written (mirrors loops/shared/lock.ts's, RISA-1213).
 */
const fsNow = (path: string) => {
  const probe = `${path}.clock.${process.pid}`; // beside path, never in a guard
  try {
    writeFileSync(probe, "");
    return statSync(probe).mtimeMs;
  } catch (e) {
    console.error(
      `state: the clock probe ${probe} failed, the process clock judges: ${(e as Error).message}`,
    );
    return Date.now();
  } finally {
    try {
      unlinkSync(probe);
    } catch {
      // fallback: never written
    }
  }
};

/**
 * True when `path` exists and is older than TAKEOVER_STALE_MS on the filesystem's
 * own clock, so a skewed file clock can't misjudge a guard (RISA-1213). The clock
 * probe goes beside `probeAt` (default `path`): an owner file is judged with no
 * probe landing in its guard.
 */
const guardOld = (path: string, probeAt: string = path) => {
  let mtime;
  try {
    mtime = statSync(path).mtimeMs;
  } catch (e) {
    // fallback: gone: released meanwhile
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`state: ${path} unreadable: ${(e as Error).message}`);
    return false;
  }
  return fsNow(probeAt) - mtime > TAKEOVER_STALE_MS;
};

/**
 * Takes `guard` for PID: its owner file name when this taker now holds it, null when
 * another's stands. Made whole in a directory of its own (one owner file) and renamed
 * into place, so a held guard is never empty; the rename lands only where no guard
 * is or an empty leftover is. A fresh empty guard is an older taker's (made bare by
 * mkdir) and is waited on.
 */
function takeGuard(guard: string, pid: number) {
  const names = guardNames(guard);
  if (names && names.length === 0 && !guardOld(guard)) return null;
  const owner = `${GUARD_OWNER}${pid}.${Math.random().toString(16).slice(2, 14)}`;
  const tmp = `${guard}.new.${owner}`;
  mkdirSync(tmp);
  try {
    writeFileSync(join(tmp, owner), "");
    renameSync(tmp, guard);
    return owner;
  } catch (e) {
    try {
      unlinkSync(join(tmp, owner));
    } catch {
      // fallback: never written
    }
    rmdirSync(tmp);
    if (["EEXIST", "ENOTEMPTY", "EPERM"].includes((e as NodeJS.ErrnoException).code ?? "")) return null;
    throw e;
  }
}

/** Drops `guard`'s OWNER file, then the guard if that left it empty. */
function dropGuard(guard: string, owner: string) {
  try {
    unlinkSync(join(guard, owner));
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

/**
 * Takes the lock: { ok: true } or { ok: false, pid } (another runs; 0 when a
 * racing taker's takeover outlasts the wait). A dead holder's lock is taken over
 * under a guard directory (`<lock>.takeover`, holding one owner file and renamed
 * into place): only the guard's holder re-reads the lock, removes a still-dead
 * holder's and writes its own, so of two takers racing over one stale lock exactly
 * one holds it (B-454). A guard whose owner file is older than TAKEOVER_STALE_MS is
 * a crashed taker's and is removed by that owner file's name, then rmdir: a fresh
 * guard made meanwhile holds another owner file and survives (RISA-1212).
 * `between` (tests only) runs after the stale holder is read, before the takeover;
 * `onGuardStale` (tests only) after a guard is judged a crashed taker's, before its removal.
 */
export function takeLock(
  lock: string,
  {
    pid = process.pid,
    between,
    onGuardStale,
  }: { pid?: number; between?: () => void; onGuardStale?: () => void } = {},
) {
  mkdirSync(dirname(lock), { recursive: true });
  const guard = `${lock}.takeover`;
  const deadline = Date.now() + TAKEOVER_WAIT_MS;
  for (;;) {
    try {
      createWhole(lock, `${pid}\n`);
      return { ok: true };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const holder = lockHolder(lock);
    if (holder && holder !== pid) return { ok: false, pid: holder };
    between?.();
    const owner = takeGuard(guard, pid);
    if (!owner) {
      // Another taker is mid-takeover: wait for it, or clear a crashed one's guard.
      for (const name of (guardNames(guard) ?? []).filter((n: string) => n.startsWith(GUARD_OWNER))) {
        if (!guardOld(join(guard, name), guard)) continue;
        onGuardStale?.();
        dropGuard(guard, name);
      }
      if (Date.now() > deadline) return { ok: false, pid: lockHolder(lock) ?? 0 };
      pause(20);
      continue;
    }
    try {
      // Re-read under the guard: a racing taker may have taken it since.
      const now = lockHolder(lock);
      if (now && now !== pid) return { ok: false, pid: now };
      // Its own, from before a re-exec: it stays, as a --restart takes a lock gone for a dispatcher gone (RISA-5585).
      if (now) return { ok: true };
      try {
        unlinkSync(lock);
      } catch {
        // fallback: already gone
      }
      createWhole(lock, `${pid}\n`);
      return { ok: true };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      return { ok: false, pid: lockHolder(lock) ?? 0 };
    } finally {
      dropGuard(guard, owner);
    }
  }
}

/** Removes the lock when this process holds it. */
export const releaseLock = (lock: string) => {
  try {
    if (Number(readFileSync(lock, "utf8").trim()) === process.pid) unlinkSync(lock);
  } catch {
    // fallback: gone
  }
};
