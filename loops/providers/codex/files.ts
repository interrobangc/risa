// A Codex session's driver files (offload-codex-app-server-1): the spec it starts from, the state file it writes
// and the control socket's path limit. Node built-ins only, so the adapter (adapters/codex.ts) reads them without
// loading the driver (driver.ts) and what it imports.
import {
  appendFileSync,
  closeSync,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import type { Effort } from "../../config/machine.ts";

/** The reasoning effort of a Codex run whose role names none (the user's pick, RISA-4428). */
export const DEFAULT_EFFORT: Effort = "medium";

/**
 * The arguments that set a Codex run's reasoning effort: every Codex run Risa starts passes them, since
 * the CLI's own default may be none. Both `codex exec` and `codex app-server` take them after the subcommand.
 */
export const effortArgs = (effort: Effort = DEFAULT_EFFORT): string[] => [
  "-c",
  `model_reasoning_effort=${effort}`,
];

export interface DriverSpec {
  /** The session's name: its files', and what its companion knows it by. */
  session: string;
  cwd: string;
  /**
   * Variables set over the driver's own env, for app-server and the companion (the session's RISA_SESSION_ID
   * among them).
   */
  env?: Record<string, string>;
  /** The model; "" or none leaves Codex its own default. */
  model?: string;
  /** The reasoning effort; none is DEFAULT_EFFORT. */
  effort?: Effort;
  /** The first turn's text; none leaves the thread idle. */
  prompt?: string;
  /** Risa's hooks (codexHooks's args). */
  hookArgs: string[];
  /** Every folder the thread may write beside CWD (the outbox among them). */
  writable: string[];
  /** No sandbox: its commands run as the user's own, those Codex flags judged by its own reviewer first (RISA-6046). */
  fullAccess?: boolean;
  /** The record of what it runs (commands.ts). None: a spec an older release wrote. */
  commands?: string;
  log: string;
  state: string;
  socket: string;
  /** The launch's conversation file (chat-file.ts). None: a spec an older release wrote. */
  chatFile?: string;
  /** A thread to resume (`thread/resume`) in place of a new one. */
  threadId?: string;
  /** The least number a turn of that thread may take: past those its drivers are known to have given. */
  nextN?: number;
  /** Each request's deadline, ms (default 60 s). */
  requestMs?: number;
  /** The `initialize` handshake's deadline, ms (default requestMs): app-server's spawn counts against it. */
  initializeMs?: number;
  /**
   * The command the session's companion runs (companion.ts), its arguments with it. None (a spec an older
   * release wrote): the driver tells no one, is handed nothing and never wakes an idle thread.
   */
  companion?: string[];
  /** The wait before a companion that died is started again, ms, doubled at each death in a row (default 1 s). */
  companionRestartMs?: number;
  /** How long a stop waits for the interrupted turn to end, ms (default 10 s). */
  stopGraceMs?: number;
}

export type DriverStatus = "starting" | "running" | "idle" | "ended";
export interface DriverState {
  pid: number;
  threadId: string | null;
  turnId: string | null;
  status: DriverStatus;
  /** The model the thread runs on, by app-server's own word; none before it said so. */
  model?: string;
  /** Why the driver ended, or the last request that failed. */
  error?: string;
  /** The next turn number `n` per run (thread id), kept across relaunches; a run with none begins at 0, or by the clock (turns.ts). */
  nextN?: Record<string, number>;
  /** The companion kept dying and is given up: the session goes on without it. */
  companion?: "gone";
}

export { SOCKET_PATH_MAX } from "../../shared/socket-path.ts";

/**
 * The state file FILE holds, or null when there is none yet (save writes it whole, by rename). One that isn't JSON
 * raises an error naming the file.
 */
export function readDriverState(file: string): DriverState | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    // fallback: no state file yet (a driver starting or never run); anything else is raised
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  try {
    return JSON.parse(text) as DriverState;
  } catch (e) {
    throw new Error(`codex driver: bad state file ${file}: ${(e as Error).message}`, { cause: e });
  }
}

/** A Codex session's driver file: `<dir>/<name>.codex.<ext>`, the one place that names one. */
export function codexFileOf(dir: string, name: string, ext: string): string {
  return join(dir, `${name}.codex.${ext}`);
}

/** The files a launch writes for the session NAME in DIR, but for its socket: the one place that names them. */
export const launchFiles = (dir: string, name: string) => ({
  log: codexFileOf(dir, name, "log"),
  specFile: codexFileOf(dir, name, "spec.json"),
  state: codexFileOf(dir, name, "state.json"),
});

/** The session's turns file (offload-hub-turns-2): one JSON line per completed user or agent message. */
export function codexTurnsFile(dir: string, name: string): string {
  return codexFileOf(dir, name, "turns.jsonl");
}

