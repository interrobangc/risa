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
import { inboxStore } from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { claudeProjects, projectFolder } from "./claude/home.ts";
import { storeFor } from "../store/private-store-write.ts";

/** The index Claude loads, merged line by line. */
export const INDEX = "MEMORY.md";

/** A sync refused: its message is the line to print. */
export class MemoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MemoryError";
  }
}

/** A live holder's lock is waited on this long, then the sync is skipped (`busy`). */
export const LOCK_WAIT_MS = 5_000;
/** A session start skips the store when the base's read is younger than this and nothing changed. */
export const FRESH_MS = 10 * 60_000;

/** A memory folder's files: name to text. */
export type Files = Record<string, string>;
/** Name to the text to write, or null to delete. */
type Changes = Record<string, string | null>;
type Base = { read: string | null; files: Files };
type Env = Record<string, string | undefined>;
type Config = Record<string, any>;
type Opts = {
  env?: Env;
  configDir?: string;
  when?: "start" | "end";
  log?: (line: string) => void;
  /** How long a live holder's lock is waited on, ms (LOCK_WAIT_MS). */
  lockWait?: number;
  sleep?: (ms: number) => void;
  now?: () => Date;
  beforeLocal?: () => void;
  onEdit?: (attempt: number) => void;
};
export type Result = {
  status: "off" | "no-store" | "busy" | "fresh" | "unchanged" | "synced";
  commit?: string | null;
  sent?: string[];
  taken?: string[];
  kept?: string[];
  copies?: string[];
  lines: string[];
};

const sleepSync = (ms: number) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** A name the memory folder may hold: a `.md` file directly in it. */
export const safeName = (name: string) =>
  /\.md$/.test(name) && !/[/\\\0]/.test(name) && name !== "." && name !== "..";

/**
 * The project's memory folder: `<projects>/<projectFolder(main)>/memory`, the projects
 * folder under CONFIGDIR, else as claudeProjects(ENV) gives it; a link is followed.
 * MAIN: the project's main checkout.
 */
