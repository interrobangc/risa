// The brake on a start over the load (RISA-6015): a 5-minute load over the load gate's limit (queueing's
// readLoadGate) holds a start only while the machine itself is short. The load counts what waits, not what is
// lacking: mmm stood at 25 to 57 on 10 cores with a third of its CPU idle and memory free, and a lane waited an hour.
//
// Over the limit a start goes only on a reading of the CPU between two ticks, at least READ_LEAST_MS apart, with
// IDLE_LEAST percent idle and memory not short. Held besides: over the gate's ceiling, whatever
// is idle; on anything that can't be read; and after any session began to work on this machine since the reading
// did, since each adds load: so one start a reading, whichever project's it was. (Two projects' dispatchers that
// read in the same seconds can both start on one, before either session is recorded: accepted, as rare.) The
// checks' own wait on the load is the gate's, and stays. The dispatcher hands in the readings and keeps the mark
// (dispatch's machine-load.ts).

/** The percent of the CPU that must have been idle. */
export const IDLE_LEAST = 20;
/** The least and the most time a reading spans: a lull is none, and an old one tells nothing of now. */
export const READ_LEAST_MS = 60_000;
export const READ_MOST_MS = 10 * 60_000;

/** The CPU's counters at a time (epoch ms): its idle time and all of it, over every core, in ms since the boot. */
export type CpuMark = { at: number; idle: number; total: number; cores: number };
/** Whether starts are held, its words (null: the load is under the limit), and the mark the next tick reads from. */
export type Brake = { held: boolean; words: string | null; mark: CpuMark };
/** The load gate's reading, as the brake asks it. */
type Gate = {
  busy: boolean;
  off: boolean;
  load: number | null;
  threshold: number;
  cores: number;
  ceiling: number;
};

/** What the brake reads of the machine; null: it can't be told. */
export type MachineReads = {
  cpu: () => Omit<CpuMark, "at">;
  /** Whether memory is short. */
  memory: () => boolean | null;
  /** When a session last began to work on this machine (epoch ms); 0 for never. */
  lastStart: () => number | null;
};

const one = (n: number) => Math.round(n * 10) / 10;

/**
 * The percent idle from WAS to MARK, or why it can't be told, CORES being those this process may use. A session's
 * start is known to the second.
 */
function idleBetween(
  was: CpuMark | undefined,
  mark: CpuMark,
  lastStart: number | null,
  cores: number,
): number | string {
  // The counters are every core's: one out of reach may idle while all in reach are busy (RISA-6141).
  if (mark.cores !== cores) return `only ${cores} of the ${mark.cores} cores counted may be used here`;
  if (!was) return "no earlier reading";
  const gap = mark.at - was.at;
  if (!(gap >= READ_LEAST_MS)) return "the reading is under a minute old";
  if (gap > READ_MOST_MS) return "the last reading is too old";
  if (lastStart === null) return "whether a session is just starting can't be told";
  if (lastStart + 1000 > was.at) return "a session has started since the reading began";
  const total = mark.total - was.total;
  const idle = mark.idle - was.idle;
  // Counters that fell or stood (a reboot, a sleep), or another count of cores, say nothing of the time between.
  if (was.cores !== mark.cores || idle < 0 || idle > total || total < 0.9 * gap * mark.cores)
    return "the CPU's counters don't cover the time between";
  return (100 * idle) / total;
}

/** The brake at NOW on GATE, from the mark WAS an earlier tick left. */
export function loadBrake(gate: Gate, was: CpuMark | undefined, now: number, machine: MachineReads): Brake {
  const mark = { at: now, ...machine.cpu() };
  // Too young to read, it is read later; one a start came after is begun again.
  const young = was !== undefined && now >= was.at && now - was.at < READ_LEAST_MS;
  const most = gate.ceiling;
  // The most holds whatever limit the machine sets (RISA_LOAD_BUSY); a gate turned off holds nothing.
  if (gate.off || (gate.load !== null && !gate.busy && gate.load <= most))
    return { held: false, words: null, mark: young ? was : mark };
  if (gate.load === null) return { held: true, words: "the load can't be read: no start", mark };
  const load = `the 5-minute load ${one(gate.load)} is over ${one(Math.min(gate.threshold, most))}`;
  const lastStart = machine.lastStart();
  const next = young && lastStart !== null && lastStart + 1000 <= was.at ? was : mark;
  if (gate.load > most)
    return {
      held: true,
      words: `${load}, and over ${most}, ${one(most / gate.cores)} times the cores: no start`,
      mark: next,
    };
  const idle = idleBetween(was, mark, lastStart, gate.cores);
  const short = machine.memory();
  const free = typeof idle === "number" && idle >= IDLE_LEAST && short === false;
  const cpu =
    typeof idle === "number"
      ? `the CPU was ${Math.floor(idle)}% idle for ${Math.round((now - was!.at) / 1000)} s (a start needs ${IDLE_LEAST}%)`
      : `the CPU's idle time isn't known (${idle})`;
  const memory = short === null ? "memory can't be read" : `memory is ${short ? "short" : "free"}`;
  return {
    held: !free,
    words: `${load}; ${cpu}; ${memory}: ${free ? "a start may go" : "no start"}`,
    mark: next,
  };
}
