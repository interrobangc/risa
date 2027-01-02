// record.ts: a session's record, `.loops/.sessions/<name>.json`, one per session started through
// session.sh; its fields, its folder, and every read and write of it. Another area sets its own fields
// here too, by name (writeRecord). A record stays after its session exits and goes with its worktree
// (dropRecord), so whether one runs is liveness.ts's to say.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { ModelBy } from "../roles/door.ts";
import { keptFolder, stampOf } from "../shared/kept-files.ts";
import type { KeptFolder } from "../shared/kept-files.ts";
import { processOf } from "../shared/processes.ts";
import { isSessionName } from "../shared/session-name.ts";
import { inRound, tickSpan } from "../shared/tick-memo.ts";
import { PAST_STALE_MS, underLock } from "../shared/update-record.ts";

export type SessionRecord = {
  pid?: number;
  kind?: string;
  topic?: string;
  started?: string;
  /** When its start wrote this record: a launch may have begun minutes before (`started`). */
  opened?: string;
  /** When the dispatcher sent out its launch, before `started`: the brake on the load reads it (dispatch's machine-load.ts). */
  launchingAt?: string;
  /** On a session the dispatcher keeps open: `started` of the last run a tick saw really up. An open leaves it alone. */
  lastUp?: string;
  command?: string;
  model?: string;
  /** Who chose `model` (roles/describe.ts judges it): a person or a program that named it, or its topic's row; none: neither, or a session from before the mark. */
  modelBy?: ModelBy;
  remote?: string;
  /** The mark (prompt-mark.ts) of the prompt its last start or resume gave it, which nobody typed. */
  openedWith?: string;
  dir?: string;
  auto?: boolean;
  managed?: boolean;
  /** A builder topic's session (builder-topic.ts): one session builds the whole topic. */
  builder?: boolean;
  rotating?: boolean;
  rotatingAt?: string;
  ended?: string;
  exit?: number;
  bye?: string;
  removing?: string;
  persona?: string;
  role?: string;
  /** The user asked for this researcher or extra backlog session as interactive: it talks to them itself. */
  interactive?: boolean;
  /** When `interactive` was changed on the user's word (session-mark.ts), while its session isn't known to have been told; its next start reads the mark itself. */
  markUntold?: string;
  /** When a hand-over started it unmarked, from before there were marks, while the main backlog session isn't told (rotate-into.sh); any other start clears it. */
  cameUnmarked?: string;
  /** The request that opened this area's lead: whose row on the hub is its own (area-leads.ts). */
  leadRequest?: string;
  /** The reasoning effort this lead was asked for with. */
  effort?: string;
  /** The one machine this lead runs on, whichever leads the project (area-leads.ts). */
  leadHere?: string;
  session?: string;
  release?: string;
  by?: string;
  lander?: string;
  landerBack?: number;
  bgId?: string;
  /** The agent program it runs on, by its id; none: the default one. */
  cli?: string;
  plain?: boolean;
  /** any other field a `set` wrote (key=value) */
  [key: string]: unknown;
};

/** The records' folder under a checkout's `.loops`. */
export const SESSIONS_FOLDER = ".sessions";
/** The records' folder of the checkout whose main worktree is MAIN. */
export const sessionsDirOf = (main: string): string => join(main, ".loops", SESSIONS_FOLDER);

export const defaultDir = (): string => {
  if (process.env.RISA_SESSIONS_DIR) return process.env.RISA_SESSIONS_DIR;
  if (process.env.RISA_MAIN) return sessionsDirOf(process.env.RISA_MAIN);
  const here = dirname(fileURLToPath(import.meta.url));
  const first = execFileSync("git", ["-C", here, "worktree", "list", "--porcelain"], { encoding: "utf8" })
    .split("\n")[0]
    .replace(/^worktree /, "");
  return sessionsDirOf(first);
};

