// The starts held here by a fault (RISA-5484): a topic whose plan or needs can't be read, or every topic while no
// claim can be made. The pick's line says so each tick, which nobody reads, so one held for HELD_START_MIN is told
// to the coordinator's mailbox once, with its cause, and again only after it was free in between. A wait that is as
// it should be (the lane cap, another machine's tag or claim, no account with room) is none.
import type { LandedUnread } from "../scheduling/door.ts";
import { readState } from "./state.ts";
import type { DispatchState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { DoorFacts, StepDoor } from "./step-door.ts";
import type { Say } from "./step.ts";

/** How long a start may be held by a fault before the coordinator is told. */
export const HELD_START_MIN = 30;
/** The mark of a fault that holds every topic. */
const ALL = "*";

/** What a tick's step made of one topic: held by a fault, why, or not. */
export type Tried = { topic: string; why: string | null; whole?: boolean; fault?: boolean };
type Marks = NonNullable<DispatchState["heldStarts"]>;
type Due = { mark: string; topic: string; why: string; minutes: number };
/** Where the marks of a hold are kept, the key of what is told of it, and its words. */
type Telling = {
  kept: "heldStarts" | "landedUnread";
  key: string;
  textOf: (d: Due, machine: string) => string;
};
const STARTS: Telling = {
  kept: "heldStarts",
  key: "held:",
  textOf: ({ mark, topic, why, minutes }, machine) => {
    const what =
      mark === ALL
        ? `No topic starts on ${machine}, for ${minutes} min now (${topic} was the first in line)`
        : `${topic} hasn't started on ${machine} for ${minutes} min, though it is its turn`;
    return `${what}: ${why}. It starts by itself once that is mended.`;
  },
};
/** The topics git gives no answer on, landed or not (RISA-5617). */
const UNREAD: Telling = {
  kept: "landedUnread",
  key: "landed:",
  textOf: ({ mark, topic, why, minutes }, machine) =>
    mark === ALL
      ? `Which topics have landed can't be read on ${machine}, for ${minutes} min now: ${why}. Till then none that may have landed is started, reopened or finished, and what waits on one waits. They go on by themselves once git answers.`
      : `Whether ${topic} has landed can't be read on ${machine}, for ${minutes} min now: ${why}. Till then it isn't started, reopened or finished, and what waits on it waits. It goes on by itself once git answers.`,
};

/**
 * WAS (topic → when a fault first held its start, and when last) brought up to TRIED, and what has been held for
 * HELD_START_MIN at NOW. A topic the tick didn't come to keeps its mark for as long as that: past it, nobody knows
 * that it was held all the while (KEEP: how long, in ms). Pure.
 */
export function heldStarts(
  was: Marks | undefined,
  tried: Tried[],
  now: number,
  keep = HELD_START_MIN * 60_000,
): { marks: Marks; due: Due[] } {
  const marks: Marks = Object.fromEntries(Object.entries(was ?? {}).filter(([, m]) => now - m.last < keep));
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
  }: { was: Pick<DispatchState, Telling["kept"] | "coordinatorTold">; now: number; machine: string },
  door: Pick<StepDoor, "update" | "tellOnce">,
  say: Say,
  { kept, key, textOf }: Telling = STARTS,
) {
  // Told of a hold that ended, or of one before this one.
  const spent = Object.entries(was.coordinatorTold ?? {}).flatMap(([k, at]) =>
    k.startsWith(key) && !(Date.parse(at) >= (marks[k.slice(key.length)]?.since ?? Infinity)) ? [k] : [],
  );
  if (spent.length || JSON.stringify(marks) !== JSON.stringify(was[kept] ?? {}))
    door.update((s) => {
      s[kept] = marks;
      if (!Object.keys(marks).length) delete s[kept];
      for (const k of spent) delete s.coordinatorTold?.[k];
    });
  for (const d of due) door.tellOnce(`${key}${d.mark}`, textOf(d, machine), now, say);
}

/** The step's end: what it TRIED this tick, marked and told. */
export function tellHeldStarts(facts: DoorFacts, tried: Tried[], machine: string, say: Say) {
  const { now } = facts.g.facts;
  const was = readState(facts.p.state);
  actOnHeldStarts(heldStarts(was.heldStarts, tried, now), { was, now, machine }, stepDoor(facts), say);
}

/**
 * What git gave no answer on this tick, marked and told as a held start is. Where a read they all rest on failed, each
 * topic behind it keeps its own time too, and one line stands for them all. Only an answer ends a topic's mark.
 */
export function tellLandedUnread(facts: DoorFacts, unread: LandedUnread, machine: string, say: Say) {
  const { now } = facts.g.facts;
  const was = readState(facts.p.state);
  const { topics, all, asked = [] } = unread;
  const tried: Tried[] = [...new Set([...asked, ...Object.keys(topics)])].map((topic) => ({
    topic,
    why: topics[topic] ?? null,
    fault: Object.hasOwn(topics, topic),
  }));
  if (all) tried.push({ topic: ALL, why: all, whole: true, fault: true });
  // Every topic is asked about each tick, so one last unread the whole window ago was so all along.
  const { marks, due } = heldStarts(was.landedUnread, tried, now, HELD_START_MIN * 60_000 + 1);
  actOnHeldStarts(
    { marks, due: all ? due.filter((d) => d.mark === ALL) : due },
    { was, now, machine },
    stepDoor(facts),
    say,
    UNREAD,
  );
}
