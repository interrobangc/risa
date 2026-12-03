// The asks store's storage (fleet-state-3): the only code that reads or writes an ask's
// storage. `asks.mjs` keeps every rule and calls `storeFor(dir)` for each read and write.
//
// The files form: one JSON file per ask in the asks folder (`<dir>/<id>.json`), an archived
// ask in `<dir>/archive/<id>.json` (one rename, so a reader sees it in one folder or the
// other). A create takes the next free id exclusively (link(2) of a fully written temp file,
// so a reader never sees half a file and two creates never share an id), retrying the next
// id when another create won; the id count reads the folder, then the archive, so no id is
// reused. A change takes the ask's lock (`.<id>.lock`, created exclusively; a dead holder's is
// taken over under `.<id>.takeover`, so two takers never both remove it and a fresh lock is
// never removed), re-reads the ask inside it and writes before letting go. A change reads
// the folder only: an id found only in the archive is refused (read-only).
import {
  closeSync,
  fstatSync,
  linkSync,
  openSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export class AskError extends Error {}

const ID_FILE = /^a(\d+)\.json$/;

/** How long answering, settling or dismissing waits for another one's lock on the same ask. */
export const LOCK_WAIT_MS = 5000;
/** The archive folder's name, inside the asks folder. */
export const ARCHIVE = "archive";
/** A lock this old is taken over even if its holder looks alive (a reused pid). */
const LOCK_STALE_MS = 60_000;

const tmpName = (dir) => join(dir, `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);

/** @param {string} dir @returns {number[]} the numbers of the ids in dir (the folder only) */
const folderIds = (dir) => {
  let names;
  try {
    names = readdirSync(dir);
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  return names.flatMap((n) => {
    const m = ID_FILE.exec(n);
    return m ? [Number(m[1])] : [];
  });
};

/** @param {string} dir @returns {number[]} the ids in dir, then its archive (folder first: a move is seen in one) */
const idNumbers = (dir) => [...folderIds(dir), ...folderIds(join(dir, ARCHIVE))];

/** The ask in one folder, or null when it has none. */
const readIn = (folder, id) => {
  if (!/^a\d+$/.test(id)) return null;
  try {
    return JSON.parse(readFileSync(join(folder, `${id}.json`), "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
};

const save = (dir, ask) => {
  const tmp = tmpName(dir);
  writeFileSync(tmp, JSON.stringify(ask, null, 2) + "\n");
  renameSync(tmp, join(dir, `${ask.id}.json`));
  return ask;
};

/** The writers' read: the folder only; an id found only in the archive is refused. */
const mustGet = (dir, id) => {
  const ask = readIn(dir, id);
  if (ask) return ask;
  if (readIn(join(dir, ARCHIVE), id))
    throw new AskError(`${id} is archived (answered or dismissed): read-only`);
  throw new AskError(`no ask ${id}`);
};

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** A lock file's text and mtime, read from one open file, or null when it's gone. */
const readLock = (path) => {
  let fd;
  try {
    fd = openSync(path, "r");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
  try {
    return { mtimeMs: fstatSync(fd).mtimeMs, text: readFileSync(fd, "utf8") };
  } finally {
    closeSync(fd);
  }
};

/** Whether a read lock's holder is gone: its pid is dead, or it is older than LOCK_STALE_MS. */
const holderGone = ({ text, mtimeMs }) => {
  if (Date.now() - mtimeMs > LOCK_STALE_MS) return true;
  const pid = Number(text.split(" ")[0]);
  if (!Number.isInteger(pid) || pid <= 0) return false; // being written
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return e.code === "ESRCH";
  }
};

const lockIsStale = (lock) => {
  const read = readLock(lock);
  return read !== null && holderGone(read);
};

/** A takeover mutex this old belongs to a taker that died inside it (it holds one for a read and an unlink). */
const TAKEOVER_STALE_MS = 5000;

/**
 * Remove a stale lock under the ask's takeover mutex (`.<id>.takeover`, created
 * exclusively), judging it again inside: two takers that both saw it stale can't
 * both remove it, so neither deletes the lock the other took fresh after. Only
 * takers remove another's lock, and only here, so a lock judged inside the mutex
 * stays the one removed. Returns false when another taker holds the mutex.
 * @returns {boolean}
 */
const takeOver = (lock, mutex) => {
  try {
    writeFileSync(mutex, String(process.pid), { flag: "wx" });
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    const held = readLock(mutex);
    if (held && Date.now() - held.mtimeMs > TAKEOVER_STALE_MS) rmSync(mutex, { force: true });
    return false;
  }
  try {
    if (lockIsStale(lock)) rmSync(lock, { force: true });
    return true;
  } finally {
    rmSync(mutex, { force: true });
  }
};

/**
 * Run fn with the ask's lock held: the one exclusive step answering, settling
 * and dismissing share. Waits up to waitMs for another holder (a dead one is
 * taken over, atomically: see takeOver), then throws. `afterStaleCheck` is a
 * test hook, called between judging a lock stale and taking it over.
 * @template T @param {string} dir @param {string} id @param {() => T} fn
 * @param {{ waitMs?: number, afterStaleCheck?: () => void }} [opts] @returns {T}
 */
export function withAskLock(dir, id, fn, { waitMs = LOCK_WAIT_MS, afterStaleCheck } = {}) {
  if (!/^a\d+$/.test(id)) throw new AskError(`no ask ${id}`);
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, `.${id}.lock`);
  const mutex = join(dir, `.${id}.takeover`);
  const token = `${process.pid} ${Math.random().toString(36).slice(2)}`;
  const end = Date.now() + waitMs;
  for (;;) {
    try {
      writeFileSync(lock, token, { flag: "wx" });
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    if (lockIsStale(lock)) {
      afterStaleCheck?.();
      if (takeOver(lock, mutex)) continue;
    }
    if (Date.now() >= end)
      throw new AskError(`${id} is busy: another answer or default holds it (try again)`);
    pause(20);
  }
  try {
    return fn();
  } finally {
    try {
      if (readFileSync(lock, "utf8") === token) unlinkSync(lock);
    } catch {
      /* already gone */
    }
  }
}

/**
 * @typedef {{ ask: any, archived: boolean }} Stored
 * @typedef {{
 *   form: "files",
 *   list: (opts?: { archived?: boolean }) => Stored[],
 *   read: (id: string) => Stored | null,
 *   create: (ask: any) => any,
 *   change: (id: string, fn: (ask: any) => any, opts?: { lockWaitMs?: number }) => any,
 *   archive: (ids: string[], at?: number, opts?: { lockWaitMs?: number, still?: (ask: any) => boolean }) => any[],
 * }} AsksStore
 */

/**
 * The files form of the store for the asks folder DIR.
 * @param {string} dir @returns {AsksStore}
 */
function filesStore(dir) {
  return {
    form: "files",
    // Every ask, by number: the folder's, then (archived) the archive's not in the folder.
    list({ archived = false } = {}) {
      const inFolder = new Set(folderIds(dir));
      const old = archived ? folderIds(join(dir, ARCHIVE)).filter((n) => !inFolder.has(n)) : [];
      return [...[...inFolder].map((n) => [n, false]), ...old.map((n) => [n, true])]
        .sort((x, y) => Number(x[0]) - Number(y[0]))
        .flatMap(([n, old]) => {
          const id = `a${n}`;
          // A folder ask moved to the archive meanwhile is read there.
          const ask = old ? readIn(join(dir, ARCHIVE), id) : readIn(dir, id);
          if (ask) return [{ ask, archived: Boolean(old) }];
          const moved = old ? null : readIn(join(dir, ARCHIVE), id);
          return moved ? [{ ask: moved, archived: true }] : [];
        });
    },
    read(id) {
      const ask = readIn(dir, id);
      if (ask) return { ask, archived: false };
      const old = readIn(join(dir, ARCHIVE), id);
      return old ? { ask: old, archived: true } : null;
    },
    // Takes the next free id: `{ id, ...ask }`, returned as written.
    create(ask) {
      mkdirSync(dir, { recursive: true });
      let n = Math.max(0, ...idNumbers(dir)) + 1;
      for (;;) {
        const id = `a${n}`;
        const record = { id, ...ask };
        const tmp = tmpName(dir);
        writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n");
        try {
          linkSync(tmp, join(dir, `${id}.json`));
          return record;
        } catch (e) {
          if (e.code !== "EEXIST") throw e;
          n++;
        } finally {
          unlinkSync(tmp);
        }
      }
    },
    // Under the ask's lock: fn(ask) returns the ask to write, or null to write nothing.
    // Returns what was written, or null. A missing or archived id is refused (AskError).
    change(id, fn, { lockWaitMs } = {}) {
      return withAskLock(
        dir,
        id,
        () => {
          const next = fn(mustGet(dir, id));
          return next == null ? null : save(dir, next);
        },
        { waitMs: lockWaitMs },
      );
    },
    // Each id moved to the archive under its lock, while `still` holds for it re-read there;
    // a busy, gone or no-longer-due one is left. Returns the archived asks (as they were).
    archive(ids, _at, { lockWaitMs, still = () => true } = {}) {
      const archive = join(dir, ARCHIVE);
      const done = [];
      for (const id of ids) {
        try {
          const a = withAskLock(
            dir,
            id,
            () => {
              const fresh = readIn(dir, id);
              if (!fresh || !still(fresh)) return null;
              mkdirSync(archive, { recursive: true });
              renameSync(join(dir, `${id}.json`), join(archive, `${id}.json`));
              return fresh;
            },
            { waitMs: lockWaitMs },
          );
          if (a) done.push(a);
        } catch (e) {
          if (!(e instanceof AskError)) throw e;
        }
      }
      return done;
    },
  };
}

/**
 * The store for the asks folder DIR. Only the files form so far; the hub form (a folder
 * marked `.on-hub`) comes with the hub's asks operations.
 * @param {string} dir @param {{ env?: Record<string, string | undefined> }} [_opts]
 * @returns {AsksStore}
 */
export function storeFor(dir, _opts = {}) {
  return filesStore(dir);
}
