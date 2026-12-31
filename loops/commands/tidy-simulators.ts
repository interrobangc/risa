// Tidy's facts about the iOS simulators up on this machine (RISA-6174). Nothing says whose one is, so what is
// told is when it booted, and whether every session now running began after it: then none of them booted it.
import type { TidySimulator } from "../build/door.ts";
import { sessionPids } from "../providers/door.ts";
import { type ProcTable, processesOf, startOf } from "../shared/processes.ts";

/** A booted simulator's own launchd: its device's id is in the path it is given. */
const BOOTED = /^(?:\S*\/)?launchd_sim \S.*\/CoreSimulator\/Devices\/([0-9A-F-]{36})\//i;

/** When processes began, by pid; null when it can't be read. */
export type Starts = {
  /** One process's, the same at every read. */
  exact: (pid: number) => number | null;
  /** All of PIDS that run, from one read. */
  all: (pids: number[]) => Map<number, { startedMs: number }> | null;
};

/** The simulators up in the process table PROCS; with none, nothing more is read. */
export function collectSimulators(
  procs: ProcTable,
  env: NodeJS.ProcessEnv,
  { exact, all }: Starts = { exact: startOf, all: processesOf },
): TidySimulator[] {
  const up = [...procs].flatMap(([pid, { args }]) => {
    const device = BOOTED.exec(args)?.[1];
    const bootedMs = device ? exact(pid) : null;
    // One with no start has ended meanwhile.
    return device && bootedMs !== null ? [{ device, bootedMs }] : [];
  });
  if (!up.length) return [];
  const sessions = all(sessionPids(procs, env));
  return up.map(({ device, bootedMs }) => ({
    device,
    bootedMs,
    // Sessions that can't be read may be older than it.
    outlived: sessions !== null && [...sessions.values()].every(({ startedMs }) => startedMs > bootedMs),
  }));
}
