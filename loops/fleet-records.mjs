// The records (RISA-794): the fleet's ranks and the user's ledger, two store files written
// from any configured checkout (`risa fleet rank`, `prefer`, …). Pure: the command reads
// the store and runs these on the tip's copy in one store write.
//
//   fleet-ranks.json:  { v: 1, seq, ranks: [{ id, project, topic, order, hold, lanes, why,
//                        cites, source, by: { machine, project, session }, at }] }
//   fleet-ledger.json: { v: 1, seq, prefs: [{ id, text, scope, at, by, droppedAt }] }
//
// A rank's `topic` null is a project row. One row per project and topic: a set replaces
// it and keeps its id. `lanes` only on a project row, `order` only on a topic row, `hold`
// on either, and at least one of the three. `source` is `user`, `opus` or `fable`; `why`
// is never empty; `cites` (a list, maybe empty) names ledger entries that exist. A model
// source never replaces or drops a `user` row. Setting `order` shifts that project's
// other ordered rows (the order is kept 1, 2, 3, … as risa-next-3's rank table kept it).
// A rank whose topic its project's digest no longer lists is closed (closedIn): listed
// with `(closed)`, skipped by the overlay. A pref's `scope` is a project's name or `all`;
// a dropped pref keeps its entry, with droppedAt set.

/** The ranks file's store name. */
export const RANKS_FILE = "fleet-ranks.json";
/** The ledger's store name. */
export const LEDGER_FILE = "fleet-ledger.json";
/** The files' format version. */
export const RECORDS_V = 1;
/** The sources a rank may name. */
export const SOURCES = ["user", "opus", "fable"];
/** The most lanes a project row may give: the dispatcher's highest --cap (dispatch.mjs MAX_CAP). */
export const MAX_LANES = 19;

/** A refused record, or a records file that can't be read: one line. */
export class FleetError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "FleetError";
  }
}

/**
 * @typedef {import("./fleet-asks.mjs").By} By
 * @typedef {{ id: string, project: string, topic: string | null, order: number | null,
 *   hold: boolean | null, lanes: number | null, why: string, cites: string[],
 *   source: "user" | "opus" | "fable", by: By, at: string }} Rank
 * @typedef {{ v: 1, seq: number, ranks: Rank[] }} Ranks
 * @typedef {{ id: string, text: string, scope: string, at: string, by: By,
 *   droppedAt: string | null }} Pref
 * @typedef {{ v: 1, seq: number, prefs: Pref[] }} Ledger
 * @typedef {Rank & { closed: boolean }} Marked
 */

const iso = (/** @type {number | undefined} */ now) => new Date(now ?? Date.now()).toISOString();

