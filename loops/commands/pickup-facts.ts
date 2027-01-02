// The facts a message pickup and the watcher need that aren't messaging's (PickupFacts): where the
// project's mail goes (its lead and its claims' holders), the sessions live here, whether the dispatcher runs, and how a session is told of its mail.
import { dispatcherHere } from "../dispatch/door.ts";
import { machineName } from "../config/machine-name.ts";
import { leadsNow, seatsNow } from "../fleet/door.ts";
import { checkoutHere, sweepInboxes } from "../messaging/door.ts";
import type { LiveNow, PickupFacts, SeatAt, Where } from "../messaging/door.ts";
import { claimsNow } from "../scheduling/door.ts";
import {
  areaOf,
  coordinatorLiveIn,
  holdersWatch,
  inboxTargets,
  isLead,
  openLeads,
  sessionFacts,
  sessionsDirFor,
  sessionsDirOf,
  tenderLiveIn,
} from "../sessions/door.ts";
import type { Daemon, HoldersWatch, Post } from "../sessions/door.ts";
import { heldReports, reportMinOf } from "../attention/door.ts";
import { processLive } from "../shared/live.ts";
import { isSessionName } from "../shared/session-name.ts";
import { unserved } from "../store/live-backend.ts";
import { claimHolder } from "./claim-holder.ts";
import { projectEnv, reportOnce } from "./report-once.ts";
import { sharesNow } from "./shared-facts.ts";

/**
 * The names of the sessions MAIN's records hold live on this machine (a record whose pid
 * runs, started when the record says).
 */
export const liveSessions = (
  main: string,
  now: number = Date.now(),
  state?: HoldersWatch["state"],
): Set<string> =>
  new Set(
    sessionFacts(sessionsDirOf(main), { now, state, unended: true })
      .seats.filter((s) => s.live)
      .map((s) => s.name),
  );

/**
 * Whether a session is live here now, for whom its mail is taken: the records read at the first name asked, by their
 * exact names, and the sessions' service asked since then, once for all of an account's. STATE learns what it says.
 * One that can't be told live, its process gone and the service's read failed, may live on another machine: `unsure`, saying why, never `has`.
 */
export function liveNow(main: string, state?: HoldersWatch["state"]): LiveNow {
  let read: ReturnType<typeof sessionFacts> | null = null;
  const facts = () => (read ??= sessionFacts(sessionsDirOf(main), { state, unended: true, fresh: true }));
  return {
    has: (name) => facts().liveOf(name).state === "live",
    unsure: (name) => {
      const live = facts().liveOf(name);
      return live.state === "unknown" ? live.cause : null;
    },
    any: () => facts().seats.some((s) => s.live),
  };
}

/** The request of the lead MAIN's record of SESSION is of; null: no lead's, or none that can be read; undefined: SESSION is no lead's name. */
export function leadHere(main: string, session: string): string | null | undefined {
  if (areaOf(session) === null || !isSessionName(session)) return undefined;
  const record = sessionFacts(sessionsDirOf(main), { names: [session] }).recordOf(session);
  return (isLead(record) && record?.leadRequest) || null;
}

/**
 * LIST's reports left to the tender now, and the rest, by the records of MAIN's checkout: read only when
 * LIST holds an undone report, the tender's only with a coordinator live. HOLDERS: a wait's own readers of the two.
 */
export const heldHere = <M extends { text: string; sentAt: string; doneAt?: string | null }>(
  list: M[],
  main: string,
  env: Record<string, string | undefined>,
  now: number = Date.now(),
  holders: Omit<HoldersWatch, "state"> = { coordinator: coordinatorLiveIn, tender: tenderLiveIn },
) =>
  heldReports(list, {
    live: () => {
      const dir = sessionsDirFor(main, env);
      const coordinator = holders.coordinator(dir, now);
      return { coordinator, tender: coordinator && holders.tender(dir, now) };
    },
    reportMin: reportMinOf(env),
    now,
  });

/**
 * One sweep of MAIN's mailboxes, its sessions posted what they read and the reports the tender holds
 * kept from them. POST and DAEMON stand in for the socket's write and the daemon's read (tests); HOLDERS: a wait's own
 * readers.
 */
export const sweep = ({
  post,
  daemon,
  now = Date.now(),
  holders,
  ...args
}: Parameters<PickupFacts["sweep"]>[0] & {
  now?: number;
  post?: Post;
  daemon?: Daemon;
  holders?: HoldersWatch;
}) =>
  sweepInboxes({
    ...args,
    now,
    targets: () =>
      inboxTargets({
        ...{ main: args.main, env: args.env, out: args.out },
        ...{ now, post, daemon, state: holders?.state },
      }),
    held: (list) => heldHere(list, args.main, args.env, now, holders),
  });

