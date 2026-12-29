// Where a slice runs and whether it does (RISA-5043): its folders and record, its live session, and that
// session's stop.
import {
  isHeadless,
  readRecord,
  recordLive,
  sessionIdOf,
  sessionsDirFor,
  stopHeadless,
} from "../sessions/door.ts";
import { Failure, mainCheckout } from "./slice-git.ts";
import { recordName, sliceWorktree } from "./slice-name.ts";

/** The facts every verb uses. */
export function where(topic: string, n: string, env: NodeJS.ProcessEnv = process.env) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(topic ?? "")) throw new Failure(`topic "${topic ?? ""}": not a topic`);
  if (!/^[0-9]+$/.test(n ?? "")) throw new Failure(`slice number "${n ?? ""}": digits`);
  const main = mainCheckout(env);
  const sessions = sessionsDirFor(main, env);
  return { main, sessions, worktree: sliceWorktree(main, topic, n), name: recordName(topic, n) };
}

/** Whether NAME's record in SESSIONS is live and headless. */
export function liveHeadless(sessions: string, name: string) {
  const record = readRecord(sessions, name) as Record<string, any> | null;
  return !!record && isHeadless(record) && recordLive(record);
}

/** Whether slice N of TOPIC runs now as a session of its own; a topic or a number that is none never does. */
export function sliceRunsAlone(topic: string, n: string, env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    const { sessions, name } = where(topic, n, env);
    return liveHeadless(sessions, name);
  } catch (e) {
    if (e instanceof Failure) return false;
    throw e;
  }
}

/** The slice is another session's now, so its stop stopped nothing. */
export class Taken extends Error {}

/** Stops W's session when it is headless, with ONLY, a record of it, none but that one; one that runs on throws. */
export function stopSlice(w: ReturnType<typeof where>, only?: ReturnType<typeof readRecord>) {
  const why = stopHeadless(w.name, w.sessions, only);
  if (why === null) return;
  throw typeof why === "string" ? new Failure(why) : new Taken(why.taken);
}

/** The id of W's live session, or "". */
export function liveId(w: ReturnType<typeof where>) {
  const record = readRecord(w.sessions, w.name);
  return recordLive(record) ? sessionIdOf(record) : "";
}
