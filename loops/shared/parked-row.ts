// When a topic has only blocked items left: the pick's rule and `prd show`'s words read it here (RISA-6279).

/** The counts of a topic's items by status: `open` is triaged or in-progress, `waiting` triaged alone. */
export type ItemCounts = { open?: number; waiting?: number; blocked?: number };

/**
 * Whether a row with these counts is parked (RISA-1268): nothing open or waiting, and at least one item blocked
 * (waiting on another item). It has work ahead that can't start: it is never started, planned,
 * counted toward the lookahead, or offered as done (pick.ts rules 4 and 6).
 */
export const parkedRow = ({ open, waiting = 0, blocked = 0 }: ItemCounts): boolean =>
  (open ?? waiting) === 0 && waiting === 0 && blocked > 0;
