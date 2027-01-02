// Which machine takes a row from the hub (fleet-reconciler, RISA-1333), a pure decision over facts handed in:
// this machine, whether it leads the project, the machine whose running claim holds the row's topic, and the
// sessions live here. No machine is a project's home: a topic's mail goes to the machine that runs the topic,
// a standing session's to where it is live, and only the mail nobody is named for is the lead's.
//
//   a `keep` row                          its sender's machine, live or not; one for an area's lead: as any other session
//   a topic's orchestrator or planner     the machine whose running claim holds the topic; with no claim,
//                                         a machine where that session is live
//   `backlog`, `coordinator`              a machine where that session is live; none: it stays on the hub
//   any other session                     a machine where it is live
//   no session                            the lead
//
// Each role has a seat on the hub (lead-handover), and its mail goes where that is: a row for `backlog`, `coordinator`
// or `tender` only to the machine whose seat it is, and a row with no session, which the coordinator reads, to the
// coordinator's, with none at work to the backlog chat's, and with neither to the lead. A `keep` row for a role goes
// by the seat too, live or not, as its sender's machine may have none to read it. A seat nobody sits in says nothing;
// one that can't be read leaves the row.
//
// In a project that shares the main backlog chat (agent-roles-2) a row for `backlog` is one for `coordinator`
// (readerOf), a `keep` one too: it is judged as any other row for the coordinator, wherever it was sent.
//
// A row nobody took in SESSION_KEEP_MS is dropped by the lead, when it is for a named session or is a `keep`
// row; one for `backlog`, `coordinator` or no session is never dropped: it waits for its reader. Nor is one for the
// open lead of an area (RISA-1427), which comes back. One that names its lead's request is that lead's alone: with
// another lead of the area open, under the same session name, it is delivered to nobody. A closed lead may still be
// up here under that name while its replacement is open on another machine: it takes no mail but its own (RISA-5970).

/** How long a session-addressed row no machine has taken is kept. */
export const SESSION_KEEP_MS = 24 * 60 * 60_000;

/** How long mail for a standing session waits on the hub, taken by no machine, before it is told of. */
export const UNTAKEN_TELL_MS = 30 * 60_000;

/** The sessions every project has: their mail waits on the hub for the machine where one is live. */
export const STANDING = new Set(["backlog", "coordinator"]);

/** The sessions whose mail goes by their role's seat. */
const SEATED = new Set([...STANDING, "tender"]);

/** Who sits in a role's seat: this machine (HERE) or another, and whether it beats; "none": nobody, or no seats are in use; null: it can't be read. */
export type SeatAt = { here: boolean; beats: boolean } | "none" | null;

/** A row as the decision reads it. */
export type Row = {
  session?: string | null;
  keep?: boolean;
  from?: { machine?: string };
  sentAt?: string;
  lead?: string | null;
  via?: string | null;
};

/** Whether ROW is addressed to a recorded session other than the backlog. */
export const forSession = (m: Row | null | undefined): boolean =>
  typeof m?.session === "string" && m.session !== "" && m.session !== "backlog";

/** Whether a session is live here, by its name: asked only of one whose mail goes by it. UNSURE: why that can't be told now, or null. */
export type Live = Pick<ReadonlySet<string>, "has"> & { unsure?: (session: string) => string | null };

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
  /** Who sits in the seat of ROLE. Unset: no seats are in use. */
  seat?: (role: string) => SeatAt;
  /** The request of the area's open lead SESSION; false: it is none; null: it may be, the leads unread. Unset: no session is. */
  leadOpen?: (session: string) => string | false | null;
  /** The request of the lead live here as SESSION; null: what is live is no lead, by its record; undefined: SESSION is no lead's name. Unset: none is. */
  leadHere?: (session: string) => string | null | undefined;
};

/** One machine alone, or a reader with nothing to go on: it leads, and no claim names a holder. */
export const ALONE: Where = { lead: true, holderOf: () => null, shared: false };

