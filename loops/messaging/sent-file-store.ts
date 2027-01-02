// The files agents sent the user that wait for the hub (files-in-chat, RISA-6387), in `~/.risa/sent-files`: the one
// module that knows the folder, private to the user. The agent's own may be gone a moment after it was sent, so it is
// copied here first. `<id>.json` is what files.put needs but for the bytes, and says that the file is whole here;
// `<id>.data`, written before it, is the copy, where there is one to give. No file but those a send named is read.
import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import type { SentFiles } from "../providers/door.ts";
import { cacheDir } from "../store/live-backend.ts";
import { hashOf } from "./hub-pictures.ts";
import type { Bytes } from "./hub-pictures.ts";
import { BYTES_DAYS, MAX_FILE_BYTES, sentFileId } from "./hub-sent-files.ts";
import type { NoCopy, SentFileAsk } from "./hub-sent-files.ts";
import { KEEP_DAYS } from "./hub-turns.ts";

const DAY_MS = 86_400_000;
/** How long a half-written file, or a copy with nothing said of it, may still be being written. */
const HALF_MS = 3_600_000;
const FILE = /^([0-9a-f]{32})\.(json|data)(\.[0-9a-f]+\.part)?$/;

/** Whose conversation a file was sent in, and the machine that read it. */
export type Sender = Pick<SentFileAsk, "project" | "name" | "machine" | "conversation">;

export const sentFilesDir = (env: NodeJS.ProcessEnv = process.env) => join(cacheDir(env), "sent-files");

const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code;
const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** BYTES in the folder's file NAME, whole or not at all. */
function save(name: string, bytes: Bytes | string, env: NodeJS.ProcessEnv) {
  const path = join(sentFilesDir(env), name);
  const half = `${path}.${randomBytes(4).toString("hex")}.part`;
  mkdirSync(sentFilesDir(env), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(half, bytes, { mode: 0o600 });
    renameSync(half, path);
  } catch (e) {
    // On a full disk it would take the room of what is saved next.
    rmSync(half, { force: true });
    throw e;
  }
}

/** BYTES: the copy, null where STATE says why there is none, and FAULT what stood in its way. SIZE: what it has now, null when that isn't known. */
type Copied = { state: NoCopy | null; bytes: Bytes | null; size: number | null; fault?: string };
const unreadable = (fault: string): Copied => ({ state: "unreadable", bytes: null, size: null, fault });

