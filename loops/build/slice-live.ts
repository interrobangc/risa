// Where a slice runs and whether it does (RISA-5043): its folders and record, its live session, and that
// session's stop.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isHeadless, readRecord, recordLive, sessionIdOf, sessionsDirFor } from "../sessions/door.ts";
import { Failure, lastLine, mainCheckout } from "./slice-git.ts";
import { recordName, sliceWorktree } from "./slice-name.ts";

const HEADLESS = fileURLToPath(new URL("../sessions/headless.ts", import.meta.url));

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

/** The headless stop of W's session, when its record is headless; a stop that fails on a live one throws. */
export function stopHeadless(w: ReturnType<typeof where>) {
  const record = readRecord(w.sessions, w.name) as Record<string, any> | null;
  if (!isHeadless(record)) return;
  const s = spawnSync("node", [HEADLESS, "stop", w.name], {
    env: { ...process.env, RISA_SESSIONS_DIR: w.sessions },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (s.status !== 0 && liveHeadless(w.sessions, w.name))
    throw new Failure(lastLine(s.stderr) || `headless stop exited ${s.status}`);
}

/** The id of W's live session, or "". */
export function liveId(w: ReturnType<typeof where>) {
  const record = readRecord(w.sessions, w.name);
  return recordLive(record) ? sessionIdOf(record) : "";
}
