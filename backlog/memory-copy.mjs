// A project's Claude memory through its private store: the `.md` files directly in
// Claude's `projects/<folder of the main checkout>/memory` (a link followed), kept as one
// file in the store, `<folder>/memory.json` (`{ files: { name: text } }`, keys sorted),
// `<folder>` being the inbox file's stem, as planningStore names it.
//
// The base, memory.risa-base.json beside the memory folder (never in it), records each
// file's text at the last sync and when the store was last read: the index's merge needs
// the base's lines, and every other file's rule compares with the base's copy. The merge
// (`mergeMemory`) is pure; `sync` runs it inside the store's write (rerun on a fresh tip
// when another machine pushed first), then writes the local side, then the base, under
// a lock beside the base. A local file a live session changed while the sync ran is left
// as it is, its old base entry kept, so the next sync merges it.
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { inboxStore } from "../loops/config/config.mjs";
import { machineName } from "../loops/fleet/home.mjs";
import { claudeProjects, projectFolder } from "../loops/config/host.mjs";
import { BacklogError } from "./format.mjs";
import { storeFor } from "./inbox-store.mjs";

/** The index Claude loads, merged line by line. */
export const INDEX = "MEMORY.md";
/** A live holder's lock is waited on this long, then the sync is skipped (`busy`). */
export const LOCK_WAIT_MS = 5_000;
/** A session start skips the store when the base's read is younger than this and nothing changed. */
export const FRESH_MS = 10 * 60_000;

/** @typedef {Record<string, string>} Files a memory folder's files: name to text */
/** @typedef {Record<string, string | null>} Changes name to the text to write, or null to delete */
/** @typedef {{ read: string | null, files: Files }} Base */
/**
 * @typedef {{ env?: Record<string, string | undefined>, configDir?: string,
 *   when?: "start" | "end", log?: (line: string) => void, sleep?: (ms: number) => void,
 *   now?: () => Date, beforeLocal?: () => void, onEdit?: (attempt: number) => void }} Opts
 */
/**
 * @typedef {{ status: "off" | "no-store" | "busy" | "fresh" | "unchanged" | "synced", commit?: string | null,
 *   sent?: string[], taken?: string[], kept?: string[], copies?: string[], lines: string[] }} Result
 */

const sleepSync = (/** @type {number} */ ms) =>
  void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** A name the memory folder may hold: a `.md` file directly in it. */
export const safeName = (/** @type {string} */ name) =>
  /\.md$/.test(name) && !/[/\\\0]/.test(name) && name !== "." && name !== "..";

/**
 * The project's memory folder: `<projects>/<projectFolder(main)>/memory`, the projects
 * folder under CONFIGDIR, else as claudeProjects(ENV) gives it; a link is followed.
 * @param {string} main the project's main checkout
 * @param {{ env?: Record<string, string | undefined>, configDir?: string }} [opts]
 */
