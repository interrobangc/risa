// A lock file held by a live process: JSON { pid, release, startedAt }, written whole then renamed under
// a guard folder (`<lock>.takeover`) so of two takers one wins. A dead holder's lock is taken over, a
// live one's is not. The state tender's and the lander's locks are such files.
import { mkdirSync, readFileSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { processLive } from "./live.ts";
import { releaseOf } from "./this-release.ts";

/**
 * The lock's holder when its pid is alive: { pid, release, startedAt }; else null
 * (no file, not JSON, a dead pid).
 */
export function lockHolder(
  file: string,
): { pid: number; release: string | null; startedAt: string | null } | null {
  try {
    const j = JSON.parse(readFileSync(file, "utf8"));
    const pid = Number(j?.pid);
    // Zero or a negative pid would name a process group.
    return Number.isInteger(pid) && pid > 0 && processLive(pid)
      ? { pid, release: j.release ?? null, startedAt: j.startedAt ?? null }
      : null;
  } catch {
    // fallback: no file, or one that isn't a lock's JSON, is held by nobody
    return null;
  }
}

/**
 * Take FILE for PID: true, or false when another live pid holds it. Under a guard folder
 * (made atomically, one taker at a time), the holder is read and, when dead or absent, the
 * lock is written whole to a temp file and renamed over it.
 */
export function takeLock(
  file: string,
  {
    release = releaseOf(),
    pid = process.pid,
    now = Date.now(),
  }: { release?: string | null; pid?: number; now?: number } = {},
) {
  const guard = `${file}.takeover`;
  for (let tries = 0; tries < 50; tries++) {
    try {
      mkdirSync(guard);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try {
        if (Date.now() - statSync(guard).mtimeMs > 10_000) rmdirSync(guard);
      } catch {
        // fallback: its taker just finished; the next try makes it
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      continue;
    }
    try {
      const holder = lockHolder(file);
      if (holder && holder.pid !== pid) return false;
      const tmp = `${file}.${pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ pid, release, startedAt: new Date(now).toISOString() })}\n`);
      renameSync(tmp, file);
      return true;
    } finally {
      try {
        rmdirSync(guard);
      } catch {
        // fallback: already gone
      }
    }
  }
  return false;
}

/** Remove FILE when PID holds it. */
export function releaseLock(file: string, pid = process.pid) {
  try {
    if (Number(JSON.parse(readFileSync(file, "utf8"))?.pid) === pid) unlinkSync(file);
  } catch {
    // fallback: already gone, or no lock of this process's
  }
}
