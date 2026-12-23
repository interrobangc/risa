// The facts a message pickup and the watcher need that aren't messaging's (PickupFacts): the project's
// home, the sessions live here, whether the dispatcher runs, and how a session is told of its mail.
import { join } from "node:path";
import { homeOf } from "../fleet/door.ts";
import { liveHolder, sweepInboxes } from "../messaging/door.ts";
import type { PickupFacts } from "../messaging/door.ts";
import { inboxTargets } from "../sessions/inbox-targets.ts";
import type { Daemon, Post } from "../sessions/inbox-targets.ts";
import { passProbe, readRecords, recordLive } from "../sessions/sessions.ts";
import { heldReports, reportMinOf } from "../attention/door.ts";
import { coordinatorLiveIn, tenderLiveIn } from "../sessions/coordinator-live.ts";
import { sessionsDirOf } from "../sessions/facts-paths.ts";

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
 * LIST's reports left to the tender now, and the rest, by the records of MAIN's checkout: read only when
 * LIST holds an undone report, the tender's only with a coordinator live.
 */
export const heldHere = <M extends { text: string; sentAt: string; doneAt?: string | null }>(
  list: M[],
  main: string,
  env: Record<string, string | undefined>,
  now: number = Date.now(),
) =>
  heldReports(list, {
    live: () => {
      const dir = sessionsDirOf(main, env);
      const coordinator = coordinatorLiveIn(dir, now);
      return { coordinator, tender: coordinator && tenderLiveIn(dir, now) };
    },
    reportMin: reportMinOf(env),
    now,
  });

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
    held: (list) => heldHere(list, args.main, args.env, now),
  });

export const pickupFacts: PickupFacts = {
  home: (store, project) => homeOf(store, project),
  liveSessions,
  dispatcherLive: (main) => liveHolder(join(main, ".loops", ".dispatch.lock")) !== null,
  sweep,
};
