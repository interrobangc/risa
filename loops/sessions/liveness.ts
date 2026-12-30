// liveness.ts: whether a session's record is live, by its pid's process or, for a headless record
// whose pid is gone, by its program's word (RISA-3329), and whether one is being rotated.
import { basename } from "node:path";
import { adapterFor, isOurs, unknownProgram } from "../providers/door.ts";
import type { StateOpts } from "../providers/door.ts";
import { processOf, processProbe, processesOf } from "../shared/processes.ts";
import type { Proc, ProcTable, ProcessState } from "../shared/processes.ts";
import { isHeadless, passOf, readRecord, recordChangedAt } from "./record.ts";
import type { SessionRecord } from "./record.ts";

/** How far a process's start may be from the record's `started`. */
export const START_SLACK_MS = 60_000;
/** How long an opened session has to be confirmed started (a request's window from its openingAt; a side job's start grace). */
export const START_CONFIRM_MS = 3 * 60_000;
/** Past this from openingAt a no-record miss is never reopened: the watch ran late. */
export const WATCH_LATE_MS = 15 * 60_000;

/** A record marked `rotating` this recently is being rotated, not dead. */
export const ROTATING_GRACE_MS = 5 * 60_000;

/**
 * PROC is the record's pid's process, or null when there is none.
 */
export function isLive(
  record: SessionRecord | null | undefined,
  proc: Proc | null | undefined,
  now = Date.now(),
): boolean {
  if (!record || record.ended || !record.pid || !proc) return false;
  const started = Date.parse(record.started ?? "");
  if (Number.isNaN(started) || started > now + START_SLACK_MS) return false;
  return Math.abs(proc.startedMs - started) <= START_SLACK_MS;
}

/** The session name a `session.sh <name> …` command line runs (as the command or bash's script), or null. */
export function wrapperName(args: string): string | null {
  const words = (args ?? "").trim().split(/\s+/);
  const shell = /^(ba|z|da)?sh$/.test(basename(words[0] ?? ""));
  const i =
    basename(words[0] ?? "") === "session.sh"
      ? 0
      : shell && basename(words[1] ?? "") === "session.sh"
        ? 1
        : -1;
  return i < 0 ? null : (words[i + 1] ?? null);
}

/**
 * The name of the session.sh nearest above PID, or null when there is none or
 * another claude comes first (PID is then a process inside some session, not its claude).
 */
export function wrappedAs(pid: number, table: ProcTable, env?: NodeJS.ProcessEnv): string | null {
  const seen = new Set<number>();
  let p = table.get(pid)?.ppid;
  while (p && p > 1 && !seen.has(p)) {
    seen.add(p);
    const row = table.get(p);
    if (!row) return null;
    const w = wrapperName(row.args);
    if (w) return w;
    if (isOurs(row.args, { env, background: true })) return null;
    p = row.ppid;
  }
  return null;
}

/** Whether RECORD is a background session of its program's own service, which may move it to another process. */
export const isHosted = (record: SessionRecord): boolean =>
  isHeadless(record) && !unknownProgram(record) && adapterFor(record).can.hosted;

/** moved: the pid its program's service lists it under, where the record's own process runs on beside that one. */
export type LiveState =
  | { state: "live"; pid: number; startedMs: number; moved?: number }
  | { state: "dead" }
  | { state: "unknown"; cause: string };

/** liveState's options: NOW, STARTLESS, FRESH (the program's service is asked since the records were read, no kept answer taken), and PROBE and DAEMON standing in for ps and one read of the program's service (tests). */
export type LiveOpts = {
  now?: number;
  startless?: boolean;
  fresh?: boolean;
  probe?: (pid: number, now: number) => ProcessState;
  daemon?: StateOpts["read"];
};

/** What RECORD's own pid says, P being its process: live while it is the one the record names; STARTLESS, one with no `started` too. */
function ownState(record: SessionRecord, p: ProcessState, now: number, startless: boolean): LiveState {
  const proc = p.state === "running" ? p.proc : null;
  const held = !!proc && ((startless && !record.started) || isLive(record, proc, now));
  return held ? { state: "live", pid: record.pid as number, startedMs: proc.startedMs } : { state: "dead" };
}

