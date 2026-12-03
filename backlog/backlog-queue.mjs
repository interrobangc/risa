// The filing queue (fleet-backlog slice 4): the only code that reads or writes a moved
// project's queue folder, `<main>/.loops/.backlog-queue`. On a moved project the six
// queueing commands (add, note, set, done, claim, release) each write an entry here first,
// and a drain (backlog.mjs drainQueue) sends the entries to the hub in number order.
//
// - `id.json` ({ id, at }): the queue's own id, made exclusively the first time (a linked
//   temp file), so two first users agree on one. The hub counts each queue's entries under
//   it: a folder lost and made again has a new id and starts at f1.
// - `f<n>.json`: one entry ({ n, argv, by, date, branch, head, commit, at }), written whole
//   to a temporary name and claimed with link(2), so it is complete the moment it appears
//   and two puts never share a number. The number is above every entry's and above the
//   high-water mark (`.seq.d/<n>`, one empty file per number), which only rises: a number
//   is never used twice, even after its entry is removed. A refused entry is rewritten
//   (renamed over) with { refused, refusedAt, told }.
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

/** The queue folder, in a main checkout. @param {string} main */
export const queueDir = (main) => join(main, ".loops", ".backlog-queue");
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
const DOWN = ".down";
const ENTRY_FILE = /^f(\d+)\.json$/;
const GUARD_STALE_MS = 10_000;

/** A full queue's refusal. */
export class QueueFull extends Error {
  constructor(/** @type {number} */ waiting) {
    super(
      `${waiting} backlog commands already wait to be filed in this checkout, the most it holds: nothing was queued`,
    );
    this.name = "QueueFull";
  }
}

const sleep = (/** @type {number} */ ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const tmpName = (/** @type {string} */ dir) =>
  join(dir, `.tmp-${process.pid}-${randomBytes(6).toString("hex")}`);
const gone = (/** @type {string} */ path) => {
  try {
    unlinkSync(path);
  } catch (e) {
    if (/** @type {any} */ (e).code !== "ENOENT") throw e;
  }
};
const numbersIn = (/** @type {string} */ folder, /** @type {RegExp} */ re) => {
  try {
    return readdirSync(folder).flatMap((n) => {
      const m = re.exec(n);
      return m ? [Number(m[1])] : [];
    });
  } catch (e) {
    if (/** @type {any} */ (e).code === "ENOENT") return [];
    throw e;
  }
};
const entryPath = (/** @type {string} */ dir, /** @type {number} */ n) => join(dir, `f${n}.json`);
const highWater = (/** @type {string} */ dir) => Math.max(0, ...numbersIn(join(dir, SEQ_DIR), /^(\d+)$/));
/** Raise the high-water mark to at least N; never lowers it. */
function raise(/** @type {string} */ dir, /** @type {number} */ n) {
  const marks = join(dir, SEQ_DIR);
  mkdirSync(marks, { recursive: true });
  writeFileSync(join(marks, String(n)), "");
  for (const m of numbersIn(marks, /^(\d+)$/)) if (m < n) gone(join(marks, String(m)));
}
/** TEXT written whole at PATH (a temp file renamed over it). */
function save(/** @type {string} */ dir, /** @type {string} */ path, /** @type {any} */ value) {
  const tmp = tmpName(dir);
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, path);
}

/**
 * The queue's id file, made the first time (exclusively: two first users get one id).
 * @param {string} dir @param {{ now?: number }} [opts] @returns {{ id: string, at: string }}
 */
export function queueOf(dir, { now = Date.now() } = {}) {
  const file = join(dir, ID_FILE);
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    if (/** @type {any} */ (e).code !== "ENOENT") throw e;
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
    if (/** @type {any} */ (e).code !== "EEXIST") throw e;
  } finally {
    gone(tmp);
  }
  return JSON.parse(readFileSync(file, "utf8"));
}

/**
 * Every entry, by number; one that can't be read is { n, unreadable: <why> }.
 * @param {string} dir @returns {any[]}
 */
