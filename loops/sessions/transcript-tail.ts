// A session transcript's last turns (session-tail), for the tender to publish to the
// hub: what the user typed and what the assistant answered, the same conversation the
// console shows for a local session (risa-console's src/fleet.mjs, `entryOf`).
//
//   - transcriptTail(file, { turns, chars, chunk, maxBytes, log }): at most `turns`
//     entries { role: "user" | "assistant", text, at }, oldest first, each text cut to
//     `chars` (never inside a character) with no NUL or lone surrogate, which jsonb refuses. It reads the JSONL backwards, `chunk` bytes at a time and no more than
//     `maxBytes`, so a long transcript costs only its tail. It never throws: a missing
//     or unreadable file is [], the unreadable one with a line to `log`.
//   - loginSigns(file): what the last MIB of a Claude transcript says of its account's login,
//     { refusedAt, goodAt } in ms, each null when unseen: the latest `authentication_failed` API
//     error line, and the latest prompt or tool result the API answered after it was sent.
//   - transcriptTurns(file, { from, format, maxBytes, log }) (offload-hub-turns-2): the turns
//     after byte offset FROM, { turns: [{ run, role, text, at }], end }, END the offset just
//     past the last whole line read (a half-written last line is left for the next read; FROM
//     when there is none). `claude`: a transcript, the entries transcriptTail keeps, one per
//     text block, never joined, RUN the file's name less `.jsonl` (`claudeRunOf`). `codex`: a
//     turns file (providers/codex/files.ts), one per line, with its line's `n` when it carries a
//     whole number (offload-hub-turns-3); a line with an empty run is skipped and
//     told to LOG. At most MAXBYTES are read a call (more when one line is longer); a missing
//     file is no turns, END FROM. Any other read error throws.
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { basename } from "node:path";

const MIB = 1024 * 1024;
const NEWLINE = 0x0a;

export type Turn = { role: "user" | "assistant"; text: string; at: string | null };
type Block = Turn & { id?: string };

export type TailOptions = {
  turns?: number;
  chars?: number;
  chunk?: number;
  maxBytes?: number;
  log?: (line: string) => void;
};

/** A message's text blocks, each its own; [] for a tool result the user's side carries. */
function textsOf(content: unknown, user: boolean): string[] {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  if (user && content.some((block) => block?.type === "tool_result")) return [];
  return content
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text);
}

/** A message's text blocks joined; "" for a tool result the user's side carries. */
function textOf(content: unknown, user: boolean): string {
  return textsOf(content, user).join("\n\n");
}

/** One transcript line's entry when it is a user or assistant message the tail may keep, else null. */
function keptEntry(line: string): any {
  let value: any;
  try {
    value = JSON.parse(line);
  } catch {
    // fallback: a line that isn't JSON (one still being written) is no turn
    return null;
  }
  if (!value || typeof value !== "object" || value.isMeta || value.isSidechain) return null;
  const { type } = value;
  if (type !== "user" && type !== "assistant") return null;
  const user = type === "user";
  if (user && value.promptSource !== undefined && value.promptSource !== "typed") return null;
  if (user && value.origin?.kind !== undefined && value.origin.kind !== "human") return null;
  return value;
}

/** Whether TEXT (trimmed, no NUL) of entry VALUE is kept: a tag-led prompt with neither mark is the system's. */
function keptText(value: any, text: string): boolean {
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

// A surrogate with no partner: Postgres jsonb refuses one, as it does a NUL.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** TEXT cut to CHARS code units, never between a surrogate pair, and fit for jsonb. */
function cut(text: string, chars: number): string {
  let kept = text.slice(0, chars);
  if (/[\uD800-\uDBFF]$/.test(kept)) kept = kept.slice(0, -1);
  return kept.replace(LONE_SURROGATE, "\uFFFD");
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
export function transcriptTail(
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

export type LoginSigns = { refusedAt: number | null; goodAt: number | null };

/** FILE's login signs. Throws when it can't be read. */
export function loginSigns(file: string): LoginSigns {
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

/** One turn of transcriptTurns: RUN the tool's own session or thread id. */
export type RunTurn = {
  run: string;
  role: "user" | "assistant";
  text: string;
  at: string | null;
  n?: number;
};

export type TurnsOptions = {
  from?: number;
  format?: "claude" | "codex";
  maxBytes?: number;
  log?: (line: string) => void;
};

/** TEXT fit for jsonb: no NUL, no lone surrogate. */
const clean = (text: string) => text.replaceAll("\u0000", "").replace(LONE_SURROGATE, "\uFFFD");

/** A Claude transcript's run: its file name less `.jsonl`. */
export function claudeRunOf(file: string): string {
  return basename(file).replace(/\.jsonl$/, "");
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

/** A turns file's line as a turn; null, told to LOG, for one that isn't. */
function codexTurn(line: string, log: (line: string) => void, where: string): RunTurn | null {
  const skip = (why: string) => {
    log(`transcript turns: ${where}: ${why}, skipped`);
    return null;
  };
  let v: any;
  try {
    v = JSON.parse(line);
  } catch {
    // fallback: a whole line that isn't JSON is no turn, and logged
    return skip("a line that isn't JSON");
  }
  if (!v || typeof v !== "object") return skip("a line that isn't an object");
  if (v.role !== "user" && v.role !== "assistant") return skip(`a turn with role ${JSON.stringify(v.role)}`);
  if (typeof v.text !== "string" || !v.text.trim()) return skip("a turn with no text");
  // An empty run is a line the driver wrote before it had a thread (RISA-4224): never sent.
  if (typeof v.run !== "string" || !v.run) return skip("a turn with no run");
  const turn: RunTurn = {
    run: v.run,
    role: v.role,
    text: clean(v.text),
    at: typeof v.at === "string" ? v.at : null,
  };
  // The driver's own number (offload-hub-turns-3); an older line has none and is counted by position.
  if (Number.isInteger(v.n) && v.n >= 0) turn.n = v.n;
  return turn;
}

/** FILE's turns after byte offset FROM, and the offset just past the last whole line read. */
export function transcriptTurns(
  file: string,
  {
    from = 0,
    format = "claude",
    maxBytes = 8 * MIB,
    log = (line: string) => console.error(line),
  }: TurnsOptions = {},
): { turns: RunTurn[]; end: number } {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch (error: any) {
    // fallback: no file yet is no turns
    if (error?.code === "ENOENT") return { turns: [], end: from };
    throw error;
  }
  try {
    const { size } = fstatSync(fd);
    if (size <= from) return { turns: [], end: from };
    // Read up to MAXBYTES, more while no newline is in it and the file goes on.
    const readFrom = (length: number) => {
      const buffer = Buffer.alloc(length);
      return buffer.subarray(0, readSync(fd, buffer, 0, length, from));
    };
    let length = Math.min(maxBytes, size - from);
    let buffer = readFrom(length);
    let last = buffer.lastIndexOf(NEWLINE);
    while (last < 0 && from + length < size) {
      length = Math.min(length * 2, size - from);
      buffer = readFrom(length);
      last = buffer.lastIndexOf(NEWLINE);
    }
    if (last < 0) return { turns: [], end: from };
    const where = `${file}@${from}`;
    const run = claudeRunOf(file);
    const turns = buffer
      .subarray(0, last)
      .toString("utf8")
      .split("\n")
      .flatMap((line: string): RunTurn[] => {
        if (!line.trim()) return [];
        if (format === "codex") {
          const t = codexTurn(line, log, where);
          return t ? [t] : [];
        }
        return claudeTurns(line, run);
      });
    return { turns, end: from + last + 1 };
  } finally {
    closeSync(fd);
  }
}