/**
 * Whether RECORD's session runs now, the one reader for every caller that probes (RISA-3329).
 * A record is live by isLive on its pid's process; with STARTLESS, a record with no `started`
 * is live while its pid runs. A record its program's service runs (isHosted) is the program's to
 * say (its adapter's `state`): one whose pid runs is dead when the service has dropped it
 * (RISA-3458), and one whose pid is gone lives on under the pid the service moved it to, returned with
 * that pid's start (a caller may read it again with that pid). The records of one readRecords
 * share one read of the service. A ps or a read of the service that fails is `unknown` with its cause,
 * never dead; for a running pid it keeps the pid's answer. An ended record is never probed. A
 * program with no service is judged by the record's pid and start alone; one this release doesn't know is `unknown`.
 */
export function liveState(
  record: SessionRecord | null | undefined,
  { now = Date.now(), startless = false, fresh, probe = processProbe, daemon }: LiveOpts = {},
): LiveState {
  if (!record || record.ended || !record.pid) return { state: "dead" };
  const p = probe(record.pid, now);
  if (p.state === "unknown") return p;
  const odd = unknownProgram(record);
  if (odd) return { state: "unknown", cause: odd };
  const adapter = adapterFor(record);
  const own = ownState(record, p, now, adapter.can.hosted && startless);
  const held = own.state === "live";
  if (!isHosted(record)) return own;
  const s = adapter.state(record, {
    pass: passOf.get(record),
    held,
    fresh,
    probe: (pid) => probe(pid, now),
    read: daemon,
  });
  if (held) {
    if (s.state === "gone") return { state: "dead" };
    const moved = s.state === "live" && s.listed !== record.pid ? s.listed : undefined;
    return moved === undefined ? own : { ...own, moved };
  }
  if (s.state === "live") return { state: "live", pid: s.pid, startedMs: s.startedMs as number };
  return s.state === "unknown" ? s : { state: "dead" };
}

/** How long a running session's program is taken at its last word by a reader that asks again and again (steadyState). */
export const LISTED_MS = 300_000;
/** The same for one whose program lists it no more while its pid runs on: its rows flap (RISA-4352). */
export const DROPPED_MS = 60_000;

/**
 * A liveState for one reader that asks on and on, as a wait does on each pass (RISA-5646): the program's
 * service, about a second of processor time a read, is asked again only LISTED_MS after it said live, or
 * DROPPED_MS after it said dead, while the pid that answer rests on runs since its start: the one the service
 * moved the session to, where it did. Each call still looks at that process, and one gone asks the service at
 * once. So a session the service drops while its pid runs on reads live for up to LISTED_MS more, and one it
 * lists again dead for up to DROPPED_MS, as is one with no process left. A record's own pid, start and service id are what an answer is kept for:
 * a session that is new, or started again under its name, is asked about at once. FRESH asks now, and what is said is kept.
 */
export function steadyState(clock: () => number = Date.now): typeof liveState {
  const last = new Map<string, { until: number; said: LiveState; rests: SessionRecord | null }>();
  const keyOf = (r: SessionRecord) => `${r.bgId} ${r.pid} ${r.started}`;
  return (record, opts = {}) => {
    if (!record || record.ended || !record.pid || !isHosted(record)) return liveState(record, opts);
    const { now = Date.now(), startless = false, probe = processProbe } = opts;
    const runs = (r: SessionRecord) =>
      ownState(r, probe(r.pid as number, now), now, startless).state === "live";
    const kept = last.get(keyOf(record));
    if (kept && !opts.fresh && clock() < kept.until && (!kept.rests || runs(kept.rests))) return kept.said;
    const asked = clock();
    const said = liveState(record, opts);
    /** Keeps the answer for MS, for a caller that names the session by its record or by RESTS, where it runs. */
    const keep = (ms: number, rests: SessionRecord | null) => {
      const entry = { until: asked + ms, said, rests };
      for (const r of [record, rests]) if (r) last.set(keyOf(r), entry);
    };
    if (said.state === "live") {
      const { pid, startedMs } = said;
      const moved = { ...record, pid, started: new Date(startedMs).toISOString() };
      keep(LISTED_MS, pid === record.pid ? record : moved);
      return said;
    }
    // No answer: the next call asks again, and still knows where the session last ran.
    if (said.state === "unknown") return said;
    // The process it last ran as may run on, its row gone: the record's, or the one it was moved to.
    const rests = [record, kept?.rests].find((r) => r && runs(r));
    // One just started may not be in the program's list yet: asked again at the next call, so its mail isn't held.
    const justStarted = now - Date.parse(record.started ?? "") < START_CONFIRM_MS;
    // With none running there is no process to look at, and its record may stay unended for good (RISA-6127).
    if (!justStarted) keep(DROPPED_MS, rests ?? null);
    else last.delete(keyOf(record));
    return said;
  };
}

