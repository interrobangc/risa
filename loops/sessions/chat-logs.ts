// What a run file (chat-run.ts) keeps of the conversations still to be read by the courier's publisher
// (realtime-chat-turns-2): those a launch held, and the answers its turns ended with. Each goes once it is dealt with,
// and none for being one too many.
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { isUsedUp } from "../shared/used-up.ts";
import { ChatBusy, atOnce, change, chatRuns, isOver, readRun, runWrittenAt, runsIn } from "./chat-run.ts";
import type { EarlierLog, Run, RunFile, StopNote } from "./chat-run.ts";
import { pidLive } from "./liveness.ts";
import type { SessionRecord } from "./record.ts";

/** A launch whose file names a conversation: HELD, it is on it now; its TRANSCRIPT there, its file's last write (ms), and its program by its file. */
export type LogRun = Run & { held: boolean; transcript: string; writtenAt: number; program?: string };
/** A conversation to be read, and the launches whose files name it, the newest first. */
export type Log = {
  conversation: string;
  runs: LogRun[];
  stops: (StopNote & { run: Run })[];
};

/**
 * The most answers' notes one run file keeps: with no courier to settle them each turn would add one for good. One
 * that goes costs only the word that its answer is missing from the conversation's file, never an answer.
 */
export const MAX_NOTES = 200;

/**
 * CONVERSATION's turn TURN (null: the one RUN has open) ended with an answer whose hash is SAID; with none there is
 * nothing to keep. ID: the answer's own, where its program gives one; a Stop told again under it is the same one.
 */
export const noteStop = (
  run: Run,
  conversation: string,
  { turn, said, id = randomUUID() }: { turn: string | null; said: string | null; id?: string },
  now = Date.now(),
  waitMs?: number,
) =>
  said === null
    ? undefined
    : change(
        run,
        undefined,
        (file) => {
          if (file.stops?.some((s) => s.id === id)) return;
          const of = turn ?? file.turn?.id ?? null;
          const note = { id, conversation, turn: of, at: now, said };
          file.stops = [...(file.stops ?? []), note].slice(-MAX_NOTES);
        },
        waitMs,
      );

/** The conversations FILE names, each with its transcripts, the one it was in last first: its own, then those before it. */
function namedIn(file: RunFile): Map<string, string[]> {
  const named = new Map<string, string[]>();
  const add = (conversation: string, transcript: string) =>
    named.set(conversation, [...(named.get(conversation) ?? []), transcript]);
  if (file.conversation !== null && file.transcript) add(file.conversation, file.transcript);
  for (const e of [...(file.earlier ?? [])].reverse()) add(e.conversation, e.transcript);
  return named;
}

/** What RUN's FILE alone keeps to be read; OVER: its session is. */
export const logsIn = (run: Run, file: RunFile, over: boolean): Log[] =>
  [...namedIn(file)].map(([conversation, transcripts]) => {
    const writtenAt = runWrittenAt(run) ?? file.made;
    return {
      conversation,
      runs: transcripts.map((transcript, i) => {
        const held = !over && i === 0 && conversation === file.conversation;
        return { ...run, held, transcript, writtenAt, program: file.program };
      }),
      stops: (file.stops ?? []).filter((s) => s.conversation === conversation).map((s) => ({ ...s, run })),
    };
  });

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
        stops: [...newer.stops, ...log.stops],
      });
  }
  return { logs: [...logs.values()], faults };
}

const orNothing = <T>(list: T[]) => (list.length ? list : undefined);

/**
 * RUN's CONVERSATION, held before, is done with. SEEN: what of it was read, by the SIZES of its transcripts, and its
 * Stops; where there is more by now in any, as the run went back to it and left it again, or one is gone, nothing goes
 * and the answer is false.
 */
export const readLog = (
  run: Run,
  conversation: string,
  seen: { sizes: Record<string, number>; stops: string[] } | null = null,
): boolean =>
  change(run, true, (file) => {
    if (file.conversation === conversation) return true;
    const its = (file.earlier ?? []).filter((e) => e.conversation === conversation);
    if (seen && its.length) {
      const isSeen = ({ transcript }: EarlierLog) => {
        // One that is gone is no empty one: it may be back with more.
        const size = statSync(transcript, { throwIfNoEntry: false })?.size;
        return size !== undefined && size === seen.sizes[transcript];
      };
      const known = (s: StopNote) => s.conversation !== conversation || seen.stops.includes(s.id);
      if (!its.every(isSeen) || !(file.stops ?? []).every(known)) return false;
    }
    file.earlier = orNothing((file.earlier ?? []).filter((e) => e.conversation !== conversation));
    file.stops = orNothing((file.stops ?? []).filter((s) => s.conversation !== conversation));
    return true;
  });

/**
 * RUN's Stop ID is settled: by the message ENTRY, or null, its answer never came. It stays, as its message is used up,
 * until a Stop of a later turn is settled and every one of its own turn is, however late: OPEN are the turns of those
 * that wait, in any run's file.
 */
export const stopTold = (run: Run, id: string, entry: string | null, open: (string | null)[] = []) =>
  change(run, undefined, (file) => {
    const stop = file.stops?.find((s) => s.id === id);
    if (!stop) return;
    stop.entry = entry;
    const its = file.stops?.filter((s) => s.conversation === stop.conversation) ?? [];
    file.stops = file.stops?.filter((s) => !its.includes(s) || !isUsedUp(s, its, open));
  });

/** Nothing in SESSIONS' folder is to be read: its project isn't published. A run whose lock is held is left to the next call: the answer is their sessions' names. */
export function forgetLogs(sessions: string): string[] {
  const held = new Set<string>();
  for (const { run, file } of chatRuns(sessions))
    if (file.earlier || file.stops)
      try {
        atOnce(() =>
          change(run, undefined, (f) => {
            delete f.earlier;
            delete f.stops;
          }),
        );
      } catch (e) {
        if (!(e instanceof ChatBusy)) throw e;
        held.add(run.name);
      }
  return [...held];
}