function entries(dir) {
  return numbersIn(dir, ENTRY_FILE)
    .sort((a, b) => a - b)
    .flatMap((n) => {
      try {
        const e = JSON.parse(readFileSync(entryPath(dir, n), "utf8"));
        if (!e || typeof e !== "object" || !Array.isArray(e.argv)) throw new Error("not an entry");
        return [{ ...e, n }];
      } catch (err) {
        if (/** @type {any} */ (err).code === "ENOENT") return [];
        return [{ n, unreadable: err instanceof Error ? err.message : String(err) }];
      }
    });
}

/** Whether DIR holds any entry (cheap: no file read). @param {string} dir */
export const hasEntries = (dir) => numbersIn(dir, ENTRY_FILE).length > 0;

/** The entries not filed and not refused, by number (an unreadable one among them). @param {string} dir */
export const unfiled = (dir) => entries(dir).filter((e) => e.refused == null);
/** The refused entries, by number. @param {string} dir */
export const refused = (dir) => entries(dir).filter((e) => e.refused != null);

/**
 * Queue ENTRY ({ argv, by, date, branch, head, commit, at }) as f<n>, its number above the
 * highest entry's and the high-water mark; returns n. Past QUEUE_MAX unfiled, QueueFull.
 * `beforeLink` (tests) runs once the temp file is written.
 * @param {string} dir @param {Record<string, any>} entry
 * @param {{ beforeLink?: () => void }} [opts]
 */
export function put(dir, entry, { beforeLink } = {}) {
  const waiting = unfiled(dir).length;
  if (waiting >= QUEUE_MAX) throw new QueueFull(waiting);
  mkdirSync(dir, { recursive: true });
  let n = Math.max(highWater(dir), ...numbersIn(dir, ENTRY_FILE)) + 1;
  for (;;) {
    const tmp = tmpName(dir);
    writeFileSync(tmp, `${JSON.stringify({ ...entry, n }, null, 2)}\n`);
    try {
      beforeLink?.();
      linkSync(tmp, entryPath(dir, n));
    } catch (e) {
      if (/** @type {any} */ (e).code !== "EEXIST") throw e;
      n = Math.max(n + 1, highWater(dir) + 1);
      continue;
    } finally {
      gone(tmp);
    }
    // Another put took n, was filed and removed while this one paused (remove raises the
    // mark before the entry goes): n may already be applied, so it is given up and the next
    // number above the mark taken. A number published here is above every one sent: a sent
    // entry stays until the mark covers it.
    const mark = highWater(dir);
    if (mark >= n) {
      gone(entryPath(dir, n));
      n = Math.max(n + 1, mark + 1);
      continue;
    }
    return n;
  }
}

/**
 * Mark entry N refused with MESSAGE at AT (ms); `told` false till the backlog session is told.
 * @param {string} dir @param {number} n @param {string} message @param {number} at
 */
export function markRefused(dir, n, message, at) {
  const e = JSON.parse(readFileSync(entryPath(dir, n), "utf8"));
  save(dir, entryPath(dir, n), {
    ...e,
    refused: message,
    refusedAt: new Date(at).toISOString(),
    told: false,
  });
}

/** Mark refused entries NS told. @param {string} dir @param {number[]} ns */
export function markTold(dir, ns) {
  for (const n of ns) {
    try {
      const e = JSON.parse(readFileSync(entryPath(dir, n), "utf8"));
      save(dir, entryPath(dir, n), { ...e, told: true });
    } catch (err) {
      if (/** @type {any} */ (err).code !== "ENOENT") throw err;
    }
  }
}

/** Remove entry N, the high-water mark raised to it first. @param {string} dir @param {number} n */
export function remove(dir, n) {
  if (highWater(dir) < n) raise(dir, n);
  gone(entryPath(dir, n));
}

const resultPath = (/** @type {string} */ dir, /** @type {number} */ n) => join(dir, `f${n}.result.json`);

/**
 * Leave entry N's outcome for its command, still waiting for the drain lock, when another
 * command's drain ran it: RESULT ({ lines, already } or { error, name, matches }).
 * @param {string} dir @param {number} n @param {Record<string, any>} result
 */
