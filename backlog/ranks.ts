// The rank records (RISA-794): the order, holds and lane counts set across the fleet's projects, one
// file in the private store. Pure: the caller reads the store and runs these on its copy.
//
//   fleet-ranks.json:  { v: 1, seq, ranks: [{ id, project, topic, order, hold, lanes, why,
//                        cites, source, by: { machine, project, session }, at }] }
//
// A rank's `topic` null is a project row. One row per project and topic: a set replaces it and keeps
// its id. `lanes` only on a project row, `order` only on a topic row, `hold` on either, and at least
// one of the three. `source` is `user`, `opus` or `fable`; `why` is never empty; `cites` is a list,
// maybe empty. A model source never replaces or drops a `user` row. Setting `order` shifts that
// project's other ordered rows (the order is kept 1, 2, 3, …). A rank whose topic is no longer open
// in its project is closed (closedRanks).
//
// `lanes` is a number kept and never read here: its caller checks its range (PAGE.md), as it checks
// that what `cites` names exists.
import { BacklogError } from "./items.ts";
import { parseListFile } from "../loops/shared/list-file.ts";

/** The ranks file's store name. */
export const RANKS_FILE = "fleet-ranks.json";
/** The file's format version. */
const RANKS_V = 1;
/** The sources a rank may name. */
const SOURCES = ["user", "opus", "fable"];

/** Who set a rank: the machine, the project it ran in and the session. */
export type RankBy = {
  machine: string | null;
  project: string | null;
  session: string | null;
  role?: string | null;
};

export type Rank = {
  id: string;
  project: string;
  topic: string | null;
  order: number | null;
  hold: boolean | null;
  lanes: number | null;
  why: string;
  cites: string[];
  source: "user" | "opus" | "fable";
  by: RankBy;
  at: string;
};
export type Ranks = { v: 1; seq: number; ranks: Rank[] };

const iso = (now: number | undefined) => new Date(now ?? Date.now()).toISOString();

/**
 * The ranks file's value; an absent file (null) is the empty one. Throws a BacklogError
 * naming FILE when the text isn't one JSON object or carries another `v`.
 */
export function parseRanks(text: string | null | undefined, file: string = RANKS_FILE): Ranks {
  const raw = parseListFile(text, {
    file,
    v: RANKS_V,
    list: "ranks",
    refuse: (why) => new BacklogError(why),
  });
  if (!raw) return { v: RANKS_V, seq: 0, ranks: [] };
  return { v: RANKS_V, seq: Number(raw.seq) || 0, ranks: raw.ranks };
}

/** The ranks file's text. */
export const renderRanks = (ranks: Ranks) => `${JSON.stringify(ranks, null, 2)}\n`;

/** A rank's place: "bakery" or "bakery/bakery-2". */
export const placeOf = (r: { project: string; topic: string | null }) =>
  r.topic ? `${r.project}/${r.topic}` : r.project;

const isModel = (source: string) => source !== "user";

function checkSource(source: unknown) {
  if (typeof source !== "string" || !SOURCES.includes(source))
    throw new BacklogError(
      `unknown source ${JSON.stringify(source ?? null)}: a rank's source is ${SOURCES.join(", ")}`,
    );
}

/** RANKS with PROJECT's ordered topic rows numbered 1, 2, 3, … in LIST's order. */
function renumber(ranks: Rank[], list: Rank[]) {
  const at = new Map(list.map((r, i) => [r.id, i + 1]));
  return ranks.map((r) =>
    at.has(r.id) && r.order !== at.get(r.id) ? { ...r, order: at.get(r.id) ?? null } : r,
  );
}

/** PROJECT's ordered topic rows, by order. */
const orderedOf = (ranks: Rank[], project: string) =>
  ranks
    .filter((r) => r.project === project && r.topic !== null && typeof r.order === "number")
    .sort((a, b) => (a.order as number) - (b.order as number));

/** A rank to set, as its caller gives it. */
export interface NewRank {
  project: string;
  topic?: string | null;
  order?: number | null;
  hold?: boolean | null;
  lanes?: number | null;
  why: string;
  cites?: string[];
  source: string;
}