/**
 * Reads what liveState will ask the programs' services about RECORDS, every account's at once: a service
 * takes a second or more to answer on a busy machine, one after the other (RISA-5323). Called once the
 * records are read, so theirs is a read made since.
 */
export async function readAhead(records: readonly { record: SessionRecord }[]): Promise<void> {
  const asked = records.flatMap(({ record }) =>
    record.pid && !record.ended && isHosted(record) ? [record] : [],
  );
  const programs = new Set(asked.map((r) => adapterFor(r)));
  await Promise.all([...programs].map((p) => p.readAhead?.(asked.filter((r) => adapterFor(r) === p))));
}

/**
 * liveState as a yes or no for a reader that shows or counts sessions: `unknown` reads as
 * live (a failed read is never taken for a dead session).
 */
export const recordLive = (record: SessionRecord | null | undefined, opts?: LiveOpts): boolean =>
  liveState(record, opts).state !== "dead";

/**
 * A lookup of PIDS's processes: processesOf's one ps call, else, when it fails, PROBE
 * (processOf) on each pid asked, WARN told once (a fallback leaves a trace).
 */
export function processLookup(
  pids: number[],
  now = Date.now(),
  {
    batch = processesOf,
    probe = processOf,
    warn = (l) => console.error(l),
  }: {
    batch?: (pids: number[], now: number) => Map<number, Proc> | null;
    probe?: (pid: number, now: number) => Proc | null;
    warn?: (line: string) => void;
  } = {},
): (pid: number) => Proc | null {
  const procs = batch(pids, now);
  if (procs) return (pid) => procs.get(Number(pid)) ?? null;
  warn(`sessions: one ps for ${pids.length} pids failed: each probed alone`);
  return (pid) => probe(pid, now);
}

/**
 * A liveState probe for RECORDS (readRecords' rows), read at NOW: one `ps` over the pids of
 * the un-ended ones (liveState's default probe runs one a record, RISA-3430). A pid outside
 * them (a moved headless session's daemon pid) is probed alone. When the one `ps` fails each
 * pid asked is probed alone, said once on stderr, so a read that fails stays `unknown`. PS
 * stands in for ps (tests).
 */
export function passProbe(
  records: readonly { record: any }[],
  now = Date.now(),
  {
    ps,
    warn = (line) => console.error(line),
  }: { ps?: (args: string[]) => string; warn?: (line: string) => void } = {},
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

/**
 * Whether RECORD (NAME's, in DIR) is marked rotating within ROTATING_GRACE_MS: its rotatingAt,
 * else the file's mtime (a marking from before writeRecord stamped it); neither read: just now.
 */
export function rotatingNow(
  dir: string,
  name: string,
  record: SessionRecord | null | undefined,
  now = Date.now(),
): boolean {
  if (!record?.rotating) return false;
  let at = Date.parse(record.rotatingAt ?? "");
  if (Number.isNaN(at))
    try {
      at = recordChangedAt(dir, name);
    } catch {
      return true; // fallback: the record went since its read
    }
  return now - at < ROTATING_GRACE_MS;
}

/**
 * NAME's record in DIR with the pid and start liveState found, or null when it isn't live: a
 * headless session the daemon moved runs under its row's pid, never the record's stale one
 * (rotate kills the pid this gives).
 */
export function liveRecord(dir: string, name: string): SessionRecord | null {
  const r = readRecord(dir, name);
  const s = liveState(r);
  return r && s.state === "live" ? { ...r, pid: s.pid, started: new Date(s.startedMs).toISOString() } : null;
}

/** Whether RECORD's own pid runs its session, the daemon not asked. */
export const pidLive = (record: SessionRecord) => isLive(record, processOf(record.pid ?? 0));