export const putResult = (dir, n, result) => save(dir, resultPath(dir, n), { ...result, at: Date.now() });

/** Entry N's outcome left by another drain (removed as read), or null. @param {string} dir @param {number} n */
export function takeResult(dir, n) {
  try {
    const r = JSON.parse(readFileSync(resultPath(dir, n), "utf8"));
    gone(resultPath(dir, n));
    return r;
  } catch (e) {
    if (/** @type {any} */ (e).code === "ENOENT") return null;
    throw e;
  }
}

/**
 * Remove the refused entries over REFUSED_KEEP_MS old at NOW (ms), and outcomes no command
 * took within a day (their command had stopped waiting).
 * @param {string} dir @param {number} now
 */
export function expire(dir, now) {
  for (const e of refused(dir)) if (now - Date.parse(e.refusedAt) > REFUSED_KEEP_MS) remove(dir, e.n);
  for (const n of numbersIn(dir, /^f(\d+)\.result\.json$/))
    try {
      if (Date.now() - statSync(resultPath(dir, n)).mtimeMs > 86_400_000) gone(resultPath(dir, n));
    } catch {
      // taken meanwhile
    }
}

/** Whether PID is alive (one we may not signal counts). */
export const alive = (/** @type {number} */ pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {any} */ (e).code === "EPERM";
  }
};
const lockPid = (/** @type {string} */ path) => {
  try {
    return Number(readFileSync(path, "utf8").trim());
  } catch (e) {
    if (/** @type {any} */ (e).code === "ENOENT") return null;
    throw e;
  }
};

/** Take a dead holder's lock away under the guard; true when it was removed. */
function takeOver(/** @type {string} */ dir, /** @type {number} */ dead) {
  const guard = join(dir, GUARD);
  try {
    mkdirSync(guard);
  } catch (e) {
    if (/** @type {any} */ (e).code !== "EEXIST") throw e;
    // A guard is held for milliseconds: an old one is a crashed taker's.
    try {
      if (Date.now() - statSync(guard).mtimeMs > GUARD_STALE_MS) rmdirSync(guard);
    } catch {
      // gone meanwhile
    }
    return false;
  }
  try {
    const pid = lockPid(join(dir, LOCK));
    if (pid !== dead) return false;
    gone(join(dir, LOCK));
    return true;
  } finally {
    rmdirSync(guard);
  }
}

/**
 * The drain lock: `.draining` with this process's pid, made exclusively; a dead holder's is
 * taken over, a live one's never (whatever its age). Waits up to WAITMS; then null.
 * @param {string} dir @param {{ waitMs?: number }} [opts]
 * @returns {{ release: () => void } | null}
 */
export function drainLock(dir, { waitMs = 0 } = {}) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, LOCK);
  const until = Date.now() + waitMs;
  for (;;) {
    const tmp = tmpName(dir);
    writeFileSync(tmp, `${process.pid}\n`);
    let got = false;
    try {
      linkSync(tmp, path);
      got = true;
    } catch (e) {
      if (/** @type {any} */ (e).code !== "EEXIST") throw e;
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
      if (takeOver(dir, pid)) continue;
    } else if (pid === null) continue;
    if (Date.now() >= until) return null;
    sleep(Math.min(200, Math.max(1, until - Date.now())));
  }
}

/** Mark the hub found down at NOW (ms). @param {string} dir @param {number} now */
export function downMark(dir, now) {
  mkdirSync(dir, { recursive: true });
  save(dir, join(dir, DOWN), { at: now });
}

/** Whether a drain found the hub down less than DOWN_QUIET_MS before NOW (ms). @param {string} dir @param {number} now */
export function recentlyDown(dir, now) {
  try {
    const { at } = JSON.parse(readFileSync(join(dir, DOWN), "utf8"));
    return Number.isFinite(at) && now - at >= 0 && now - at < DOWN_QUIET_MS;
  } catch {
    return false;
  }
}
