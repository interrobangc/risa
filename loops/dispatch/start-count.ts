// The count of failed starts and reopens (cut from tick.ts, RISA-5075): a launch that exited non-zero counts as a
// death does (RISA-4117), a prd session's toward its reopens, a planner's toward its topic's restarts, so one that
// keeps failing (an untrusted folder, a daemon down) ends in the pick's ask, not a retry every tick.
import { countRestart } from "./state.ts";
import type { DispatchState } from "./state.ts";
import type { StepDoor } from "./step-door.ts";

export type Who = { session: string; kind: "prd" | "plan"; topic: string };
type Update = Pick<StepDoor, "update">;

const countIn = (s: DispatchState, { session, kind, topic }: Who) => {
  if (kind === "plan") countRestart(s, topic);
  else s.reopens = { ...s.reopens, [session]: (s.reopens?.[session] ?? 0) + 1 };
};

/** Counts a failed start or reopen, WHY its line, which the pick's ask names (RISA-4035). Returns the count now. */
export function countFailed(who: Who, why: string, door: Update): number {
  let count = 0;
  door.update((s) => {
    s.codexFailed = { ...s.codexFailed, [who.session]: why };
    countIn(s, who);
    count = (who.kind === "plan" ? s.planRestarts?.[who.topic] : s.reopens?.[who.session]) ?? 0;
  });
  return count;
}

/** Counts a reopen that came up. */
export const countOpened = (who: Who, door: Update) => door.update((s) => countIn(s, who));

/** A launch that came up after failed ones (FAILED, the facts') clears their count, before its own (RISA-4035). */
export function clearFailed(
  { session, kind, topic }: Who,
  failed: Record<string, string> | undefined,
  door: Update,
) {
  if (failed?.[session] === undefined) return;
  door.update((s) => {
    delete s.codexFailed?.[session];
    if (kind === "plan") delete s.planRestarts?.[topic];
    else delete s.reopens?.[session];
  });
  delete failed[session];
}
