// coordinator-live: whether a coordinator is live (agent-roles). A module of its own,
// importing sessions.mjs alone, so the context hook (context.mjs) loads it without the
// hub's modules; coordinator.mjs re-exports it, and every other module imports it there.
// backlogLiveIn, the main backlog session's live test, sits beside it for the same readers
// (the backlog folder's routing: message.mjs send, dispatch/job-watch.ts tell; RISA-1761).
import { readRecord, recordLive } from "./sessions.mjs";

/** The coordinator's record name and kind. */
export const COORDINATOR = "coordinator";

/**
 * Whether a coordinator is live: a live session record named `coordinator`, kind
 * `coordinator` (asks.mjs tenderLive's test). Pure.
 * @param {{ sessions?: { name: string, kind?: string, live: boolean }[] }} [facts]
 */
export const coordinatorLive = (facts = {}) =>
  (facts.sessions ?? []).some((s) => s.name === COORDINATOR && s.kind === COORDINATOR && s.live);

/**
 * Whether a coordinator is live in the records folder DIR: coordinatorLive over its
 * `coordinator` record alone (one process lookup). The mailbox's one-reader test
 * (context.mjs's message hook, message.mjs's `messages --wait`); unreadable: none.
 * @param {string} dir @param {number} [now]
 */
export function coordinatorLiveIn(dir, now = Date.now()) {
  try {
    const record = readRecord(dir, COORDINATOR);
    if (!record) return false;
    return coordinatorLive({
      sessions: [{ name: COORDINATOR, kind: record.kind, live: recordLive(record, { now }) }],
    });
  } catch (e) {
    console.error(
      `coordinator-live: the coordinator's record wasn't read: ${/** @type {Error} */ (e).message}`,
    );
    return false;
  }
}

/**
 * Whether the main backlog session is live in the records folder DIR: a live record named
 * `backlog`, kind `backlog` (one process lookup); unreadable: none.
 * @param {string} dir @param {number} [now]
 */
export function backlogLiveIn(dir, now = Date.now()) {
  try {
    const record = readRecord(dir, "backlog");
    if (!record || record.kind !== "backlog") return false;
    return recordLive(record, { now });
  } catch (e) {
    console.error(`coordinator-live: the backlog's record wasn't read: ${/** @type {Error} */ (e).message}`);
    return false;
  }
}
