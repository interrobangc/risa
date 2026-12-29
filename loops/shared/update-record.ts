// A JSON record several processes change: read, changed and written under a short lock.
import { mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const LOCK_WAIT_MS = 1000;
const LOCK_STALE_MS = 5000;

/** FILE's JSON; null when it isn't there, or can't be read (said on stderr). */
export const readRecordFile = (file: string) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(
        `context: ${file} wasn't read: ${String((e as Error)?.message ?? e).replace(/\s+/g, " ")}`,
      );
    return null;
  }
};

/** Read, change and write FILE under a short lock: hooks, commands and the dispatcher all write one. What was written; CHANGE's undefined writes nothing. */
export const updateRecord = (file: string, change: (r: any) => any) =>
  underLock(file, () => {
    const next = change(readRecordFile(file));
    if (next === undefined) return next;
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
    renameSync(tmp, file);
    return next;
  });

/** Longer than a holder that died leaves the lock: a wait of it fails only where others take it again and again. */
export const PAST_STALE_MS = LOCK_STALE_MS + 1000;

/** FN's answer, run with FILE's short lock (a folder beside it) held; throws when another holds it for WAITMS. */
export function underLock<T>(file: string, fn: () => T, waitMs = LOCK_WAIT_MS): T {
  mkdirSync(dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try {
        if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmdirSync(lock);
      } catch {
        // fallback: its holder just let go
      }
      if (Date.now() > deadline) throw new Error(`${file} is locked`, { cause: e });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try {
    return fn();
  } finally {
    rmdirSync(lock);
  }
}
