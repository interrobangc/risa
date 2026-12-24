// The dispatcher's log (cut from state.ts): an entry added, and the time as it and the state write it.
import { appendFileSync, closeSync, mkdirSync, openSync, readSync, statSync } from "node:fs";
import { pathsOf } from "./lock-holder.ts";

/** NOW as the log's and the state's time: ISO to the second. */
export const stamp = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");

/** Adds one entry to the dispatch log: NOW and its first line, the rest indented under it. */
export function logEntry({ loops, log }: { loops: string; log: string }, lines: string[], now: number) {
  mkdirSync(loops, { recursive: true });
  appendFileSync(
    log,
    lines.map((l, i) => (i ? (l.startsWith("  ") ? l : `  ${l}`) : `${stamp(now)} ${l}`)).join("\n") + "\n",
  );
}

/** Adds LINE to the log of the dispatcher of MAIN's repo, for one who writes there from outside. */
export const logHere = (main: string, line: string) => logEntry(pathsOf(main), [line], Date.now());

/** How much of the dispatcher's log's end is read for its last entry. */
const LOG_TAIL_BYTES = 64 * 1024;

/** The first line of the log's last entry (entries start unindented; their reasons are indented). */
export function lastLineHere(file: string): string | null {
  let text: string;
  try {
    const size = statSync(file).size;
    const n = Math.min(size, LOG_TAIL_BYTES);
    const buf = Buffer.alloc(n);
    const fd = openSync(file, "r");
    try {
      readSync(fd, buf, 0, n, size - n);
    } finally {
      closeSync(fd);
    }
    text = buf.toString("utf8");
  } catch {
    // fallback: no log yet, or one that can't be read: no last line
    return null;
  }
  const heads = text.split("\n").filter((l) => l && !/^\s/.test(l));
  return heads.length ? heads[heads.length - 1] : null;
}
