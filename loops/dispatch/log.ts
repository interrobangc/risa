// The dispatcher's log (cut from state.ts): an entry added, and the time as it and the state write it.
import { appendFileSync, mkdirSync } from "node:fs";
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
