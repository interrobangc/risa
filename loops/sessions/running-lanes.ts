// The lanes running on this machine, which its machine record (fleet's), a start's lane room and the
// offered-start queue are handed.
import { join } from "node:path";
import type { Machine } from "../config/machine.ts";
import { processProbe, type ProcessState } from "../shared/processes.ts";
import { readRecords } from "./record.ts";
import { recordLive } from "./liveness.ts";

/** A launch marked out (`launchingAt`) counts as coming up no longer than this: one cut off may never write its start. */
const LAUNCH_MOST_MS = 10 * 60_000;

/** Whether the dispatcher's launch of RECORD's session is out: marked before it, its start written once it is up. */
export function launchOut(record: { started?: unknown; launchingAt?: unknown }, now: number): boolean {
  const at = (value: unknown) => Date.parse(String(value)) || 0;
  const launching = at(record.launchingAt);
  // A start is known to the second.
  return launching >= at(record.started) + 1000 && now - launching < LAUNCH_MOST_MS;
}

/**
 * The running orchestrator lanes on this machine: managed `prd` session records with a
 * live pid, over every repo the machine config lists (each one's `.loops/.sessions`); a headless
 * session the daemon moved counts (liveness.ts recordLive, RISA-3355), and so does one whose launch is out. PROC stands in for ps (tests).
 */
export function runningLanes(
  machine: Machine | null,
  {
    records = readRecords,
    proc,
    now = Date.now(),
  }: {
    records?: (dir: string) => { name: string; record: any }[];
    proc?: (pid: number) => { startedMs: number } | null;
    now?: number;
  } = {},
): number {
  const probe: (pid: number, at: number) => ProcessState = proc
    ? (pid) => {
        const p = proc(pid);
        return p ? { state: "running", proc: p } : { state: "gone" };
      }
    : processProbe;
  let n = 0;
  for (const repo of machine?.repos ?? [])
    for (const { record } of records(join(repo.path, ".loops", ".sessions")))
      if (
        record?.managed === true &&
        record.kind === "prd" &&
        (launchOut(record, now) || recordLive(record, { now, probe }))
      )
        n++;
  return n;
}
