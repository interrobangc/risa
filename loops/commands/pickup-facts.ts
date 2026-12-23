// The facts a message pickup and the watcher need that aren't messaging's (PickupFacts): the project's
// home, the sessions live here, whether the dispatcher runs, and how a session is told of its mail.
import { join } from "node:path";
import { sweepInboxes } from "../asks/inbox-sweep.ts";
import { homeOf } from "../fleet/door.ts";
import { liveHolder } from "../messaging/door.ts";
import type { PickupFacts } from "../messaging/door.ts";
import { passProbe, readRecords, recordLive } from "../sessions/sessions.ts";

/**
 * The names of the sessions MAIN's records hold live on this machine (a record whose pid
 * runs, started when the record says).
 */
export function liveSessions(main: string, now: number = Date.now()): Set<string> {
  const records = readRecords(join(main, ".loops", ".sessions"));
  const probe = passProbe(records, now);
  return new Set(
    records
      .filter(({ record }: { record: any }) => recordLive(record, { now, probe }))
      .map(({ name }: { name: string }) => name),
  );
}

export const pickupFacts: PickupFacts = {
  home: (store, project) => homeOf(store, project),
  liveSessions,
  dispatcherLive: (main) => liveHolder(join(main, ".loops", ".dispatch.lock")) !== null,
  sweep: sweepInboxes,
};
