// sessions/live-pass.ts: the process probe for one pass over the session records. liveState's
// default probe runs one `ps` a record; a pass probes every record's pid with one (RISA-3430).
import { processesOf, processProbe } from "./sessions.mjs";
import type { ProcessState } from "./sessions.mjs";

type Deps = { ps?: (args: string[]) => string; warn?: (line: string) => void };

/**
 * A liveState probe for RECORDS (readRecords' rows), read at NOW: one `ps` over the pids of
 * the un-ended ones. A pid outside them (a moved headless session's daemon pid) is probed
 * alone. When the one `ps` fails each pid asked is probed alone, said once on stderr, so a
 * read that fails stays `unknown`. PS stands in for ps (tests).
 */
export function passProbe(
  records: readonly { record: any }[],
  now: number = Date.now(),
  { ps, warn = (line) => console.error(line) }: Deps = {},
): (pid: number, at: number) => ProcessState {
  const pids = new Set(
    records.filter(({ record }) => record?.pid && !record.ended).map(({ record }) => Number(record.pid)),
  );
  const alone = (pid: number, at: number) => processProbe(pid, at, ps);
  const procs = processesOf([...pids], now, ps);
  if (!procs) {
    warn(`sessions: one ps for ${pids.size} pids failed: each probed alone`);
    return alone;
  }
  return (pid, at) => {
    if (!pids.has(Number(pid))) return alone(pid, at);
    const proc = procs.get(Number(pid));
    return proc ? { state: "running", proc } : { state: "gone" };
  };
}
