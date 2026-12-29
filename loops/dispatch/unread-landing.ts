// The topics git gives no answer on, landed or not (RISA-5617). None is started, reopened or finished while that
// lasts, which nobody sees, so one unread for UNREAD_MIN is told to the coordinator's mailbox once, with its cause,
// and again only after git answered in between. Where a read they all rest on failed, one message stands for them all.
import type { LandedUnread } from "../scheduling/door.ts";
import { readState } from "./state.ts";
import type { DispatchState } from "./state.ts";
import { stepDoor } from "./step-door.ts";
import type { Say, StepFacts } from "./step.ts";

/** How long a topic may be unread before the coordinator is told. */
export const UNREAD_MIN = 30;
/** How long a topic nobody asks about any more keeps its mark. */
const FORGET_MS = 24 * 60 * 60_000;

type Marks = NonNullable<DispatchState["landedUnread"]>;

/** Whether topic T is unread for the read they all rest on, not for a cause of its own, in the same words or not. */
const restsOnAll = ({ all, own }: LandedUnread, t: string) => all !== undefined && !own?.includes(t);

/**
 * WAS (topic → since when, seen last, whether it was told, and the last cause of its own) brought up to what this tick read, and the topics to
 * tell of at NOW. Only an answer ends a mark, however far apart the ticks are: one that didn't ask keeps it. Pure.
 */
export function unreadMarks(
  was: Marks | undefined,
  unread: LandedUnread,
  now: number,
): { marks: Marks; due: string[] } {
  const { topics, asked = [] } = unread;
  const answered = new Set(asked.filter((t) => !Object.hasOwn(topics, t)));
  const marks: Marks = Object.fromEntries(
    Object.entries(was ?? {}).filter(
      ([t, m]) => Object.hasOwn(topics, t) || (!answered.has(t) && now - m.last < FORGET_MS),
    ),
  );
  for (const [t, why] of Object.entries(topics)) {
    const own = restsOnAll(unread, t) ? marks[t]?.why : why;
    marks[t] = { ...marks[t], since: marks[t]?.since ?? now, last: now, ...(own ? { why: own } : {}) };
  }
  const due = Object.keys(topics).filter((t) => {
    const m = marks[t];
    return m && !m.told && now - m.since >= UNREAD_MIN * 60_000;
  });
  return { marks, due };
}

/** The messages for the DUE of MARKS, each with the topics it speaks for. Pure. */
export function unreadWords(
  { marks, due }: ReturnType<typeof unreadMarks>,
  unread: LandedUnread,
  { machine, now }: { machine: string; now: number },
): { text: string; covers: string[] }[] {
  const { topics, all } = unread;
  const minutes = (t: string) => `${Math.floor((now - (marks[t]?.since ?? now)) / 60_000)} min`;
  const before = (t: string) =>
    marks[t]?.why ? `, before this for a cause of its own: ${marks[t].why}` : "";
  const till = "Till then it isn't started, reopened or finished, and what waits on it waits.";
  // A topic unread for a cause of its own is told with that one, whatever read they all rest on failed too.
  const shared = due.filter((t) => restsOnAll(unread, t));
  const own = due.filter((t) => !shared.includes(t));
  const together = shared.length
    ? [
        {
          text: `Which topics have landed can't be read on ${machine}: ${all}. Unread for ${UNREAD_MIN} min or more: ${shared.map((t) => `${t} (${minutes(t)}${before(t)})`).join(", ")}. Till then none that may have landed is started, reopened or finished, and what waits on one waits. They go on by themselves once git answers.`,
          covers: shared,
        },
      ]
    : [];
  const alone = own.map((t) => ({
    text: `Whether ${t} has landed can't be read on ${machine}, for ${minutes(t)} now: ${topics[t]}. ${till} It goes on by itself once git answers.`,
    covers: [t],
  }));
  return [...together, ...alone];
}

/** Keeps the marks of UNREAD in the state and tells what is due; a message that couldn't be sent is due again. */
export function tellUnread(facts: StepFacts, unread: LandedUnread, say: Say) {
  const { now, machine } = facts.g.facts;
  const was = readState(facts.p.state).landedUnread;
  const read = unreadMarks(was, unread, now);
  const { marks } = read;
  const door = stepDoor(facts);
  for (const { text, covers } of unreadWords(read, unread, { machine, now })) {
    try {
      door.mail(text);
    } catch (e) {
      say(`the coordinator wasn't told of ${covers.join(", ")}: ${e instanceof Error ? e.message : e}`);
      continue;
    }
    for (const t of covers) marks[t] = { ...(marks[t] ?? { since: now, last: now }), told: true };
    say(`told the coordinator: ${text}`);
  }
  if (JSON.stringify(marks) === JSON.stringify(was ?? {})) return;
  door.update((s) => {
    s.landedUnread = marks;
    if (!Object.keys(marks).length) delete s.landedUnread;
  });
}
