// The lock `risa db rotate` (db-rotate.ts) holds from its staged-file read through promote
// and the proof connect (RISA-1625), so two overlapping runs on the hub's machine can't
// stage and promote different passwords.
//
// takeRotateLock({ env, now }) → { release() }, or null while a live run holds it. The lock
// is the directory LOCK_DIR under the home (env.HOME, else homedir()), made with mkdirSync
// (EEXIST: held), holding HOLDER_FILE: { pid, token }. A lock whose pid is gone (kill(pid, 0)
// throws ESRCH) or whose directory is older than STALE_MS is taken over. release() removes
// the directory while it is still this handle's (its token), and is safe to call twice.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The lock directory, under the home. */
export const LOCK_DIR = ".risa/hub-url-next.lock";

/** The holder's file inside it. */
export const HOLDER_FILE = "holder.json";

/** A lock older than this is taken over: past one rotation's longest wait (120 minutes). */
export const STALE_MS = 3 * 60 * 60 * 1000;

/** Whether PID names a live process (EPERM: alive, someone else's). */
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** The holder's { pid, token } in DIR, or null while it is unwritten or unreadable. */
function holderOf(dir: string): { pid?: unknown; token?: unknown } | null {
  try {
    return JSON.parse(readFileSync(join(dir, HOLDER_FILE), "utf8"));
  } catch {
    // fallback: the holder is between its mkdir and its write, or the file is gone
    return null;
  }
}

/** Whether DIR's lock is a dead or a stale holder's, so it can be taken over. */
function takeable(dir: string, now: number) {
  let mtime: number;
  try {
    mtime = statSync(dir).mtimeMs;
  } catch {
    // fallback: removed since the mkdir failed; the retry takes it
    return true;
  }
  if (now - mtime > STALE_MS) return true;
  const pid = holderOf(dir)?.pid;
  return Number.isInteger(pid) && (pid as number) > 0 && !alive(pid as number);
}

/** Takes the rotation lock; null while a live run holds it. */
export function takeRotateLock({
  env = process.env,
  now = Date.now,
}: { env?: Record<string, string | undefined>; now?: () => number } = {}): { release(): void } | null {
  const dir = join(env.HOME || homedir(), LOCK_DIR);
  mkdirSync(join(dir, ".."), { recursive: true });
  const token = randomBytes(8).toString("hex");
  for (let tries = 0; ; tries++) {
    try {
      mkdirSync(dir);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      if (tries > 0 || !takeable(dir, now())) return null;
      rmSync(dir, { recursive: true, force: true });
    }
  }
  writeFileSync(join(dir, HOLDER_FILE), `${JSON.stringify({ pid: process.pid, token })}\n`);
  let held = true;
  return {
    release() {
      if (!held) return;
      held = false;
      if (holderOf(dir)?.token === token) rmSync(dir, { recursive: true, force: true });
    },
  };
}
