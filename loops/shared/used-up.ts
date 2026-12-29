// When the message a turn's Stop was settled by is told apart from no other Stop's any more, so that the Stop needn't be
// kept: the one rule for the run files that keep them (sessions) and the publisher that reads them (messaging).

/** A Stop as either has it: ENTRY, once settled, the message that is its answer, or null: none was. */
type Settling = { turn: string | null; at: number; entry?: string | null };

/**
 * Whether STOP's message is used up for good, by STOPS, its conversation's as far as they are known here: a later turn's
 * Stop is settled, and none of its own turn still waits, there or among WAITING, the turns of those that do elsewhere.
 */
export const isUsedUp = (stop: Settling, stops: Settling[], waiting: (string | null)[] = []): boolean =>
  stop.entry !== undefined &&
  !waiting.includes(stop.turn) &&
  !stops.some((s) => s.entry === undefined && s.turn === stop.turn) &&
  stops.some((s) => s.entry !== undefined && s.turn !== stop.turn && s.at > stop.at);