/**
 * Refuses ROW, one line each: lanes on a topic row, order on a project row (or not a whole number
 * from 1), none of order, hold and lanes, an empty why, an unknown source. setRank checks it too; a
 * caller with checks of its own on a sound row runs this before them.
 */
export function checkRank(row: NewRank): void {
  const { project, topic = null, order = null, hold = null, lanes = null, source } = row;
  const place = placeOf({ project, topic });
  if (!project) throw new BacklogError("a rank needs a project");
  if (topic !== null && lanes !== null)
    throw new BacklogError(`${place}: lanes go on a project row (${project}), not a topic row`);
  if (topic === null && order !== null)
    throw new BacklogError(`${place}: order goes on a topic row (${project}/<topic>), not a project row`);
  if (order === null && hold === null && lanes === null)
    throw new BacklogError(`${place}: a rank sets at least one of order, hold and lanes`);
  if (order !== null && !(Number.isInteger(order) && order >= 1))
    throw new BacklogError(`${place}: order is a whole number from 1, not ${order}`);
  if (!String(row.why ?? "").trim()) throw new BacklogError(`${place}: a rank needs a why`);
  checkSource(source);
}

/**
 * RANKS with ROW set: a new row, or the project and topic's row replaced (its id kept). Refused: what
 * checkRank refuses, and a model source over a `user` row. That the project and topic exist, what it
 * cites and how many lanes there are is its caller's to check.
 */
export function setRank(
  ranks: Ranks,
  row: NewRank & { by: RankBy; now?: number },
): { ranks: Ranks; rank: Rank; replaced: Rank | null } {
  checkRank(row);
  const { project, topic = null, order = null, hold = null, lanes = null, cites = [], source, by, now } = row;
  const place = placeOf({ project, topic });
  const old = ranks.ranks.find((r) => r.project === project && (r.topic ?? null) === topic) ?? null;
  if (old && old.source === "user" && isModel(source))
    throw new BacklogError(
      `${old.id} (${place}) was set by the user: a ${source} write can't replace it (the user changes or drops it)`,
    );
  const seq = old ? ranks.seq : ranks.seq + 1;
  const rank: Rank = {
    id: old ? old.id : `r${seq}`,
    project,
    topic,
    order,
    hold,
    lanes,
    why: String(row.why).trim(),
    cites: [...cites],
    source: source as Rank["source"],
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
    ranks: { v: RANKS_V, seq, ranks: list },
    rank: list.find((r) => r.id === rank.id) as Rank,
    replaced: old,
  };
}

/**
 * RANKS without rank ID, the project's other ordered rows closed up. Pure. Refused: no
 * such rank, an unknown source, a model source dropping a `user` row.
 */
export function dropRank(ranks: Ranks, id: string, source: string): { ranks: Ranks; dropped: Rank } {
  checkSource(source);
  const old = ranks.ranks.find((r) => r.id === id);
  if (!old)
    throw new BacklogError(
      `no rank ${id}${ranks.ranks.length ? ` (there are ${ranks.ranks.map((r) => r.id).join(", ")})` : " (there are none)"}`,
    );
  if (old.source === "user" && isModel(source))
    throw new BacklogError(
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
 */
export function ranksFor(ranks: Ranks, project: string): Rank[] {
  const mine = ranks.ranks.filter((r) => r.project === project);
  const key = (r: Rank) => (r.topic === null ? 0 : typeof r.order === "number" ? 1 : 2);
  return [...mine].sort(
    (a, b) =>
      key(a) - key(b) ||
      (key(a) === 1 ? (a.order as number) - (b.order as number) : 0) ||
      String(a.at).localeCompare(String(b.at)),
  );
}

/** A rank, and whether its topic is no longer open. */
export type Marked = Rank & { closed: boolean };

/**
 * Every rank, each marked `closed` when OPEN lists its project and not its topic (a project row, or
 * a project OPEN doesn't have, is never closed). OPEN: the open topics by project.
 */
export const closedRanks = (ranks: Ranks, open: Record<string, string[]>): Marked[] =>
  ranks.ranks.map((r) => ({
    ...r,
    closed: r.topic !== null && Object.hasOwn(open, r.project) && !open[r.project]?.includes(r.topic),
  }));