export function memoryDir(main, { env = process.env, configDir } = {}) {
  const projects = configDir ? join(configDir, "projects") : claudeProjects(env);
  const dir = join(projects, projectFolder(main), "memory");
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

/** The base's file, beside the memory folder DIR. @param {string} dir */
export const basePath = (dir) => join(dirname(dir), "memory.risa-base.json");
/** The sync's lock, beside the base. @param {string} dir */
const lockPath = (dir) => join(dirname(dir), "memory.risa-lock");

/** The `.md` files directly in DIR (a missing folder: none). @param {string} dir @returns {Files} */
export function readLocal(dir) {
  /** @type {Files} */
  const files = {};
  let names;
  try {
    names = readdirSync(dir);
  } catch (e) {
    // Only a missing folder is an empty one: any other failure stops the sync before it
    // writes, never reads as every file deleted.
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return files;
    throw unreadable(dir, e);
  }
  for (const name of names.sort()) {
    if (!safeName(name)) continue;
    const text = readOne(dir, name);
    if (text !== null) files[name] = text;
  }
  return files;
}

/** One local file's text, null when it is missing or no file. */
function readOne(/** @type {string} */ dir, /** @type {string} */ name) {
  const path = join(dir, name);
  try {
    if (!statSync(path).isFile()) return null;
    return readFileSync(path, "utf8");
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return null;
    throw unreadable(path, e);
  }
}

/** The error for a memory file or folder that exists but can't be read. */
const unreadable = (/** @type {string} */ path, /** @type {unknown} */ e) =>
  new BacklogError(
    `couldn't read ${path} (${/** @type {NodeJS.ErrnoException} */ (e).code ?? String(e)}): nothing was synced`,
  );

/** The base at DIR's base file, null when there is none. @param {string} dir @returns {Base | null} */
export function readBase(dir) {
  try {
    const raw = JSON.parse(readFileSync(basePath(dir), "utf8"));
    return { read: typeof raw.read === "string" ? raw.read : null, files: raw.files ?? {} };
  } catch {
    return null;
  }
}

/** Writes TEXT to PATH through a temp file beside it, renamed onto it. */
function writeAtomic(/** @type {string} */ path, /** @type {string} */ text, tmpDir = dirname(path)) {
  const tmp = join(tmpDir, `.${basename(path)}.${process.pid}.tmp`);
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

// ---- the merge --------------------------------------------------------------

/** A text's lines, without the last line's newline. */
const linesOf = (/** @type {string} */ text) => (text === "" ? [] : text.replace(/\n$/, "").split("\n"));
const joinLines = (/** @type {string[]} */ lines) => (lines.length ? `${lines.join("\n")}\n` : "");

/**
 * The index line of a conflict copy.
 * @param {string} stem the file it came from, without `.md`
 * @param {string} machine the machine whose copy it is
 * @param {string} copy the copy's file name
 */
export const copyLine = (stem, machine, copy) =>
  `- [${stem} (${machine})](${copy}) — conflict copy from ${machine}: merge it into ${stem}.md, then delete this file and this line`;
const COPY_LINE =
  /^- \[(.+) \(([^()]+)\)\]\(([^()]+)\) — conflict copy from \2: merge it into \1\.md, then delete this file and this line$/;

/**
 * The conflict copies FILES hold: each file whose index line is its copy line.
 * @param {Files} files
 * @returns {string[]}
 */
export function copiesIn(files) {
  const index = files[INDEX];
  if (index === undefined) return [];
  return linesOf(index)
    .map((line) => COPY_LINE.exec(line))
    .flatMap((m) => (m && m[3] !== undefined && files[m[3]] !== undefined ? [m[3]] : []));
}

/**
 * The index merged: STORE's lines in their order, without those LOCAL removed since
 * BASE, then LOCAL's own new lines (not in STORE, not in BASE: a line the store removed
 * stays removed), each once. With no base: the union.
 * @param {string | undefined} base
 * @param {string} local
 * @param {string} store
 */
function mergeIndex(base, local, store) {
  const b = new Set(base === undefined ? [] : linesOf(base));
  const l = linesOf(local);
  const s = linesOf(store);
  const lSet = new Set(l);
  const sSet = new Set(s);
  const kept = s.filter((line) => !(b.has(line) && !lSet.has(line)) || line === "");
  const seen = new Set(kept);
  const added = [];
  for (const line of l) {
    if (sSet.has(line) || b.has(line) || seen.has(line)) continue;
    seen.add(line);
    added.push(line);
  }
  return joinLines([...kept, ...added]);
}

/**
 * One merge of a memory folder: from the base, the local files and the store's files,
 * what to change on each side. Any file: unchanged on one side since the base, the
 * other side's copy (or delete) wins; deleted on one side and changed on the other, the
 * change wins; changed on both (or on both with no base, differing), the store's stays
 * and the local one is kept beside it as `<stem>.<machine>.md`, with an index line on
 * both sides. The index (`MEMORY.md`) changed on both is merged line by line instead.
 * A file on one side only, with no base, is copied to the other.
 * @param {{ base: Files, local: Files, store: Files, machine: string }} args
 * @returns {{ local: Changes, store: Changes, base: Files }} each side's changes, and the
 *   files both sides hold after them
 */
export function mergeMemory({ base, local, store, machine }) {
  /** @type {Record<string, string | undefined>} */
  const final = {};
  /** @type {{ name: string, text: string }[]} */
  const conflicts = [];
  const names = [...new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(store)])].sort();
  for (const name of names) {
    const b = base[name];
    const l = local[name];
    const s = store[name];
    if (l === s) {
      final[name] = l;
      continue;
    }
    if (b !== undefined && l === b) {
      final[name] = s;
      continue;
    }
    if (b !== undefined && s === b) {
      final[name] = l;
      continue;
    }
    // Changed on both sides, or on one side only with no base.
    if (l === undefined || s === undefined) {
      final[name] = l ?? s;
      continue;
    }
    if (name === INDEX) {
      final[name] = mergeIndex(b, l, s);
      continue;
    }
    // A conflict: the store's stays, the local one beside it under this machine's name.
    final[name] = s;
    conflicts.push({ name, text: l });
  }
  // The copies are named only once every name is resolved, so no later name's rule can
  // overwrite or delete one: a name the resolved files hold with other text is skipped.
  /** @type {string[]} */
  const conflictLines = [];
  for (const { name, text } of conflicts) {
    const stem = name.replace(/\.md$/, "");
    let copy = `${stem}.${machine}.md`;
    for (let n = 2; final[copy] !== undefined && final[copy] !== text; n++)
      copy = `${stem}.${machine}-${n}.md`;
    final[copy] = text;
    conflictLines.push(copyLine(stem, machine, copy));
  }
  if (conflictLines.length) {
    const index = final[INDEX] ?? "";
    const have = new Set(linesOf(index));
    final[INDEX] = joinLines([...linesOf(index), ...conflictLines.filter((line) => !have.has(line))]);
  }
  /** @type {Changes} */
  const toLocal = {};
  /** @type {Changes} */
  const toStore = {};
  /** @type {Files} */
  const after = {};
  for (const name of Object.keys(final).sort()) {
    const text = final[name];
    if (text !== undefined) after[name] = text;
    if (text !== local[name]) toLocal[name] = text ?? null;
    if (text !== store[name]) toStore[name] = text ?? null;
  }
  return { local: toLocal, store: toStore, base: after };
}

