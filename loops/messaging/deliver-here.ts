// Which machine takes a row from the hub (fleet-reconciler, RISA-1333), a pure decision over facts handed in:
// this machine, whether it leads the project, the machine whose running claim holds the row's topic, and the
// sessions live here. No machine is a project's home: a topic's mail goes to the machine that runs the topic,
// a standing session's to where it is live, and only the mail nobody is named for is the lead's.
//
//   a `keep` row                          its sender's machine, live or not
//   a topic's orchestrator or planner     the machine whose running claim holds the topic; with no claim,
//                                         a machine where that session is live
//   `backlog`, `coordinator`              a machine where that session is live; none: it stays on the hub
//   any other session                     a machine where it is live
//   no session                            the lead
//
// A row nobody took in SESSION_KEEP_MS is dropped by the lead, when it is for a named session or is a `keep`
// row; one for `backlog`, `coordinator` or no session is never dropped: it waits for its reader.

/** How long a session-addressed row no machine has taken is kept. */
export const SESSION_KEEP_MS = 24 * 60 * 60_000;

/** How long a standing session's row may wait untaken before the project's lead tells of it. */
export const STANDING_TELL_MS = 30 * 60_000;

/** The sessions every project has: their mail waits on the hub for the machine where one is live. */
export const STANDING = new Set(["backlog", "coordinator"]);

/** A row as the decision reads it. */
export type Row = {
  id?: string;
  session?: string | null;
  keep?: boolean;
  from?: { machine?: string };
  sentAt?: string;
};

/** Whether ROW is addressed to a recorded session other than the backlog. */
export const forSession = (m: Row | null | undefined): boolean =>
  typeof m?.session === "string" && m.session !== "" && m.session !== "backlog";

/** What a machine knows of where a project's mail goes. */
export type Where = {
  /** Whether this machine leads the project (true too where no lease is in use: all of it runs here). */
  lead: boolean;
  /** The machine whose running claim holds SESSION's topic, an orchestrator's or a planner's; null: none, or no topic. */
  holderOf: (session: string) => string | null;
};

/** One machine alone, or a reader with nothing to go on: it leads, and no claim names a holder. */
export const ALONE: Where = { lead: true, holderOf: () => null };

/**
 * Whether MACHINE takes ROW: HOLDER is the machine whose running claim holds its topic (null: none), LIVE
 * the sessions live here, LEAD whether this machine leads the project.
 */
export function deliverHere({
  row,
  machine,
  holder,
  live,
  lead,
}: {
  row: Row;
  machine: string | undefined;
  holder: string | null;
  live: ReadonlySet<string>;
  lead: boolean;
}): boolean {
  if (row.keep === true) return row.from?.machine === machine;
  const session = typeof row.session === "string" ? row.session : "";
  if (!session) return lead;
  if (STANDING.has(session)) return live.has(session);
  if (holder !== null) return holder === machine;
  return live.has(session);
}

/** Whether the lead drops ROW, which nobody took: it is a named session's or a `keep` row, sent more than SESSION_KEEP_MS before NOW. */
export function dropDue({ row, lead, now }: { row: Row; lead: boolean; now: number }): boolean {
  if (!lead) return false;
  if (row.keep !== true && (!forSession(row) || STANDING.has(row.session ?? ""))) return false;
  const sent = Date.parse(row.sentAt ?? "");
  return !Number.isNaN(sent) && now - sent > SESSION_KEEP_MS;
}

/** Mail no machine takes: the standing session it is for, since when, and its messages' ids, the oldest first. */
export type Waiting = { session: string; since: string; ids: string[] };

/**
 * The standing sessions whose mail, of ROWS (a project's untaken), has waited past STANDING_TELL_MS at NOW:
 * none is live where it could be taken, and nothing drops it (RISA-5461).
 */
export function waitingMail(rows: Row[], now: number): Waiting[] {
  return [...STANDING].flatMap((session) => {
    const its = rows
      .filter((r) => r.keep !== true && r.session === session && !Number.isNaN(Date.parse(r.sentAt ?? "")))
      .sort((a, b) => Date.parse(a.sentAt ?? "") - Date.parse(b.sentAt ?? ""));
    const since = its[0]?.sentAt;
    return since && now - Date.parse(since) > STANDING_TELL_MS
      ? [{ session, since, ids: its.flatMap((r) => (r.id ? [r.id] : [])) }]
      : [];
  });
}

/** The decision for each of ROWS, in order: "copy" (taken here), "drop" (the lead's, uncopied) or "leave". */
export function deliverSteps(
  rows: Row[],
  {
    live,
    now,
    machine,
    where = ALONE,
  }: { live: ReadonlySet<string>; now: number; machine?: string; where?: Where },
): ("copy" | "leave" | "drop")[] {
  return rows.map((row) => {
    const holder = row.keep !== true && forSession(row) ? where.holderOf(row.session ?? "") : null;
    if (deliverHere({ row, machine, holder, live, lead: where.lead })) return "copy";
    return dropDue({ row, lead: where.lead, now }) ? "drop" : "leave";
  });
}
