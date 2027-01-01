// Reading a Claude Code log: its turns (what the user typed and the assistant answered, the same
// conversation the console shows, risa-console's src/fleet.mjs `entryOf`), its size, its login
// signs and whether it ends on a notification.
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { clean, cut, linesAfter } from "../log-lines.ts";
import type { LoginSigns, RunTurn, TailOptions, Turn, TurnsOptions } from "../transcripts.ts";
import { runOf } from "./logs.ts";

const MIB = 1024 * 1024;
const NEWLINE = 0x0a;

type Block = Turn & { id?: string };

/** A message's text blocks, each with its place in the whole content; [] for a tool result the user's side carries. */
export function textBlocksOf(content: unknown, user: boolean): { block: number; text: string }[] {
  if (typeof content === "string") return [{ block: 0, text: content }];
  if (!Array.isArray(content)) return [];
  if (user && content.some((block) => block?.type === "tool_result")) return [];
  return content.flatMap((one, block) =>
    one?.type === "text" && typeof one.text === "string" ? [{ block, text: one.text }] : [],
  );
}

/** Those blocks' texts alone. */
const textsOf = (content: unknown, user: boolean): string[] =>
  textBlocksOf(content, user).map(({ text }) => text);

/** A message's text blocks joined; "" for a tool result the user's side carries. */
function textOf(content: unknown, user: boolean): string {
  return textsOf(content, user).join("\n\n");
}

/** One transcript line's entry when it is a user or assistant message the tail may keep, else null. */
function keptEntry(line: string): any {
  try {
    return keptValue(JSON.parse(line));
  } catch {
    // fallback: a line that isn't JSON (one still being written) is no turn
    return null;
  }
}

/** VALUE, a transcript line parsed, when it is a user or assistant message to keep, else null. */
export function keptValue(value: any): any {
  if (!value || typeof value !== "object" || value.isMeta || value.isSidechain) return null;
  const { type } = value;
  if (type !== "user" && type !== "assistant") return null;
  const user = type === "user";
  if (user && value.promptSource !== undefined && value.promptSource !== "typed") return null;
  if (user && value.origin?.kind !== undefined && value.origin.kind !== "human") return null;
  return value;
}

/** Whether TEXT (trimmed, no NUL) of entry VALUE is kept: a tag-led prompt with neither mark is the system's. */
export function keptText(value: any, text: string): boolean {
  // A tag-led text with neither mark is the system's (a command, a reminder), as RC's entryOf reads it.
  const unmarked = value.promptSource === undefined && value.origin === undefined;
  return !!text && !(value.type === "user" && unmarked && text.startsWith("<"));
}

/**
 * One transcript line as a typed prompt or the assistant's text, or null; its NULs, which
 * jsonb refuses, dropped before the empty and tag-led checks.
 */
function blockOf(line: string): Block | null {
  const value = keptEntry(line);
  if (!value) return null;
  const { type, message } = value;
  const user = type === "user";
  const text = textOf(message?.content, user).replaceAll("\u0000", "").trim();
  if (!keptText(value, text)) return null;
  const block: Block = { role: type, text, at: typeof value.timestamp === "string" ? value.timestamp : null };
  if (!user && typeof message.id === "string") block.id = message.id;
  return block;
}

/** BLOCKS as turns: neighbours of one assistant message joined. */
function merged(blocks: Block[]): Block[] {
  const out: Block[] = [];
  for (const block of blocks) {
    const last = out.at(-1);
    if (last && block.id && last.id === block.id) last.text = `${last.text}\n\n${block.text}`;
    else out.push({ ...block });
  }
  return out;
}

