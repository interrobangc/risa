// The asks store's storage (fleet-state-3): the only code that reads or writes an ask's
// storage. `asks.ts` and `ask-list.ts` keep every rule and call `storeFor(dir)` for each read and write.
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
//
// The hub form (a folder holding the marker file ON_HUB): the asks are rows of the hub's
// `asks` table (loops/store/hub-ops.ts asks.*), called directly (defaultHub, never viaHub: no
// quiet period, no cache); no file is read or written, and HubDown and HubOld pass through.
// The project is the store name (config.ts storeNameOf) of the folder's own checkout's
// config, wherever the caller runs; the machine is thisMachine(env). An ask read from the
// hub carries the `machine` that filed it. A change reads the row and its revision, applies
// its function and writes at that revision, again from the read while another write moved
// it, until lockWaitMs, then "is busy" as the files form says.
//
// The move (attention/asks-import.ts) holds the folder lock IMPORTING while it sends a folder's asks
// and writes the marker (`{ v: 1, project, at, renumbered, sent }`, updateMarker). The files
// form's create and change wait while it stands (up to MOVE_WAIT_MS, then "is busy") and
// choose the form again; each checks again once its write is its own: a change once it holds
// the ask's lock (finding the lock or the marker, it lets go, waits and chooses again), a
// create right after its link (finding the marker, it sends its own ask and returns the hub's
// id; finding only the lock, it waits for its end and looks again). For a day after the move,
// the hub form refuses an id the marker lists renumbered, naming the new one; one set aside
// (asks-aside.ts) reads as that old ask and refuses a change.
//
// The queue (fleet-state-3-2, asks-queue.ts, the hub form only): a create asked to queue
// (`queue: true`) that finds the hub down (HubDown) puts the ask in the folder's `.queue` and
// returns it with its local id q<n> and `queued: true`. Every create first drains the queue
// when it holds an unfiled entry (so order is kept), each hub create of the drain limited to
// DRAIN_CALL_MS; a drain that found the hub out makes the create queue at once (or throw that
// error, without `queue` or on HubOld), with no second try. Read and change accept q<n>: a
// filed one acts on its hub ask; an unfiled one reads as its queued document and refuses a
// change; a refused one fails with the hub's message.
import {
  closeSync,
  existsSync,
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
import { dirname, join } from "node:path";
import { AskError, inProject } from "./ask-record.ts";
import { DRAIN_CALL_MS, QueueFull, drain, find, hasUnfiled, newKey, put } from "./asks-queue.ts";
import { CONFIG_NAME, configIn, loadConfig, storeNameOf } from "../config/config.ts";
import { withRetry } from "../store/hub-db.ts";
import { defaultHub, hereHub, hubEnv, thisMachine } from "../store/live-backend.ts";
import { seatLaunchOf } from "../store/seat-launch.ts";
import { hubCallNow } from "../store/tick-hub.ts";

const ID_FILE = /^a(\d+)\.json$/;

/** How long answering, settling or dismissing waits for another one's lock on the same ask. */
export const LOCK_WAIT_MS = 5000;
/** The marker file that puts an asks folder on the hub. */
export const ON_HUB = ".on-hub";
type EnvVars = Record<string, string | undefined>;
/** The asks folder in the loops folder LOOPS: RISA_ASKS_DIR, else its `.asks`. */
export const asksIn = (loops: string, env: EnvVars = process.env): string =>
  env.RISA_ASKS_DIR || join(loops, ".asks");
/** MAIN's asks folder: the one in its `.loops` (asksIn). */
export const asksDirOf = (main: string, env: EnvVars = process.env): string =>
  asksIn(join(main, ".loops"), env);
/** The archive folder's name, inside the asks folder. */
export const ARCHIVE = "archive";
/** The folder a checkout's own old asks are set aside in, unread, when its project's were on the hub already (asks-aside.ts). */
export const ASIDE = "aside";
/** A lock this old is taken over even if its holder looks alive (a reused pid). */
const LOCK_STALE_MS = 60_000;

const tmpName = (dir: string) => join(dir, `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);

/** The numbers of the ids in dir (the folder only). */
const folderIds = (dir: string): number[] => {
  let names;
  try {
    names = readdirSync(dir);
  } catch (e) {
    if ((e as { code?: string }).code === "ENOENT") return [];
    throw e;
  }
  return names.flatMap((n: string) => {
    const m = ID_FILE.exec(n);
    return m ? [Number(m[1])] : [];
  });
};

/** The ids in dir, then its archive (folder first: a move is seen in one) and those set aside: none is used again. */
const idNumbers = (dir: string) => [dir, join(dir, ARCHIVE), join(dir, ASIDE)].flatMap(folderIds);

/** The ask in one folder, or null when it has none. */
const readIn = (folder: string, id: string): any => {
  if (!/^a\d+$/.test(id)) return null;
  try {
    return JSON.parse(readFileSync(join(folder, `${id}.json`), "utf8"));
  } catch (e) {
    if ((e as { code?: string }).code === "ENOENT") return null;
    throw e;
  }
};

const save = (dir: string, ask: any) => {
  const tmp = tmpName(dir);
  writeFileSync(tmp, JSON.stringify(ask, null, 2) + "\n");
  renameSync(tmp, join(dir, `${ask.id}.json`));
  return ask;
};

/** The writers' read: the folder only; an id found only in the archive is refused. */
const mustGet = (dir: string, id: string) => {
  const ask = readIn(dir, id);
  if (ask) return ask;
  if (readIn(join(dir, ARCHIVE), id))
    throw new AskError(`${id} is archived (answered or dismissed): read-only`);
  throw new AskError(`no ask ${id}`);
};

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** A lock file's text and mtime, read from one open file, or null when it's gone. */
const readLock = (path: string): { mtimeMs: number; text: string } | null => {
  let fd;
  try {
    fd = openSync(path, "r");
  } catch (e) {
    if ((e as { code?: string }).code === "ENOENT") return null;
    throw e;
  }
  try {
    return { mtimeMs: fstatSync(fd).mtimeMs, text: readFileSync(fd, "utf8") };
  } finally {
    closeSync(fd);
  }
};

/** Whether a read lock's holder is gone: its pid is dead, or it is older than LOCK_STALE_MS. */
const holderGone = ({ text, mtimeMs }: { text: string; mtimeMs: number }) => {
  if (Date.now() - mtimeMs > LOCK_STALE_MS) return true;
  const pid = Number(text.split(" ")[0]);
  if (!Number.isInteger(pid) || pid <= 0) return false; // being written
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as { code?: string }).code === "ESRCH";
  }
};

const lockIsStale = (lock: string) => {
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
 */
const takeOver = (lock: string, mutex: string): boolean => {
  try {
    writeFileSync(mutex, String(process.pid), { flag: "wx" });
  } catch (e) {
    if ((e as { code?: string }).code !== "EEXIST") throw e;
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
 * Take the lock file LOCK (created exclusively; a dead or stale holder's is taken over under
 * MUTEX, atomically: see takeOver), waiting up to waitMs for another holder, then throwing
 * an AskError saying BUSY. Returns the release, which removes LOCK only while it is still
 * this taker's. `afterStaleCheck` is a test hook, called between judging a lock stale and
 * taking it over.
 */
export function takeLock(
  lock: string,
  mutex: string,
  {
    waitMs = LOCK_WAIT_MS,
    busy,
    afterStaleCheck,
  }: { waitMs?: number; busy: string; afterStaleCheck?: () => void },
): () => void {
  const token = `${process.pid} ${Math.random().toString(36).slice(2)}`;
  const end = Date.now() + waitMs;
  for (;;) {
    try {
      writeFileSync(lock, token, { flag: "wx" });
      break;
    } catch (e) {
      if ((e as { code?: string }).code !== "EEXIST") throw e;
    }
    if (lockIsStale(lock)) {
      afterStaleCheck?.();
      if (takeOver(lock, mutex)) continue;
    }
    if (Date.now() >= end) throw new AskError(busy);
    pause(20);
  }
  return () => {
    try {
      if (readFileSync(lock, "utf8") === token) unlinkSync(lock);
    } catch {
      // fallback: already gone
    }
  };
}

const askBusy = (id: string) => `${id} is busy: another answer or default holds it (try again)`;

/**
 * Run fn with the ask's lock held: the one exclusive step answering, settling
 * and dismissing share. Waits up to waitMs for another holder (a dead one is
 * taken over, atomically: see takeOver), then throws. `afterStaleCheck` is a
 * test hook, called between judging a lock stale and taking it over.
 */
export function withAskLock<T>(
  dir: string,
  id: string,
  fn: () => T,
  { waitMs = LOCK_WAIT_MS, afterStaleCheck }: { waitMs?: number; afterStaleCheck?: () => void } = {},
): T {
  const release = takeAskLock(dir, id, { waitMs, afterStaleCheck });
  try {
    return fn();
  } finally {
    release();
  }
}

/**
 * Take the ask's lock (withAskLock's) and hold it: the release. The move holds each ask's
 * until it lets go of the folder.
 */
export function takeAskLock(
  dir: string,
  id: string,
  { waitMs = LOCK_WAIT_MS, afterStaleCheck }: { waitMs?: number; afterStaleCheck?: () => void } = {},
) {
  if (!/^a\d+$/.test(id)) throw new AskError(`no ask ${id}`);
  mkdirSync(dir, { recursive: true });
  return takeLock(join(dir, `.${id}.lock`), join(dir, `.${id}.takeover`), {
    waitMs,
    busy: askBusy(id),
    afterStaleCheck,
  });
}

// ---- the move (attention/asks-import.ts) ----------------------------------------------

/** The folder lock a move to the hub holds (attention/asks-import.ts moveAsks); the files form's create and change wait on it. */
export const IMPORTING = ".importing";
/** How long a create or change waits for a move: as long as a live holder's lock stands before it is stale. */
export const MOVE_WAIT_MS = LOCK_STALE_MS;
/** A renumbered id is refused by name through its folder this long after the move. */
export const RENUMBERED_MS = 86_400_000;

/** Whether a move holds DIR's folder lock. */
export const moving = (dir: string) => existsSync(join(dir, IMPORTING));

/** Take DIR's folder lock (the move's): the release, or an AskError saying busy after waitMs. */
export function takeMoveLock(dir: string, { waitMs = LOCK_WAIT_MS } = {}) {
  // A checkout that never filed an ask has no folder yet (RISA-1807).
  mkdirSync(dir, { recursive: true });
  return takeLock(join(dir, IMPORTING), join(dir, `${IMPORTING}.takeover`), {
    waitMs,
    busy: "the asks folder is busy: another move to the hub holds it (try again)",
  });
}

/**
 * Wait while DIR's folder lock stands (a dead or stale holder's is taken over and removed),
 * up to waitMs, then an AskError saying BUSY.
 */
function waitWhileMoving(dir: string, busy: string, waitMs = MOVE_WAIT_MS) {
  const lock = join(dir, IMPORTING);
  const end = Date.now() + waitMs;
  for (;;) {
    const read = readLock(lock);
    if (read === null) return;
    if (holderGone(read)) {
      takeOver(lock, join(dir, `${IMPORTING}.takeover`));
      continue;
    }
    if (Date.now() >= end) throw new AskError(busy);
    pause(20);
  }
}

/**
 * The marker's content: `{ v: 1, project, at, renumbered: [{ from, to }], sent: [ids] }`, with
 * `aside: [ids]` where the checkout's own were old and not sent (asks-aside.ts);
 * {} for one written empty (or unreadable); null when DIR is not on the hub.
 */
export function readMarker(dir: string): any {
  let text;
  try {
    text = readFileSync(join(dir, ON_HUB), "utf8");
  } catch (e) {
    if ((e as { code?: string }).code === "ENOENT") return null;
    throw e;
  }
  try {
    const m = JSON.parse(text);
    return typeof m === "object" && m !== null && !Array.isArray(m) ? m : {};
  } catch {
    // fallback: a marker written empty
    return {};
  }
}

/**
 * Write DIR's marker as fn(the marker now, {} when none) gives it, under the marker's own
 * short lock (`.on-hub.lock`), so the move and a create after it never lose each other's
 * sent ids. A whole file renamed in: a reader never sees half a marker.
 */
export function updateMarker(dir: string, fn: (m: any) => any) {
  const release = takeLock(join(dir, `${ON_HUB}.lock`), join(dir, `${ON_HUB}.takeover`), {
    busy: "the asks folder's marker is busy (try again)",
  });
  try {
    const next = fn(readMarker(dir) ?? {});
    const tmp = tmpName(dir);
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
    renameSync(tmp, join(dir, ON_HUB));
    return next;
  } finally {
    release();
  }
}

/**
 * The marker with SENT ids and RENUMBERED pairs added (each once); each id newly added to
 * `sent` also gets its send time NOW in `sentAt` (`{ <id>: <ISO time> }`), which the delete
 * of sent files reads (attention/asks-import.ts clearableAsks). The move's own first marker sets none.
 */
export const withSent = (
  m: any,
  sent: string[],
  renumbered: { from: string; to: string }[] = [],
  now = Date.now(),
) => {
  const had = new Set(m.sent ?? []);
  const at = new Date(now).toISOString();
  const added = [...new Set(sent)].filter((id) => !had.has(id));
  return {
    ...m,
    renumbered: [
      ...(m.renumbered ?? []),
      ...renumbered.filter((r) => !(m.renumbered ?? []).some((x: any) => x.from === r.from)),
    ],
    sent: [...new Set([...(m.sent ?? []), ...sent])],
    ...(added.length || m.sentAt
      ? { sentAt: { ...(m.sentAt ?? {}), ...Object.fromEntries(added.map((id) => [id, at])) } }
      : {}),
  };
};

/** DIR's marker while within RENUMBERED_MS of its `at`; else null. */
function lateMarker(dir: string, now = Date.now()) {
  const m = readMarker(dir);
  const at = Date.parse(m?.at ?? "");
  return Number.isNaN(at) || now - at >= RENUMBERED_MS ? null : m;
}

/**
 * The ask ID was in DIR, for a day after the checkout's own were set aside or left in its archive unsent
 * (asks-aside.ts): whoever holds that number from before, a step waiting on its answer too, means this one.
 */
function oldAsk(dir: string, id: string): any {
  const aside = lateMarker(dir)?.aside;
  if (!Array.isArray(aside)) return null;
  // Marked and not renamed yet, it is still in the folder.
  return aside.includes(id)
    ? (readIn(join(dir, ASIDE), id) ?? readIn(dir, id))
    : readIn(join(dir, ARCHIVE), id);
}

/** Refuse ID, for a day after the move, when it was renumbered or is this checkout's own old ask: the hub's is another. */
function refuseOldId(dir: string, id: string) {
  const to = lateMarker(dir)?.renumbered?.find((r: any) => r?.from === id)?.to;
  if (to)
    throw new AskError(`${id} is now ${to}: it was renumbered when this folder's asks moved to the hub`);
  if (oldAsk(dir, id))
    throw new AskError(
      `${id} was an old ask of this checkout alone, kept in ${dir}, read-only: the project's asks are on the hub`,
    );
}

/**
 * Test hooks: `beforeLink(dir, record)` in a files create between its check and its link;
 * `changeChecked(dir, id)` in a files change between its check and taking the ask's lock;
 * `changeLocked(dir, id)` once it holds the lock, before it checks again; `hub`, the hub form's
 * call when none is passed (in place of defaultHub), called by a queue drain with a third
 * argument, `{ timeoutMs }`.
 */
export const storeHooks: {
  beforeLink?: (dir: string, record: any) => void;
  changeChecked?: (dir: string, id: string) => void;
  changeLocked?: (dir: string, id: string) => void;
  hub?: (op: string, args?: any, opts?: { timeoutMs?: number }) => any;
} = {};

export interface Stored {
  ask: any;
  archived: boolean;
}

export interface AsksStore {
  form: "files" | "hub";
  /** SESSIONS: only the asks these filed. */
  list: (opts?: { archived?: boolean; sessions?: string[] }) => Stored[];
  read: (id: string) => Stored | null;
  /** once: a key; an ask filed under it before, archived too, is the one returned, `reused`, and nothing is filed. */
  create: (ask: any, opts?: { queue?: boolean; once?: string | null }) => any;
  change: (id: string, fn: (ask: any) => any, opts?: { lockWaitMs?: number }) => any;
  archive: (
    ids: string[],
    at?: number,
    opts?: { lockWaitMs?: number; still?: (ask: any) => boolean },
  ) => any[];
}

type HubCall = (op: string, args?: any) => any;
type LimitedCall = (op: string, args: any, opts: { timeoutMs: number; launch?: string }) => any;
type Env = Record<string, string | undefined>;

/**
 * The files form of the store for the asks folder DIR. A create or change waits while a move
 * to the hub holds the folder (IMPORTING), then chooses the form again; each checks again once
 * its write is its own (see create and change).
 */
function filesStore(dir: string, { env, hub }: { env: Env; hub?: HubCall }): AsksStore {
  const again = () => storeFor(dir, { env, hub });
  return {
    form: "files",
    // Every ask, by number: the folder's, then (archived) the archive's not in the folder.
    list({ archived = false, sessions } = {}) {
      const inFolder = new Set(folderIds(dir));
      const old = archived ? folderIds(join(dir, ARCHIVE)).filter((n) => !inFolder.has(n)) : [];
      const listed: [number, boolean][] = [
        ...[...inFolder].map((n): [number, boolean] => [n, false]),
        ...old.map((n): [number, boolean] => [n, true]),
      ];
      return listed
        .sort((x, y) => Number(x[0]) - Number(y[0]))
        .flatMap(([n, old]) => {
          const id = `a${n}`;
          // A folder ask moved to the archive meanwhile is read there.
          const ask = old ? readIn(join(dir, ARCHIVE), id) : readIn(dir, id);
          if (ask) return [{ ask, archived: Boolean(old) }];
          const moved = old ? null : readIn(join(dir, ARCHIVE), id);
          return moved ? [{ ask: moved, archived: true }] : [];
        })
        .filter(({ ask }) => !sessions || sessions.includes(ask.session));
    },
    read(id) {
      const ask = readIn(dir, id);
      if (ask) return { ask, archived: false };
      const old = readIn(join(dir, ARCHIVE), id);
      return old ? { ask: old, archived: true } : null;
    },
    // Takes the next free id: `{ id, ...ask }`, returned as written. After a move to the hub
    // started: linked once the marker stands, it sends itself (asks.import skips one the move's
    // second listing sent too) and returns the hub's id; linked while the move holds the folder
    // and has no marker yet, it waits for the move's end and does the same if the folder is marked.
    create(ask, { once = null } = {}) {
      waitWhileMoving(dir, "the asks folder is busy: a move to the hub holds it (try again)");
      if (onHub(dir)) return again().create(ask, { once });
      mkdirSync(dir, { recursive: true });
      let n = Math.max(0, ...idNumbers(dir)) + 1;
      for (;;) {
        // Looked for after the number is chosen, and again when another ask took it: of two at once, one files.
        const had =
          once &&
          storeFor(dir, { env, hub })
            .list({ archived: true })
            .find((s) => s.ask.queueKey === once);
        if (had) return { ...had.ask, reused: true };
        const id = `a${n}`;
        const record = { id, ...ask, ...(once ? { queueKey: once } : {}) };
        const tmp = tmpName(dir);
        writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n");
        storeHooks.beforeLink?.(dir, record);
        try {
          linkSync(tmp, join(dir, `${id}.json`));
        } catch (e) {
          if ((e as { code?: string }).code !== "EEXIST") throw e;
          n++;
          continue;
        } finally {
          unlinkSync(tmp);
        }
        // A move that holds the folder may have listed this file or not: once it is over, the marker tells.
        if (!onHub(dir))
          waitWhileMoving(dir, `${id} is filed in ${dir}, and a move to the hub still holds it`);
        return onHub(dir) ? sendOwn(dir, record, { env, hub }) : record;
      }
    },
    // Under the ask's lock: fn(ask) returns the ask to write, or null to write nothing.
    // Returns what was written, or null. A missing or archived id is refused (AskError).
    // A move found once the lock is held: the lock dropped, the move waited for, the form
    // chosen again (the hub when the folder is now marked, files when the move failed).
    change(id, fn, opts = {}) {
      waitWhileMoving(dir, askBusy(id));
      if (onHub(dir)) return again().change(id, fn, opts);
      storeHooks.changeChecked?.(dir, id);
      const MOVED = Symbol("moved");
      const written = withAskLock(
        dir,
        id,
        () => {
          storeHooks.changeLocked?.(dir, id);
          if (moving(dir) || onHub(dir)) return MOVED;
          const next = fn(mustGet(dir, id));
          return next == null ? null : save(dir, next);
        },
        { waitMs: opts.lockWaitMs },
      );
      return written === MOVED ? again().change(id, fn, opts) : written;
    },
    // Each id moved to the archive under its lock, while `still` holds for it re-read there;
    // a busy, gone or no-longer-due one is left. Returns the archived asks (as they were).
    archive(ids, _at, { lockWaitMs, still = () => true } = {}) {
      const archive = join(dir, ARCHIVE);
      const done: any[] = [];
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

/** The ids of DIR's unarchived ask files, by number (the move's listing). */
export const askFileIds = (dir: string) =>
  folderIds(dir)
    .sort((x, y) => x - y)
    .map((n) => `a${n}`);

/** The highest ask number in DIR, its archive and those set aside (0: none). */
export const highestNumber = (dir: string) => Math.max(0, ...idNumbers(dir));

/**
 * DIR's ask file ID as its text, parsed, and its mtime; null when it is gone, an AskError naming one that is no JSON.
 */
export function readAskFile(dir: string, id: string): { ask: any; text: string; mtimeMs: number } | null {
  const file = join(dir, `${id}.json`);
  const read = readLock(file);
  if (!read) return null;
  try {
    return { ask: JSON.parse(read.text), text: read.text, mtimeMs: read.mtimeMs };
  } catch (e) {
    throw new AskError(`${file} can't be read: ${(e as Error).message}`);
  }
}

/**
 * Where asks are kept: a checkout's asks folder, or `{ project }`, another project's rows on the hub by its store
 * name (agent-roles-2), which are read and changed from here and never filed.
 */
export type AsksAt = string | { project: string };

/** The ask ID of AT as a reader here names it: another project's as `<project>/<id>`. */
export const askNamed = (at: AsksAt, id: string): string =>
  typeof at === "string" ? id : inProject(at.project, id);

/** Whether the asks folder DIR is on the hub: it holds the marker file ON_HUB. */
export const onHub = (dir: string) => existsSync(join(dir, ON_HUB));

/**
 * The config of the asks folder DIR's own checkout (the main checkout, factsPaths' rule: the
 * folder's grandparent), wherever the caller runs.
 */
export function asksConfigOf(dir: string, env: Env) {
  const main = dirname(dirname(dir));
  return loadConfig({ path: configIn(main) ?? join(main, CONFIG_NAME), env, peer: true }).config;
}

/**
 * The project the asks folder DIR's asks are kept under on the hub: the store name of its
 * own checkout's config.
 */
export const asksProjectOf = (dir: string, env: Env) => storeNameOf(asksConfigOf(dir, env));

/**
 * Send RECORD, a files create's ask linked in a marked folder, to the hub (asks.import, which
 * skips one it holds); its id added to the marker's sent ones. Its file stays. Returns it as
 * the hub keeps it: the hub's id and the filing machine.
 */
function sendOwn(dir: string, record: any, { env, hub }: { env: Env; hub?: HubCall }) {
  const call = hub ?? defaultHub(env);
  const project = asksProjectOf(dir, env);
  const machine = thisMachine(env);
  const r = call("asks.import", { project, machine, home: true, asks: [record], highest: 0 });
  const renumbered = (r?.renumbered ?? []).filter((x: any) => x.from === record.id);
  // Sent, it is no old ask, though a move that held the folder listed its file as one.
  updateMarker(dir, (m) => ({
    ...withSent(m, [record.id], renumbered),
    ...(m.aside ? { aside: m.aside.filter((id: string) => id !== record.id) } : {}),
  }));
  return { ...record, id: renumbered[0]?.to ?? record.id, machine };
}

/** A hub row as the store hands it: the ask with its filing machine. */
const storedRow = (row: any): Stored => ({
  ask: { ...row.ask, machine: row.machine },
  archived: Boolean(row.archived),
});

const toIso = (at: number | undefined) => (at === undefined ? undefined : new Date(at).toISOString());

/**
 * The hub form of the store for the asks at AT. LIMITED is the hub call a queue drain
 * makes, with a time limit. The queue and the marker of renumbered ids are a folder's: another project's
 * asks have neither here, and none is filed.
 */
function hubStore(
  at: AsksAt,
  { env, hub, limited }: { env: Env; hub: HubCall; limited: LimitedCall },
): AsksStore {
  const project = typeof at === "string" ? asksProjectOf(at, env) : at.project;
  const machine = thisMachine(env);
  if (typeof at !== "string") return hubRows(at, project, { hub, notOld: () => {} });
  const dir = at;
  /** Drain DIR's queue now (drain's result). */
  const drainNow = () => drainOn(dir, project, machine, limited);
  /** A queue entry for a q<n> id: refused ones fail with the hub's message. */
  const entryOf = (id: string) => {
    const entry = find(dir, id);
    if (entry?.refused != null) throw new AskError(`${id} was refused by the hub: ${entry.refused}`);
    return entry;
  };
  const rows = hubRows(at, project, { hub, notOld: (id) => refuseOldId(dir, id) });
  const store: AsksStore = {
    ...rows,
    read(id) {
      if (/^q\d+$/.test(id)) {
        const entry = entryOf(id);
        if (!entry) return null;
        if (entry.hubId) return store.read(entry.hubId);
        return {
          ask: { ...entry.doc, id, machine, queued: true, queuedAt: entry.queuedAt },
          archived: false,
        };
      }
      const old = oldAsk(dir, id);
      return old ? { ask: old, archived: true } : rows.read(id);
    },
    create(ask, { queue = false, once = null } = {}) {
      // A create that may queue carries its queue key from the first try, so one the hub
      // committed but whose answer was lost files once (RISA-1864).
      const key = once ?? (queue ? newKey(machine) : null);
      const doc = key ? { ...docOf(ask), queueKey: key } : docOf(ask);
      const queued = () => {
        try {
          const entry = put(dir, doc, {
            machine,
            ...(key ? { key } : {}),
            once: once !== null,
            launch: seatLaunchOf(env),
            now: Date.parse(doc.askedAt) || Date.now(),
          });
          const reused = entry.doc !== doc ? { reused: true } : {};
          return { ...entry.doc, id: entry.id, machine, queued: true, ...reused };
        } catch (e) {
          if (e instanceof QueueFull) throw new AskError(e.message);
          throw e;
        }
      };
      const out = hasUnfiled(dir) ? drainNow().out : null;
      if (out) {
        if (queue && out.name === "HubDown") return queued();
        throw out;
      }
      try {
        const { id, had } = hub("asks.create", { project, machine, ask: doc, ...(key ? { key } : {}) });
        return { id, ...doc, machine, ...(once && had ? { reused: true } : {}) };
      } catch (e) {
        if (queue && (e as Error | null)?.name === "HubDown") return queued();
        throw e;
      }
    },
    change(id, fn, opts = {}) {
      if (/^q\d+$/.test(id)) {
        const entry = entryOf(id);
        if (!entry) throw new AskError(`no ask ${id}`);
        if (!entry.hubId) throw new AskError(`${id} is queued here, not filed yet`);
        return store.change(entry.hubId, fn, opts);
      }
      return rows.change(id, fn, opts);
    },
  };
  return store;
}

/** The document a row keeps: the ask without the machine (its own column). */
const docOf = (ask: any) => {
  const { machine: _m, archived: _a, ...doc } = ask;
  return doc;
};

/** PROJECT's rows on the hub, its asks at AT. NOTOLD refuses an id that was another ask's before the move to the hub. */
function hubRows(
  at: AsksAt,
  project: string,
  { hub, notOld }: { hub: HubCall; notOld: (id: string) => void },
): AsksStore {
  const stored = storedRow;
  const named = (id: string) => askNamed(at, id);
  return {
    form: "hub",
    list({ archived = false, sessions } = {}) {
      // A read changes nothing, so one that didn't get through is asked once more (RISA-3898).
      // Not past 12 s: a call that ran out its whole 30 s isn't waited for twice.
      const ask = withRetry(hub, { delays: [1], budgetMs: 12_000, log: () => {} });
      return ask("asks.list", { project, archived, ...(sessions ? { sessions } : {}) }).map(stored);
    },
    read(id) {
      if (!/^a\d+$/.test(id)) return null;
      notOld(id);
      const row = hub("asks.get", { project, id });
      return row ? stored(row) : null;
    },
    create() {
      throw new AskError(`no ask is filed for ${project} from here: its own sessions file theirs`);
    },
    change(id, fn, { lockWaitMs = LOCK_WAIT_MS } = {}) {
      if (!/^a\d+$/.test(id)) throw new AskError(`no ask ${named(id)}`);
      notOld(id);
      const end = Date.now() + lockWaitMs;
      for (;;) {
        const row = hub("asks.get", { project, id });
        if (!row) throw new AskError(`no ask ${named(id)}`);
        if (row.archived) throw new AskError(`${named(id)} is archived (answered or dismissed): read-only`);
        const next = fn(stored(row).ask);
        if (next == null) return null;
        const doc = { ...docOf(next), id };
        if (hub("asks.update", { project, id, rev: row.rev, ask: doc })?.ok)
          return { ...doc, machine: row.machine };
        if (Date.now() >= end) throw new AskError(askBusy(named(id)));
        pause(20);
      }
    },
    // The ids still unarchived and `still` due, read in one list, archived in one call.
    archive(ids, at, { still = () => true } = {}) {
      if (!ids.length) return [];
      const wanted = new Set(ids);
      const due = hub("asks.list", { project })
        .map(stored)
        .map((s: Stored) => s.ask)
        .filter((a: any) => wanted.has(a.id) && still(a));
      if (!due.length) return [];
      hub("asks.archive", { project, ids: due.map((a: any) => a.id), at: toIso(at) });
      return due;
    },
  };
}

/**
 * The store for the asks at AT: another project's rows on the hub, or for a folder DIR the hub form when DIR holds ON_HUB (hub: the hub call,
 * by default defaultHub(env)), never chosen by whether the hub answers; files otherwise.
 */
export function storeFor(
  at: AsksAt,
  { env = process.env, hub }: { env?: Env; hub?: HubCall } = {},
): AsksStore {
  if (typeof at === "string" && !onHub(at)) return filesStore(at, { env, hub });
  return hubStore(at, {
    env,
    hub: hub ?? storeHooks.hub ?? defaultHub(env),
    limited: limitedCall(env, hub),
  });
}

/**
 * storeFor's list in this process: on the hub one async call, no Node started for it. For a
 * loop that lists again and again. HUB: the hub call of a caller that holds a connection; PROJECT: asksProjectOf's answer, of one that has it.
 */
export async function listStored(
  dir: string,
  {
    archived = false,
    env = process.env,
    hub = hereHub(env as NodeJS.ProcessEnv),
    project,
  }: {
    archived?: boolean;
    env?: Env;
    hub?: (op: string, args?: any) => Promise<any>;
    project?: string;
  } = {},
): Promise<Stored[]> {
  if (!onHub(dir)) return storeFor(dir, { env }).list({ archived });
  const rows = await hub("asks.list", {
    project: project ?? asksProjectOf(dir, env),
    archived,
  });
  return rows.map(storedRow);
}

/**
 * The hub call a queue drain makes, with a time limit: HUB's or the hook's (given the limit
 * as a third argument), else hubCall's own, direct (never viaHub).
 */
export function limitedCall(
  env: Env,
  hub: ((op: string, args?: any, opts?: any) => any) | undefined,
): LimitedCall {
  const given = hub ?? storeHooks.hub;
  if (given) return (op, args, opts) => given(op, args, opts);
  // An entry is its writer's act, whoever files it.
  return (op, args, { timeoutMs, launch }) =>
    hubCallNow(op, args, {
      env: launch ? { ...hubEnv(env), RISA_SEAT_LAUNCH: launch } : hubEnv(env),
      timeoutMs,
    });
}

/**
 * Drain DIR's queue into PROJECT's hub asks, each create through LIMITED with DRAIN_CALL_MS.
 * NOW is the drain's now; the real clock, read per entry, when not given.
 */
const drainOn = (dir: string, project: string, machine: string, limited: LimitedCall, now?: number) =>
  drain(dir, {
    now,
    create: (doc, key, launch) =>
      limited(
        "asks.create",
        { project, machine, ask: doc, key },
        { timeoutMs: DRAIN_CALL_MS, ...(launch ? { launch } : {}) },
      ).id,
  });

/**
 * File the queued asks of DIR, an asks folder on the hub (asks-queue.ts drain's result:
 * { filed: [{ from, to }], refused, out }); nothing for a folder not on the hub or with no
 * unfiled entry. For a wait on a queued id and the dispatcher's tick.
 */
export function drainQueue(
  dir: string,
  {
    env = process.env,
    hub,
    now,
  }: { env?: Env; hub?: (op: string, args?: any, opts?: any) => any; now?: number } = {},
) {
  if (!onHub(dir) || !hasUnfiled(dir)) return { filed: [], refused: [], out: null };
  return drainOn(dir, asksProjectOf(dir, env), thisMachine(env), limitedCall(env, hub), now);
}
