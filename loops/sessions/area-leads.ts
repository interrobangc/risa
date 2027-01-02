// The open leads of areas (RISA-1427): the only reader and writer of the hub's `area-lead` records. A lead is a
// backlog-kind session that owns one area for the user; it is open from just before its first start until it is
// closed for good, however often its session stops meanwhile (dispatch's step-area-leads.ts brings it back).
// No kin of the machine that leads a project (`risa lead`, the hub's `leads`).
//
//   openLeads(project)                 the project's open leads, by area
//   putLead(lead)                      its row, over none or over its own request's; false: another lead's is there
//   markChartered(lead, given, now)    its charter okayed: the row as it is now; null: it changed since LEAD was read
//   hasCharter(lead)                   whether LEAD's charter is the open lead's still, read now
//   markTold(lead, reader)             READER has LEAD's charter
//   closeLead(project, area)           whether there was one; given REQUEST, only that request's
//   leadNotes(project, area)           the names of its two research notes
//
// Each row is keyed `<project>/<area>`, its `at` the time of its last change, which a change is compared with. A down
// hub throws HubDown: nothing stands in for the list, as a guess would open a closed lead or refuse an open one.
import { loadConfig, storeNameOf } from "../config/config.ts";
import { deleteHubRecord, listHubRecords, putHubRecord } from "../store/hub-kinds.ts";
import type { HubKindOpts } from "../store/hub-kinds.ts";

const KIND = "area-lead";

export type AreaLead = {
  project: string;
  area: string;
  /** Its session, `lead-<area>`. */
  session: string;
  model: string;
  /** Its reasoning effort; none: its program's usual one. */
  effort?: string;
  /** The one machine that opens it, whichever leads the project; none: the one that leads. */
  here?: string;
  /** The session request it was opened by. */
  request: string;
  openedAt: string;
  /** When the user last okayed its charter; null: not yet. */
  charteredAt: string | null;
  /** How often its charter's text has changed. */
  revision: number;
  /** The hash of that text. */
  charterHash: string | null;
  /** The user's words of their yes to it. */
  charterWords: string | null;
  /** Who has been told of that text. */
  told: string[];
  /** When the row last changed. */
  at: string;
};

const keyOf = (project: string, area: string) => `${project}/${area}`;

/** This project's name on the hub. */
export const leadsProject = (env: NodeJS.ProcessEnv = process.env): string =>
  storeNameOf(loadConfig({ env }).config);

/** PROJECT's open leads, by area. A row that can't be read throws, naming it. */
export function openLeads(project: string, opts: HubKindOpts = {}): AreaLead[] {
  const prefix = keyOf(project, "");
  return listHubRecords({ kind: KIND, ...opts })
    .filter(({ key }) => key.startsWith(prefix))
    .map(({ key, record }) => {
      if (typeof record?.session !== "string" || typeof record.at !== "string")
        throw new Error(`the hub's row of the lead ${key} can't be read: ${JSON.stringify(record)}`);
      return record as AreaLead;
    });
}

/** PROJECT's open lead of AREA, or null. */
export const leadOf = (project: string, area: string, opts: HubKindOpts = {}): AreaLead | null =>
  openLeads(project, opts).find((l) => l.area === area) ?? null;

/** Opens LEAD: its row put where there is none. Whether it is open: its own request's row, from an earlier start, is kept. */
export function putLead(
  {
    project,
    area,
    request,
    openedAt,
    ...lead
  }: Omit<AreaLead, "at" | "charteredAt" | "revision" | "charterHash" | "charterWords" | "told">,
  opts: HubKindOpts = {},
): boolean {
  const record: AreaLead = {
    ...{ project, area, ...lead, request, openedAt, at: openedAt },
    ...{ charteredAt: null, revision: 0, charterHash: null, charterWords: null, told: [] },
  };
  const put = putHubRecord({
    kind: KIND,
    key: keyOf(project, area),
    record,
    at: openedAt,
    ifAt: null,
    ...opts,
  });
  return put.written || leadOf(project, area, opts)?.request === request;
}

/** CHANGE made to LEAD's row at NOW; the row as it is now, or null: it is another than LEAD, or gone. */
function changed(lead: AreaLead, change: Partial<AreaLead>, now: number, opts: HubKindOpts): AreaLead | null {
  // Never the time it is compared with, even within one millisecond.
  const at = new Date(Math.max(now, Date.parse(lead.at) + 1)).toISOString();
  const next = { ...lead, ...change, at };
  const key = keyOf(lead.project, lead.area);
  return putHubRecord({ kind: KIND, key, record: next, at, ifAt: lead.at, ...opts }).written ? next : null;
}

/**
 * LEAD's charter, whose text hashes to HASH, okayed at NOW with WORDS. Its revision goes up only with another text: the
 * same one said again keeps its day, its words and who was told. Null: the row is another than LEAD, or gone.
 */
export function markChartered(
  lead: AreaLead,
  { hash, words }: { hash: string; words: string },
  now: number,
  opts: HubKindOpts = {},
): AreaLead | null {
  if (lead.charterHash === hash) return hasCharter(lead, opts) ? lead : null;
  const charter = { charterHash: hash, charterWords: words, revision: lead.revision + 1, told: [] };
  return changed(lead, { ...charter, charteredAt: new Date(now).toISOString() }, now, opts);
}

const sameCharter = (a: AreaLead | null, b: AreaLead) =>
  a?.request === b.request && a.revision === b.revision && a.charterHash === b.charterHash;

/** Whether LEAD is open still and its charter is the one LEAD was read with. */
export const hasCharter = (lead: AreaLead, opts: HubKindOpts = {}): boolean =>
  sameCharter(leadOf(lead.project, lead.area, opts), lead);

/** Notes that READER has LEAD's charter; nothing where the row has another by now. */
export function markTold(lead: AreaLead, reader: string, opts: HubKindOpts = {}): void {
  for (let tries = 0; tries < 10; tries++) {
    const row = leadOf(lead.project, lead.area, opts);
    if (!row || !sameCharter(row, lead) || row.told.includes(reader)) return;
    if (changed(row, { told: [...row.told, reader] }, Date.now(), opts)) return;
  }
  throw new Error(`that ${reader} was told couldn't be noted: the lead's row kept changing`);
}

/** Closes PROJECT's lead of AREA, given REQUEST only the one it opened. Whether there was one. */
export function closeLead(
  project: string,
  area: string,
  { request, ...opts }: HubKindOpts & { request?: string } = {},
): boolean {
  for (let tries = 0; tries < 10; tries++) {
    const lead = leadOf(project, area, opts);
    if (!lead || (request !== undefined && lead.request !== request)) return false;
    // Only the row as read: one changed or opened anew meanwhile is judged again.
    const { deleted } = deleteHubRecord({ kind: KIND, key: keyOf(project, area), ifAt: lead.at, ...opts });
    if (deleted !== null) return true;
  }
  throw new Error(`the row of the lead ${keyOf(project, area)} kept changing as it was closed: try again`);
}

/**
 * The research notes of PROJECT's lead of AREA: its charter, and the running record of the area. An area never holds
 * `--`, so no two projects or areas share one.
 */
export const leadNotes = (project: string, area: string) => ({
  charter: `lead-charter-${project}--${area}`,
  record: `lead-record-${project}--${area}`,
});
