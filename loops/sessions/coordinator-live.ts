// coordinator-live: whether a coordinator, the main backlog session or a tender is live (agent-roles).
// Each has a record under its own name, of the kind of that name.
//
// Over sessions already read (whoIsLive for the three, or one of them), or of a records folder, that one
// record read (coordinatorLiveIn, backlogLiveIn, tenderLiveIn: one process lookup each).
import { steadyState } from "./liveness.ts";
import type { liveState } from "./liveness.ts";
import { sessionFacts } from "./session-facts.ts";

/** The coordinator's record name and kind. */
export const COORDINATOR = "coordinator";
/** The main backlog session's record name and kind: the asks' go-between. */
const GO_BETWEEN = "backlog";
const TENDER = "tender";

type Seen = { name: string; kind?: string; live: boolean };
const isUp = (sessions: Seen[], name: string): boolean =>
  sessions.some((s) => s.name === name && s.kind === name && s.live);

/** The record names whoIsLive judges by. */
export const HOLDERS = [GO_BETWEEN, TENDER, COORDINATOR];
/** The three who take an ask before the user, as attention is handed them. Pure. */
export const whoIsLive = (sessions: Seen[]) => ({
  goBetween: isUp(sessions, GO_BETWEEN),
  tender: isUp(sessions, TENDER),
  coordinator: isUp(sessions, COORDINATOR),
});

const liveIn =
  (name: string, state?: typeof liveState) =>
  (dir: string, now: number = Date.now()): boolean => {
    try {
      return isUp(sessionFacts(dir, { names: [name], now, state }).seats, name);
    } catch (e) {
      console.error(`coordinator-live: the ${name}'s record wasn't read: ${(e as Error).message}`);
      return false;
    }
  };

/**
 * Whether a coordinator is live in the records folder DIR; unreadable: none. The mailbox's one-reader
 * test (`messages --wait`).
 */
export const coordinatorLiveIn = liveIn(COORDINATOR);
/** Whether the main backlog session is live in the records folder DIR; unreadable: none. */
export const backlogLiveIn = liveIn(GO_BETWEEN);
/** Whether a tender is live in the records folder DIR; unreadable: none. */
export const tenderLiveIn = liveIn(TENDER);

/** coordinatorLiveIn as STATE judges it, for one who asks on and on; undefined: as liveState does. */
export const coordinatorLiveBy = (state?: typeof liveState) => liveIn(COORDINATOR, state);

/**
 * coordinatorLiveIn and tenderLiveIn for one `messages --wait`, which asks on each pass, and the `state` they
 * judge by, for its pickups: a running session's program is asked once in a while only (liveness.ts steadyState,
 * RISA-5646).
 */
export const holdersWatch = () => {
  const state = steadyState();
  return { state, coordinator: coordinatorLiveBy(state), tender: liveIn(TENDER, state) };
};
export type HoldersWatch = ReturnType<typeof holdersWatch>;
