// coordinator-live: whether a coordinator is live (agent-roles). A module of its own,
// importing sessions.mjs alone, so the context hook (context.mjs) loads it without the
// hub's modules; coordinator.mjs re-exports it, and every other module imports it there.
import { isLive, processOf, readRecord } from "./sessions.mjs";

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
    const proc = record.ended || !record.pid ? null : processOf(record.pid, now);
    return coordinatorLive({
      sessions: [{ name: COORDINATOR, kind: record.kind, live: isLive(record, proc, now) }],
    });
  } catch {
    return false;
  }
}