function readTurns(fd: number, turns: number, chunk: number, maxBytes: number): Block[] {
  const { size } = fstatSync(fd);
  const floor = Math.max(0, size - maxBytes);
  let start = size;
  // The bytes of the line the last chunk cut: whole once the chunk before it is read.
  let carry = Buffer.alloc(0);
  let blocks: Block[] = [];
  let found: Block[] = [];
  // One turn more than asked: the oldest one kept may have blocks further back.
  while (start > floor && found.length <= turns) {
    const length = Math.min(chunk, start - floor);
    start -= length;
    const read = Buffer.alloc(length);
    const got = readSync(fd, read, 0, length, start);
    const buffer = Buffer.concat([read.subarray(0, got), carry]);
    // Split at the byte, so a character the chunk edge cuts is never decoded in halves.
    const cut = start > 0 ? buffer.indexOf(NEWLINE) + 1 : 0;
    if (start > 0 && cut === 0) {
      carry = buffer;
      continue;
    }
    carry = buffer.subarray(0, cut);
    const lines = buffer.subarray(cut).toString("utf8").split("\n");
    blocks = [
      ...lines.map(blockOf).filter((block: Block | null): block is Block => block !== null),
      ...blocks,
    ];
    found = merged(blocks);
  }
  return found;
}

/** FILE's last turns, oldest first. */
export function tailOf(
  file: string,
  {
    turns = 30,
    chars = 2000,
    chunk = MIB,
    maxBytes = 16 * MIB,
    log = (line: string) => console.error(line),
  }: TailOptions = {},
): Turn[] {
  try {
    const fd = openSync(file, "r");
    try {
      return readTurns(fd, turns, chunk, maxBytes)
        .slice(-turns)
        .map(({ role, text, at }) => ({ role, text: cut(text, chars), at }));
    } finally {
      closeSync(fd);
    }
  } catch (error: any) {
    // fallback: no transcript yet is no turns; any other read error is logged, never thrown
    if (error?.code !== "ENOENT") log(`transcript tail: ${file}: ${error?.message ?? error}`);
    return [];
  }
}

/** FILE's login signs. Throws when it can't be read. */
export function loginSignsOf(file: string): LoginSigns {
  const fd = openSync(file, "r");
  let lines: string[];
  try {
    const { size } = fstatSync(fd);
    const buffer = Buffer.alloc(Math.min(size, MIB));
    const got = readSync(fd, buffer, 0, buffer.length, size - buffer.length);
    lines = buffer.subarray(0, got).toString("utf8").split("\n");
  } finally {
    closeSync(fd);
  }
  const signs: LoginSigns = { refusedAt: null, goodAt: null };
  let sent: number | null = null;
  let answer: unknown = null;
  for (const line of lines) {
    let v: any;
    try {
      v = JSON.parse(line);
    } catch {
      // fallback: a line the read cut, or one still being written, says nothing
      continue;
    }
    if (!v || typeof v !== "object" || v.isSidechain) continue;
    const at = Date.parse(v.timestamp);
    if (Number.isNaN(at)) continue;
    if (v.type === "user") sent = at;
    if (v.type !== "assistant") continue;
    if (v.isApiErrorMessage) {
      if (v.error === "authentication_failed") signs.refusedAt = at;
      continue;
    }
    if (v.message?.model === "<synthetic>" || typeof v.message?.id !== "string") continue;
    // A message's later blocks can follow a tool result its own request never carried.
    if (v.message.id !== answer && sent !== null) signs.goodAt = sent;
    answer = v.message.id;
  }
  return signs;
}

/** A transcript line's kept text blocks as turns, RUN the transcript's run. */
function claudeTurns(line: string, run: string): RunTurn[] {
  const value = keptEntry(line);
  if (!value) return [];
  const user = value.type === "user";
  const at = typeof value.timestamp === "string" ? value.timestamp : null;
  return textsOf(value.message?.content, user)
    .map((t) => clean(t).trim())
    .filter((text) => keptText(value, text))
    .map((text) => ({ run, role: value.type, text, at }));
}

/** FILE's turns after byte FROM, one per text block, never joined; RUN the file's name less `.jsonl`. */
export const turnsAfter = (file: string, opts: TurnsOptions = {}) => {
  const run = runOf(file);
  return linesAfter(file, opts, (line) => claudeTurns(line, run));
};

/** How much of a log's end is read first for its size or model; it doubles until one is found. */
const SIZE_BYTES = 256 * 1024;

/**
 * The context size in transcript text: the last assistant message's input,
 * cache read and cache creation tokens. Null when no line has a usage. A
 * session's own size skips subagent lines; `agent` reads an agent's transcript,
 * where every line is one.
 */
