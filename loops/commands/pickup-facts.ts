// The facts a message pickup and the watcher need that aren't messaging's (PickupFacts): the project's
// home, the sessions live here, whether the dispatcher runs, and how a session is told of its mail.
import { dispatcherHere } from "../dispatch/door.ts";
import { homeOf } from "../fleet/door.ts";
import { sweepInboxes } from "../messaging/door.ts";
import type { PickupFacts } from "../messaging/door.ts";
import {
  coordinatorLiveIn,
  inboxTargets,
  sessionFacts,
  sessionsDirFor,
  sessionsDirOf,
  tenderLiveIn,
} from "../sessions/door.ts";
import type { Daemon, Post } from "../sessions/door.ts";
import { heldReports, reportMinOf } from "../attention/door.ts";

/**
 * The names of the sessions MAIN's records hold live on this machine (a record whose pid
 * runs, started when the record says).
 */
export const liveSessions = (main: string, now: number = Date.now()): Set<string> =>
  new Set(
    sessionFacts(sessionsDirOf(main), { now })
      .seats.filter((s) => s.live)
      .map((s) => s.name),
  );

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
      const dir = sessionsDirFor(main, env);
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

/** The pickup's own check: a zombie and another user's process both count as running. */
const alive = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

export const pickupFacts: PickupFacts = {
  home: (store, project) => homeOf(store, project),
  liveSessions,
  dispatcherLive: (main) => dispatcherHere(main, { alive }).alive,
  sweep,
};