/** FILE's JSON object with `v` checked and LIST a list; null text is null. */
function parseFile(/** @type {string | null | undefined} */ text, /** @type {string} */ file, list) {
  if (text === null || text === undefined) return null;
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new FleetError(`${file}: not JSON (${e instanceof Error ? e.message : e})`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    throw new FleetError(`${file}: must hold one JSON object`);
  if (raw.v !== RECORDS_V)
    throw new FleetError(`${file}: version ${JSON.stringify(raw.v)}, and this release reads v: ${RECORDS_V}`);
  if (!Array.isArray(raw[list])) throw new FleetError(`${file}: its ${list} must be a list`);
  return raw;
}

/**
 * The ranks file's value; an absent file (null) is the empty one. Throws a FleetError
 * naming FILE when the text isn't one JSON object or carries another `v`.
 * @param {string | null | undefined} text @param {string} [file]
 * @returns {Ranks}
 */
export function parseRanks(text, file = RANKS_FILE) {
  const raw = parseFile(text, file, "ranks");
  if (!raw) return { v: RECORDS_V, seq: 0, ranks: [] };
  return { v: RECORDS_V, seq: Number(raw.seq) || 0, ranks: raw.ranks };
}

/** The ranks file's text. @param {Ranks} ranks */
export const renderRanks = (ranks) => `${JSON.stringify(ranks, null, 2)}\n`;

/**
 * The ledger's value; an absent file (null) is the empty one. Throws as parseRanks does.
 * @param {string | null | undefined} text @param {string} [file]
 * @returns {Ledger}
 */
export function parseLedger(text, file = LEDGER_FILE) {
  const raw = parseFile(text, file, "prefs");
  if (!raw) return { v: RECORDS_V, seq: 0, prefs: [] };
  return { v: RECORDS_V, seq: Number(raw.seq) || 0, prefs: raw.prefs };
}

/** The ledger's text. @param {Ledger} ledger */
export const renderLedger = (ledger) => `${JSON.stringify(ledger, null, 2)}\n`;

/** A rank's place: "bakery" or "bakery/bakery-2". */
export const placeOf = (/** @type {{ project: string, topic: string | null }} */ r) =>
  r.topic ? `${r.project}/${r.topic}` : r.project;

const isModel = (/** @type {string} */ source) => source !== "user";

function checkSource(/** @type {unknown} */ source) {
  if (typeof source !== "string" || !SOURCES.includes(source))
    throw new FleetError(
      `unknown source ${JSON.stringify(source ?? null)}: a rank's source is ${SOURCES.join(", ")}`,
    );
}

/** RANKS with PROJECT's ordered topic rows numbered 1, 2, 3, … in LIST's order. */
function renumber(/** @type {Rank[]} */ ranks, /** @type {Rank[]} */ list) {
  const at = new Map(list.map((r, i) => [r.id, i + 1]));
  return ranks.map((r) =>
    at.has(r.id) && r.order !== at.get(r.id) ? { ...r, order: at.get(r.id) ?? null } : r,
  );
}

/** PROJECT's ordered topic rows, by order. */
const orderedOf = (/** @type {Rank[]} */ ranks, /** @type {string} */ project) =>
  ranks
    .filter((r) => r.project === project && r.topic !== null && typeof r.order === "number")
    .sort((a, b) => /** @type {number} */ (a.order) - /** @type {number} */ (b.order));

/**
 * The PRD's refusal when PROJECT (and TOPIC) isn't a target the DIGESTS know: no digest
 * for the project, or no open row for the topic in it. Pure.
 * @param {Record<string, Record<string, any>>} digests @param {string} project
 * @param {string | null} topic
 */
export function checkTarget(digests, project, topic) {
  const d = digests[project];
  if (!d) {
    const known = Object.keys(digests).sort();
    throw new FleetError(
      `no digest for ${project} in the inbox store${known.length ? ` (known: ${known.join(", ")})` : ""}`,
    );
  }
  if (topic === null) return;
  const rows = /** @type {Record<string, any>[]} */ (d.rows ?? []);
  if (!rows.some((r) => r.topic === topic))
    throw new FleetError(
      `${project}'s digest lists no open row ${topic}${rows.length ? ` (it lists ${rows.map((r) => r.topic).join(", ")})` : " (it lists none)"}`,
    );
}

/**
 * RANKS with ROW set: a new row, or the project and topic's row replaced (its id kept).
 * Pure; the project and topic are checked against the digests by checkTarget first.
 * Throws a FleetError with one line for each refusal: lanes on a topic row (or outside 0
 * to MAX_LANES), order on a project row (or not a whole number from 1), none of order,
 * hold and lanes, an empty why, an unknown source, a cite naming no live ledger entry, a
 * model source over a `user` row.
 * @param {Ranks} ranks @param {Ledger} ledger
 * @param {{ project: string, topic?: string | null, order?: number | null, hold?: boolean | null,
 *   lanes?: number | null, why: string, cites?: string[], source: string, by: By, now?: number }} row
 * @returns {{ ranks: Ranks, rank: Rank, replaced: Rank | null }}
 */
export function setRank(ranks, ledger, row) {
  const { project, topic = null, order = null, hold = null, lanes = null, cites = [], source, by, now } = row;
  const place = placeOf({ project, topic });
  if (!project) throw new FleetError("a rank needs a project");
  if (topic !== null && lanes !== null)
    throw new FleetError(`${place}: lanes go on a project row (${project}), not a topic row`);
  if (topic === null && order !== null)
    throw new FleetError(`${place}: order goes on a topic row (${project}/<topic>), not a project row`);
  if (order === null && hold === null && lanes === null)
    throw new FleetError(`${place}: a rank sets at least one of order, hold and lanes`);
  if (order !== null && !(Number.isInteger(order) && order >= 1))
    throw new FleetError(`${place}: order is a whole number from 1, not ${order}`);
  if (lanes !== null && !(Number.isInteger(lanes) && lanes >= 0 && lanes <= MAX_LANES))
    throw new FleetError(`${place}: lanes is a whole number from 0 to ${MAX_LANES}, not ${lanes}`);
  const why = String(row.why ?? "").trim();
  if (!why) throw new FleetError(`${place}: a rank needs a why`);
  checkSource(source);
  for (const id of cites) {
    const p = ledger.prefs.find((e) => e.id === id);
    if (!p)
      throw new FleetError(
        `${place}: cites ${id}, and the ledger has no such entry${ledger.prefs.length ? ` (it has ${ledger.prefs.map((e) => e.id).join(", ")})` : ""}`,
      );
    if (p.droppedAt) throw new FleetError(`${place}: cites ${id}, dropped at ${p.droppedAt}`);
  }
  const old = ranks.ranks.find((r) => r.project === project && (r.topic ?? null) === topic) ?? null;
  if (old && old.source === "user" && isModel(source))
    throw new FleetError(
      `${old.id} (${place}) was set by the user: a ${source} write can't replace it (the user changes or drops it)`,
    );
  const seq = old ? ranks.seq : ranks.seq + 1;
  /** @type {Rank} */
  const rank = {
    id: old ? old.id : `r${seq}`,
    project,
    topic,
    order,
    hold,
    lanes,
    why,
    cites: [...cites],
    source: /** @type {Rank["source"]} */ (source),
    by,
    at: iso(now),
  };
  let list = old ? ranks.ranks.map((r) => (r === old ? rank : r)) : [...ranks.ranks, rank];
  if (topic !== null) {
    const others = orderedOf(list, project).filter((r) => r.id !== rank.id);
    if (order !== null) others.splice(Math.min(order - 1, others.length), 0, rank);
    list = renumber(list, others);
  }
  return {
    ranks: { v: RECORDS_V, seq, ranks: list },
    rank: /** @type {Rank} */ (list.find((r) => r.id === rank.id)),
    replaced: old,
  };
}

/**
 * RANKS without rank ID, the project's other ordered rows closed up. Pure. Refused: no
 * such rank, an unknown source, a model source dropping a `user` row.
 * @param {Ranks} ranks @param {string} id @param {string} source
 * @returns {{ ranks: Ranks, dropped: Rank }}
 */
export function dropRank(ranks, id, source) {
  checkSource(source);
  const old = ranks.ranks.find((r) => r.id === id);
  if (!old)
    throw new FleetError(
      `no rank ${id}${ranks.ranks.length ? ` (there are ${ranks.ranks.map((r) => r.id).join(", ")})` : " (there are none)"}`,
    );
  if (old.source === "user" && isModel(source))
    throw new FleetError(
      `${id} (${placeOf(old)}) was set by the user: a ${source} drop can't remove it (the user changes or drops it)`,
    );
  const rest = ranks.ranks.filter((r) => r !== old);
  return {
    ranks: { ...ranks, ranks: renumber(rest, orderedOf(rest, old.project)) },
    dropped: old,
  };
}

/**
 * PROJECT's rows: its project row first, then its ordered topic rows by order, then the
 * rest by when they were set. Pure.
 * @param {Ranks} ranks @param {string} project
 * @returns {Rank[]}
 */
export function ranksFor(ranks, project) {
  const mine = ranks.ranks.filter((r) => r.project === project);
  const key = (/** @type {Rank} */ r) => (r.topic === null ? 0 : typeof r.order === "number" ? 1 : 2);
  return [...mine].sort(
    (a, b) =>
      key(a) - key(b) ||
      (key(a) === 1 ? /** @type {number} */ (a.order) - /** @type {number} */ (b.order) : 0) ||
      String(a.at).localeCompare(String(b.at)),
  );
}

/**
 * Every rank, each marked `closed` when its project's digest is there and lists no open
 * row for its topic (a project row, or a project with no digest read, is never closed).
 * Pure.
 * @param {Ranks} ranks @param {Record<string, Record<string, any>>} digests
 * @returns {Marked[]}
 */
export function closedIn(ranks, digests) {
  return ranks.ranks.map((r) => {
    const d = digests[r.project];
    const closed =
      r.topic !== null &&
      Boolean(d) &&
      !(d.rows ?? []).some((/** @type {any} */ row) => row.topic === r.topic);
    return { ...r, closed };
  });
}

/**
 * **Decided for you:** every live rank a model set, newest first, each with the ledger
 * entries it cites (an entry no longer there is left out). Pure.
 * @param {Ranks} ranks @param {Ledger} ledger @param {Record<string, Record<string, any>>} digests
 * @returns {{ rank: Marked, cites: Pref[] }[]}
 */
export function decidedForYou(ranks, ledger, digests) {
  return closedIn(ranks, digests)
    .filter((r) => !r.closed && isModel(r.source))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .map((rank) => ({
      rank,
      cites: (rank.cites ?? [])
        .map((id) => ledger.prefs.find((p) => p.id === id))
        .filter((p) => p !== undefined),
    }));
}

/**
 * LEDGER with the user's words added, verbatim: `p<n>`, scope a project's name or `all`.
 * Pure. Refused: empty words.
 * @param {Ledger} ledger @param {{ text: string, scope?: string | null, by: By, now?: number }} pref
 * @returns {{ ledger: Ledger, pref: Pref }}
 */
export function addPref(ledger, { text, scope = null, by, now }) {
  if (!String(text ?? "").trim()) throw new FleetError("a preference needs the user's words");
  const seq = ledger.seq + 1;
  /** @type {Pref} */
  const pref = { id: `p${seq}`, text, scope: scope || "all", at: iso(now), by, droppedAt: null };
  return { ledger: { v: RECORDS_V, seq, prefs: [...ledger.prefs, pref] }, pref };
}

/**
 * LEDGER with entry ID marked dropped (its entry kept). Pure. Refused: no such entry, or
 * one already dropped.
 * @param {Ledger} ledger @param {string} id @param {number} [now]
 * @returns {{ ledger: Ledger, pref: Pref }}
 */
export function dropPref(ledger, id, now) {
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
export const settingsOf = (/** @type {Rank} */ r) =>
  [
    ...(typeof r.order === "number" ? [`order ${r.order}`] : []),
    ...(r.hold === true ? ["hold"] : r.hold === false ? ["no hold"] : []),
    ...(typeof r.lanes === "number" ? [`lanes ${r.lanes}`] : []),
  ].join(", ");
