// What a state tender is handed (fleet's Scanners), stubbed: a machine that runs nothing, its accounts'
// usage and plan unknown, a hub that answers nothing and is never dumped. OVER replaces any of them.
import type { Scanners } from "../fleet/door.ts";

/** The percent a stubbed account's work drains at. */
export const STUB_DRAIN = 90;

export const stubScanners = (over: Partial<Scanners> = {}): Scanners => ({
  sessions: () => [],
  activity: () => [],
  presence: () => [],
  sessionRecords: () => [],
  dispatcher: () => false,
  readings: ({ accounts }) =>
    new Map(
      accounts.map((key) => [
        key,
        { usage: { fiveHour: null, sevenDay: null }, readAt: null, stalledUntil: null },
      ]),
    ),
  planOf: () => ({ key: null, drainLine: STUB_DRAIN }),
  turns: async () => {},
  ranked: async () => [],
  usage: async () => {},
  seats: () => [],
  call: async () => [],
  nightly: async () => {},
  ...over,
});
