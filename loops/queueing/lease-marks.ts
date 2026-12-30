// What a process writes of itself on a lease, and the marks of those with none: a run without a lease,
// and a quiet run's hold.
import { basename, join } from "node:path";
import { kindDirs, readKinds } from "./kinds.ts";
import { Processes, recordText, writeRecord } from "./lease-files.ts";
import type { Env } from "./lease-files.ts";
import { markNow } from "./owner-command.ts";

/** Who takes: the process a lease or a mark is recorded for, and what the record says of it. */
export type Who = {
  pid: number;
  /** a piece of its command line, by which a reused pid is told; left out: its program's name */
  cmd?: string;
  worktree: string;
  /** its project's main checkout; left out: not recorded */
  main?: string;
  label: string;
};

/** The start and program of the process WHO names, as its records keep them. */
export function ownRecord({ pid, cmd, worktree, main, label }: Who, kind: string, processes: Processes) {
  const seen = processes.get(pid);
  const program = basename(seen?.command.trim().split(/\s+/)[0] ?? "");
  return (what = "") => ({
    ...{ kind, worktree, main, check: `${label}${what}`, pid },
    ...{ cmd: cmd ?? program, pstart: seen?.start, started: Math.floor(Date.now() / 1000) },
  });
}

/** Where the results of a run that begins now start, by the kind's owner; undefined when it names no such command, or it broke, which is said and stops no turn. */
export function resultsFrom(kinds: string, kind: string, say: (line: string) => void): number | undefined {
  const mark = readKinds(kinds)[kind]?.mark;
  if (!mark) return undefined;
  try {
    return markNow(kinds, mark);
  } catch (e) {
    say(`lease: where this ${kind}'s results start isn't recorded: ${(e as Error).message}`);
    return undefined;
  }
}

/** Records WHO as running with no lease, WHY following its label: `lease wait` waits for it and reads its results from here on (RISA-2949). Answers the mark's folder. */
export function markUnleased(
  who: Who & { root: string; kinds: string; kind: string; env?: Env },
  why: string,
): string {
  const { root, kinds, kind, pid, env = process.env } = who;
  const path = join(kindDirs(root, kind, readKinds(kinds)[kind], env).dir, ".unleased", String(pid));
  const from = resultsFrom(kinds, kind, console.error);
  writeRecord(path, recordText({ ...ownRecord(who, kind, new Processes())(` (${why})`), from }));
  return path;
}

/** Marks WHO a quiet run, whose hold starts at the load NEAR (hundredths). Answers the mark's folder. */
export function markQuiet(
  who: Who & { root: string; kinds: string; kind: string; env?: Env },
  near: number,
): string {
  const { root, kinds, kind, pid, env = process.env } = who;
  const path = join(kindDirs(root, kind, readKinds(kinds)[kind], env).dir, ".quiet", String(pid));
  const said = ` (a quiet run, holding new ${kind} takes off)`;
  writeRecord(path, recordText({ ...ownRecord(who, kind, new Processes())(said), near }));
  return path;
}