const fileOf = (dir: string, name: string) => {
  if (!isSessionName(name)) throw new Error(`not a session name: ${name}`);
  return join(dir, `${name}.json`);
};

/** Whether PATH is there; one that can't be looked at (its folder closed to us) throws, where existsSync says no. */
const isThere = (path: string): boolean => statSync(path, { throwIfNoEntry: false }) !== undefined;

/** The folder, in SESSIONS, that a background launch keeps its program's files in. */
export const launchFolder = (sessions: string): string => join(sessions, ".headless");

/**
 * NAME's record, null only when its file is absent; a read or parse that fails throws, so a
 * caller can tell a gone record from one it couldn't read (RISA-2788). readRecord reads both as null.
 */
export function readRecordStrict(dir: string, name: string): SessionRecord | null {
  const f = fileOf(dir, name);
  if (!isThere(f)) return null;
  return JSON.parse(readFileSync(f, "utf8"));
}

/** readRecordStrict with an unreadable record read as null; a bad NAME still throws. */
export function readRecord(dir: string, name: string): SessionRecord | null {
  fileOf(dir, name);
  try {
    return readRecordStrict(dir, name);
  } catch (e) {
    const err = e as NodeJS.ErrnoException | undefined;
    if (err?.code !== "ENOENT") console.error(`sessions: reading ${name}'s record failed: ${err?.message}`);
    return null;
  }
}

/**
 * The account NAME's record names (in RISA_SESSIONS_DIR, else MAIN's `.loops/.sessions`); null when
 * it names none, or there is no such record (an unreadable one is said). What a start opens on is read from it.
 */
export function recordedAccount(
  main: string | null | undefined,
  name: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const dir = env.RISA_SESSIONS_DIR || (main ? sessionsDirOf(main) : null);
  if (!dir || !isSessionName(name)) return null;
  const account: unknown = readRecord(dir, name)?.account;
  return typeof account === "string" ? account : null;
}

/** Whether A and B, two reads of one name's record, name the same launch under the same process: none is only none's. */
export const sameProcess = (a: SessionRecord | null, b: SessionRecord | null): boolean =>
  (["pid", "launchId", "bgId", "started"] as const).every((k) => a?.[k] === b?.[k]);

/** Which session RECORD names, the same one across a daemon restart (which changes its pid). */
export const sessionIdOf = (record: Record<string, any> | null | undefined): string =>
  String(record?.bgId ?? record?.sessionId ?? record?.pid ?? "");

/**
 * Whether RECORD is of a session started in MS's second or later and not ended, seen running or not: one just started
 * is in no list yet (RISA-4352). By whole seconds, as a program's record keeps ps's start, cut to the second. One
 * whose record doesn't say when it started, whole, may be such a one, and one that names another session than SEEN, found there before, is.
 */
export function startedSince(
  record: Record<string, any> | null | undefined,
  ms: number,
  seen?: string,
): boolean {
  if (!record || record.ended) return false;
  if (seen !== undefined && sessionIdOf(record) !== seen) return true;
  const started = typeof record.started === "string" ? record.started : "";
  const parsed = Date.parse(started);
  // Date.parse makes a date of nearly anything: "0" is the year 2000, February 30 a day in March.
  const whole = !Number.isNaN(parsed) && new Date(parsed).toISOString().slice(0, 19) === started.slice(0, 19);
  const at = whole && /^.{19}(\.\d+)?Z$/.test(started) ? parsed : NaN;
  return Number.isNaN(at) ? sessionIdOf(record) !== "" : at >= Math.floor(ms / 1000) * 1000;
}

/** The fields that give a record to its session's claude PID, live now: its pid and start, no end. */
export const takenBy = (pid: number, startedMs = processOf(pid)?.startedMs ?? Date.now()) => ({
  pid,
  started: new Date(startedMs).toISOString().replace(/\.\d{3}Z$/, "Z"),
  ended: undefined,
  exit: undefined,
  bye: undefined,
  removing: undefined,
  idleEnd: undefined,
});

