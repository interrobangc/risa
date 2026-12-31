// The starts held here by a fault (RISA-5484): a topic whose plan or needs can't be read, or every topic while no
// claim can be made. The pick's line says so each tick, which nobody reads, so one held for HELD_START_MIN is told
// to the coordinator's mailbox once, with its cause, and again only after it was free in between. So is a parked topic
// whose last launch may have left a session up (RISA-6209). A wait that is as
// it should be (the lane cap, another machine's tag or claim, no account with room) is none.
import { readState } from "./state.ts";
import type { DispatchState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { DoorFacts, StepDoor } from "./step-door.ts";
import type { Say } from "./step.ts";

/** How long a start may be held by a fault before the coordinator is told. */
export const HELD_START_MIN = 30;
/** The mark of a fault that holds every topic. */
const ALL = "*";
const KEY = "held:";

/** What a tick's step made of one topic: held by a fault, why, or not. */
export type Tried = { topic: string; why: string | null; whole?: boolean; fault?: boolean };
type Marks = NonNullable<DispatchState["heldStarts"]>;

/**
 * WAS (topic → when a fault first held its start, and when last) brought up to TRIED, and what has been held for
 * HELD_START_MIN at NOW. A topic the tick didn't come to keeps its mark for as long as that: past it, nobody knows
 * that it was held all the while. Pure.
 */
export function heldStarts(
  was: Marks | undefined,
  tried: Tried[],
  now: number,
): { marks: Marks; due: { mark: string; topic: string; why: string; minutes: number }[] } {
  const limit = HELD_START_MIN * 60_000;
  const marks: Marks = Object.fromEntries(Object.entries(was ?? {}).filter(([, m]) => now - m.last < limit));
  const due = [];
  // A fault that holds every topic ends the tick's tries, so it stands whatever was tried before it. Without one, a
  // topic refused or started for its own part shows that the machine starts topics; a full machine shows nothing.
  if (tried.length && !tried.some((t) => t.whole)) delete marks[ALL];
  for (const { topic, why, whole, fault } of tried) {
    const mark = whole ? ALL : topic;
    if (!fault || !why) {
      if (!whole) delete marks[topic];
      continue;
    }
    const since = marks[mark]?.since ?? now;
    marks[mark] = { since, last: now };
    const minutes = Math.floor((now - since) / 60_000);
    if (minutes >= HELD_START_MIN) due.push({ mark, topic, why, minutes });
  }
  return { marks, due };
}

/** Keeps the marks and the told keys in the state, WAS what it held, and tells of each due hold once. */
export function actOnHeldStarts(
  { marks, due }: ReturnType<typeof heldStarts>,
  {
    was,
    now,
    machine,
  }: { was: Pick<DispatchState, "heldStarts" | "coordinatorTold">; now: number; machine: string },
  door: Pick<StepDoor, "update" | "tellOnce">,
  say: Say,
) {
  // Told of a hold that ended, or of one before this one.
  const spent = Object.entries(was.coordinatorTold ?? {}).flatMap(([k, at]) =>
    k.startsWith(KEY) && !(Date.parse(at) >= (marks[k.slice(KEY.length)]?.since ?? Infinity)) ? [k] : [],
  );
  if (spent.length || JSON.stringify(marks) !== JSON.stringify(was.heldStarts ?? {}))
    door.update((s) => {
      s.heldStarts = marks;
      if (!Object.keys(marks).length) delete s.heldStarts;
      for (const k of spent) delete s.coordinatorTold?.[k];
    });
  for (const { mark, topic, why, minutes } of due) {
    const what =
      mark === ALL
        ? `No topic starts on ${machine}, for ${minutes} min now (${topic} was the first in line)`
        : `${topic} hasn't started on ${machine} for ${minutes} min, though it is its turn`;
    door.tellOnce(`${KEY}${mark}`, `${what}: ${why}. It starts by itself once that is mended.`, now, say);
  }
}

/** The step's end: what it TRIED this tick, marked and told. */
export function tellHeldStarts(facts: DoorFacts, tried: Tried[], machine: string, say: Say) {
  const { now } = facts.g.facts;
  const was = readState(facts.p.state);
  actOnHeldStarts(heldStarts(was.heldStarts, tried, now), { was, now, machine }, stepDoor(facts), say);
}
