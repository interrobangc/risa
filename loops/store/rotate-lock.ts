// The lock `risa db rotate` (db-rotate.ts) holds from its staged-file read through promote
// and the proof connect (RISA-1625), so two overlapping runs on the hub's machine can't
// stage and promote different passwords.
//
// takeRotateLock({ env, now }) → { release() }, or null while a live run holds it. The lock
// is the directory LOCK_DIR under the home (env.HOME, else homedir()), made with mkdirSync
// (EEXIST: held), holding HOLDER_FILE: { pid, token }. A lock whose pid is gone (kill(pid, 0)
// throws ESRCH) is taken over, however young; a live pid's never, however old (a long
// rotation). Only a lock without a readable HOLDER_FILE (its taker died before writing it)
// goes by age: older than STALE_MS, it is taken over. A takeover happens only while holding
// the takeover directory (`<lock>.takeover`, made the same way, itself taken over past
// TAKEOVER_STALE_MS) and after judging it again there: two takers seeing one stale lock never
// both hold, the loser's removal can't delete the winner's fresh lock. release() removes
// the directory while it is still this handle's (its token), and is safe to call twice.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The lock directory, under the home. */
export const LOCK_DIR = ".risa/hub-url-next.lock";

/** The holder's file inside it. */
export const HOLDER_FILE = "holder.json";

/** A lock without a readable holder file older than this is taken over: past one rotation's longest wait (120 minutes). */
export const STALE_MS = 3 * 60 * 60 * 1000;

/** A takeover directory older than this is a dead taker's: a takeover takes milliseconds. */
export const TAKEOVER_STALE_MS = 60_000;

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

/** Whether DIR's lock is a dead holder's, or holderless and stale, so it can be taken over. */
function takeable(dir: string, now: number) {
  let mtime: number;
  try {
    mtime = statSync(dir).mtimeMs;
  } catch {
    // fallback: removed since the mkdir failed; the retry takes it
    return true;
  }
  const pid = holderOf(dir)?.pid;
  if (Number.isInteger(pid) && (pid as number) > 0) return !alive(pid as number);
  return now - mtime > STALE_MS;
}

/** Whether mkdir made DIR (false: EEXIST). */
function made(dir: string) {
  try {
    mkdirSync(dir);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    return false;
  }
}

/**
 * Replaces DIR's dead or stale lock with a fresh one, holding the takeover directory and
 * judging DIR again under it; false when another taker holds the takeover or got there first.
 */
function takeOver(dir: string, now: () => number) {
  const guard = `${dir}.takeover`;
  if (!made(guard)) {
    try {
      if (now() - statSync(guard).mtimeMs <= TAKEOVER_STALE_MS) return false;
    } catch {
      // fallback: the other taker finished and removed it; the lock is its now
      return false;
    }
    rmSync(guard, { recursive: true, force: true });
    if (!made(guard)) return false;
  }
  try {
    if (!takeable(dir, now())) return false;
    rmSync(dir, { recursive: true, force: true });
    return made(dir);
  } finally {
    rmSync(guard, { recursive: true, force: true });
  }
}

/** Takes the rotation lock; null while a live run holds it. */
export function takeRotateLock({
  env = process.env,
  now = Date.now,
}: { env?: Record<string, string | undefined>; now?: () => number } = {}): { release(): void } | null {
  const dir = join(env.HOME || homedir(), LOCK_DIR);
  mkdirSync(join(dir, ".."), { recursive: true });
  const token = randomBytes(8).toString("hex");
  if (!made(dir)) {
    if (!takeable(dir, now()) || !takeOver(dir, now)) return null;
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
