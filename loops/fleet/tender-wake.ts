// The state tender's wake (state-tender.ts run): a session's hook touches one file under the
// machine dir, and the tender's sleep between scans ends at once instead of at its next scan.
//
// - WAKE_FILE, wakeFile(env): `~/.risa/state-tender.wake`.
// - wakeTender(env, now): touches the wake file (created when missing). Never throws, never
//   blocks, writes nothing to stderr: a hook calls it, and a failed touch only means the
//   tender wakes at its own time.
// - wakeSleep({ file, ms, floorMs, since, now, pollMs }): resolves MS after it is called, or
//   once FILE's mtime moves (from its value at the call, or to past SINCE, the scan's start,
//   so a touch during the scan counts), but never before FLOOR_MS after SINCE: the tender
//   scans at most once a FLOOR_MS (read by NOW when the floor's timer fires, which can fire a
//   ms early by it). It watches FILE's folder and polls every POLL_MS too (a
//   missing folder or a watch the platform drops), and closes its watcher and timers when it
//   resolves.
import { closeSync, openSync, statSync, utimesSync, watch } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { MACHINE_DIR } from "../config/machine.ts";

/** The wake file's name under the machine dir. */
export const WAKE_FILE = "state-tender.wake";

/** This machine's wake file. */
export const wakeFile = (env: Record<string, string | undefined> = process.env) =>
  join(env.HOME || homedir(), MACHINE_DIR, WAKE_FILE);

/** Touches the wake file; true when it was touched. Never throws. */
export function wakeTender(env: Record<string, string | undefined> = process.env, now = Date.now()): boolean {
  const file = wakeFile(env);
  const at = new Date(now);
  try {
    utimesSync(file, at, at);
    return true;
  } catch {
    // fallback: no file yet (or none can be): create it; the tender wakes at its own time if not
  }
  try {
    closeSync(openSync(file, "a"));
    utimesSync(file, at, at);
    return true;
  } catch {
    // fallback: an unwritable machine dir: the tender wakes at its next scan
    return false;
  }
}

/** FILE's mtime in ms, or null when it can't be stat'ed. */
function mtimeOf(file: string): number | null {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return null; // fallback: no file is no wake
  }
}

/**
 * Resolves (true when woken, false at MS) MS after the call or once FILE's mtime moves,
 * never sooner than FLOOR_MS after SINCE (default: the call).
 */
export function wakeSleep({
  file,
  ms,
  floorMs = 1000,
  since,
  now = Date.now,
  pollMs = 250,
}: {
  file: string;
  ms: number;
  floorMs?: number;
  since?: number;
  now?: () => number;
  pollMs?: number;
}): Promise<boolean> {
  const start = now();
  const from = since ?? start;
  const first = mtimeOf(file);
  const moved = () => {
    const m = mtimeOf(file);
    return m !== null && (m !== first || m > from);
  };
  return new Promise((resolve) => {
    let watcher: ReturnType<typeof watch> | null = null;
    const timers: ReturnType<typeof setTimeout>[] = [];
    let done = false;
    let armed = false;
    const finish = (woke: boolean) => {
      if (done) return;
      done = true;
      for (const t of timers) clearTimeout(t);
      clearInterval(poll);
      try {
        watcher?.close();
      } catch {
        // fallback: a watcher already gone
      }
      resolve(woke);
    };
    // A timer runs on the loop's own ms-truncated clock, so by NOW it can fire a ms early:
    // the floor is read again when it fires, and re-armed until it is really reached.
    const atFloor = () => {
      if (done) return;
      const wait = from + floorMs - now();
      if (wait <= 0) finish(true);
      else timers.push(setTimeout(atFloor, wait));
    };
    const check = () => {
      if (done || armed || !moved()) return;
      armed = true;
      atFloor();
    };
    timers.push(setTimeout(() => finish(false), Math.max(0, ms)));
    const poll = setInterval(check, pollMs);
    try {
      watcher = watch(dirname(file), { persistent: false }, check);
      watcher.on("error", () => {
        // fallback: the watch is gone; the poll carries on
        try {
          watcher?.close();
        } catch {
          // fallback: already closed
        }
        watcher = null;
      });
    } catch {
      // fallback: no folder to watch (yet): the poll alone wakes it
    }
    check();
  });
}
