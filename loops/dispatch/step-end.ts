// How a session is ended at a usage limit or after an account swap (RISA-5075): scheduling says what becomes
// of each (LimitAction); here each is marked first, so the resume finds it by its mark, then ended through
// the step's door. step-drain.ts reads and decides.
import { SWAP_ERROR } from "../scheduling/door.ts";
import type { LimitAction } from "../scheduling/door.ts";
import type { StepDoor } from "./step-door.ts";
import type { Say } from "./step.ts";

/** The `session` of the drain's own reports. */
export const DRAIN_SESSION = "dispatch-usage";

/** The mark an ended session gets. */
export type EndMark = {
  error: string;
  resetsAt: number | null;
  /** The account it was on; a default one's null is kept, never the dispatcher's own. */
  account: string | null;
  /** The account a swap reopens it on; unset: no swap ends it. */
  to?: string;
  /** The dispatcher keeps it alive: its entry says the swap ended it, so its end is no quick death (RISA-2574). */
  kept?: boolean;
};

/** Why sessions end now, and what is said of it. */
export type Ending = {
  /** What its lines begin with. */
  what: string;
  /** Which sessions it reports and never ends, for its line. */
  never: string;
  markOf: (session: string) => EndMark;
  headless: ReadonlySet<string>;
  now: number;
  /** What an end's line says last. */
  then?: string;
  /** Before each end: later steps read ps again (RISA-3046). */
  ending?: () => void;
};

/** Files TEXT as the drain's report; whether it was filed. */
export function reportDrain(text: string, door: Pick<StepDoor, "report">, say: Say): boolean {
  const failed = door.report({ topic: "dispatch", text, session: DRAIN_SESSION });
  if (failed !== null) say(`usage: filing the report failed: ${failed}`);
  return failed === null;
}

/** Says what each of ACTIONS would do. */
export function sayEnds(actions: LimitAction[], what: string, say: Say) {
  for (const a of actions)
    if (a.type === "wait") say(`${what}: ${a.session} left running (${a.why})`);
    else say(`${what}: would ${a.type} ${a.type === "report" ? a.sessions.join(", ") : a.session}`);
}

type EndDoor = Pick<StepDoor, "end" | "closeChat" | "report" | "update" | "markStalled" | "markSwapEnded">;
type One = { session: string; pid: number };

/** Marks the session, then asks it to end. */
function endOne({ session, pid }: One, { what, markOf, headless, now, then = "" }: Ending, door: EndDoor) {
  const { error, resetsAt, account, to, kept } = markOf(session);
  let marked = error === SWAP_ERROR ? "marked swap" : "marked stalled";
  try {
    door.markStalled(session, { error, resetsAt, pid, now, account });
  } catch (e) {
    marked = `its stall mark failed: ${e instanceof Error ? e.message : String(e)}`;
  }
  if (kept)
    door.update((s) => {
      s.keepAlive = { ...s.keepAlive, [session]: { ...s.keepAlive?.[session], swapped: now } };
    });
  // Its reopening is logged once it is live, a slice's done there (step-reopen.ts, RISA-4609).
  if (to) door.markSwapEnded(session, { at: now, pid, from: account, to });
  const sent = door.end({ name: session, pid, headless: headless.has(session), signal: "SIGTERM" });
  return `${what}: ended ${session} (pid ${pid}, ${sent}; ${marked})${then}`;
}

/** Ends for good the session that outlived its stop. */
function killOne({ session, pid }: One, { what, headless }: Ending, door: EndDoor) {
  const own = headless.has(session);
  const sent = door.end({ name: session, pid, headless: own, signal: "SIGKILL" });
  return own
    ? `${what}: ${session} outlived its stop: stopped it again (pid ${pid}, ${sent})`
    : `${what}: ${session} ignored TERM: killed it (pid ${pid})`;
}

/** Applies ACTIONS in order through DOOR: whether it did anything, and the sessions it reported. */
export function actOnEnds(actions: LimitAction[], how: Ending, door: EndDoor, say: Say) {
  let acted = false;
  const reported: string[] = [];
  for (const a of actions) {
    if (a.type === "wait") {
      say(`${how.what}: ${a.session} left running (${a.why})`);
      continue;
    }
    // Unmarked, it is asked again at the next tick, which its turn's end or the limit brings on (loop.ts sleepWake).
    // At a usage limit nothing waits: that session can't answer.
    if (a.type === "end" && how.markOf(a.session).error === SWAP_ERROR && door.closeChat(a.session)) {
      say(`${how.what}: ${a.session} left running (its turn holds a phone message)`);
      continue;
    }
    acted = true;
    if (a.type === "report") {
      if (!reportDrain(a.text, door, say)) continue;
      reported.push(...a.sessions);
      say(`${how.what}: reported ${a.sessions.join(", ")} (${how.never}: never ended)`);
      continue;
    }
    how.ending?.();
    say(a.type === "end" ? endOne(a, how, door) : killOne(a, how, door));
  }
  return { acted, reported };
}