export function memoryDir(
  main: string,
  { env = process.env, configDir }: { env?: Env; configDir?: string } = {},
) {
  const projects = configDir ? join(configDir, "projects") : claudeProjects(env);
  const dir = join(projects, projectFolder(main), "memory");
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

/** The base's file, beside the memory folder DIR. */
export const basePath = (dir: string) => join(dirname(dir), "memory.risa-base.json");
/** The sync's lock, beside the base. */
const lockPath = (dir: string) => join(dirname(dir), "memory.risa-lock");

/** The `.md` files directly in DIR (a missing folder: none). */
export function readLocal(dir: string): Files {
  const files: Files = {};
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    // Only a missing folder is an empty one: any other failure stops the sync before it
    // writes, never reads as every file deleted.
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return files;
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
function readOne(dir: string, name: string) {
  const path = join(dir, name);
  try {
    if (!statSync(path).isFile()) return null;
    return readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw unreadable(path, e);
  }
}

/** The error for a memory file or folder that exists but can't be read. */
const unreadable = (path: string, e: unknown) =>
  new MemoryError(
    `couldn't read ${path} (${(e as NodeJS.ErrnoException).code ?? String(e)}): nothing was synced`,
  );

/** The base at DIR's base file, null when there is none. */
export function readBase(dir: string): Base | null {
  try {
    const raw = JSON.parse(readFileSync(basePath(dir), "utf8"));
    return { read: typeof raw.read === "string" ? raw.read : null, files: raw.files ?? {} };
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTDIR")
      console.error(`memory-copy: reading ${basePath(dir)} failed: ${message}`);
    return null;
  }
}

/** Writes TEXT to PATH through a temp file beside it, renamed onto it. */
function writeAtomic(path: string, text: string, tmpDir = dirname(path)) {
  const tmp = join(tmpDir, `.${basename(path)}.${process.pid}.tmp`);
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

// ---- the merge --------------------------------------------------------------

/** A text's lines, without the last line's newline. */
const linesOf = (text: string) => (text === "" ? [] : text.replace(/\n$/, "").split("\n"));
const joinLines = (lines: string[]) => (lines.length ? `${lines.join("\n")}\n` : "");

/**
 * The index line of a conflict copy.
 * STEM: the file it came from, without `.md`; MACHINE: whose copy it is; COPY: its file name.
 */
export const copyLine = (stem: string, machine: string, copy: string) =>
  `- [${stem} (${machine})](${copy}) — conflict copy from ${machine}: merge it into ${stem}.md, then delete this file and this line`;
const COPY_LINE =
  /^- \[(.+) \(([^()]+)\)\]\(([^()]+)\) — conflict copy from \2: merge it into \1\.md, then delete this file and this line$/;

/**
 * The conflict copies FILES hold: each file whose index line is its copy line.
 */
export function copiesIn(files: Files): string[] {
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
 */
function mergeIndex(base: string | undefined, local: string, store: string) {
  const b = new Set(base === undefined ? [] : linesOf(base));
  const l = linesOf(local);
  const s = linesOf(store);
  const lSet = new Set(l);
  const sSet = new Set(s);
  const kept = s.filter((line) => !(b.has(line) && !lSet.has(line)) || line === "");
  const seen = new Set(kept);
  const added: string[] = [];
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
 * Returns each side's changes, and the files both sides hold after them.
 */
export function mergeMemory({
  base,
  local,
  store,
  machine,
}: {
  base: Files;
  local: Files;
  store: Files;
  machine: string;
}): { local: Changes; store: Changes; base: Files } {
  const final: Record<string, string | undefined> = {};
  const conflicts: { name: string; text: string }[] = [];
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
  const conflictLines: string[] = [];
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
  const toLocal: Changes = {};
  const toStore: Changes = {};
  const after: Files = {};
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
export function storeOf(config: Config) {
  const s = inboxStore(config);
  if (!s) return null;
  return { repo: s.repo, file: `${s.file.replace(/\.md$/, "")}/memory.json` };
}

/** The store file's `files`, all of them (null text: an empty object). */
export function parseStore(text: string | null): Files {
  if (text === null || !text.trim()) return {};
  let raw: { files?: unknown } | null;
  try {
    raw = JSON.parse(text);
  } catch {
    // fallback: the refusal below says it
    raw = null;
  }
  if (!raw || typeof raw !== "object" || (raw.files && typeof raw.files !== "object"))
    throw new MemoryError("the store's memory.json is not a memory file: nothing was synced");
  return { ...((raw.files ?? {}) as Files) };
}
/** The store file's text for FILES, keys sorted. */
const storeText = (files: Files) =>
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
/** Only the names a memory folder may hold. */
export const safeOnly = (files: Files): Files =>
  Object.fromEntries(Object.entries(files).filter(([name]) => safeName(name)));

// ---- the lock ---------------------------------------------------------------

const alive = (pid: number) => {
  if (!(pid > 0)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};
/** The locks whose failed read was said: once per process. */
const said = new Set<string>();

/** The pid a lock file names: null when there is no file, 0 when it names none (empty, malformed). */
const holder = (path: string) => {
  try {
    const pid = Number(readFileSync(path, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : 0;
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code !== "ENOENT" && code !== "ENOTDIR" && !said.has(path)) {
      said.add(path);
      console.error(`memory-copy: reading the lock ${path} failed: ${message}`);
    }
    return null;
  }
};
/** An empty or malformed lock is a holder still writing it until it is this old. */
export const EMPTY_LOCK_GRACE_MS = 2_000;
/** Whether the lock at PATH, naming PID, is stale: a dead pid, or no pid past the grace. */
const stale = (path: string, pid: number | null) => {
  if (pid === null) return false;
  if (pid > 0) return !alive(pid);
  try {
    return Date.now() - statSync(path).mtimeMs > EMPTY_LOCK_GRACE_MS;
  } catch {
    // fallback: gone: released meanwhile
    return false;
  }
};
/** Tries to make PATH holding this pid; false when it exists. */
const make = (path: string) => {
  try {
    writeFileSync(path, `${process.pid}\n`, { flag: "wx" });
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  }
};

/**
 * Takes the lock at PATH: true once held, false when a live holder kept it past WAIT.
 * A dead holder's lock is taken over under a guard file, so two takers never both win.
 */
function lock(path: string, wait = LOCK_WAIT_MS, sleep: (ms: number) => void = sleepSync) {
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

/** Each side's changes as one name list. */
const listOf = (changes: Changes) => Object.keys(changes).sort();

/**
 * What a sync would do, and the conflict copies open: reads the store, writes nothing.
 * CONFIG: a valid config; MAIN: the project's main checkout.
 */
export function status(config: Config, main: string, { env = process.env, configDir }: Opts = {}): Result {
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
 * past LOCKWAIT) or `synced`. A store that can't be reached throws, nothing local
 * written. WHEN (a session's start or end, session.sh) skips the store when the local
 * files match the base: at `end` always (`unchanged`), at `start` only while the base's
 * read is under FRESH_MS old (`fresh`). BEFORELOCAL and ONEDIT are a test's seams.
 * CONFIG: a valid config; MAIN: the project's main checkout.
 */
export function sync(
  config: Config,
  main: string,
  {
    env = process.env,
    configDir,
    when,
    log,
    lockWait = LOCK_WAIT_MS,
    sleep,
    now = () => new Date(),
    beforeLocal,
    onEdit,
  }: Opts = {},
): Result {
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
  if (!lock(lockFile, lockWait, sleep))
    return { status: "busy", lines: [`memory sync skipped: another sync holds ${lockFile}`] };
  try {
    const machine = machineName(env);
    const local = readLocal(dir);
    const oldBase = readBase(dir)?.files ?? {};
    let merged: ReturnType<typeof mergeMemory> | null = null;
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
    const m = merged as unknown as ReturnType<typeof mergeMemory>;
    beforeLocal?.();
    const base: Files = { ...m.base };
    const kept: string[] = [];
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

/** Whether DIR's files match its base (a session start's skip reads it). */
export function matchesBase(dir: string) {
  const base = readBase(dir);
  if (!base) return false;
  const local = readLocal(dir);
  const names = new Set([...Object.keys(local), ...Object.keys(base.files)]);
  return [...names].every((n) => local[n] === base.files[n]);
}
