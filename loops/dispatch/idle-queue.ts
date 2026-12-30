// The queue with nobody at work (RISA-5999): lanes are free, nothing may start, and what is left sits in topics that
// are parked (a worktree with nobody in it) or on hold. No step has anything to do then and nothing fails, so without a
// word it can stand like that all night. The coordinator is told once it has lasted IDLE_QUEUE_MIN, and again only after
// something was at work in between.
import type { Pick as Choice, PickFacts } from "../scheduling/door.ts";
import { lanesNow } from "../scheduling/door.ts";
import { readState } from "./state.ts";
import type { DispatchState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import type { Say, Step } from "./step.ts";

/** How long nobody may be at work before the coordinator is told. */
export const IDLE_QUEUE_MIN = 30;
/** The key of its one message. */
const KEY = "idle-queue:all";
/** The most held topics the message names. */
const NAMED = 8;

/** The topics that hold work nobody does. */
export type LeftOver = { parked: { topic: string; why: string }[]; held: string[] };

/**
 * What sits there while nobody is at work and nothing may start by CHOICE, or null: somebody is, something starts, or
 * no work is left. "unclear": this tick can't tell, or what holds the queue is said elsewhere (a pause, a drain, a busy
 * machine, the work switch): it ends nothing, so the same standstill is never told twice. Pure.
 */
export function leftIdle(facts: PickFacts, choice: Choice): LeftOver | "unclear" | null {
  const { paused, busy, work, drain, sessions = [], rows } = facts;
  if (choice.action !== "none") return null;
  const { held: atWork, parked, unsure } = lanesNow(facts);
  // A planner or a hotfix at work is somebody at work.
  const beside = sessions.filter((s) => /^(plan|hotfix)-/.test(s.name));
  if ([...atWork].some((t) => !unsure.has(t)) || beside.some((s) => s.live)) return null;
  if (atWork.size || beside.some((s) => s.unknown)) return "unclear";
  if (paused || busy || work?.on === false || (drain && drain.state !== "normal")) return "unclear";
  const why = (topic: string) => choice.reasons.find((r) => r.topic === topic)?.why ?? "nobody is in it";
  const left = {
    parked: [...parked].map((topic) => ({ topic, why: why(topic) })),
    held: rows
      .filter((r) => r.state === "hold" && !parked.has(r.topic) && (r.open ?? r.waiting ?? 0) > 0)
      .map((r) => r.topic),
  };
  return left.parked.length || left.held.length ? left : null;
}

/** The message on LEFT, MINUTES in. */
export function idleQueueText({ parked, held }: LeftOver, minutes: number): string {
  const more = held.length - NAMED;
  return [
    `Nobody has been at work for ${minutes} min: every lane is free and nothing may start.`,
    ...parked.map(({ topic, why }) => `Parked, its worktree kept: ${topic} (${why}).`),
    ...(held.length
      ? [`On hold with items open: ${held.slice(0, NAMED).join(", ")}${more > 0 ? ` and ${more} more` : ""}.`]
      : []),
  ].join("\n");
}

/** Keeps since when in the state, WAS what it held, and tells of LEFT once it is due. */
export function actOnIdleQueue(
  left: ReturnType<typeof leftIdle>,
  { was, now }: { was: Pick<DispatchState, "idleQueue" | "coordinatorTold">; now: number },
  door: Pick<StepDoor, "update" | "tellOnce">,
  say: Say,
) {
  if (left === "unclear") return;
  if (!left) {
    if (was.idleQueue !== undefined || was.coordinatorTold?.[KEY])
      door.update((s) => {
        delete s.idleQueue;
        delete s.coordinatorTold?.[KEY];
      });
    return;
  }
  const since = was.idleQueue ?? now;
  if (was.idleQueue === undefined) door.update((s) => void (s.idleQueue = since));
  const minutes = Math.floor((now - since) / 60_000);
  if (minutes >= IDLE_QUEUE_MIN && !was.coordinatorTold?.[KEY])
    door.tellOnce(KEY, idleQueueText(left, minutes), now, say);
}

/** On the machine that leads the project, so it is told once. Not while paused: the pick gives no reasons then. */
export const idleQueueStep: Step<{ read: PickFacts; choice: Choice }> = {
  name: "idle queue",
  runs: (mode) => !mode.paused && !mode.hubDown && !mode.dryRun && !mode.notLead,
  fails: "said",
  step(facts, { read, choice }, say) {
    const was = readState(facts.p.state);
    actOnIdleQueue(leftIdle(read, choice), { was, now: read.now ?? Date.now() }, stepDoor(facts), say);
    return false;
  },
};
