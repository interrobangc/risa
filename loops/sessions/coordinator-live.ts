// coordinator-live: whether a coordinator, the main backlog session or a tender is live (agent-roles).
// A module of its own, importing sessions.ts alone, so the context hook (context.ts) loads it without the
// hub's modules; coordinator.ts re-exports the coordinator's, and every other module imports them there.
//
// Each has a record under its own name, of the kind of that name. Two ways to ask: over sessions already
// read (coordinatorLive, goBetweenLive, tenderLive, or whoIsLive for the three), or of a records folder,
// reading that one record (coordinatorLiveIn, backlogLiveIn, tenderLiveIn: one process lookup each).
import { readRecord, recordLive } from "./sessions.ts";

/** The coordinator's record name and kind. */
export const COORDINATOR = "coordinator";
/** The main backlog session's: the asks' go-between. */
const BACKLOG = "backlog";
const TENDER = "tender";

type Seen = { sessions?: { name: string; kind?: string; live: boolean }[] };
const liveAs =
  (name: string) =>
  ({ sessions = [] }: Seen = {}): boolean =>
    sessions.some((s) => s.name === name && s.kind === name && s.live);

/** Whether a coordinator is live among the sessions read. Pure. */
export const coordinatorLive = liveAs(COORDINATOR);
/** Whether a go-between is live: the main backlog session. Pure. */
export const goBetweenLive = liveAs(BACKLOG);
/** Whether a tender is live. Pure. */
export const tenderLive = liveAs(TENDER);
/** The record names whoIsLive judges by. */
export const HOLDERS = [BACKLOG, TENDER, COORDINATOR];
/** The three who take an ask before the user, as attention is handed them. Pure. */
export const whoIsLive = (sessions: Seen["sessions"]) => ({
  goBetween: goBetweenLive({ sessions }),
  tender: tenderLive({ sessions }),
  coordinator: coordinatorLive({ sessions }),
});

const liveIn =
  (name: string) =>
  (dir: string, now: number = Date.now()): boolean => {
    try {
      const record = readRecord(dir, name);
      return record?.kind === name && recordLive(record, { now });
    } catch (e) {
      console.error(`coordinator-live: the ${name}'s record wasn't read: ${(e as Error).message}`);
      return false;
    }
  };

/**
 * Whether a coordinator is live in the records folder DIR; unreadable: none. The mailbox's one-reader
 * test (context.ts's message hook, `messages --wait`).
 */
export const coordinatorLiveIn = liveIn(COORDINATOR);
/** Whether the main backlog session is live in the records folder DIR; unreadable: none. */
export const backlogLiveIn = liveIn(BACKLOG);
/** Whether a tender is live in the records folder DIR; unreadable: none. */
export const tenderLiveIn = liveIn(TENDER);
