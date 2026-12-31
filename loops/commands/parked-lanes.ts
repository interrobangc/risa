// The PRD worktrees here that hold no lane, for the cap check of a start by hand (new-first.ts) and for `risa status`
// (ls.sh, RISA-5999), which count the worktrees: a topic at rest since its session ended idle (sessions' idle-end.ts, RISA-5240), and one the dispatcher
// found parked at its last tick (scheduling's lanesNow, RISA-6014). The rule is the pick's alone: this asks only
// whether somebody has gone in since. One the tick couldn't tell of counts, and so does one whose record can't be read.
//
//   node parked-lanes.ts <main> <loops>     each such topic, a line as status prints it
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathsOf, readState } from "../dispatch/door.ts";
import {
  idleBack,
  idleDownTopics,
  launchOut,
  liveState,
  pendingPid,
  readRecord,
  recordNames,
  sessionsDirFor,
} from "../sessions/door.ts";
import type { IdleEnd } from "../sessions/door.ts";
import { toolCmd } from "../config/config.ts";
import { isMain } from "../shared/is-main.mjs";

/** Whether the dispatcher's launch of TOPIC's session is out. */
const comingUp = (sessions: string, topic: string) =>
  launchOut(readRecord(sessions, `prd-${topic}`) ?? {}, Date.now());

/** Whether nobody is in TOPIC's worktree now: no session of it live, starting or of unknown state. */
function empty(sessions: string, topic: string): boolean {
  const name = `prd-${topic}`;
  if (pendingPid(sessions, name) !== null || comingUp(sessions, topic)) return false;
  const record = readRecord(sessions, name);
  // One that is there and can't be read may be of a session at work (RISA-6161).
  if (!record) return !recordNames(sessions).includes(name);
  return !["live", "unknown"].includes(liveState(record).state);
}

/** Each such topic with a worktree in LOOPS, MAIN's, once, with its session's idle end if it has one; throws when the dispatcher's state can't be read. */
function parkedSeats(main: string, loops: string, sessions: string): { topic: string; end?: IdleEnd }[] {
  // Read as empty, it would hide which of them hold a lane after all.
  const state = readState(pathsOf(main).state, (e) => {
    throw e;
  });
  const { parkedLanes: parked = [], parkedUnsure: unsure = [], codexFailed = {} } = state;
  // One on its way back has its lane, a failed launch's too, though its record still says it ended idle.
  const tried = (topic: string) => Object.hasOwn(codexFailed, `prd-${topic}`) || comingUp(sessions, topic);
  const idle = idleDownTopics(sessions, loops).filter(({ topic }) => !tried(topic));
  const ended = new Set(idle.map(({ topic }) => topic));
  const left = parked.filter((t) => !ended.has(t) && existsSync(join(loops, t)) && empty(sessions, t));
  return [...idle, ...left.map((topic) => ({ topic }))].filter(({ topic }) => !unsure.includes(topic));
}

/** Those topics, none when it can't be told, which is said: then every worktree counts. SESSIONS: the records' folder. */
export function parkedHere(main: string, loops: string, sessions: string): string[] {
  try {
    return parkedSeats(main, loops, sessions).map(({ topic }) => topic);
  } catch (e) {
    console.error(`parked lanes: can't be read, so every worktree counts: ${(e as Error).message}`);
    return [];
  }
}

if (isMain(import.meta.url)) {
  const [main, loops] = process.argv.slice(2);
  if (!main || !loops) {
    console.error("usage: parked-lanes.ts <main> <loops>");
    process.exit(2);
  }
  for (const { topic, end } of parkedSeats(main, loops, sessionsDirFor(main)))
    console.log(
      end
        ? `down: ${topic}, at rest since its session ended at ${end.at}, its lane free; back once ${idleBack(end)}`
        : `parked: ${topic}, nobody in its worktree, its lane free; why: \`${toolCmd.prd} dispatch --dry-run\``,
    );
}
