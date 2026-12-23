// The mark of a process writing a subagent slice's hand-off (RISA-5090), beside the hand-offs. Its hook waits
// only so long, so it may still be writing when the watch reads the slice: the watch then calls no hand-off
// missing. A writer in time leaves no mark; one late, failed or ended leaves the line the watch shows.
//
//   <main checkout>/.loops/.handoffs/<topic>/writer-<agent>.json    { pid, at, said? }
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { handoffPath } from "./handoff.ts";

/** Past this a writer is ended by who started it (context.ts, 60 s): a pid that lives on is another's. */
const ENDED_MS = 90_000;

/** Whose hand-off is written: AGENT's, of TOPIC, in the main checkout MAINDIR. */
export type Writer = { mainDir: string; topic: string; agent: string };

const markPath = ({ mainDir, topic, agent }: Writer) =>
  join(dirname(handoffPath(mainDir, topic, 0)), `writer-${agent}.json`);

/** Marks W's writer PID, started AT; SAID once it has ended with something to tell. */
export function markWriter(w: Writer, mark: { pid: number; at: number; said?: string }) {
  const file = markPath(w);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(mark));
  renameSync(tmp, file);
}

export const unmarkWriter = (w: Writer) => rmSync(markPath(w), { force: true });

function lives(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** What W's writer is at, at NOW: still writing or not, and the line that says it; null with no mark. */
export function readWriter(w: Writer, now: number): { writing: boolean; said: string } | null {
  let mark: { pid: number; at: number; said?: string };
  try {
    mark = JSON.parse(readFileSync(markPath(w), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      console.error(`watch: reading ${markPath(w)}: ${(e as Error).message}`);
    return null;
  }
  if (mark.said) return { writing: false, said: mark.said };
  if (now - mark.at < ENDED_MS && lives(mark.pid))
    return { writing: true, said: `being written for ${Math.round((now - mark.at) / 1000)} s` };
  return { writing: false, said: "not written: its writer was ended" };
}