// ---- the store --------------------------------------------------------------

/** The store's repo and the project's memory file there, or null: no store. */
export function storeOf(/** @type {Record<string, any>} */ config) {
  const s = inboxStore(config);
  if (!s) return null;
  return { repo: s.repo, file: `${s.file.replace(/\.md$/, "")}/memory.json` };
}

/** The store file's `files`, all of them (null text: an empty object). @param {string | null} text */
export function parseStore(text) {
  if (text === null || !text.trim()) return {};
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    raw = null;
  }
  if (!raw || typeof raw !== "object" || (raw.files && typeof raw.files !== "object"))
    throw new BacklogError("the store's memory.json is not a memory file: nothing was synced");
  return /** @type {Files} */ ({ ...(raw.files ?? {}) });
}
/** The store file's text for FILES, keys sorted. @param {Files} files */
const storeText = (files) =>
  `${JSON.stringify(
    {
      files: Object.fromEntries(
        Object.keys(files)
          .sort()
          .map((k) => [k, files[k]]),
      ),
    },
    null,
    2,
  )}\n`;
/** Only the names a memory folder may hold. @param {Files} files @returns {Files} */
export const safeOnly = (files) =>
  Object.fromEntries(Object.entries(files).filter(([name]) => safeName(name)));

// ---- the lock ---------------------------------------------------------------

