// Whose each standing session is to open (step-seats.ts), for the tests of the steps that are handed it.
import { SESSION_SEATS } from "../fleet/door.ts";
import type { KindSeat, SeatsNow } from "./step-seats.ts";

/** Every kind this machine's to open, but for what OVER says of all of them, or of one by name. */
export function seatsBy(
  over: Partial<KindSeat> = {},
  one: Partial<Record<string, Partial<KindSeat>>> = {},
  used = false,
): SeatsNow {
  const mine: KindSeat = { why: null, away: false, vacant: false, minds: true };
  const of = Object.fromEntries(SESSION_SEATS.map((kind) => [kind, { ...mine, ...over, ...one[kind] }]));
  return { used, rows: null, of: of as SeatsNow["of"] };
}