/** The session ROW is for: `coordinator` for a `backlog` row of a project that shares the main chat, else its own. */
export const readerOf = (row: Row, { shared }: Pick<Where, "shared">): string | null =>
  shared && row.session === "backlog" ? "coordinator" : (row.session ?? null);

/** ROW as its reader's: one sent on to the coordinator is no longer kept for its sender's machine. */
export function forReader<R extends Row>(row: R, where: Pick<Where, "shared">): R {
  const session = readerOf(row, where);
  return session === (row.session ?? null) ? row : { ...row, session, keep: false };
}

/**
 * The role ROW's mail goes by and who sits there: its session's own, or for mail nobody is named for the first of the
 * coordinator and the backlog chat at work, else the dispatcher's, which the lead holds. Role null: it goes by none.
 */
export function roleOf(row: Row, { seat }: Pick<Where, "seat">): { role: string | null; at: SeatAt } {
  const at = (role: string): SeatAt => (seat ? seat(role) : "none");
  if (row.session)
    return SEATED.has(row.session) ? { role: row.session, at: at(row.session) } : { role: null, at: "none" };
  for (const role of ["coordinator", "backlog"]) {
    const who = at(role);
    if (who === null || (who !== "none" && who.beats)) return { role, at: who };
  }
  return { role: row.keep === true ? null : "dispatcher", at: "none" };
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
  live: Live;
  lead: boolean;
}): boolean {
  if (row.keep === true) return row.from?.machine === machine;
  const session = typeof row.session === "string" ? row.session : "";
  if (!session) return lead;
  if (STANDING.has(session)) return live.has(session);
  if (holder !== null) return holder === machine;
  return live.has(session);
}

/**
 * Whether the lead drops ROW, which nobody took: it is a named session's or a `keep` row, sent more than
 * SESSION_KEEP_MS before NOW, and its session is no open lead of an area by LEADOPEN, nor one that can't be told.
 */
export function dropDue({
  row,
  lead,
  now,
  leadOpen = () => false,
}: { row: Row; lead: boolean; now: number } & Pick<Where, "leadOpen">): boolean {
  if (!lead) return false;
  if (row.keep !== true && (!forSession(row) || STANDING.has(row.session ?? ""))) return false;
  const sent = Date.parse(row.sentAt ?? "");
  if (Number.isNaN(sent) || now - sent <= SESSION_KEEP_MS) return false;
  return !row.session || leadOpen(row.session) === false;
}

/** Mail no machine takes: the standing session it is for, since when, and its messages' ids, the oldest first. */
export type Untaken = { session: string; since: string; ids: string[] };

/**
 * The standing sessions whose mail, of ROWS (a project's untaken), has waited past UNTAKEN_TELL_MS at NOW: none is
 * live where it could be taken, and nothing drops it (RISA-5461). SHARED as in Where; not known, a `backlog` row is
 * counted as addressed: it waits whoever's it is.
 */
export function untakenLong(
  rows: (Row & { id?: string })[],
  { shared, now }: Pick<Where, "shared"> & { now: number },
): Untaken[] {
  const sentAt = (r: Row) => Date.parse(r.sentAt ?? "");
  const waiting = rows
    .map((r) => forReader(r, { shared }))
    .filter((r) => r.id && r.keep !== true && !Number.isNaN(sentAt(r)))
    .sort((a, b) => sentAt(a) - sentAt(b));
  return [...STANDING].flatMap((session) => {
    const its = waiting.filter((r) => r.session === session);
    const since = its[0]?.sentAt;
    if (!since || now - Date.parse(since) <= UNTAKEN_TELL_MS) return [];
    return [{ session, since, ids: its.flatMap((r) => (r.id ? [r.id] : [])) }];
  });
}

