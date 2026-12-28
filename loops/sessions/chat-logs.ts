// What a run file (chat-run.ts) keeps of the conversations still to be read by the courier's publisher
// (realtime-chat-turns-2): those a launch held, and the answers its turns ended with. Each goes once it is dealt with,
// and none for being one too many.
import { randomUUID } from "node:crypto";
import { change, chatRuns, isOver, readRun, runWrittenAt, runsIn } from "./chat-run.ts";
import type { EarlierLog, Run, RunFile, StopNote } from "./chat-run.ts";
import { pidLive } from "./liveness.ts";
import type { SessionRecord } from "./record.ts";

/** A conversation to be read: RUNS, the launches whose files name it, the newest first; HELD, one of them is on it now. */
export type Log = EarlierLog & {
  runs: Run[];
  held: boolean;
  /** The newest file's last write (ms). */
  writtenAt: number;
  stops: (StopNote & { run: Run })[];
};

/** CONVERSATION's turn TURN ended with an answer whose hash is SAID; with none there is nothing to keep. */
export const noteStop = (
  run: Run,
  conversation: string,
  { turn, said }: { turn: string | null; said: string | null },
  now = Date.now(),
) =>
  said === null
    ? undefined
    : change(run, undefined, (file) => {
        file.stops = [...(file.stops ?? []), { id: randomUUID(), conversation, turn, at: now, said }];
      });

/** The conversations FILE names, with their transcripts: its own, then those before it. */
const namedIn = (file: RunFile): EarlierLog[] => [
  ...(file.conversation !== null && file.transcript
    ? [{ conversation: file.conversation, transcript: file.transcript }]
    : []),
  ...(file.earlier ?? []),
];

/** What RUN's FILE alone keeps to be read; OVER: its session is. */
export const logsIn = (run: Run, file: RunFile, over: boolean): Log[] =>
  namedIn(file).map((log) => ({
    ...log,
    runs: [run],
    held: !over && log.conversation === file.conversation,
    writtenAt: runWrittenAt(run) ?? file.made,
    stops: (file.stops ?? []).filter((s) => s.conversation === log.conversation).map((s) => ({ ...s, run })),
  }));

/**
 * Every conversation the run files of SESSIONS' folder name, once each, however many files do; and FAULTS, the files
 * that can't be read, which cost only their own. LIVE says whether a record's session runs.
 */
export function logsOf(
  sessions: string,
  { now = Date.now(), live = pidLive }: { now?: number; live?: (record: SessionRecord) => boolean } = {},
): { logs: Log[]; faults: string[] } {
  const faults: string[] = [];
  const read = runsIn(sessions)
    .flatMap((run) => {
      try {
        const file = readRun(run);
        return file ? [{ made: file.made, logs: logsIn(run, file, isOver(run, file, now, live)) }] : [];
      } catch (e) {
        faults.push(`${run.name}'s run file ${run.launch}: ${e instanceof Error ? e.message : e}`);
        return [];
      }
    })
    .sort((a, b) => b.made - a.made);
  const logs = new Map<string, Log>();
  for (const log of read.flatMap((r) => r.logs)) {
    const newer = logs.get(log.conversation);
    if (!newer) logs.set(log.conversation, log);
    else
      logs.set(log.conversation, {
        ...newer,
        runs: [...newer.runs, ...log.runs],
        held: newer.held || log.held,
        stops: [...newer.stops, ...log.stops],
      });
  }
  return { logs: [...logs.values()], faults };
}

const orNothing = <T>(list: T[]) => (list.length ? list : undefined);

/** RUN's CONVERSATION, held before, is read to its end. */
export const readLog = (run: Run, conversation: string) =>
  change(run, undefined, (file) => {
    if (file.conversation === conversation) return;
    file.earlier = orNothing((file.earlier ?? []).filter((e) => e.conversation !== conversation));
    file.stops = orNothing((file.stops ?? []).filter((s) => s.conversation !== conversation));
  });

/**
 * RUN's Stop ID is settled: by the message ENTRY, or null, its answer never came. It stays, as its message is used up,
 * until a Stop of a later turn is settled.
 */
export const stopTold = (run: Run, id: string, entry: string | null) =>
  change(run, undefined, (file) => {
    const stop = file.stops?.find((s) => s.id === id);
    if (!stop) return;
    stop.entry = entry;
    const usedUp = (s: StopNote) =>
      s.conversation === stop.conversation && s.entry !== undefined && s.turn !== stop.turn;
    file.stops = file.stops?.filter((s) => !usedUp(s));
  });

/** Nothing in SESSIONS' folder is to be read: its project isn't published. */
export function forgetLogs(sessions: string) {
  for (const { run, file } of chatRuns(sessions))
    if (file.earlier || file.stops)
      change(run, undefined, (f) => {
        delete f.earlier;
        delete f.stops;
      });
}