/** Whether RECORD is a headless session's (session.sh --headless writes the string "true"). Pure. */
export const isHeadless = (record: Record<string, any> | null | undefined): boolean =>
  record?.headless === true || record?.headless === "true";

/** The launch RECORD is of. */
export const launchOf = (record: SessionRecord): string =>
  String(isHeadless(record) ? (record.launchId ?? record.sessionId ?? "") : (record.pid ?? ""));
/** RECORD's very process, `<launch>.<pid>`: a launch resumed keeps its id under another pid. */
export const processIdOf = (record: SessionRecord): string => `${launchOf(record)}.${record.pid ?? ""}`;

/**
 * The name of every record file in DIR, one that can't be read too, which readRecords leaves out; no folder: none. A
 * folder that can't be looked at throws: read as none, it would free every lane in it (RISA-6189).
 */
export const recordNames = (dir: string): string[] =>
  isThere(dir)
    ? readdirSync(dir)
        .filter((f: string) => f.endsWith(".json"))
        .map((f: string) => f.slice(0, -".json".length))
    : [];

/** When readRecords read each record it gave: the start of that record's pass. */
export const passOf = new WeakMap<object, number>();

/**
 * Every record in DIR, or NAMES' alone: one pass, whose records share one read of their program's service.
 * STRICT: one that can't be read or parsed throws (readRecordStrict); else it is told and left out.
 * KEPT: the caller's own reader, which opens a file again only once it changed (its records are frozen).
 */
export function readRecords(
  dir: string,
  names?: string[],
  { strict = false, kept }: { strict?: boolean; kept?: KeptFolder<SessionRecord> } = {},
): { name: string; record: SessionRecord }[] {
  if (!isThere(dir)) return [];
  // In their files' order, as ever: `prd-oven-2.json` comes before `prd-oven.json`.
  const sorted = (names ?? recordNames(dir)).map((n) => `${n}.json`).toSorted();
  const read = (f: string) => (strict ? readRecordStrict : readRecord)(dir, f.slice(0, -5));
  const records = kept ? kept(dir, sorted, read) : sorted.map(read);
  const found = sorted.flatMap((f, i) => {
    const record = records[i];
    return record === null ? [] : [{ name: f.slice(0, -5), record }];
  });
  const at = Date.now();
  for (const { record } of found) if (record && typeof record === "object") passOf.set(record, at);
  return found;
}

/**
 * The records of a folder last read as ended, each with its file's stamp then. A cache: losing it costs one full read.
 * Never a `.json` name: readRecords, an older release's too, takes each of those for a session's and throws on this one.
 */
const ENDED_INDEX = ".ended-index";

const isGone = (e: unknown) => (e as NodeJS.ErrnoException | undefined)?.code === "ENOENT";

/** The index's first line, over the rest: a change to any of it, and none of it is trusted. */
const sumOf = (text: string) => createHash("sha256").update(text).digest("hex");

function readEndedIndex(dir: string): Record<string, string> {
  try {
    const text = readFileSync(join(dir, ENDED_INDEX), "utf8");
    const cut = text.indexOf("\n");
    const kept = text.slice(cut + 1);
    if (cut < 0 || text.slice(0, cut) !== sumOf(kept)) throw new Error("it isn't as it was written");
    return JSON.parse(kept);
  } catch (e) {
    // fallback: every record is read, and the index made anew; none yet is no fault
    if (!isGone(e))
      console.error(`sessions: every record read: the index of ended ones can't be: ${(e as Error).message}`);
    return {};
  }
}

/**
 * readRecords less the ended ones, whose files aren't opened again until they change: a folder keeps every
 * record it ever had, and a listing of who runs spent most of its time on them (RISA-5323). Each file is
 * stamped before it is read, so one written meanwhile is read again next time. For a listing alone: what
 * starts, ends, removes or tidies a session reads its record itself (record.test.mjs holds the readers).
 * KEEP false writes no index: for a reader that may change nothing. In a round of the state tender a folder is
 * read once, as each project's rows ask for every project's, and an un-ended record's file is opened again in a later
 * one only once it changed (RISA-6106).
 */
