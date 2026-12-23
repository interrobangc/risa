// coordinator-live: whether a coordinator, the main backlog session or a tender is live (agent-roles).
// Each has a record under its own name, of the kind of that name.
//
// Over sessions already read (whoIsLive for the three, or one of them), or of a records folder, that one
// record read (coordinatorLiveIn, backlogLiveIn, tenderLiveIn: one process lookup each).
import { sessionFacts } from "./session-facts.ts";

/** The coordinator's record name and kind. */
export const COORDINATOR = "coordinator";
/** The main backlog session's: the asks' go-between. */
const GO_BETWEEN = "backlog";
const TENDER = "tender";

type Seen = { sessions?: { name: string; kind?: string; live: boolean }[] };
const liveAs =
  (name: string) =>
  ({ sessions = [] }: Seen = {}): boolean =>
    sessions.some((s) => s.name === name && s.kind === name && s.live);

/** Whether a coordinator is live among the sessions read. Pure. */
export const coordinatorLive = liveAs(COORDINATOR);
/** Whether a go-between is live: the main backlog session. Pure. */
export const goBetweenLive = liveAs(GO_BETWEEN);
/** Whether a tender is live. Pure. */
export const tenderLive = liveAs(TENDER);
/** The record names whoIsLive judges by. */
export const HOLDERS = [GO_BETWEEN, TENDER, COORDINATOR];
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
      return liveAs(name)({ sessions: sessionFacts(dir, { names: [name], now }).seats });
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
export const backlogLiveIn = liveIn(GO_BETWEEN);
/** Whether a tender is live in the records folder DIR; unreadable: none. */
export const tenderLiveIn = liveIn(TENDER);
