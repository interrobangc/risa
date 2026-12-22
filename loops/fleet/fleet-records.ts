// The fleet's records (RISA-794): the user's ledger, a store file written from any configured checkout
// (`risa fleet prefer`), and what fleet asks of a rank before it is set. The rank records themselves
// are the backlog's (backlog/ranks.ts, through its door). Pure: the command reads the store and runs
// these on the tip's copy in one store write.
//
//   fleet-ledger.json: { v: 1, seq, prefs: [{ id, text, scope, at, by, droppedAt }] }
//
// A pref's `scope` is a project's name or `all`; a dropped pref keeps its entry, with droppedAt set.

import { closedRanks, placeOf } from "../../backlog/door.ts";
import { parseListFile } from "../shared/list-file.ts";
import type { MarkedRank, NewRank, Rank, Ranks } from "../../backlog/door.ts";
import type { By } from "./fleet-asks.ts";

/** The ledger's store name. */
export const LEDGER_FILE = "fleet-ledger.json";
/** The files' format version. */
export const RECORDS_V = 1;
/** The sources a budget may name. */
export const SOURCES = ["user", "opus", "fable"];
/** The most lanes a project row may give: the dispatcher's highest --cap (dispatch.mjs MAX_CAP). */
export const MAX_LANES = 19;

/** A refused record, or a records file that can't be read: one line. */
export class FleetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FleetError";
  }
}

export type Pref = { id: string; text: string; scope: string; at: string; by: By; droppedAt: string | null };
export type Ledger = { v: 1; seq: number; prefs: Pref[] };
type Digests = Record<string, Record<string, any>>;

const iso = (now: number | undefined) => new Date(now ?? Date.now()).toISOString();

/** The ledger's value; an absent file (null) is the empty one. A bad file is refused, naming FILE. */
export function parseLedger(text: string | null | undefined, file: string = LEDGER_FILE): Ledger {
  const raw = parseListFile(text, {
    file,
    v: RECORDS_V,
    list: "prefs",
    refuse: (why) => new FleetError(why),
  });
  if (!raw) return { v: RECORDS_V, seq: 0, prefs: [] };
  return { v: RECORDS_V, seq: Number(raw.seq) || 0, prefs: raw.prefs };
}

/** The ledger's text. */
export const renderLedger = (ledger: Ledger) => `${JSON.stringify(ledger, null, 2)}\n`;

/**
 * The PRD's refusal when PROJECT (and TOPIC) isn't a target the DIGESTS know: no digest
 * for the project, or no open row for the topic in it. Pure.
 */
export function checkTarget(digests: Digests, project: string, topic: string | null) {
  const d = digests[project];
  if (!d) {
    const known = Object.keys(digests).sort();
    throw new FleetError(
      `no digest for ${project} in the inbox store${known.length ? ` (known: ${known.join(", ")})` : ""}`,
    );
  }
  if (topic === null) return;
  const rows = (d.rows ?? []) as Record<string, any>[];
  if (!rows.some((r) => r.topic === topic))
    throw new FleetError(
      `${project}'s digest lists no open row ${topic}${rows.length ? ` (it lists ${rows.map((r) => r.topic).join(", ")})` : " (it lists none)"}`,
    );
}

/** Refuses ROW's lanes outside 0 to MAX_LANES, on a project row (the backlog refuses the rest). Pure. */
export function checkLanes({ project, topic = null, order = null, lanes = null }: NewRank) {
  if (topic !== null || order !== null || lanes === null) return;
  if (!(Number.isInteger(lanes) && lanes >= 0 && lanes <= MAX_LANES))
    throw new FleetError(
      `${placeOf({ project, topic })}: lanes is a whole number from 0 to ${MAX_LANES}, not ${lanes}`,
    );
}

/** Refuses a cite of ROW's that names no live entry of LEDGER. Pure. */
export function checkCites(ledger: Ledger, { project, topic = null, cites = [] }: NewRank) {
  const place = placeOf({ project, topic });
  for (const id of cites) {
    const p = ledger.prefs.find((e) => e.id === id);
    if (!p)
      throw new FleetError(
        `${place}: cites ${id}, and the ledger has no such entry${ledger.prefs.length ? ` (it has ${ledger.prefs.map((e) => e.id).join(", ")})` : ""}`,
      );
    if (p.droppedAt) throw new FleetError(`${place}: cites ${id}, dropped at ${p.droppedAt}`);
  }
}

/** Every rank, marked `closed` when its project's digest is there and lists no open row for its topic. Pure. */
export const closedIn = (ranks: Ranks, digests: Digests): MarkedRank[] =>
  closedRanks(
    ranks,
    Object.fromEntries(
      Object.entries(digests)
        .filter(([, d]) => Boolean(d))
        .map(([project, d]) => [project, ((d.rows ?? []) as { topic: string }[]).map((r) => r.topic)]),
    ),
  );

/**
 * **Decided for you:** every live rank a model set, newest first, each with the ledger
 * entries it cites (an entry no longer there is left out). Pure.
 */
export function decidedForYou(
  ranks: Ranks,
  ledger: Ledger,
  digests: Digests,
): { rank: MarkedRank; cites: Pref[] }[] {
  return closedIn(ranks, digests)
    .filter((r) => !r.closed && r.source !== "user")
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .map((rank) => ({
      rank,
      cites: (rank.cites ?? [])
        .map((id) => ledger.prefs.find((p) => p.id === id))
        .filter((p): p is Pref => p !== undefined),
    }));
}

/**
 * LEDGER with the user's words added, verbatim: `p<n>`, scope a project's name or `all`.
 * Pure. Refused: empty words.
 */
export function addPref(
  ledger: Ledger,
  { text, scope = null, by, now }: { text: string; scope?: string | null; by: By; now?: number },
): { ledger: Ledger; pref: Pref } {
  if (!String(text ?? "").trim()) throw new FleetError("a preference needs the user's words");
  const seq = ledger.seq + 1;
  const pref: Pref = { id: `p${seq}`, text, scope: scope || "all", at: iso(now), by, droppedAt: null };
  return { ledger: { v: RECORDS_V, seq, prefs: [...ledger.prefs, pref] }, pref };
}

/**
 * LEDGER with entry ID marked dropped (its entry kept). Pure. Refused: no such entry, or
 * one already dropped.
 */
export function dropPref(ledger: Ledger, id: string, now?: number): { ledger: Ledger; pref: Pref } {
  const old = ledger.prefs.find((p) => p.id === id);
  if (!old)
    throw new FleetError(
      `no preference ${id}${ledger.prefs.length ? ` (there are ${ledger.prefs.map((p) => p.id).join(", ")})` : " (there are none)"}`,
    );
  if (old.droppedAt) throw new FleetError(`${id} was dropped already, at ${old.droppedAt}`);
  const pref = { ...old, droppedAt: iso(now) };
  return { ledger: { ...ledger, prefs: ledger.prefs.map((p) => (p === old ? pref : p)) }, pref };
}

/** A rank's settings: "order 1, hold, lanes 2". */
export const settingsOf = (r: Rank) =>
  [
    ...(typeof r.order === "number" ? [`order ${r.order}`] : []),
    ...(r.hold === true ? ["hold"] : r.hold === false ? ["no hold"] : []),
    ...(typeof r.lanes === "number" ? [`lanes ${r.lanes}`] : []),
  ].join(", ");