/** The session of a plain turns file, excluding drafts and files already set aside. */
export function codexTurnsSession(file: string): string | null {
  const suffix = codexTurnsFile("", "");
  return file.length > suffix.length && file.endsWith(suffix) ? file.slice(0, -suffix.length) : null;
}

/** The ext of a turns file the publisher set aside (offload-hub-turns-3), up to its stamp. */
const ASIDE_EXT = "turns.kept-";
/** The same before v0.64.0. A release that knows the name takes a turn below its run's highest for sent, and removes the file (RISA-6070). */
const OLD_ASIDE_EXT = "turns.aside-";

/** A gone session's turns file set aside under STAMP, for the publisher to send and remove. */
export function codexAsideFile(dir: string, name: string, stamp: string): string {
  return codexFileOf(dir, name, `${ASIDE_EXT}${stamp}.jsonl`);
}

/** The session and the stamp in FILE, a base name with EXT, or null when it has another. */
function asideOf(file: string, ext: string): { session: string; stamp: string } | null {
  const mark = codexFileOf("", "", ext);
  const at = file.lastIndexOf(mark);
  if (at <= 0 || !file.endsWith(".jsonl")) return null;
  return { session: file.slice(0, at), stamp: file.slice(at + mark.length, -".jsonl".length) };
}

/** The session an aside turns file's base name FILE belongs to, or null when it is none. */
export const codexAsideSession = (file: string) => asideOf(file, ASIDE_EXT)?.session ?? null;
/** The session and the stamp of one an older release set aside, or null when FILE is none. */
export const codexOldAside = (file: string) => asideOf(file, OLD_ASIDE_EXT);

/** The ext of a launch's conversation file, up to the launch's id. */
const CHAT_EXT = "chat-";

/** The conversation file of NAME's launch LAUNCHID (chat-file.ts): apart from the turns file, so no scan of those takes it. */
export function codexChatFile(dir: string, name: string, launchId: string): string {
  return codexFileOf(dir, name, `${CHAT_EXT}${launchId}.jsonl`);
}

/** Whether FILE is named as a conversation file is. */
export const isCodexChatFile = (file: string): boolean =>
  basename(file).includes(codexFileOf("", "", CHAT_EXT)) && file.endsWith(".jsonl");

/** A line of a conversation file: one finished message of the thread. */
export interface ChatLine {
  thread: string;
  turn: string;
  /** The item's own id, one of its turn's. */
  item: string;
  /** The id the driver handed the text over with; null: none, or an agent's message. */
  client: string | null;
  role: "user" | "assistant";
  text: string;
  at: string;
}

/** A message's id over every launch: the same however often it is told. */
export const messageIdOf = (thread: string, turn: string, item: string): string =>
  `${thread}/${turn}/${item}`;

/** One completed message of a session's turns file. */
export interface TurnLine {
  run: string;
  /** The turn's number within its run, from 0, counted by the driver. */
  n: number;
  role: "user" | "assistant";
  text: string;
  at: string;
}

const NEWLINE = 0x0a;

/** What ends the last line of the file FD is open on, "" for a whole one: a write cut off by a kill costs itself alone. */
export function tornEnd(fd: number): string {
  const { size } = fstatSync(fd);
  const last = Buffer.alloc(1);
  return size > 0 && readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== NEWLINE ? "\n" : "";
}

/** How often a turn is written before its file, taken away each time, is given up on. */
const APPEND_TRIES = 5;

/**
 * Appends TURN to FILE as one JSON line (the file is created, and kept across relaunches). Written again where the
 * publisher took the file away meanwhile, as it may have been done reading: the hub keeps one of a number.
 * Throws where it is taken each time.
 */
export function appendTurn(file: string, turn: TurnLine): void {
  for (let tries = 0; tries < APPEND_TRIES; tries++) {
    const fd = openSync(file, "a+");
    try {
      appendFileSync(fd, `${tornEnd(fd)}${JSON.stringify(turn)}\n`);
      if (statSync(file, { throwIfNoEntry: false })?.ino === fstatSync(fd).ino) return;
    } finally {
      closeSync(fd);
    }
  }
  throw new Error(`${file} was taken away ${APPEND_TRIES} times as a turn was written`);
}

/** The session's draft file (offload-hub-turns-3): the agent message being written, its text so far. */
export function codexDraftFile(dir: string, name: string): string {
  return codexFileOf(dir, name, "draft.json");
}

/** The reply so far: the turn it will be (`run`, `n`) and its text. */
export interface Draft {
  run: string;
  n: number;
  text: string;
  at: string;
}

/** Writes DRAFT to FILE whole, by rename (a reader never sees half of one). */
export function writeDraft(file: string, draft: Draft): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(draft) + "\n");
  try {
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** Removes the draft FILE; none there is no error. */
export function removeDraft(file: string): void {
  try {
    unlinkSync(file);
  } catch (e) {
    // fallback: no draft written (a message with no deltas); anything else is raised
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
}