export function readUnended(dir: string, { keep = true } = {}): Unended {
  if (!inRound()) return unendedIn(dir, keep);
  const round = tickSpan();
  if (roundsReads.round !== round) roundsReads = { round, folders: new Map() };
  const found = roundsReads.folders.get(dir) ?? unendedIn(dir, keep);
  roundsReads.folders.set(dir, found);
  return [...found];
}

type Unended = { name: string; record: SessionRecord }[];
/** The open round's reads, by folder; one that throws isn't kept. */
let roundsReads: { round: object | null; folders: Map<string, Unended> } = {
  round: null,
  folders: new Map(),
};

/** The un-ended records of the rounds so far. Apart from a reader of every record: a look forgets the files it doesn't name. */
const roundFiles = keptFolder<SessionRecord>();

function unendedIn(dir: string, keep: boolean): Unended {
  if (!isThere(dir)) return [];
  const before = readEndedIndex(dir);
  const ended: Record<string, string> = {};
  let news = false;
  const open: string[] = [];
  const stamps = new Map<string, string>();
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    const name = f.slice(0, -5);
    let seen: ReturnType<typeof stampOf> | null = null;
    try {
      seen = stampOf(join(dir, f));
    } catch (e) {
      // fallback: one gone since the folder was listed is none; any other is said, and its read still tried
      if (isGone(e)) continue;
      console.error(`sessions: ${name}'s record can't be looked at: ${(e as Error).message}`);
    }
    if (seen && before[name] === seen.stamp) ended[name] = seen.stamp;
    else {
      open.push(name);
      if (seen?.settled) stamps.set(name, seen.stamp);
    }
  }
  const found = readRecords(dir, open, { kept: inRound() ? roundFiles : undefined }).filter(
    ({ name, record }) => {
      if (!record.ended) return true;
      const stamp = stamps.get(name);
      if (stamp) {
        ended[name] = stamp;
        news = true;
      }
      return false;
    },
  );
  if (keep && news && !liveDirRefusal(dir)) keepEndedIndex(dir, ended);
  return found;
}

function keepEndedIndex(dir: string, ended: Record<string, string>): void {
  const f = join(dir, ENDED_INDEX);
  const tmp = `${f}.${process.pid}.tmp`;
  try {
    const text = JSON.stringify(ended);
    writeFileSync(tmp, `${sumOf(text)}\n${text}`);
    renameSync(tmp, f);
  } catch (e) {
    console.error(`sessions: the index of ended records wasn't kept: ${(e as Error).message}`);
  }
}

/** The fields a set's key=value words give (pid, exit: numbers; auto, managed, builder, interactive, plain, rotating: booleans; key=: removed). */
export function parseFields(words: string[]): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const w of words) {
    const i = w.indexOf("=");
    if (i < 1) throw new Error(`set: key=value, not ${w}`);
    const key = w.slice(0, i);
    const value = w.slice(i + 1);
    if (value === "") fields[key] = undefined;
    else if (key === "pid" || key === "exit") fields[key] = Number(value);
    else if (
      key === "auto" ||
      key === "managed" ||
      key === "plain" ||
      key === "rotating" ||
      key === "builder" ||
      key === "interactive"
    )
      fields[key] = value === "true" || value === "1";
    else fields[key] = value;
  }
  return fields;
}

/** P's real path, through its nearest existing ancestor when P doesn't exist yet. */
const realish = (p: string): string => {
  const rest: string[] = [];
  let cur = resolve(p);
  while (!existsSync(cur)) {
    const up = dirname(cur);
    if (up === cur) break;
    rest.unshift(basename(cur));
    cur = up;
  }
  return join(realpathSync(cur), ...rest);
};