const alive = (/** @type {number} */ pid) => {
  if (!(pid > 0)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === "EPERM";
  }
};
/** The pid a lock file names: null when there is no file, 0 when it names none (empty, malformed). */
const holder = (/** @type {string} */ path) => {
  try {
    const pid = Number(readFileSync(path, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : 0;
  } catch {
    return null;
  }
};
/** An empty or malformed lock is a holder still writing it until it is this old. */
export const EMPTY_LOCK_GRACE_MS = 2_000;
/** Whether the lock at PATH, naming PID, is stale: a dead pid, or no pid past the grace. */
const stale = (/** @type {string} */ path, /** @type {number | null} */ pid) => {
  if (pid === null) return false;
  if (pid > 0) return !alive(pid);
  try {
    return Date.now() - statSync(path).mtimeMs > EMPTY_LOCK_GRACE_MS;
  } catch {
    return false;
  }
};
/** Tries to make PATH holding this pid; false when it exists. */
const make = (/** @type {string} */ path) => {
  try {
    writeFileSync(path, `${process.pid}\n`, { flag: "wx" });
    return true;
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "EEXIST") return false;
    throw e;
  }
};

/**
 * Takes the lock at PATH: true once held, false when a live holder kept it past WAIT.
 * A dead holder's lock is taken over under a guard file, so two takers never both win.
 */
function lock(/** @type {string} */ path, wait = LOCK_WAIT_MS, sleep = sleepSync) {
  mkdirSync(dirname(path), { recursive: true });
  const until = Date.now() + wait;
  for (;;) {
    if (make(path)) return true;
    const pid = holder(path);
    if (stale(path, pid)) {
      const guard = `${path}.takeover`;
      if (stale(guard, holder(guard))) rmSync(guard, { force: true });
      if (make(guard)) {
        try {
          if (holder(path) === pid && stale(path, pid)) rmSync(path, { force: true });
        } finally {
          rmSync(guard, { force: true });
        }
        continue;
      }
    }
    if (Date.now() >= until) return false;
    sleep(50);
  }
}

// ---- the commands -----------------------------------------------------------

/** Each side's changes as one name list. @param {Changes} changes */
const listOf = (changes) => Object.keys(changes).sort();

/**
 * What a sync would do, and the conflict copies open: reads the store, writes nothing.
 * @param {Record<string, any>} config a valid config
 * @param {string} main the project's main checkout
 * @param {Opts} [opts]
 * @returns {Result}
 */
export function status(config, main, { env = process.env, configDir } = {}) {
  if (env.RISA_MEMORY_SYNC === "off")
    return { status: "off", lines: ["memory sync is off (RISA_MEMORY_SYNC)"] };
  const at = storeOf(config);
  if (!at) return { status: "no-store", lines: ["no store: memory isn't synced"] };
  const dir = memoryDir(main, { env, configDir });
  const local = readLocal(dir);
  const store = safeOnly(parseStore(storeFor(at.repo, { env }).read(at.file, { strict: true })));
  const r = mergeMemory({ base: readBase(dir)?.files ?? {}, local, store, machine: machineName(env) });
  const copies = copiesIn(r.base);
  const sent = listOf(r.store);
  const taken = listOf(r.local);
  return {
    status: "synced",
    sent,
    taken,
    copies,
    lines: [
      `memory: ${dir}`,
      sent.length ? `to send: ${sent.join(", ")}` : "nothing to send",
      taken.length ? `to take: ${taken.join(", ")}` : "nothing to take",
      ...(copies.length ? [`conflict copies open: ${copies.join(", ")}`] : []),
    ],
  };
}

/**
 * Syncs the memory folder both ways, under the lock beside the base: the store's file
 * in one commit (the merge in the write's edit, rerun on a fresh tip), then the local
 * files, then the base. Returns `off`, `no-store`, `busy` (a live sync held the lock
 * past LOCK_WAIT_MS) or `synced`. A store that can't be reached throws, nothing local
 * written. WHEN (a session's start or end, session.sh) skips the store when the local
 * files match the base: at `end` always (`unchanged`), at `start` only while the base's
 * read is under FRESH_MS old (`fresh`). BEFORELOCAL and ONEDIT are a test's seams.
 * @param {Record<string, any>} config a valid config
 * @param {string} main the project's main checkout
 * @param {Opts} [opts]
 * @returns {Result}
 */
export function sync(
  config,
  main,
  { env = process.env, configDir, when, log, sleep, now = () => new Date(), beforeLocal, onEdit } = {},
) {
  if (env.RISA_MEMORY_SYNC === "off")
    return { status: "off", lines: ["memory sync is off (RISA_MEMORY_SYNC)"] };
  const at = storeOf(config);
  if (!at) return { status: "no-store", lines: ["no store: memory isn't synced"] };
  const dir = memoryDir(main, { env, configDir });
  if (when && matchesBase(dir)) {
    if (when === "end") return { status: "unchanged", lines: ["memory unchanged: nothing to send"] };
    const read = Date.parse(readBase(dir)?.read ?? "");
    const age = now().getTime() - read;
    if (age >= 0 && age < FRESH_MS)
      return { status: "fresh", lines: ["memory fresh: the store was read under ten minutes ago"] };
  }
  const lockFile = lockPath(dir);
  if (!lock(lockFile, LOCK_WAIT_MS, sleep))
    return { status: "busy", lines: [`memory sync skipped: another sync holds ${lockFile}`] };
  try {
    const machine = machineName(env);
    const local = readLocal(dir);
    const oldBase = readBase(dir)?.files ?? {};
    /** @type {ReturnType<typeof mergeMemory> | null} */
    let merged = null;
    let attempt = 0;
    const commit = storeFor(at.repo, { env }).write(
      at.file,
      (text) => {
        onEdit?.(++attempt);
        const all = parseStore(text);
        merged = mergeMemory({ base: oldBase, local, store: safeOnly(all), machine });
        const changes = merged.store;
        if (!Object.keys(changes).length) return text;
        for (const [name, next] of Object.entries(changes)) {
          if (next === null) delete all[name];
          else all[name] = next;
        }
        return storeText(all);
      },
      `chore(memory): sync ${machine}'s memory`,
      { ...(log ? { log } : { log: () => {} }), ...(sleep ? { sleep } : {}) },
    );
    const m = /** @type {ReturnType<typeof mergeMemory>} */ (/** @type {unknown} */ (merged));
    beforeLocal?.();
    /** @type {Files} */
    const base = { ...m.base };
    /** @type {string[]} */
    const kept = [];
    const taken = listOf(m.local);
    for (const name of taken) {
      const next = m.local[name];
      // A live session changed it since the read: leave it, and its old base entry.
      if ((readOne(dir, name) ?? undefined) !== local[name]) {
        kept.push(name);
        if (oldBase[name] === undefined) delete base[name];
        else base[name] = oldBase[name];
        continue;
      }
      if (next === null) rmSync(join(dir, name), { force: true });
      else {
        mkdirSync(dir, { recursive: true });
        writeAtomic(join(dir, name), next, dirname(dir));
      }
    }
    mkdirSync(dirname(dir), { recursive: true });
    writeAtomic(basePath(dir), `${JSON.stringify({ read: now().toISOString(), files: base }, null, 2)}\n`);
    const sent = listOf(m.store);
    const copies = copiesIn(m.base);
    return {
      status: "synced",
      commit,
      sent,
      taken: taken.filter((n) => !kept.includes(n)),
      kept,
      copies,
      lines: [
        sent.length || taken.length
          ? `memory synced: sent ${sent.length}, took ${taken.length - kept.length}${kept.length ? `, left ${kept.length} a session changed` : ""}`
          : "memory synced: nothing changed",
        ...(copies.length ? [`conflict copies open: ${copies.join(", ")}`] : []),
      ],
    };
  } finally {
    if (holder(lockFile) === process.pid) rmSync(lockFile, { force: true });
  }
}

/** Whether DIR's files match its base (a session start's skip reads it). @param {string} dir */
export function matchesBase(dir) {
  const base = readBase(dir);
  if (!base) return false;
  const local = readLocal(dir);
  const names = new Set([...Object.keys(local), ...Object.keys(base.files)]);
  return [...names].every((n) => local[n] === base.files[n]);
}
