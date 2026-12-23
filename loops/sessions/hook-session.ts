// The recorded session a hook's event is from (RISA-5043), for an area whose own hook runs inside a session:
// it asks here in place of reading the record's fields. Which record it is comes from RISA_SESSION_NAME and
// RISA_SESSIONS_DIR; whether the event is that session's, from one of two rules (HookRule).
import { hookInput } from "../providers/door.ts";
import { sessionPidFor } from "./heartbeat.ts";
import { isHeadless, readRecord } from "./record.ts";
import type { SessionRecord } from "./record.ts";

/**
 * How an event is known to be the recorded session's: by its `conversation`, the event's session id being the
 * record's own, or by its `process` (heartbeat.ts sessionPidFor), which knows a tab by its pid alone.
 */
export type HookRule = "conversation" | "process";

export type HookSession = {
  name: string;
  /** The records' folder. */
  sessions: string;
  kind: string;
  topic: string | null;
  headless: boolean;
  /** Its pid by sessionPidFor's rule, or null: a conversation's event may have none. */
  pid: number | null;
  /** The record, for the names of this door and of providers' that take one; no field of it is another area's to read. */
  record: SessionRecord;
};

/** The recorded session the event INPUT (parsed) is from, or null when there is none or RULE says the event is another's. */
export function hookSession(input: unknown, env: NodeJS.ProcessEnv, rule: HookRule): HookSession | null {
  const { RISA_SESSION_NAME: name, RISA_SESSIONS_DIR: sessions } = env;
  if (!name || !sessions) return null;
  const record = readRecord(sessions, name);
  if (!record) return null;
  const pid = sessionPidFor(env, record, input);
  const id = hookInput(input)?.sessionId;
  if (rule === "process" ? !pid : !id || id !== record.sessionId) return null;
  const { kind, topic } = record as { kind?: unknown; topic?: unknown };
  return {
    name,
    sessions,
    kind: typeof kind === "string" ? kind : "",
    topic: typeof topic === "string" && topic ? topic : null,
    headless: isHeadless(record),
    pid,
    record,
  };
}
