// The PRD worktrees here that hold no lane, for the cap check of a start by hand (new-first.ts), which counts the
// worktrees: a topic at rest since its session ended idle (sessions' idle-end.ts, RISA-5240), and one the dispatcher
// found parked at its last tick (scheduling's lanesNow, RISA-6014). The rule is the pick's alone: this asks only
// whether somebody has gone in since. One the tick couldn't tell of counts.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathsOf, readState } from "../dispatch/door.ts";
import { idleDownTopics, launchOut, liveState, pendingPid, readRecord } from "../sessions/door.ts";

/** Whether the dispatcher's launch of TOPIC's session is out. */
const comingUp = (sessions: string, topic: string) =>
  launchOut(readRecord(sessions, `prd-${topic}`) ?? {}, Date.now());

/** Whether nobody is in TOPIC's worktree now: no session of it live, starting or of unknown state. */
function empty(sessions: string, topic: string): boolean {
  const name = `prd-${topic}`;
  if (pendingPid(sessions, name) !== null || comingUp(sessions, topic)) return false;
  const record = readRecord(sessions, name);
  return !record || !["live", "unknown"].includes(liveState(record).state);
}

/** Each such topic with a worktree in LOOPS, MAIN's, once. SESSIONS: the records' folder. */
export function parkedHere(main: string, loops: string, sessions: string): string[] {
  const state = readState(pathsOf(main).state);
  const { parkedLanes: parked = [], parkedUnsure: unsure = [], codexFailed = {} } = state;
  // One on its way back has its lane, a failed launch's too, though its record still says it ended idle.
  const tried = (topic: string) => Object.hasOwn(codexFailed, `prd-${topic}`) || comingUp(sessions, topic);
  return [
    ...new Set([
      ...idleDownTopics(sessions, loops).flatMap(({ topic }) => (tried(topic) ? [] : [topic])),
      ...parked.filter((topic) => existsSync(join(loops, topic)) && empty(sessions, topic)),
    ]),
  ].filter((topic) => !unsure.includes(topic));
}