/**
 * The request of the area's open lead in PROJECT a session is, by its name; false: it is none. The leads are read from the hub once, and only for a name
 * that can be one's. Throws when they can't be read.
 */
export function leadsOpen(
  project: string,
  env: Record<string, string | undefined>,
  opts: { hub?: (op: string, args?: any) => any; log?: (line: string) => void } = {},
): (session: string) => string | false {
  let open: Map<string, string> | null = null;
  const read = () =>
    new Map(
      openLeads(project, { ...opts, env: env as NodeJS.ProcessEnv }).map((l) => [l.session, l.request]),
    );
  return (session) => (areaOf(session) !== null && (open ??= read()).get(session)) || false;
}

/**
 * Where PROJECT's mail goes, as this machine reads it now (messaging's Where): it leads when the lease
 * names it; a session's holder is the machine whose
 * running claim holds its topic, an orchestrator's or a planner's, the claims read once, when first asked, and so
 * who sits in each role's seat. Throws when the leads or the claims can't be read.
 */
export function whereOf(
  store: Parameters<PickupFacts["where"]>[0],
  project: string,
  env: Record<string, string | undefined>,
  hub?: (op: string, args?: any) => any,
): Omit<Where, "shared" | "leadHere"> {
  const machine = machineName(env as NodeJS.ProcessEnv);
  const leads = leadsNow({ store, env, hub });
  const isOpen = leadsOpen(project, env, { hub });
  let claims: { project: string; topic: string; machine: string; state: string }[] | null = null;
  let seats: ReturnType<typeof seatsNow> | null = null;
  return {
    lead: leads[project]?.machine === machine,
    seat(role): SeatAt {
      seats ??= seatsNow(project, { env, ...(hub ? { hub } : {}) });
      if ("unknown" in seats) return seats.none ? "none" : null;
      const row = seats.seats.find((s) => s.role === role);
      return row?.machine ? { here: row.machine === machine, beats: !row.lapsed } : "none";
    },
    holderOf: (session) =>
      claimHolder(
        () => (claims ??= claimsNow({ store, env: env as NodeJS.ProcessEnv, machine, hub }).claims),
        project,
        session,
      ),
    leadOpen(session) {
      try {
        return isOpen(session);
      } catch (e) {
        // fallback: the leads can't be read; its mail is kept, and the hub that is down is said by the pickup
        if (!unserved(e))
          console.error(
            `pickup: whether ${session} is an open lead can't be read, so its mail is kept: ${e instanceof Error ? e.message : String(e)}`,
          );
        return null;
      }
    },
  };
}

/** Reports to the user of MAIN's project the mail long held here for a session nobody can tell is up (RISA-6148). */
const tellUnsure: PickupFacts["tellUnsure"] = async (main, env, { text, key }) => {
  try {
    await reportOnce({ main, env: projectEnv(main, env as NodeJS.ProcessEnv) }, { topic: "mail", text, key });
    return true;
  } catch (e) {
    console.error(
      `pickup: the report of held mail wasn't filed: ${e instanceof Error ? e.message : String(e)}`,
    );
    return false;
  }
};

/** Reports in PROJECT's asks the messages of a replaced session that were never sent (lead-handover). */
const tellReplaced: PickupFacts["tellReplaced"] = async (project, env, { text, key }) => {
  try {
    const main = checkoutHere(project, env as NodeJS.ProcessEnv);
    if (!main) throw new Error(`${project} has no checkout on this machine`);
    await reportOnce({ main, env: projectEnv(main, env as NodeJS.ProcessEnv) }, { topic: "mail", text, key });
    return true;
  } catch (e) {
    console.error(
      `pickup: the report of mail never sent wasn't filed: ${e instanceof Error ? e.message : String(e)}`,
    );
    return false;
  }
};

export const pickupFacts: PickupFacts = {
  where: whereOf,
  shared: sharesNow,
  liveSessions,
  liveNow,
  leadHere,
  tellUnsure,
  tellReplaced,
  // Its own check: a zombie and another user's process both count as running.
  dispatcherLive: (main) => dispatcherHere(main, { alive: processLive }).alive,
  sweep,
};

/** pickupFacts for one that picks up on and on, a wait (RISA-5646) or the watcher (RISA-6127): its HOLDERS judge who is live, but where it is asked anew. */
export const pickupFactsFor = (holders: HoldersWatch): PickupFacts => ({
  ...pickupFacts,
  liveSessions: (main, now) => liveSessions(main, now, holders.state),
  liveNow: (main) => liveNow(main, holders.state),
  sweep: (args) => sweep({ ...args, holders }),
});

/** pickupFacts for one watcher's life. */
export const watcherFacts = (): PickupFacts => pickupFactsFor(holdersWatch());
