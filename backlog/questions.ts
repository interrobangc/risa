// What other areas ask of a topic's row or an item, as they hold it: no config, no text, no disk
// (the door, door.ts, gives them out).

/** Finished: `archive` moves these to the archive. */
export const FINISHED = ["landed", "staging", "live", "dropped"];

/** Whether an item needs no more work, by its status. */
export const isFinished = (item: { status: string }): boolean => FINISHED.includes(item.status);

/** Still to do for its topic. */
export const WAITING = ["inbox", "triaged", "in-progress", "blocked"];

/** Whether ITEM waits in a topic of ROWS that is on hold, where nothing picks it up. */
export const waitsOnHold = (
  item: { status: string; prd: string },
  rows: { topic: string; flags: string[] }[],
): boolean =>
  WAITING.includes(item.status) && rows.some((r) => r.topic === item.prd && r.flags.includes("hold"));

/** "2026-11-21: why" for a hold with a reason, else "". */
export const heldText = (r: { held?: { date: string; why: string } }): string =>
  r.held ? `${r.held.date}${r.held.why ? `: ${r.held.why}` : ""}` : "";

/** The words a follow-on topic's hold reason carries (`risa doc backlog "Follow-on topics"`). */
export const CHECKPOINT_MARKER = "waits for the user's pick at its checkpoint";

/** The hold reason of a follow-on topic: WHY, then what isCheckpoint reads. */
export const checkpointWhy = (why: string): string => `${why}; ${CHECKPOINT_MARKER}`;

/** Whether ROW is a held follow-on: held, its reason carrying CHECKPOINT_MARKER. */
export const isCheckpoint = (row: { flags: string[]; held?: { why: string } }): boolean =>
  row.flags.includes("hold") && (row.held?.why ?? "").includes(CHECKPOINT_MARKER);
