// The asks queue (fleet-state-3-2, RISA-1826): the only code that reads or writes a queue
// folder, `.queue` inside an asks folder on the hub (asks-store.mjs's hub form). An ask the
// hub's create can't reach (HubDown) waits here as one file per entry, `q<n>.json`:
// { id, key, doc, queuedAt } and, once filed, { hubId, filedAt }, or, once the hub refused
// it, { refused, refusedAt }.
//
// - The id q<n> comes from a high-water mark that only rises (`.seq.d/<n>`, one empty file
//   per number, as notices.mjs keeps it), so a number is never used twice, even after old
//   entries are removed. An entry is taken exclusively (link(2) of a fully written temp file).
// - The key (the machine's name and a random part) goes with the ask to the hub's create,
//   which returns the ask already stored under it: filing twice gives one ask.
// - At most MAX_UNFILED entries wait; one more is refused in one line (QueueFull).
// - drain files the unfiled entries, oldest first, through the caller's CREATE (one hub
//   create each, with its own short limit). HubDown or HubOld stops it, the entries staying;
//   any other error marks that entry refused and the drain goes on. Entries filed or refused
//   over KEEP_MS ago are removed.
//
// It imports no package and no hub code: the caller's CREATE talks to the hub, and a hub
// error is known by its name.
import {
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

/** The queue folder's name, inside the asks folder. */
export const QUEUE = ".queue";
/** The most unfiled entries one queue holds. */
export const MAX_UNFILED = 100;
/** A filed or refused entry is removed this long after. */
export const KEEP_MS = 7 * 86_400_000;
/** How long one hub create of a drain may take. */
export const DRAIN_CALL_MS = 5000;

const SEQ_DIR = ".seq.d";
const ENTRY_FILE = /^q(\d+)\.json$/;

/** A full queue's refusal. */
export class QueueFull extends Error {}

/** Whether E is the hub out of reach or too old: what stops a drain. */
export const hubOut = (/** @type {any} */ e) => e?.name === "HubDown" || e?.name === "HubOld";

const queueOf = (/** @type {string} */ dir) => join(dir, QUEUE);
const tmpName = (/** @type {string} */ q) =>
  join(q, `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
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
const readSeq = (/** @type {string} */ q) => Math.max(0, ...numbersIn(join(q, SEQ_DIR), /^(\d+)$/));
/** Raise the mark to at least N; never lowers it (each raise deletes only marks below its own). */
function raiseSeq(/** @type {string} */ q, /** @type {number} */ n) {
  const marks = join(q, SEQ_DIR);
  mkdirSync(marks, { recursive: true });
  writeFileSync(join(marks, String(n)), "");
  for (const m of numbersIn(marks, /^(\d+)$/)) if (m < n) gone(join(marks, String(m)));
}

const readEntry = (/** @type {string} */ q, /** @type {number} */ n) => {
  try {
    return JSON.parse(readFileSync(join(q, `q${n}.json`), "utf8"));
  } catch (e) {
    if (/** @type {any} */ (e).code === "ENOENT" || e instanceof SyntaxError) return null;
    throw e;
  }
};
/** Write ENTRY whole (a temp file renamed over it). */
const save = (/** @type {string} */ q, /** @type {any} */ entry) => {
  const tmp = tmpName(q);
  writeFileSync(tmp, `${JSON.stringify(entry, null, 2)}\n`);
  renameSync(tmp, join(q, `${entry.id}.json`));
  return entry;
};

const unfiled = (/** @type {any} */ e) => !e.hubId && e.refused == null;

/**
 * The asks folder DIR's queue entries, oldest first (none when it has no queue).
 * @param {string} dir @returns {any[]}
 */
export const entries = (dir) => {
  const q = queueOf(dir);
  return numbersIn(q, ENTRY_FILE)
    .sort((a, b) => a - b)
    .flatMap((n) => readEntry(q, n) ?? []);
};

/** Whether DIR's queue holds an entry not yet filed or refused. @param {string} dir */
export const hasUnfiled = (dir) => entries(dir).some(unfiled);

/**
 * DIR's entry ID (q<n>), or null.
 * @param {string} dir @param {string} id
 */
export function find(dir, id) {
  const m = /^q([1-9]\d*)$/.exec(id);
  return m ? readEntry(queueOf(dir), Number(m[1])) : null;
}

/** A new queue key for MACHINE: its name and a random part. @param {string} machine */
export const newKey = (machine) => `${machine}-${Math.random().toString(36).slice(2, 12)}`;

/**
 * Queue DOC (an ask's document) in DIR: the entry, with its new id q<n> and KEY (the one the
 * create that failed already sent, else a new one). Past MAX_UNFILED unfiled entries, QueueFull.
 * @param {string} dir @param {any} doc
 * @param {{ machine: string, key?: string, now?: number }} opts
 */
export function put(dir, doc, { machine, key = newKey(machine), now = Date.now() }) {
  const q = queueOf(dir);
  const waiting = entries(dir).filter(unfiled).length;
  if (waiting >= MAX_UNFILED)
    throw new QueueFull(
      `the hub is down and ${waiting} asks already wait to be filed here, the most a checkout holds: try again when it is back`,
    );
  mkdirSync(q, { recursive: true });
  const base = {
    key,
    doc,
    queuedAt: new Date(now).toISOString(),
  };
  let n = Math.max(readSeq(q), ...numbersIn(q, ENTRY_FILE)) + 1;
  for (;;) {
    const entry = { id: `q${n}`, ...base };
    const tmp = tmpName(q);
    writeFileSync(tmp, `${JSON.stringify(entry, null, 2)}\n`);
    try {
      linkSync(tmp, join(q, `${entry.id}.json`));
    } catch (e) {
      if (/** @type {any} */ (e).code !== "EEXIST") throw e;
      n++;
      continue;
    } finally {
      gone(tmp);
    }
    raiseSeq(q, n);
    return entry;
  }
}

/**
 * The document an entry is filed as at AT: asked now, its default moved by as much, the
 * queued time kept beside them, the key carried.
 * @param {any} entry @param {number} at
 */
export function filedDoc(entry, at) {
  const doc = entry.doc ?? {};
  const asked = Date.parse(doc.askedAt ?? entry.queuedAt);
  const moved = Number.isNaN(asked) ? 0 : at - asked;
  const due = doc.defaultAt ? Date.parse(doc.defaultAt) : NaN;
  return {
    ...doc,
    askedAt: new Date(at).toISOString(),
    ...(Number.isNaN(due) ? {} : { defaultAt: new Date(due + moved).toISOString() }),
    queuedAt: doc.askedAt ?? entry.queuedAt,
    queueKey: entry.key,
  };
}

/**
 * File DIR's unfiled entries, oldest first, each through CREATE(doc, key) (one hub create,
 * its id returned). Returns { filed: [{ from, to }], refused: [{ id, message }], out }: OUT the
 * HubDown or HubOld that stopped it, else null. Removes entries filed or refused over KEEP_MS
 * before NOW. CLOCK is read per entry for its filed document and its filing time (each create
 * may take seconds); it defaults to NOW when one is given, else the real clock.
 * @param {string} dir
 * @param {{ create: (doc: any, key: string) => string, now?: number, clock?: () => number }} opts
 */
export function drain(dir, { create, now, clock }) {
  const read = clock ?? (now == null ? Date.now : () => now);
  const tidyAt = now ?? read();
  const q = queueOf(dir);
  const filed = [];
  const refused = [];
  /** @type {any} */
  let out = null;
  for (const entry of entries(dir)) {
    const doneAt = Date.parse(entry.filedAt ?? entry.refusedAt ?? "");
    if (!unfiled(entry)) {
      if (tidyAt - doneAt > KEEP_MS) gone(join(q, `${entry.id}.json`));
      continue;
    }
    if (out) continue;
    const t = read();
    const at = new Date(t).toISOString();
    try {
      const to = create(filedDoc(entry, t), entry.key);
      save(q, { ...entry, hubId: to, filedAt: at });
      filed.push({ from: entry.id, to });
    } catch (e) {
      if (hubOut(e)) {
        out = e;
        continue;
      }
      const message = String(/** @type {any} */ (e)?.message ?? e);
      save(q, { ...entry, refused: message, refusedAt: at });
      refused.push({ id: entry.id, message });
    }
  }
  return { filed, refused, out };
}
