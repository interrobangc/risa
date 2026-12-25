// The lead lease's rules (fleet-reconciler, RISA-1333): one machine per project, the lead, does
// what must happen once per project and keeps its standing sessions alive. The lease is one row
// on the hub (db/migrations/029-leads.sql), renewed by its holder and free for another machine
// once it has lapsed. The edits are pure, `(row, machine, now) → { row, changed }`, never
// changing their input; NOW is a time in milliseconds, the hub's own (lead-hub.ts).
//
// Imports nothing: the hub's child loads it on every call, so it stays light.

/** The inbox session's lease's name. */
export const INBOX_LEAD = "inbox";
/** A lease unrenewed this long has lapsed: another machine may take it. */
export const LAPSE_MS = 10 * 60_000;

/** The holder may offer its lease to another machine only once it has held it this long, a user's take included. */
export const HOLD_MS = 30 * 60_000;

/** The holder writes its renewal only once the last one is this old, so a tick is mostly a read. */
export const RENEW_MS = 60_000;

/** A lease: the name it is for (a project, or `inbox`), its machine, since when, its last renewal. */
export type Lead = { project: string; machine: string; since: string; renewedAt: string };
/** An edit's answer: the row after it (null: none) and whether the edit changed it. */
export type LeadEdit = { row: Lead | null; changed: boolean };

const iso = (ms: number) => new Date(ms).toISOString();

/** Whether ROW was last renewed more than LAPSE_MS before NOW (a time that can't be read: lapsed). */
export function lapsed(row: Lead, now: number) {
  const t = Date.parse(row.renewedAt);
  return !Number.isFinite(t) || now - t > LAPSE_MS;
}

/**
 * MACHINE takes PROJECT's lease: written when there is no row, the row has lapsed, or FORCE (the
 * user's command). Another machine's row that hasn't lapsed refuses it, the row as given. The
 * holder's own take changes nothing (its renewal is renewLead's).
 */
export function takeLead(
  row: Lead | null,
  { project, machine }: { project: string; machine: string },
  now: number,
  { force = false }: { force?: boolean } = {},
): LeadEdit {
  if (row && row.machine === machine) return { row, changed: false };
  if (row && !force && !lapsed(row, now)) return { row, changed: false };
  return { row: { project, machine, since: iso(now), renewedAt: iso(now) }, changed: true };
}

/**
 * The holder renews its lease once its last renewal is RENEW_MS old (one that can't be read: now); a
 * fresher one, or any other machine's renew, changes nothing.
 */
export function renewLead(row: Lead | null, machine: string, now: number): LeadEdit {
  if (!row || row.machine !== machine) return { row, changed: false };
  if (now - Date.parse(row.renewedAt) < RENEW_MS) return { row, changed: false };
  return { row: { ...row, renewedAt: iso(now) }, changed: true };
}

/**
 * The holder gives its lease up for another machine that can do more (RISA-5481), once it has held it HOLD_MS by
 * the hub's clock; a younger one (a user's take among them), or one with no readable start, only renews.
 */
export function offerLead(row: Lead | null, machine: string, now: number): LeadEdit {
  if (row && now - Date.parse(row.since) >= HOLD_MS) return giveLead(row, machine);
  return renewLead(row, machine, now);
}

/** The holder gives its lease up (the row goes); any other machine's give changes nothing. */
export function giveLead(row: Lead | null, machine: string): LeadEdit {
  if (!row || row.machine !== machine) return { row, changed: false };
  return { row: null, changed: true };
}
