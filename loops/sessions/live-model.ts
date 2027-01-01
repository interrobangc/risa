// The model a live session really runs on, as its program says it: the record's `model` is what it was started with,
// often an alias, and a switch made in the session never reaches it (RISA-6329).
import { adapterFor, unknownProgram } from "../providers/door.ts";
import { launchFolder } from "./record.ts";
import type { SessionRecord } from "./record.ts";

/**
 * The full id (`claude-opus-5-6`, a Codex model's own) of NAME of SESSIONS, by RECORD and its TRANSCRIPT (its own
 * heartbeat's), or null when nothing says it: no answer yet, a driver an older release started, or what would say it
 * can't be read, which is told.
 */
export function liveModel(
  sessions: string,
  name: string,
  record: SessionRecord,
  transcript: unknown,
): string | null {
  if (unknownProgram(record)) return null;
  try {
    return adapterFor(record).wrote.model({
      name,
      files: launchFolder(sessions),
      pid: record.pid,
      transcript,
    });
  } catch (e) {
    // fallback: no transcript yet is no answer; any other error is told, and costs this one its model alone
    if ((e as NodeJS.ErrnoException)?.code !== "ENOENT")
      console.error(`the model ${name} runs on can't be read: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}