export function sizeIn(text: string, { agent = false }: { agent?: boolean } = {}): number | null {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] as string;
    if (!line.includes('"usage"')) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      // fallback: a torn or foreign line of the transcript
      continue;
    }
    if (row?.type !== "assistant" || (!agent && row.isSidechain)) continue;
    const u = row.message?.usage;
    if (!u) continue;
    const size =
      (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
    // A message the client made itself (an API error's) carries an all-zero usage.
    if (size > 0) return size;
  }
  return null;
}

/** The text of COUNT bytes of FD from AT. */
function readText(fd: number, at: number, count: number) {
  const buf = Buffer.alloc(count);
  readSync(fd, buf, 0, count, at);
  return buf.toString("utf8");
}

/**
 * The model of transcript text's last answer: its full id. Null when no line has one. Subagents' lines are
 * skipped, and messages the client made itself (`<synthetic>`, an API error's).
 */
function modelIn(text: string): string | null {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] as string;
    if (!line.includes('"assistant"')) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      // fallback: a torn or foreign line of the transcript
      continue;
    }
    if (row?.type !== "assistant" || row.isSidechain || row.isApiErrorMessage) continue;
    const model = row.message?.model;
    if (typeof model === "string" && model && model !== "<synthetic>") return model;
  }
  return null;
}

/** What FIND gives of a log's end, reading only as much of it as it takes; null when the whole log has none. */
function lastOf<T>(file: string, find: (text: string) => T | null): T | null {
  const fd = openSync(file, "r");
  try {
    const total = fstatSync(fd).size;
    for (let want = SIZE_BYTES; ; want *= 2) {
      const n = Math.min(want, total);
      const found = find(readText(fd, total - n, n));
      if (found !== null || n === total) return found;
    }
  } finally {
    closeSync(fd);
  }
}

/** The size from a log. */
export const sizeOf = (file: string, opts: { agent?: boolean } = {}) =>
  lastOf(file, (text) => sizeIn(text, opts));

/** The model a log's last answer came from. */
export const modelOf = (file: string) => lastOf(file, modelIn);

/** A notification's text: a task notification, or a message from another session or an agent. */
const NOTE =
  /^\s*(?:Another Claude session sent a message:|<(?:task-notification|cross-session-message|agent-message)\b)/;
const partsOf = (c: any) =>
  typeof c === "string"
    ? c
    : Array.isArray(c)
      ? c.map((p) => (typeof p?.text === "string" ? p.text : "")).join("")
      : "";

/**
 * When a transcript's newest event is a delivered notification: its time (ms), or
 * null when a reply (an assistant line) came after it or there is none. TEXT is the
 * transcript's JSONL, or its end (a cut first line is skipped). Pure.
 */
function notifiedIn(text: string) {
  let note = null;
  let turn = null;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      // fallback: a torn line (the tail's cut first, or one mid-write)
      continue;
    }
    const t = Date.parse(e?.timestamp);
    if (Number.isNaN(t)) continue;
    if (e.type === "assistant") turn = turn === null ? t : Math.max(turn, t);
    else if (
      (e.type === "queue-operation" && e.operation === "enqueue" && NOTE.test(String(e.content ?? ""))) ||
      (e.type === "user" && NOTE.test(partsOf(e.message?.content)))
    )
      note = note === null ? t : Math.max(note, t);
  }
  return note !== null && (turn === null || note > turn) ? note : null;
}

/** How much of a log's end is read for its newest event. */
const NEWEST_BYTES = 512 * 1024;

/** When a log ends on a notification (notifiedIn its end); null too with no log, or, told on stderr, an unreadable one. */
export function notifiedAtOf(file: string, text?: string): number | null {
  if (text !== undefined) return notifiedIn(text);
  let fd;
  try {
    fd = openSync(file, "r");
    const total = fstatSync(fd).size;
    const n = Math.min(NEWEST_BYTES, total);
    return notifiedIn(readText(fd, total - n, n));
  } catch (e) {
    // fallback: no log (yet, or any more)
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`claude log: ${file} unreadable: ${(e as Error).message}`);
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
