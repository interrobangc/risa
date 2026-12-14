// A session transcript's last turns (session-tail), for the tender to publish to the
// hub: what the user typed and what the assistant answered, the same conversation the
// console shows for a local session (risa-console's src/fleet.mjs, `entryOf`).
//
//   - transcriptTail(file, { turns, chars, chunk, maxBytes, log }): at most `turns`
//     entries { role: "user" | "assistant", text, at }, oldest first, each text cut to
//     `chars` (never inside a character) with no NUL or lone surrogate, which jsonb refuses. It reads the JSONL backwards, `chunk` bytes at a time and no more than
//     `maxBytes`, so a long transcript costs only its tail. It never throws: a missing
//     or unreadable file is [], the unreadable one with a line to `log`.
import { closeSync, fstatSync, openSync, readSync } from "node:fs";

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

/** A message's text blocks; "" for a tool result the user's side carries. */
function textOf(content: unknown, user: boolean): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  if (user && content.some((block) => block?.type === "tool_result")) return "";
  return content
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n\n");
}

/**
 * One transcript line as a typed prompt or the assistant's text, or null; its NULs, which
 * jsonb refuses, dropped before the empty and tag-led checks.
 */
function blockOf(line: string): Block | null {
  let value: any;
  try {
    value = JSON.parse(line);
  } catch {
    // fallback: a line that isn't JSON (one still being written) is no turn
    return null;
  }
  if (!value || typeof value !== "object" || value.isMeta || value.isSidechain) return null;
  const { type, message } = value;
  if (type !== "user" && type !== "assistant") return null;
  const user = type === "user";
  if (user && value.promptSource !== undefined && value.promptSource !== "typed") return null;
  if (user && value.origin?.kind !== undefined && value.origin.kind !== "human") return null;
  const text = textOf(message?.content, user).replaceAll("\u0000", "").trim();
  // A tag-led text with neither mark is the system's (a command, a reminder), as RC's entryOf reads it.
  const unmarked = value.promptSource === undefined && value.origin === undefined;
  if (!text || (user && unmarked && text.startsWith("<"))) return null;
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