/** Whether ROW was for a lead of an area that is closed, another one being open; null: that can't be told now. */
export function forOtherLead(row: Row, { leadOpen }: Pick<Where, "leadOpen">): boolean | null {
  if (!row.lead || !row.session || !leadOpen) return false;
  const open = leadOpen(row.session);
  return open === null ? null : open !== false && open !== row.lead;
}

const NONE_LIVE: Live = new Set();

/**
 * Whether ROW goes to an area's lead, wherever that one is up. A wait's word is no such row: it is for the session here
 * that declared the wait, whichever lead that was.
 */
export const isForLead = (row: Row, { leadHere }: Pick<Where, "leadHere">): boolean =>
  !!row.session && row.via !== "wait" && leadHere?.(row.session) !== undefined;

/**
 * ROW as an area's lead's, and the sessions of LIVE that may take it: none when what is up here under its name is
 * another than the lead it is for, the one it names, else the open one. It goes where that lead is, so a `keep` row
 * isn't its sender's machine's. null: which lead is open can't be told. A row for any other session is as it was.
 */
function forLead(row: Row, live: Live, { leadOpen, leadHere }: Where) {
  if (!row.session || !isForLead(row, { leadHere })) return { row, live };
  const here = leadHere?.(row.session);
  const meant = row.lead || leadOpen?.(row.session);
  if (meant === null) return null;
  return { row: { ...row, keep: false }, live: meant && meant !== here ? NONE_LIVE : live };
}

/** The decision for each of ROWS, in order: "copy" (taken here), "drop" (the lead's, uncopied) or "leave". */
export function deliverSteps(
  rows: Row[],
  { live, now, machine, where = ALONE }: { live: Live; now: number; machine?: string; where?: Where },
): ("copy" | "leave" | "drop")[] {
  return rows.map((given) => {
    if (where.shared === null && given.session === "backlog") return "leave";
    const other = forOtherLead(given, where);
    if (other === null) return "leave";
    if (other) return where.lead || live.has(given.session ?? "") ? "drop" : "leave";
    const led = forLead(given, live, where);
    if (!led) return "leave";
    const { row } = led;
    const { at } = roleOf(row, where);
    if (at === null) return "leave";
    if (at !== "none") {
      const up = row.keep === true || !row.session || led.live.has(row.session);
      if (at.here && up) return "copy";
      const gone = dropDue({ row: { ...row, keep: false }, lead: where.lead, now, leadOpen: where.leadOpen });
      // One that may be live here keeps its mail until that can be told, as below.
      return gone && (led.live.unsure?.(row.session ?? "") ?? null) === null ? "drop" : "leave";
    }
    const holder = row.keep !== true && forSession(row) ? where.holderOf(row.session ?? "") : null;
    if (deliverHere({ row, machine, holder, live: led.live, lead: where.lead })) return "copy";
    if (!dropDue({ row, lead: where.lead, now, leadOpen: where.leadOpen })) return "leave";
    // One that may be live here keeps its mail on the hub until that can be told.
    return (led.live.unsure?.(row.session ?? "") ?? null) !== null ? "leave" : "drop";
  });
}

/**
 * The rows of ROWS, STEPS their decisions, left on the hub only because whether their session is up here can't be told
 * (Live.unsure): were it live, this machine would take them (RISA-6148). Each with WHY it can't.
 */
export function heldUnsure<R extends Row>(
  rows: R[],
  steps: ("copy" | "leave" | "drop")[],
  { live, ...rest }: Parameters<typeof deliverSteps>[1],
): { row: R; why: string }[] {
  const { unsure } = live;
  const left = rows.filter((_, i) => steps[i] === "leave");
  if (!unsure || !left.length) return [];
  const maybe = deliverSteps(left, {
    ...rest,
    live: { has: (name) => live.has(name) || unsure(name) !== null },
  });
  return left.flatMap((row, i) =>
    maybe[i] === "copy" ? [{ row, why: unsure(row.session ?? "") ?? "not known" }] : [],
  );
}
