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
// In a project that shares the main backlog chat (agent-roles-2) a row for `backlog` is one for `coordinator`
// (readerOf), a `keep` one too: it is judged as any other row for the coordinator, wherever it was sent. Not one
// this project's own coordinator sent while its own backlog session is still live here, as the chat closes: that
// session reads it. Ended before it did, the row comes back to its sender, who is shown it (sentBySelf; RISA-5878).
//
// A row nobody took in SESSION_KEEP_MS is dropped by the lead, when it is for a named session or is a `keep`
// row; one for `backlog`, `coordinator` or no session is never dropped: it waits for its reader.

/** How long a session-addressed row no machine has taken is kept. */
export const SESSION_KEEP_MS = 24 * 60 * 60_000;

/** The sessions every project has: their mail waits on the hub for the machine where one is live. */
export const STANDING = new Set(["backlog", "coordinator"]);

/** A row as the decision reads it. */
export type Row = {
  session?: string | null;
  keep?: boolean;
  to?: string;
  from?: { project?: string; machine?: string; session?: string | null };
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
  /**
   * Whether the project shares the main backlog chat: it has no backlog session, and its coordinator reads for one.
   * null: not known, so whose a row for `backlog` is isn't either, and it is left on the hub.
   */
  shared: boolean | null;
};

/** One machine alone, or a reader with nothing to go on: it leads, and no claim names a holder. */
export const ALONE: Where = { lead: true, holderOf: () => null, shared: false };

/** The session ROW is for: `coordinator` for a `backlog` row of a project that shares the main chat, else its own. */
export const readerOf = (row: Row, { shared }: Pick<Where, "shared">): string | null =>
  shared && row.session === "backlog" ? "coordinator" : (row.session ?? null);

/**
 * ROW as its reader's, LIVE the sessions live here: one sent on to the coordinator is no longer kept for its
 * sender's machine, and this project's own coordinator's to a backlog session live here stays that one's.
 */
export function forReader<R extends Row>(
  row: R,
  where: Pick<Where, "shared">,
  live: ReadonlySet<string> = new Set(),
): R {
  const own = row.from?.session === "coordinator" && row.from.project === row.to;
  if (row.session === "backlog" && own && live.has("backlog")) return row;
  const session = readerOf(row, where);
  return session === (row.session ?? null) ? row : { ...row, session, keep: false };
}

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
    if (where.shared === null && row.session === "backlog") return "leave";
    const holder = row.keep !== true && forSession(row) ? where.holderOf(row.session ?? "") : null;
    if (deliverHere({ row, machine, holder, live, lead: where.lead })) return "copy";
    return dropDue({ row, lead: where.lead, now }) ? "drop" : "leave";
  });
}
