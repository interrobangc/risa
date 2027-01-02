// The filing queue (fleet-backlog slice 4): the only code that reads or writes a moved
// project's queue folder, `<main>/.loops/.backlog-queue`. On a moved project the six
// queueing commands (add, note, set, done, claim, release) each write an entry here first,
// and a drain (drain.ts drainQueue) sends the entries to the hub in number order.
//
// - `id.json` ({ id, at }): the queue's own id, made exclusively the first time (a linked
//   temp file), so two first users agree on one. The hub counts each queue's entries under
//   it: a folder lost and made again has a new id and starts at f1.
// - `f<n>.json`: one entry ({ n, argv, by, date, branch, head, commit, at, launch? }), written whole
//   to a temporary name and claimed with link(2), so it is complete the moment it appears.
//   The number is above every entry's and above the high-water mark (`.seq.d/<n>`, one
//   empty file per number), which only rises: a number is never used twice, even after its
//   entry is removed. A refused entry is rewritten (renamed over) with { refused,
//   refusedAt, told }, and `telling` once a message of it is tried.
// - `.publishing`: the publication lock, held for milliseconds by a put while it picks its
//   number and links its entry and by a remove while it raises the mark and unlinks; made
//   and taken over as the drain lock is. Under it no put picks a number a remove has
//   covered, and no entry is removed mid-publication.
// - `f<n>.result.json`: entry n's outcome, when another command's drain ran it while its
//   own command (the entry's `pid`, alive) waited for the lock.
// - `.draining`: the drain lock, made exclusively with its holder's pid, taken over only
//   when that pid is dead (under the guard `.draining.guard`), never by age.
// - `.down`: the time a drain last met a dead hub; for DOWN_QUIET_MS after it no one tries.
//
// It imports no hub code and no package: the caller runs the entries.
import {
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";

/** The queue folder, in a main checkout. */
export const queueDir = (main: string) => join(main, ".loops", ".backlog-queue");
/** The most unfiled entries one queue holds. */
export const QUEUE_MAX = 200;
/** A refused entry is removed this long after its refusal. */
export const REFUSED_KEEP_MS = 7 * 86_400_000;
/** After a drain met a dead hub, no one tries it for this long. */
export const DOWN_QUIET_MS = 30_000;

const ID_FILE = "id.json";
const SEQ_DIR = ".seq.d";
const LOCK = ".draining";
const GUARD = ".draining.guard";
const PUBLISH = ".publishing";
const PUBLISH_GUARD = ".publishing.guard";
/** A live holder of the publication lock this long is stuck (stopped): the waiter fails. */
const PUBLISH_WAIT_MS = 30_000;
const DOWN = ".down";
const ENTRY_FILE = /^f(\d+)\.json$/;
const GUARD_STALE_MS = 10_000;

/** A full queue's refusal. */
export class QueueFull extends Error {
  constructor(waiting: number) {
    super(
      `${waiting} backlog commands already wait to be filed in this checkout, the most it holds: nothing was queued`,
    );
    this.name = "QueueFull";
  }
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const tmpName = (dir: string) => join(dir, `.tmp-${process.pid}-${randomBytes(6).toString("hex")}`);
const gone = (path: string) => {
  try {
    unlinkSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
};
const numbersIn = (folder: string, re: RegExp) => {
  try {
    return readdirSync(folder).flatMap((n: string) => {
      const m = re.exec(n);
      return m ? [Number(m[1])] : [];
    });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
};
const entryPath = (dir: string, n: number) => join(dir, `f${n}.json`);
const highWater = (dir: string) => Math.max(0, ...numbersIn(join(dir, SEQ_DIR), /^(\d+)$/));
/** Raise the high-water mark to at least N; never lowers it. */
function raise(dir: string, n: number) {
  const marks = join(dir, SEQ_DIR);
  mkdirSync(marks, { recursive: true });
  writeFileSync(join(marks, String(n)), "");
  for (const m of numbersIn(marks, /^(\d+)$/)) if (m < n) gone(join(marks, String(m)));
}
/** TEXT written whole at PATH (a temp file renamed over it). */
function save(dir: string, path: string, value: unknown) {
  const tmp = tmpName(dir);
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, path);
}

/**
 * The queue's id file, made the first time (exclusively: two first users get one id).
 */
export function queueOf(
  dir: string,
  { now = Date.now() }: { now?: number } = {},
): { id: string; at: string } {
  const file = join(dir, ID_FILE);
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  mkdirSync(dir, { recursive: true });
  const tmp = tmpName(dir);
  writeFileSync(
    tmp,
    `${JSON.stringify({ id: randomBytes(12).toString("hex"), at: new Date(now).toISOString() })}\n`,
  );
  try {
    linkSync(tmp, file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  } finally {
    gone(tmp);
  }
  return JSON.parse(readFileSync(file, "utf8"));
}

/**
 * One entry as read: a put's fields and, once refused, the refusal's; or `unreadable`.
 * `pid` is absent on some: check before use.
 */
export interface QueueEntry {
  n: number;
  argv: string[];
  by: string;
  date: string;
  branch: string;
  head: string;
  commit: string;
  at: string;
  /** The launch that queued it, which the hub judges it by whoever files it. */
  launch?: string;
  pid?: number;
  refused?: string | null;
  refusedAt?: string;
  told?: boolean;
  /** The message it was first put in, named before the send (tellingOf). */
  telling?: string;
  unreadable?: string;
}

/** Every entry, by number; one that can't be read is { n, unreadable: <why> }. */
function entries(dir: string): QueueEntry[] {
  return numbersIn(dir, ENTRY_FILE)
    .sort((a: number, b: number) => a - b)
    .flatMap((n: number) => {
      try {
        const e = JSON.parse(readFileSync(entryPath(dir, n), "utf8"));
        if (!e || typeof e !== "object" || !Array.isArray(e.argv)) throw new Error("not an entry");
        return [{ ...e, n }];
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
        return [{ n, unreadable: err instanceof Error ? err.message : String(err) } as QueueEntry];
      }
    });
}

/** Whether DIR holds any entry (cheap: no file read). */
export const hasEntries = (dir: string) => numbersIn(dir, ENTRY_FILE).length > 0;

/** The entries not filed and not refused, by number (an unreadable one among them). */
export const unfiled = (dir: string) => entries(dir).filter((e) => e.refused == null);
/** The refused entries, by number. */
export const refused = (dir: string) => entries(dir).filter((e) => e.refused != null);

/**
 * Queue ENTRY ({ argv, by, date, branch, head, commit, at }) as f<n>, its number above the
 * highest entry's and the high-water mark; returns n. Past QUEUE_MAX unfiled, QueueFull.
 * The number is picked and the entry linked under the publication lock: no remove raises
 * the mark meanwhile, so the number was never sent. Tests: `beforeLink` runs once the temp
 * file is written (the lock held), `afterLink` once the entry is linked and the lock let go.
 */
export function put(
  dir: string,
  entry: Record<string, unknown>,
  { beforeLink, afterLink }: { beforeLink?: () => void; afterLink?: (n: number) => void } = {},
) {
  const waiting = unfiled(dir).length;
  if (waiting >= QUEUE_MAX) throw new QueueFull(waiting);
  const lock = publishLock(dir);
  let n;
  try {
    n = Math.max(highWater(dir), ...numbersIn(dir, ENTRY_FILE)) + 1;
    for (; ; n++) {
      const tmp = tmpName(dir);
      writeFileSync(tmp, `${JSON.stringify({ ...entry, n }, null, 2)}\n`);
      try {
        beforeLink?.();
        linkSync(tmp, entryPath(dir, n));
        break;
      } catch (e) {
        // Only a put from an older release, outside the lock, can have taken n.
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      } finally {
        gone(tmp);
      }
    }
  } finally {
    lock.release();
  }
  afterLink?.(n);
  return n;
}

/**
 * Mark entry N refused with MESSAGE at AT (ms); `told` false till the backlog session is told.
 */
export function markRefused(dir: string, n: number, message: string, at: number) {
  const e = JSON.parse(readFileSync(entryPath(dir, n), "utf8"));
  save(dir, entryPath(dir, n), {
    ...e,
    refused: message,
    refusedAt: new Date(at).toISOString(),
    told: false,
  });
}

/** The longest text telling of refused entries: under what a message may hold, so its send never fails for length. */
const REFUSED_MAX = 1_800;

/**
 * What tells of the refused entries LIST, whole where it fits; else each entry cut short, then the
 * first of them and a count. The same text for the same entries.
 */
export function refusedText(list: QueueEntry[]): string {
  const head = "backlog: queued while the hub was down, then refused: ";
  const cut = (s: string, to: number) => (s.length > to ? `${s.slice(0, to - 1)}…` : s);
  const whole = list.map((e) => `f${e.n} ${e.argv.join(" ")} (${e.refused})`);
  if (head.length + whole.join("; ").length <= REFUSED_MAX) return head + whole.join("; ");
  const short = list.map((e) => `f${e.n} ${cut(e.argv.join(" "), 150)} (${cut(String(e.refused), 150)})`);
  const shown = short.slice(0, 5);
  const more = short.length - shown.length;
  return `${head}${shown.join("; ")}${more ? `; and ${more} more` : ""} (the backlog's doctor lists them whole)`;
}

/**
 * The refused entries NS not told yet, by the message each goes in: the one an earlier try, or
 * another command's now, put it in, else a new one of the rest, written on them before it is
 * sent. So a message whose sender died after the send is sent again as itself, whatever was
 * refused since; and it always holds every entry put in it, those outside NS too, as the hub
 * keeps the first text sent under its id.
 */
export function tellingOf(dir: string, ns: number[]): { message: string; entries: QueueEntry[] }[] {
  const lock = publishLock(dir);
  try {
    const left = refused(dir).filter((e) => e.told === false);
    const asked = left.filter((e) => ns.includes(e.n));
    const fresh = asked.filter((e) => !e.telling);
    const name = fresh.map((e) => `f${e.n}`).join("-");
    for (const e of fresh) {
      const { n, ...kept } = e;
      save(dir, entryPath(dir, n), { ...kept, telling: name });
      e.telling = name;
    }
    return [...new Set(asked.map((e) => e.telling as string))].map((message) => ({
      message,
      entries: left.filter((e) => e.telling === message),
    }));
  } finally {
    lock.release();
  }
}

/** Mark refused entries NS told. */
export function markTold(dir: string, ns: number[]) {
  for (const n of ns) {
    try {
      const e = JSON.parse(readFileSync(entryPath(dir, n), "utf8"));
      save(dir, entryPath(dir, n), { ...e, told: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }
}

/** Remove entry N, the high-water mark raised to it first. */
export function remove(dir: string, n: number) {
  const lock = publishLock(dir);
  try {
    if (highWater(dir) < n) raise(dir, n);
    gone(entryPath(dir, n));
  } finally {
    lock.release();
  }
}

const resultPath = (dir: string, n: number) => join(dir, `f${n}.result.json`);

/**
 * Leave entry N's outcome for its command, still waiting for the drain lock, when another
 * command's drain ran it: RESULT ({ lines, already } or { error, name, matches }).
 */
export const putResult = (dir: string, n: number, result: Record<string, unknown>) =>
  save(dir, resultPath(dir, n), { ...result, at: Date.now() });

/** Entry N's outcome left by another drain (removed as read), or null. */
export function takeResult(dir: string, n: number) {
  try {
    const r = JSON.parse(readFileSync(resultPath(dir, n), "utf8"));
    gone(resultPath(dir, n));
    return r;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/**
 * Remove the refused entries over REFUSED_KEEP_MS old at NOW (ms), and outcomes no command
 * took within a day (their command had stopped waiting).
 */
export function expire(dir: string, now: number) {
  for (const e of refused(dir)) if (now - Date.parse(e.refusedAt!) > REFUSED_KEEP_MS) remove(dir, e.n);
  for (const n of numbersIn(dir, /^f(\d+)\.result\.json$/))
    try {
      if (Date.now() - statSync(resultPath(dir, n)).mtimeMs > 86_400_000) gone(resultPath(dir, n));
    } catch {
      // fallback: taken meanwhile
    }
}

/** Whether PID is alive (one we may not signal counts). */
export const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};
const lockPid = (path: string) => {
  try {
    return Number(readFileSync(path, "utf8").trim());
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
};

/** Take a dead holder's lock NAME away under its guard GUARDNAME; true when it was removed. */
function takeOver(dir: string, dead: number, name: string, guardName: string) {
  const guard = join(dir, guardName);
  try {
    mkdirSync(guard);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    // A guard is held for milliseconds: an old one is a crashed taker's.
    try {
      if (Date.now() - statSync(guard).mtimeMs > GUARD_STALE_MS) rmdirSync(guard);
    } catch {
      // fallback: gone meanwhile
    }
    return false;
  }
  try {
    const pid = lockPid(join(dir, name));
    if (pid !== dead) return false;
    gone(join(dir, name));
    return true;
  } finally {
    rmdirSync(guard);
  }
}

/**
 * Lock NAME in DIR: the file with this process's pid, made exclusively; a dead holder's is
 * taken over (under GUARDNAME), a live one's never (whatever its age). Waits up to WAITMS;
 * then null.
 */
function pidLock(
  dir: string,
  name: string,
  guardName: string,
  waitMs: number,
  pollMs: number,
): { release: () => void } | null {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  const until = Date.now() + waitMs;
  for (;;) {
    const tmp = tmpName(dir);
    writeFileSync(tmp, `${process.pid}\n`);
    let got = false;
    try {
      linkSync(tmp, path);
      got = true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    } finally {
      gone(tmp);
    }
    if (got)
      return {
        release: () => {
          if (lockPid(path) === process.pid) gone(path);
        },
      };
    const pid = lockPid(path);
    if (pid !== null && (!Number.isSafeInteger(pid) || pid <= 0 || !alive(pid))) {
      if (takeOver(dir, pid, name, guardName)) continue;
    } else if (pid === null) continue;
    if (Date.now() >= until) return null;
    sleep(Math.min(pollMs, Math.max(1, until - Date.now())));
  }
}

/**
 * The drain lock (`.draining`): a dead holder's is taken over, a live one's never. Waits up
 * to WAITMS; then null.
 */
export const drainLock = (dir: string, { waitMs = 0 }: { waitMs?: number } = {}) =>
  pidLock(dir, LOCK, GUARD, waitMs, 200);

/** The publication lock (`.publishing`), held for milliseconds; a holder stuck past PUBLISH_WAIT_MS fails the waiter. */
function publishLock(dir: string) {
  const lock = pidLock(dir, PUBLISH, PUBLISH_GUARD, PUBLISH_WAIT_MS, 5);
  if (!lock)
    throw new Error(
      `the filing queue's publication lock (${join(dir, PUBLISH)}) is held by a live process that hasn't let go in ${PUBLISH_WAIT_MS / 1000}s`,
    );
  return lock;
}

/** Mark the hub found down at NOW (ms). */
export function downMark(dir: string, now: number) {
  mkdirSync(dir, { recursive: true });
  save(dir, join(dir, DOWN), { at: now });
}

/** Whether a drain found the hub down less than DOWN_QUIET_MS before NOW (ms). */
export function recentlyDown(dir: string, now: number) {
  try {
    const { at } = JSON.parse(readFileSync(join(dir, DOWN), "utf8"));
    return Number.isFinite(at) && now - at >= 0 && now - at < DOWN_QUIET_MS;
  } catch {
    // fallback: no mark, or one half written: the hub is tried
    return false;
  }
}
