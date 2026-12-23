// The facts a message pickup and the watcher need that aren't messaging's (PickupFacts): the project's
// home, the sessions live here, whether the dispatcher runs, and how a session is told of its mail.
import { join } from "node:path";
import { heldReports } from "../asks/report-hold.ts";
import { homeOf } from "../fleet/home.ts";
import { liveHolder, sweepInboxes } from "../messaging/door.ts";
import type { PickupFacts } from "../messaging/door.ts";
import { inboxTargets } from "../sessions/inbox-targets.ts";
import type { Daemon, Post } from "../sessions/inbox-targets.ts";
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

/**
 * One sweep of MAIN's mailboxes, its sessions posted what they read and the reports the tender holds
 * kept from them. POST and DAEMON stand in for the socket's write and the daemon's read (tests).
 */
export const sweep = ({
  post,
  daemon,
  now = Date.now(),
  ...args
}: Parameters<PickupFacts["sweep"]>[0] & { now?: number; post?: Post; daemon?: Daemon }) =>
  sweepInboxes({
    ...args,
    now,
    targets: () => inboxTargets({ main: args.main, env: args.env, out: args.out, now, post, daemon }),
    held: (list) => heldReports(list, args.main, args.env as NodeJS.ProcessEnv, now),
  });

export const pickupFacts: PickupFacts = {
  home: (store, project) => homeOf(store, project),
  liveSessions,
  dispatcherLive: (main) => liveHolder(join(main, ".loops", ".dispatch.lock")) !== null,
  sweep,
};
