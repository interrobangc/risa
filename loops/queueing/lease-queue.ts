// The order of the waiters for a kind of lease (RISA-4798), on the core: a landing's before every
// other, then those that have waited past the age bound, then the shortest expected first
// (RISA-1516, RISA-4040). loops/lease.sh has a copy, lease_waiter_ahead, for its takes until they
// move here; lease-queue.test.mjs compares the two.
import { aheadOf, inOrder } from "./core.ts";
import type { OrderKey } from "./core.ts";
import type { Lease } from "./leases.ts";

/** What the order depends on beside the waiters' own records. */
export type QueueRule = {
  /** a waiter that has waited this long is passed by no later one */
  passSecs: number;
  /** what one that records no expected time counts as */
  expectSecs: number;
  /** load runs hold every shared slot they may, so one that waits holds nobody else off (RISA-2611) */
  loadFull: boolean;
  /** epoch ms */
  now: number;
};

/** Whether load runs hold all the SHARED slots they may, all but one (RISA-2611); a dead one's counts until it is taken over. */
export const loadRunsFull = (leases: Lease[], shared: number): boolean =>
  shared > 1 &&
  leases.filter((l) => l.role === "holder" && !l.old && l.loadRun && l.slot! <= shared).length >= shared - 1;

/** A waiter's place in its class, by its own record: the lower goes first. */
export function rankOf(w: Lease, { passSecs, expectSecs, now }: QueueRule): OrderKey {
  const [secs, nanos] = w.order ?? [0, 0];
  const aged = secs + nanos / 1e9 + passSecs <= now / 1000;
  return [aged ? 0 : 1, aged ? 0 : (w.expect ?? expectSecs), secs, nanos];
}

/**
 * The live waiters of LEASES ahead of ME, first to last. FIRST: ME goes in the landings' class
 * whatever its record says. One in its first try (taking) is nobody's waiter ahead.
 */
export function waitersAhead(
  leases: Lease[],
  me: Lease,
  { first = me.priority, ...rule }: QueueRule & { first?: boolean },
): Lease[] {
  const classOf = (w: Lease) => ((w === me ? first : w.priority) ? 0 : 1);
  const others = leases.filter(
    (w) =>
      w.role === "waiter" &&
      w !== me &&
      w.alive &&
      !w.taking &&
      // One whose place can't be told is ahead only by its class.
      ((w.order && me.order) || classOf(w) < classOf(me)) &&
      (me.loadRun || !w.loadRun || !rule.loadFull),
  );
  const key = (w: Lease): OrderKey => [classOf(w), ...rankOf(w, rule), w.pid ?? Infinity];
  return aheadOf(inOrder([...others, me], key), (w) => w === me) ?? [];
}
