// session-facts.ts: who is there, as one value (PAGE.md): each session of a checkout's records with its
// name, kind and topic and whether it is live, and what else is asked of one. One read of the records;
// what reads the process table, a heartbeat or a program's service runs once, when first asked for, so a
// reader that asks only who is headless starts no ps.
import type { ProcTable } from "../shared/processes.ts";
import { processTable } from "../shared/processes.ts";
import { heartbeatDirOf, lastPrompt, readHeartbeats } from "./heartbeat.ts";
import { liveState, passProbe } from "./liveness.ts";
import type { LiveOpts, LiveState } from "./liveness.ts";
import { isHeadless, readRecords, readUnended } from "./record.ts";
import type { SessionRecord } from "./record.ts";
import { waitsUnder } from "./session-processes.ts";

/** A session as its record tells it. A read that fails counts as live, never as ended. */
export type Seat = {
  name: string;
  kind?: string;
  topic?: string;
  readonly live: boolean;
  headless: boolean;
  pid?: number;
  /** When it started, as its record has it: with its name, who a message was shown to. */
  started?: string;
};

export type SessionFacts = {
  /** The sessions with a record, by name. */
  seats: Seat[];
  /** NAME's record as this read found it. */
  recordOf(name: string): SessionRecord | null;
  /** Whether NAME's session runs, and its pid now: a program's service may have moved it. */
  liveOf(name: string): LiveState;
  /** When the user last typed to NAME; null for one with no heartbeat of its record's pid. */
  promptOf(name: string): string | null;
  /** The commands NAME keeps in the background, by its own heartbeat, no subagent's; null with none of its record's pid. */
  backgroundOf(name: string): string[] | null;
  /** Whether `ask --wait ID` runs under NAME. */
  waitsOn(name: string, id: string): boolean;
};

export type FactsOpts = Pick<LiveOpts, "daemon"> & {
  /** Who runs is asked now, no kept answer taken (liveness.ts LiveOpts). */
  fresh?: boolean;
  /** Only the sessions not ended, the others' files not opened: for a listing of who runs (record.ts readUnended). */
  unended?: boolean;
  /** Only these sessions: the other records aren't read. */
  names?: string[];
  now?: number;
  /** Stands in for the pass's one ps (tests). */
  probe?: LiveOpts["probe"];
  /** Judges each record in liveState's place: a reader that asks on and on (liveness.ts steadyState). */
  state?: typeof liveState;
  /** Stands in for the process table (tests). */
  table?: () => ProcTable;
  /** A records folder that can't be read is no sessions; else it throws. A missing one is always none, and with `names` so is a path that is no folder. */
  orNone?: boolean;
  /** A record that is there but can't be read or parsed throws; else it is told and counts as none. A missing one is always none. */
  strict?: boolean;
};

const recordsOf = (dir: string, { names, orNone, strict, unended }: FactsOpts) => {
  try {
    if (unended && !names && !strict) return readUnended(dir);
    return readRecords(dir, names, { strict });
  } catch (e) {
    if (!orNone) throw e;
    return []; // fallback: the caller's word (orNone)
  }
};

/** READ run on the first call, its answer kept. */
const once = <T>(read: () => T): (() => T) => {
  let kept: { value: T } | null = null;
  return () => (kept ??= { value: read() }).value;
};

/** The sessions the records folder DIR holds. */
export function sessionFacts(dir: string, opts: FactsOpts = {}): SessionFacts {
  const { now = Date.now(), daemon, state: judge = liveState, table: readTable = processTable } = opts;
  const records = recordsOf(dir, opts);
  const byName = new Map(records.map((r) => [r.name, r.record]));
  // One ps for every record's pid (RISA-2985).
  const probe = once(() => opts.probe ?? passProbe(records, now));
  const states = new Map<string, LiveState>();
  const liveOf = (name: string): LiveState => {
    let state = states.get(name);
    if (!state) {
      const record = byName.get(name);
      // An ended record is never probed, so a folder of them starts no ps.
      state =
        record && !record.ended && record.pid
          ? judge(record, { now, probe: probe(), daemon, fresh: opts.fresh })
          : { state: "dead" };
      states.set(name, state);
    }
    return state;
  };
  const isUp = (name: string) => liveOf(name).state !== "dead";
  const pidOf = (name: string) => Number(byName.get(name)?.pid);
  const table = once((): ProcTable => {
    if (!records.some((r) => isUp(r.name))) return new Map();
    try {
      return readTable();
    } catch {
      return new Map(); // fallback: no ps: no waits seen
    }
  });
  return {
    seats: records.map(({ name, record }) => ({
      name,
      kind: record.kind,
      topic: record.topic,
      get live() {
        return isUp(name);
      },
      headless: isHeadless(record),
      pid: record.pid,
      started: record.started,
    })),
    recordOf: (name) => byName.get(name) ?? null,
    liveOf,
    promptOf: (name) => (pidOf(name) ? lastPrompt(heartbeatDirOf(dir), [{ name, pid: pidOf(name) }]) : null),
    backgroundOf(name) {
      const pid = pidOf(name);
      const own = readHeartbeats(heartbeatDirOf(dir), (_, p) => Number(p) === pid, {
        sessions: (s) => s === name,
      }).filter((r) => !r.agent);
      if (!own.length) return null;
      return own
        .flatMap((r) => Object.values(r.background ?? {}))
        .map((b: any) => b?.command)
        .filter((c) => typeof c === "string");
    },
    waitsOn(name, id) {
      const pid = byName.get(name)?.pid;
      return !!pid && waitsUnder(pid, table(), id);
    },
  };
}
