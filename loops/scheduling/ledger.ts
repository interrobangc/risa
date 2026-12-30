// The ledger of the user's words (RISA-794): a store file written from any configured checkout
// (`risa fleet prefer`), and what the ranks' and budgets' records share. What a rank is checked against is
// in rank-checks.ts, and the rank records themselves are the backlog's (backlog/ranks.ts). It imports the
// base alone: it loads with the door, and where no backlog/ is beside loops/. Pure: the command reads the
// store and runs these on the tip's copy in one store write.
//
//   fleet-ledger.json: { v: 1, seq, prefs: [{ id, text, scope, at, by, droppedAt, pastRounds? }] }
//
// A pref's `scope` is a project's name or `all`; a dropped pref keeps its entry, with droppedAt set. `pastRounds`,
// true or absent: the entry is an order that work past its review rounds may land on (RISA-5766).

import { ledgerId } from "../shared/ledger-id.ts";
import { parseListFile } from "../shared/list-file.ts";
import type { By } from "../shared/written-by.ts";

/** The ledger's store name. */
export const LEDGER_FILE = "fleet-ledger.json";
/** The files' format version. */
export const RECORDS_V = 1;
/** The sources a budget may name. */
export const SOURCES = ["user", "opus", "fable"];

/** A refused record, or a records file that can't be read: one line. */
export class FleetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FleetError";
  }
}

export type Pref = {
  id: string;
  text: string;
  scope: string;
  at: string;
  by: By;
  droppedAt: string | null;
  pastRounds?: true;
};
export type Ledger = { v: 1; seq: number; prefs: Pref[] };
export type Digests = Record<string, Record<string, any>>;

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
      `no digest for ${project} on the hub${known.length ? ` (known: ${known.join(", ")})` : ""}`,
    );
  }
  if (topic === null) return;
  const rows = (d.rows ?? []) as Record<string, any>[];
  if (!rows.some((r) => r.topic === topic))
    throw new FleetError(
      `${project}'s digest lists no open row ${topic}${rows.length ? ` (it lists ${rows.map((r) => r.topic).join(", ")})` : " (it lists none)"}`,
    );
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
  const pref: Pref = { id: ledgerId(seq), text, scope: scope || "all", at: iso(now), by, droppedAt: null };
  return { ledger: { v: RECORDS_V, seq, prefs: [...ledger.prefs, pref] }, pref };
}

/** LEDGER with its live entry ID as CHANGE makes it. Refused: no such entry, or one dropped. */
function changePref(ledger: Ledger, id: string, change: Partial<Pref>): { ledger: Ledger; pref: Pref } {
  const old = ledger.prefs.find((p) => p.id === id);
  if (!old)
    throw new FleetError(
      `no preference ${id}${ledger.prefs.length ? ` (there are ${ledger.prefs.map((p) => p.id).join(", ")})` : " (there are none)"}`,
    );
  if (old.droppedAt) throw new FleetError(`${id} was dropped already, at ${old.droppedAt}`);
  const pref = { ...old, ...change };
  return { ledger: { ...ledger, prefs: ledger.prefs.map((p) => (p === old ? pref : p)) }, pref };
}

/**
 * LEDGER with entry ID marked dropped (its entry kept). Pure. Refused: no such entry, or
 * one already dropped.
 */
export const dropPref = (ledger: Ledger, id: string, now?: number) =>
  changePref(ledger, id, { droppedAt: iso(now) });

/** LEDGER with entry ID marked as an order that work past its review rounds may land on. Pure. Refused as dropPref. */
export const markPastRounds = (ledger: Ledger, id: string) => changePref(ledger, id, { pastRounds: true });