/**
 * Why a write to DIR is refused, or null: under Vitest (ENV.VITEST), a
 * `.loops/.sessions` that isn't inside the test run's temp dir is a real checkout's. That
 * dir is RISA_TEST_TEMP (test-global-setup.mjs), which a session's claude keeps when
 * session.sh moves its TMPDIR (RISA-2522), else the OS temp dir.
 */
export function liveDirRefusal(
  dir: string,
  env: NodeJS.ProcessEnv = process.env,
  tmp: string = env.RISA_TEST_TEMP || tmpdir(),
): string | null {
  const real = env.VITEST ? realRecords(dir, tmp) : null;
  return (
    real &&
    `sessions.ts: refusing to write session records into ${real} under Vitest: a test names a records' folder in a temp dir (B-871)`
  );
}

/** DIR's real path where it is a checkout's `.loops/.sessions` outside the temp folder TMP, else null. */
function realRecords(dir: string, tmp: string): string | null {
  const real = realish(dir);
  if (!real.endsWith(`${sep}.loops${sep}.sessions`)) return null;
  const t = realish(tmp);
  return real.startsWith(t.endsWith(sep) ? t : t + sep) ? null : real;
}

/** Why session.sh would refuse to start anything on DIR's records under ENV, or null: its stand-in guard (RISA-2310), asked before a session is ended. */
export function standInRefusal(dir: string, env: NodeJS.ProcessEnv): string | null {
  const real = env.RISA_CLAUDE_BIN ? realRecords(dir, env.RISA_TEST_TEMP || env.TMPDIR || "/tmp") : null;
  return real && `RISA_CLAUDE_BIN names a stand-in claude, and ${real} is a real checkout's records folder`;
}

/** What a write goes by, else it writes nothing (writeRecord). */
type WriteOnly = { ifPid?: number; ifIdleEnd?: string; when?: (record: SessionRecord | null) => boolean };

/**
 * Merges FIELDS into NAME's record (undefined removes a key), written atomically.
 * A write of `rotating` stamps or removes its `rotatingAt`, so a later write never renews the grace;
 * one whose fields carry a `rotatingAt` too keeps that stamp (a live Codex reopen, headless.ts resume).
 * `opened` is stamped as it is written, whatever is given: the wait for the lock is no part of a session's life (RISA-5882).
 * With `ifPid`, only while the record's pid is that pid: otherwise nothing is
 * written and it returns null (the record belongs to a newer session). With `ifIdleEnd`, only while the
 * record's `idleEnd` is the one of that time: a session may have ended again since the caller read it. With
 * `when`, only while it says so of the record as it is.
 * Every write holds the record's lock from its read on, so none is undone by another's (a mark by a hand-over's
 * `rotating`, RISA-5749), by an end's mark (markEnd, takeBackEnd) or by dropRecordIf. An end's fields and `lastUp`
 * wait for it a second; any other waits a dead holder's lock out, so a session's start never fails on one.
 */
export function writeRecord(
  dir: string,
  name: string,
  fields: Record<string, unknown>,
  { ifPid, ifIdleEnd, when }: WriteOnly = {},
): Record<string, unknown> | null {
  const refusal = liveDirRefusal(dir);
  if (refusal) throw new Error(refusal);
  mkdirSync(dir, { recursive: true });
  const short = ["idleEnd", "bye", "lastUp"].some((k) => k in fields);
  return underLock(
    fileOf(dir, name),
    () => merged(dir, name, fields, { ifPid, ifIdleEnd, when }),
    short ? undefined : PAST_STALE_MS,
  );
}

