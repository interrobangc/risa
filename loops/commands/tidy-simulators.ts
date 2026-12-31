// Tidy's facts about the iOS simulators up on this machine (RISA-6174). Nothing says whose one is, so what is
// told is when it booted, and whether every session now running began after it: then none of them booted it.
import { type ProcTable, isGone, processesOf, startOf } from "../shared/processes.ts";

/** A booted simulator's own launchd: its device's id is in the path it is given. */
const BOOTED = /^(?:\S*\/)?launchd_sim \S.*\/CoreSimulator\/Devices\/([0-9A-F-]{36})\//i;

/** What is read of processes, by pid. */
export type Reads = {
  /** When one began, the same at every read; null when it can't be read. */
  exact: (pid: number) => number | null;
  gone: (pid: number) => boolean;
  /** When each of PIDS that runs began, from one read; null when it can't be read. */
  all: (pids: number[]) => Map<number, { startedMs: number }> | null;
};

/**
 * The simulators UP in the process table PROCS, and what of them couldn't be read (UNREAD), each with why.
 * SESSIONPIDS gives every session's pid on the machine, or null when some can't be known; with no simulator up,
 * nothing more is read.
 */
export function collectSimulators(
  procs: ProcTable | null,
  sessionPids: () => number[] | null,
  { exact, gone, all }: Reads = { exact: startOf, gone: isGone, all: processesOf },
) {
  const up: { device: string; bootedMs: number; outlived: boolean }[] = [];
  const unread: { what: string; why: string }[] = [];
  if (!procs) return { up, unread: [{ what: "simulators", why: "the processes can't be read" }] };
  const found = [...procs].flatMap(([pid, { args }]) => {
    const device = BOOTED.exec(args)?.[1];
    if (!device) return [];
    const bootedMs = exact(pid);
    if (bootedMs !== null) return [{ device, bootedMs }];
    if (!gone(pid)) unread.push({ what: device, why: "when it booted can't be read" });
    return [];
  });
  if (!found.length) return { up, unread };
  const pids = sessionPids();
  const sessions = pids && all(pids);
  if (!sessions)
    unread.push({
      what: "simulators",
      why: "when each session began can't be read: only one up over a day is named",
    });
  for (const { device, bootedMs } of found)
    up.push({
      device,
      bootedMs,
      outlived: sessions !== null && [...sessions.values()].every(({ startedMs }) => startedMs > bootedMs),
    });
  return { up, unread };
}
