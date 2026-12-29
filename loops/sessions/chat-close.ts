// Closing a session's run (chat-run.ts): an end asked for waits for the turn that holds a phone message, and takes no
// more mail meanwhile.
import { change, HAND_GONE_MS, chatRuns, launchOf, processIdOf, readRun } from "./chat-run.ts";
import type { Run, RunFile } from "./chat-run.ts";
import { liveState, pidLive } from "./liveness.ts";
import { readRecord } from "./record.ts";
import type { SessionRecord } from "./record.ts";

/** How long an end waits for the turn that holds a message. It stays under ROTATING_GRACE_MS with the stop and the start. */
export const CLOSE_WAIT_MS = 3 * 60_000;
/** How long a closing mark stands: until then no later ask waits again. */
const CLOSING_KEPT_MS = 60 * 60_000;

/** Whether FILE's session must go on a while: its turn holds a message, or a hand waits for a take's answer. */
const holdsMail = (file: RunFile, now: number) =>
  file.claimed.length > 0 || Object.values(file.takes).some((t) => !t.gaveUp && now - t.at < HAND_GONE_MS);

/** Whether RECORD's session runs, its program's service asked where its own pid is gone; unknown counts as running. */
const runs = (record: SessionRecord) => pidLive(record) || liveState(record).state !== "dead";

/** NAME's live run and its file, or null. */
function liveRun(sessions: string, name: string): { run: Run; file: RunFile; process: string } | null {
  const record = readRecord(sessions, name);
  if (!record || record.ended) return null;
  const run = { sessions, name, launch: launchOf(record) };
  const file = run.launch ? readRun(run) : null;
  return file && runs(record) ? { run, file, process: processIdOf(record) } : null;
}

/** Under the lock, whether NAME is LIVE's process yet, FILE its run's: its launch may have been resumed while the lock was waited for. */
function stillIts(sessions: string, name: string, live: { file: RunFile; process: string }, file: RunFile) {
  const record = readRecord(sessions, name);
  const { socket } = live.file;
  return (
    record !== null && processIdOf(record) === live.process && (socket === null || file.socket === socket)
  );
}

export type CloseAnswer = "clear" | "wait" | "late";
const closeAnswer = (file: RunFile, now: number): CloseAnswer =>
  !holdsMail(file, now) ? "clear" : now - (file.closing ?? now) < closeWaitMs() ? "wait" : "late";
/** The limit; a test's RISA_TEST_CHAT_CLOSE_MS shortens it. */
const closeWaitMs = () => Number(process.env.RISA_TEST_CHAT_CLOSE_MS) || CLOSE_WAIT_MS;

/**
 * Whether NAME's session, about to be ended, may be: `clear`; `wait`, as the turn under way holds a message or a
 * take; or `late`, past the limit. The first ask closes it to mail and starts the limit, and no later one
 * starts it again. With ONLY (processIdOf), no other process of NAME is closed.
 */
export function closeRun(sessions: string, name: string, now = Date.now(), only = ""): CloseAnswer {
  const live = liveRun(sessions, name);
  if (!live || (only && live.process !== only)) return "clear";
  return change(live.run, "clear", (file) => {
    if (!stillIts(sessions, name, live, file)) return "clear";
    if (file.closing === null || now - file.closing >= CLOSING_KEPT_MS) file.closing = now;
    const answer = closeAnswer(file, now);
    file.waited = answer === "wait" ? now : null;
    return answer;
  });
}

/** NAME's session, which closeRun closed, goes on after all: it takes mail again, if it is still ONLY's process. */
export function reopenRun(sessions: string, name: string, only = "") {
  const live = liveRun(sessions, name);
  if (!live || (only && live.process !== only)) return;
  change(live.run, undefined, (file) => {
    if (!stillIts(sessions, name, live, file)) return;
    file.closing = null;
    file.waited = null;
  });
}

/** Whether an end of NAME's session (ONLY: closeRun's) waits for its turn, as closeRun says; a fault costs the wait, never the end. */
export function endWaits(sessions: string, name: string, only = ""): boolean {
  try {
    return closeRun(sessions, name, Date.now(), only) === "wait";
  } catch (e) {
    console.error(`${name}'s end doesn't wait for its turn: ${e instanceof Error ? e.message : e}`);
    return false;
  }
}

/**
 * The sessions of SESSIONS' folder whose end was put off since SINCE, whether or not their turn is over by now.
 * Marks nothing.
 */
export const endsWaiting = (sessions: string, since: number): string[] => [
  ...new Set(
    chatRuns(sessions).flatMap(({ run, file }) => ((file.waited ?? -Infinity) >= since ? [run.name] : [])),
  ),
];

/** Whether NAME's session, which closeRun left to wait, may be ended now. Marks nothing. */
export function closeDue(sessions: string, name: string, now = Date.now()): boolean {
  const live = liveRun(sessions, name);
  return !live || closeAnswer(live.file, now) !== "wait";
}
