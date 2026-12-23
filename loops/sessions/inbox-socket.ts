// A Claude session's inbox socket, kept in its record so the pickup can post a message into it (RISA-4086).
import { adapterFor, can } from "../providers/door.ts";
import { INBOX_MARK } from "./posts.ts";
import { retakeRecord } from "./record-target.ts";
import { readRecord, writeRecord } from "./record.ts";

/**
 * RECORD with `inboxSocket` set to ENV's non-empty CLAUDE_CODE_MESSAGING_SOCKET, or without
 * the field when ENV names none: a new object, every other field as it was. Pure.
 */
export function withInbox<T extends Record<string, unknown>>(record: T, env: NodeJS.ProcessEnv): T {
  const socket = env.CLAUDE_CODE_MESSAGING_SOCKET;
  const next: Record<string, unknown> = { ...record };
  delete next.inboxSocket;
  if (socket) next.inboxSocket = socket;
  return next as T;
}

/** Whether the hook INPUT of RECORD's session is one that records its inbox socket: its program's `postEvents`, or no event named. */
export const inboxEvent = (input: any, record: { cli?: unknown }): boolean => {
  if (!can(record, "posts")) return false;
  const event = input?.hook_event_name;
  return event === undefined || event === null || !!adapterFor(record).postEvents?.includes(event);
};

/**
 * Records this Claude session's inbox socket (CLAUDE_CODE_MESSAGING_SOCKET) in its session
 * record (RISA_SESSIONS_DIR/RISA_SESSION_NAME), so the pickup can post a message into it
 * (RISA-4086). Only for a session Risa started accepting posts (its settings' env mark,
 * RISA_INBOX_ACCEPT=1, offload-last-hop-4: one from before the setting would hold a post for
 * an approval no one sees), and never into the record of a session whose program has none, which may inherit its
 * opener's. Writes only when the record exists, isn't ended and withInbox changes its
 * `inboxSocket`; never while the record names another pid. A session the daemon restarted under a
 * new pid first takes its record back (record-target.ts retakeRecord, RISA-4608), known by INPUT's
 * session_id. Throws on a failed write: its callers log one line.
 */
export function recordInbox(env: NodeJS.ProcessEnv = process.env, input: any = null) {
  const sessions = env.RISA_SESSIONS_DIR;
  const name = env.RISA_SESSION_NAME;
  if (!sessions || !name || env[INBOX_MARK] !== "1") return;
  const record = readRecord(sessions, name);
  if (!record || record.ended || !can(record, "posts")) return;
  const pid = retakeRecord(sessions, name, record, input?.session_id);
  const next = withInbox(record, env);
  if (next.inboxSocket === record.inboxSocket) return;
  writeRecord(sessions, name, { inboxSocket: next.inboxSocket }, { ifPid: pid });
}