/** writeRecord's read, merge and write. */
function merged(
  dir: string,
  name: string,
  fields: Record<string, unknown>,
  { ifPid, ifIdleEnd, when }: WriteOnly,
): Record<string, unknown> | null {
  const current = readRecord(dir, name);
  if (when && !when(current)) return null;
  if (ifPid !== undefined && current?.pid !== ifPid) return null;
  const idleEnd = current?.idleEnd as { at?: unknown } | undefined;
  if (ifIdleEnd !== undefined && idleEnd?.at !== ifIdleEnd) return null;
  const next: Record<string, unknown> = { ...(current ?? {}), ...fields };
  if ("rotating" in fields)
    next.rotatingAt = fields.rotating ? fields.rotatingAt || new Date().toISOString() : undefined;
  if (fields.opened) next.opened = new Date().toISOString();
  for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
  const f = fileOf(dir, name);
  const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, f);
  return next;
}

/** Which end marked a record as ended by itself (`endMark`), and the sign-off it found there. */
type EndMark = { id: string; bye?: string };
type Rest = { at?: unknown; self?: unknown } | undefined;

/**
 * Marks NAME's record in DIR as ended by itself, by the end ID, while its pid is PID: `selfEnded` AT, its topic's
 * waiting IDS, and the topic's REST, which holds the ids itself. One step under the record's lock. The dispatcher's
 * own idle end stays, as its end of the session may be on its way. Whether REST was written; null: another's record.
 */
export function markEnd(
  dir: string,
  name: string,
  { id, at, pid, ids, rest }: { id: string; at: string; pid?: number; ids: string[] | null; rest?: object },
): { rests: boolean } | null {
  const refusal = liveDirRefusal(dir);
  if (refusal) throw new Error(refusal);
  return underLock(fileOf(dir, name), () => {
    const now = readRecord(dir, name);
    if (!now || now.pid !== pid) return null;
    const had = now.idleEnd as Rest;
    const theirs = !!had && had.self !== true;
    const rests = !!rest && !theirs;
    const endMark: EndMark = { id, bye: now.bye };
    // None read: the field goes, so an earlier end's ids never pass for this one's; nor does its rest.
    const selfEndItems = ids && !rests ? JSON.stringify(ids) : undefined;
    const fields = { selfEnded: at, selfEndItems, endMark, ...(theirs ? {} : { idleEnd: rest }) };
    // Dropped or taken since the read above: nothing is marked.
    return merged(dir, name, fields, { ifPid: pid }) && { rests };
  });
}

/**
 * Takes back what the end ID marked on NAME's record in DIR, its session not ended after all (RISA-5629): its
 * `selfEnded` and ids, the rest it wrote and the sign-off it found. What another wrote since stays: a later end's
 * marks, the dispatcher's idle end, a later sign-off.
 */
export function takeBackEnd(dir: string, name: string, id: string): void {
  const refusal = liveDirRefusal(dir);
  if (refusal) throw new Error(refusal);
  underLock(fileOf(dir, name), () => {
    const now = readRecord(dir, name);
    const mark = now?.endMark as EndMark | undefined;
    if (!now || mark?.id !== id) return;
    const rest = now.idleEnd as Rest;
    const gone: Record<string, unknown> = {
      selfEnded: undefined,
      selfEndItems: undefined,
      endMark: undefined,
    };
    if (rest?.self === true && rest.at === now.selfEnded) gone.idleEnd = undefined;
    if (now.bye === mark.bye) gone.bye = undefined;
    merged(dir, name, gone, {});
  });
}

/** Drops NAME's record in DIR; none there is no fault. */
export function dropRecord(dir: string, name: string): void {
  rmSync(fileOf(dir, name), { force: true });
}

/** Drops NAME's record in DIR when MAY says so of it as it is under its lock; whether it is gone. */
export function dropRecordIf(dir: string, name: string, may: (record: SessionRecord) => boolean): boolean {
  return underLock(fileOf(dir, name), () => {
    const record = readRecord(dir, name);
    if (record && !may(record)) return false;
    dropRecord(dir, name);
    return true;
  });
}

/** When NAME's record in DIR was last written (ms); throws when it can't be read (ENOENT: none). */
export const recordChangedAt = (dir: string, name: string): number => statSync(fileOf(dir, name)).mtimeMs;
