// A session the dispatcher ended for sitting idle (RISA-5240, RISA-5242), or one that ended itself with its topic
// at rest (RISA-5225, `self`: session-end.ts writes it): its record keeps the mark, and its topic is down: the
// worktree and the branch are kept as they are, the lane is free. This is the one reading of that, for the
// pick, the fixes' share, a start's cap check and `risa status`.
//
// The mark (`idleEnd`) is written before the end and taken back when the end fails; the session's next start
// clears it, whoever starts it, and a mark older than that start is none.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { liveState } from "./liveness.ts";
import { readRecords } from "./record.ts";
import { pendingPid } from "./start-claim.ts";

/** What a session's topic was waiting on when it was ended idle, and what it had. */
export type IdleEnd = {
  /** when, ISO */
  at: string;
  /** its topic's waiting items' ids then */
  items: string[];
  /** the open question that held its topic */
  question?: string;
  /** its topic's live declared waits, by job id */
  waits?: string[];
  /** the session ended itself, its topic at rest (scheduling's restOf), and was not ended for sitting idle */
  self?: true;
  /** a `self` end's open questions, every one: any one answered brings the topic back */
  questions?: string[];
  /** a `self` end's awaited topics (scheduling's `awaited`), each of which can still land */
  after?: string[];
  /** a `self` end's slices whose worktrees were still there, their work handed off or merged: no reason to come back */
  slices?: string[];
};

/** RECORD's idle end, or null: none, one that can't be read, or one from before its last start. */
export function idleEndOf(record: { idleEnd?: unknown; started?: unknown }): IdleEnd | null {
  const end = record.idleEnd as Partial<IdleEnd> | null | undefined;
  if (!end || typeof end !== "object" || typeof end.at !== "string" || !Array.isArray(end.items)) return null;
  const at = Date.parse(end.at);
  const started = typeof record.started === "string" ? Date.parse(record.started) : Number.NaN;
  return Number.isNaN(at) || started > at ? null : (end as IdleEnd);
}

/** Whether session S's topic is down by its idle end: marked, and known not to run. An unknown one holds its lane. */
export const downIdle = <S extends { live: boolean; unknown?: boolean; idleEnd?: IdleEnd | null }>(
  s: S | null | undefined,
): s is S & { idleEnd: IdleEnd } => !!s?.idleEnd && !s.live && !s.unknown;

/** What brings back a topic ended as END says, in words. */
export function idleBack(end: Partial<IdleEnd>): string {
  const waits = end.waits ?? [];
  const questions = [...(end.question ? [end.question] : []), ...(end.questions ?? [])];
  const back = [
    ...(questions.length ? [`${questions.join(" or ")} is answered`] : []),
    ...(waits.length ? [`its wait ${waits.join(" or ")} ends`] : []),
    ...(end.after?.length ? [`${end.after.join(" and ")} landed`] : []),
    "it gets work it didn't have or a message",
  ].join(", or ");
  return namesNothing(end) ? `${back} (it named nothing it waits for)` : back;
}

/** Whether END is a session's own and names nothing its topic waits for: it may have stopped too early. */
export const namesNothing = (end: Partial<IdleEnd>): boolean =>
  !!end.self && !end.questions?.length && !end.waits?.length && !end.after?.length;

/** The topics down by an idle end in SESSIONS (the records' folder), each with its end; only those with a worktree in LOOPS. */
export function idleDownTopics(
  sessions: string,
  loops: string,
  state: (record: Record<string, any>) => { state: string } = liveState,
  names?: string[],
): { topic: string; end: IdleEnd }[] {
  return readRecords(sessions, names).flatMap(({ name, record }) => {
    const idleEnd = record.kind === "prd" ? idleEndOf(record) : null;
    const topic = record.topic;
    if (!idleEnd || typeof topic !== "string" || !topic || !existsSync(join(loops, topic))) return [];
    const now = state(record).state;
    const seat = {
      idleEnd,
      live: now === "live" || pendingPid(sessions, name) !== null,
      unknown: now === "unknown",
    };
    return downIdle(seat) ? [{ topic, end: idleEnd }] : [];
  });
}
