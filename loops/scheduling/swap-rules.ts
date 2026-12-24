// What to do about a session an account swap ended (RISA-4609; moved from dispatch, RISA-5075): it is live
// again, it needs no reopening, it waits and why, or, a headless slice's turn, it is started again. The
// dispatcher marks each as it ends it, keeps the marks in its state, and acts on this.
import { accountKey } from "../providers/door.ts";
import { drainHolds } from "./drain-state.ts";
import type { Drain } from "./drain-state.ts";

/**
 * A session a swap ended: when, its pid then, the account it was on (accountKey's form) and the
 * name of the one swapped to; busy: a slice at work then, so an earlier hand-off doesn't close it;
 * told: its overdue line is out.
 */
export type SwapEnded = {
  at: number;
  pid: number;
  from: string | null;
  to: string;
  busy?: boolean;
  told?: boolean;
};

type Rec = { record: Record<string, any>; live: boolean; unknown?: boolean; starting?: boolean };
type Facts = {
  entry: SwapEnded;
  rec: Rec | null;
  /** A slice's topic, its orchestrator's record and its row; null for any other session. */
  slice: { topic: string; prd: Rec | null; row?: { state?: string; flags?: string[] } } | null;
  /** The current account (accountKey's form). */
  current: string | null;
  drain: Pick<Drain, "state" | "why"> & { allow?: string | null };
  paused: boolean;
  /** Why the slice needs no reopening (merged, handed off, its worktree gone), or null. Read last. */
  done: () => string | null;
  /** Why the resume or the keep-alive hasn't reopened any other session, when it says. */
  waits?: string;
  env?: NodeJS.ProcessEnv;
};
export type SwapVerdict =
  { type: "live" } | { type: "drop"; why: string } | { type: "wait"; why: string } | { type: "start" };

/** What to do about one session a swap ended. Pure but for DONE, its caller's read. */
export function swapVerdict(f: Facts): SwapVerdict {
  const { entry, rec, slice } = f;
  const wait = (why: string): SwapVerdict => ({ type: "wait", why });
  if (!rec) return { type: "drop", why: "its session record is gone" };
  // Back on the account it was moved from, unless that is the current one again.
  const old = (r: Rec) =>
    typeof r.record.configDir === "string" &&
    accountKey(r.record.configDir, f.env) === entry.from &&
    entry.from !== f.current;
  if (rec.unknown) return wait("whether it is live can't be read");
  if (rec.record.pid && Number(rec.record.pid) !== entry.pid) {
    if (!rec.live) return { type: "drop", why: "it was started again and has ended since" };
    return old(rec) ? wait("it came back on the old account") : { type: "live" };
  }
  if (rec.live) return wait("its old session hasn't ended yet");
  if (rec.starting) return wait("it is starting");
  if (!slice) return wait(f.waits ?? "nothing has reopened it yet");
  if (slice.row?.state === "done") return { type: "drop", why: "its topic is done" };
  const done = f.done();
  if (done) return { type: "drop", why: done };
  if (f.paused) return wait("the dispatcher is paused");
  if (drainHolds(f.drain, slice.topic)) return wait(`usage is ${f.drain.state}: ${f.drain.why}`);
  if (slice.row?.flags?.includes("hold")) return wait("its topic is on hold");
  if (!slice.prd?.live) return wait(`its orchestrator prd-${slice.topic} isn't live`);
  if (old(slice.prd)) return wait(`its orchestrator prd-${slice.topic} is still on the old account`);
  return { type: "start" };
}
