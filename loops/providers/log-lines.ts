// Reading a log of one JSON object a line as it grows, for every program's turns, and a text made
// fit to store.
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import type { TurnsOptions } from "./transcripts.ts";

const MIB = 1024 * 1024;
const NEWLINE = 0x0a;

// A surrogate with no partner: Postgres jsonb refuses one, as it does a NUL.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** TEXT cut to CHARS code units, never between a surrogate pair, and fit for jsonb. */
export function cut(text: string, chars: number): string {
  let kept = text.slice(0, chars);
  if (/[\uD800-\uDBFF]$/.test(kept)) kept = kept.slice(0, -1);
  return kept.replace(LONE_SURROGATE, "\uFFFD");
}

/** TEXT fit for jsonb: no NUL, no lone surrogate. */
export const clean = (text: string) => text.replaceAll("\u0000", "").replace(LONE_SURROGATE, "\uFFFD");

/**
 * FILE's turns after byte FROM, each whole line's as TURNS reads it (WHERE: the file and the
 * offset, for its log lines), and the offset just past the last whole line read: a half-written
 * last line is left for the next read, unless TAIL says it is all there will be. At most MAXBYTES are read a call, more when one line is
 * longer. A missing file is no turns, END FROM; any other read error throws. A turn is whatever TURNSOF makes of a line.
 */
export function linesAfter<T>(
  file: string,
  { from = 0, maxBytes = 8 * MIB, tail = false }: TurnsOptions,
  turnsOf: (line: string, where: string) => T[],
): { turns: T[]; end: number } {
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
    const where = `${file}@${from}`;
    if (last < 0) {
      const line = buffer.toString("utf8");
      if (!tail) return { turns: [], end: from };
      return { turns: line.trim() ? turnsOf(line, where) : [], end: from + buffer.length };
    }
    const turns = buffer
      .subarray(0, last)
      .toString("utf8")
      .split("\n")
      .flatMap((line: string): T[] => (line.trim() ? turnsOf(line, where) : []));
    return { turns, end: from + last + 1 };
  } finally {
    closeSync(fd);
  }
}

/** How much of a log is read first for what its first lines say. */
export const HEAD_BYTES = 64 * 1024;

/** The first HEAD_BYTES of a log as text, and whether that is all of it. */
export function headOf(path: string) {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, buf, 0, HEAD_BYTES, 0);
    return { text: buf.toString("utf8", 0, n), whole: n < HEAD_BYTES };
  } finally {
    closeSync(fd);
  }
}
