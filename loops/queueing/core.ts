// Queueing's core (RISA-4798): who goes next at any limited resource. Everything about the resource
// is an argument: what the waiters are ordered by, which of them are alive, what a try for a turn
// is, and what happens at the time limit. Nothing here reads a file, a hub, a process or an
// environment name. The landing line (line.ts) is declared on it.

/** What a waiter is ordered by: numbers compared left to right, the lower first. */
export type OrderKey = number[];

/** ITEMS by KEY, lowest first; equal keys keep their order. */
export function inOrder<T>(items: T[], key: (item: T) => OrderKey): T[] {
  const keyed = items.map((item) => ({ item, key: key(item) }));
  keyed.sort((a, b) => {
    for (let i = 0; i < Math.max(a.key.length, b.key.length); i++) {
      const [x, y] = [a.key[i] ?? 0, b.key[i] ?? 0];
      if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
  });
  return keyed.map((k) => k.item);
}

/** Those ahead of the one MINE names in ORDERED; null when it isn't there. */
export function aheadOf<T>(ordered: T[], mine: (item: T) => boolean): T[] | null {
  const at = ordered.findIndex(mine);
  return at < 0 ? null : ordered.slice(0, at);
}

/** ITEMS parted into those ALIVE holds of and those it doesn't, each in its order. */
export function dropDead<T>(items: T[], alive: (item: T) => boolean): { live: T[]; dead: T[] } {
  const live: T[] = [];
  const dead: T[] = [];
  for (const item of items) (alive(item) ? live : dead).push(item);
  return { live, dead };
}

/**
 * Whether one that claimed a turn must give it back: someone is ahead of it after all, and its
 * claim isn't COMMITTED (from then on nobody passes it).
 */
export const mustYield = (ahead: number, { committed = false }: { committed?: boolean } = {}): boolean =>
  !committed && ahead > 0;

/** How a wait ended: with the turn (what the try answered), or at the time limit, refused or going ahead without it. */
export type Waited<T> = { end: "turn"; turn: T } | { end: "refused" } | { end: "proceed" };

/**
 * Try for a turn until ATTEMPT answers one (null: not yet), sleeping POLLMS between two tries. Once
 * LIMITMS has passed since the start with no turn, the wait ends as ATLIMIT says. There is always
 * one try, and one more at the limit itself: the last sleep is cut to what is left.
 */
export async function waitTurn<T>({
  attempt,
  pollMs,
  sleep,
  now = Date.now,
  limitMs = Infinity,
  atLimit = "refused",
}: {
  attempt: () => Promise<T | null> | T | null;
  pollMs: number;
  sleep: (ms: number) => Promise<unknown>;
  now?: () => number;
  limitMs?: number;
  atLimit?: "refused" | "proceed";
}): Promise<Waited<T>> {
  const start = now();
  for (;;) {
    const turn = await attempt();
    if (turn !== null) return { end: "turn", turn };
    const left = limitMs - (now() - start);
    if (left <= 0) return { end: atLimit };
    await sleep(Math.min(pollMs, left));
  }
}
