// A time by which a read made of many commands is to end: a caller gives it once, and each command started under it,
// whichever module starts it (landing's git, the backlog's, the store's), takes its limit from what is left. Reads here
// are made one after another in the caller's own process, so the time holds for all that FN calls, and for nothing else.

/** The time the read under way ends by (ms); Infinity: none was given. */
let until = Number.POSITIVE_INFINITY;

/** FN, which waits for nothing outside its own call, with MS for all its commands together; within another's time, never past that. */
export function withDeadline<T>(ms: number, fn: () => T): T {
  const outer = until;
  until = Math.min(outer, Date.now() + ms);
  try {
    return fn();
  } finally {
    until = outer;
  }
}

/** What is left of the time given, ms: 0 or less once it is over; undefined: none was given. */
export const msLeft = (): number | undefined => (Number.isFinite(until) ? until - Date.now() : undefined);

/** LIMIT, a command's own, or what is left of the time given where that is less; never 0, which is no limit. */
export const limitOf = (limit: number): number => Math.max(1, Math.ceil(Math.min(limit, msLeft() ?? limit)));