/** The file as it was sent, or why it has no copy. */
function copyOf({ path, sha256 }: SentFiles["files"][number]): Copied {
  if (!isAbsolute(path)) return unreadable("its path isn't a full one");
  let fd: number | null = null;
  try {
    // A pipe would be waited for.
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile()) return unreadable("it isn't a file");
    if (stat.size > MAX_FILE_BYTES) return { state: "too-big", bytes: null, size: stat.size };
    // One byte more than it has: one that grows meanwhile is told by it.
    const buffer = Buffer.alloc(stat.size + 1);
    let length = 0;
    for (let got = -1; got !== 0 && length < buffer.length; length += got)
      got = readSync(fd, buffer, length, buffer.length - length, null);
    const bytes = buffer.subarray(0, length);
    const isAsSent = length === stat.size && (sha256 === null || hashOf(bytes) === sha256);
    return isAsSent ? { state: null, bytes, size: length } : unreadable("it changed since it was sent");
  } catch (e) {
    // fallback: the user is told that it couldn't be read, and the log why
    return unreadable(why(e));
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** The files of SENT, a send in WHO's conversation, copied here but for those that are: for each that couldn't be read or saved, its name and why. */
export function stage(who: Sender, sent: SentFiles, env: NodeJS.ProcessEnv = process.env): string[] {
  const { project, name, machine, conversation } = who;
  const { entry, at, caption } = sent;
  return sent.files.flatMap((of, n) => {
    const file = basename(of.path);
    const id = sentFileId({ project, name, entry, n });
    if (existsSync(join(sentFilesDir(env), `${id}.json`))) return [];
    const say = ({ state, size }: Copied) => {
      const ask: SentFileAsk = {
        ...{ project, name, machine, conversation, entry, n, at, file, caption, state },
        size: size ?? of.size,
      };
      save(`${id}.json`, JSON.stringify(ask), env);
    };
    const faults: string[] = [];
    try {
      const copied = copyOf(of);
      if (copied.fault) faults.push(copied.fault);
      if (copied.bytes) save(`${id}.data`, copied.bytes, env);
      say(copied);
    } catch (e) {
      faults.push(why(e));
      try {
        // A full disk may still have room for its name.
        say(unreadable(why(e)));
      } catch (again) {
        faults.push(`its name is lost too: ${why(again)}`);
      }
    }
    return faults.map((fault) => `${file}: ${fault}`);
  });
}

/** The folder's files, each with its time since it was written. */
function filesIn(env: NodeJS.ProcessEnv, now: number) {
  let names: string[];
  try {
    names = readdirSync(sentFilesDir(env));
  } catch (e) {
    if (codeOf(e) === "ENOENT") return [];
    throw e;
  }
  return names.flatMap((name) => {
    const m = FILE.exec(name);
    const path = join(sentFilesDir(env), name);
    const stat = m && statSync(path, { throwIfNoEntry: false });
    if (!m || !stat) return [];
    return [{ path, id: m[1] as string, kind: m[3] ? "half" : (m[2] as string), ageMs: now - stat.mtimeMs }];
  });
}

/** The ids of the files that wait, the oldest first. */
export const waiting = (env: NodeJS.ProcessEnv = process.env): string[] =>
  filesIn(env, 0)
    .filter((f) => f.kind === "json")
    .sort((a, b) => b.ageMs - a.ageMs || a.id.localeCompare(b.id))
    .map((f) => f.id);

/** Whether the file ID waits with a copy. */
export const hasCopy = (id: string, env: NodeJS.ProcessEnv = process.env): boolean =>
  existsSync(join(sentFilesDir(env), `${id}.data`));

/** The put of the file ID that waits; null: it is gone. Throws where it can't be read. */
export function readStaged(
  id: string,
  env: NodeJS.ProcessEnv = process.env,
  now = Date.now(),
): SentFileAsk | null {
  const read = <T>(ext: string, as: (bytes: Bytes) => T): T | null => {
    try {
      return as(readFileSync(join(sentFilesDir(env), `${id}.${ext}`)));
    } catch (e) {
      if (codeOf(e) === "ENOENT") return null;
      throw e;
    }
  };
  const ask = read("json", (b) => JSON.parse(b.toString("utf8")) as SentFileAsk);
  if (!ask || ask.state !== null) return ask;
  const data = read("data", (b) => b.toString("base64"));
  if (data !== null) return { ...ask, data };
  // Its days were over, which the hub then says; sooner, something else took the copy.
  return now - Date.parse(ask.at) > BYTES_DAYS * DAY_MS ? ask : { ...ask, state: "unreadable" };
}

/** The file ID waits no more: what says so goes last. */
export function dropStaged(id: string, env: NodeJS.ProcessEnv = process.env): void {
  for (const ext of ["data", "json"]) rmSync(join(sentFilesDir(env), `${id}.${ext}`), { force: true });
}

/** What may go: a copy (`data`), what was said of a file (`json`), or what was cut short (`half`); AGEMS since it was written. */
export type StaleStaged = { path: string; kind: "data" | "json" | "half"; ageMs: number };

/**
 * What is stale in the folder NOW: the one rule, which the courier and tidy both go by. A copy goes before what is said
 * of its file, which the hub still takes for as long as it keeps a row.
 */
export function staleStaged(env: NodeJS.ProcessEnv = process.env, now = Date.now()): StaleStaged[] {
  const files = filesIn(env, now);
  const said = new Set(files.filter((f) => f.kind === "json").map((f) => f.id));
  return files.flatMap(({ path, id, kind, ageMs }): StaleStaged[] => {
    if (kind === "json") return ageMs > KEEP_DAYS * DAY_MS ? [{ path, kind, ageMs }] : [];
    if (kind === "data" && said.has(id)) return ageMs > BYTES_DAYS * DAY_MS ? [{ path, kind, ageMs }] : [];
    return ageMs > HALF_MS ? [{ path, kind: "half", ageMs }] : [];
  });
}

/** Removes what is stale NOW, and answers how many files went. */
export function dropStaleStaged(env: NodeJS.ProcessEnv = process.env, now = Date.now()): number {
  const stale = staleStaged(env, now);
  for (const { path } of stale) rmSync(path, { force: true });
  return stale.length;
}
