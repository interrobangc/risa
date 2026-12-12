// The landing queue's rules (landing-queue): pure edits on one project's list of entries and
// a clock, as loops/fleet/fleet-claims.mjs is for claims. The hub's landing.edit and landing.list
// (loops/store/hub-ops.mjs) lock, load, run them and write what changed; nothing here touches
// the hub.
//
// An entry: { id, project, branch, kind: "land" | "ship", machine, session, hot,
// hotBy: "user" | "coordinator" | null, enqueuedAt, renewedAt, headAt, mergingAt, notedAt },
// times as ISO strings (null when unset). A new entry has no id (null) until the hub
// inserts it; the id is the order of arrival and the entry's fence: every later edit names
// it, and one that is gone is never revived.
//
// - order(entries): an entry with mergingAt first; then the hot ones; then the rest. Within
//   a group, by enqueuedAt, then id (a new entry, with no id, last of its time). The first
//   is the head.
// - sweep(entries, now, { cap }): drops each entry not renewed for LEASE_MS (`expired`), then
//   sets headAt on the entry now first and clears it on the others. A renewed head is never
//   dropped for the cap. Answers { entries, dropped, notes }: dropped [{ entry, why }];
//   notes [{ entry, why }] for the coordinator: an entry that expired while merging
//   (`expired`), a head longer than CAP as head without mergingAt (`kept`, again each CAP
//   while it stays), a head past the cap while merging (`merging`, once). The last two
//   stamp the head's notedAt.
// - The edits, each (entries, args, now) → { entries, result }, never changing their input
//   and re-stamping the head as the sweep does:
//   join({ project, branch, kind?, machine, session?, hot?, hotBy? }) adds an entry
//     (hot: among the hot ones, ahead of a head that has not begun its merge); the same
//     branch again from the same machine gets its entry back, renewed; from another machine
//     it is refused, naming the holder. Result { id, place } (id null for a new entry) or
//     { refused, holder }. A kept place (RISA-2274; land-queue-wait.ts keepPlace): with
//     since (the enqueuedAt of an entry that left the head on a conflict) and keptUntil,
//     both ISO, since before NOW and NOW not past keptUntil, the new entry's enqueuedAt is
//     since, but never before the earliest entry not hot (the head, or the head a hot
//     entry passed, which stays next): it stands behind that one and ahead of the entries
//     that joined after it first did; otherwise both are ignored and it joins at the back.
//   renew({ id }) stamps renewedAt: { id, place } (0 is the head), or { gone: true }.
//   commit({ id }) by the head stamps mergingAt, clearing notedAt when the merge starts:
//     { id, place: 0 }; anyone else, or an id that is gone, is refused: { refused } (with gone: true for a gone id).
//   leave({ id }) removes the entry: { left: true }, or { left: false } when it was gone.
// - noteText({ entry, why, next, max }): the coordinator's line, cut to MAX characters.

/** An entry not renewed this long is dropped. */
export const LEASE_MS = 120_000;
/** The default cap on a head's hold of main, past which the coordinator hears of it. */
export const CAP_MINUTES = 30;
/** The entry kinds. */
export const KINDS = ["land", "ship"];
/** Who may send an entry to the front. */
export const HOT_BY = ["user", "coordinator"];
/** The default time a landing that left the head on a conflict keeps its place. */
export const KEEP_MINUTES = 60;

/** How long a kept place lasts: RISA_LAND_QUEUE_KEEP minutes, else KEEP_MINUTES. */
export function keepMs(env = process.env) {
  const m = Number(env.RISA_LAND_QUEUE_KEEP);
  return (env.RISA_LAND_QUEUE_KEEP && Number.isFinite(m) && m > 0 ? m : KEEP_MINUTES) * 60_000;
}

/** How long a head may hold main unremarked: RISA_LAND_QUEUE_CAP minutes, else CAP_MINUTES. */
export function capMs(env = process.env) {
  const m = Number(env.RISA_LAND_QUEUE_CAP);
  return (env.RISA_LAND_QUEUE_CAP && Number.isFinite(m) && m > 0 ? m : CAP_MINUTES) * 60_000;
}

/** One entry of the queue (the header's fields). */
export type QueueEntry = {
  id: number | string | null;
  project: string;
  branch: string;
  kind: string;
  machine: string;
  session: string | null;
  hot: boolean;
  hotBy: string | null;
  enqueuedAt: string;
  renewedAt: string;
  headAt: string | null;
  mergingAt: string | null;
  notedAt: string | null;
};

/** An edit's arguments, as the caller gave them (join's, or an id). */
export type QueueArgs = {
  project?: string;
  branch?: string;
  kind?: string;
  machine?: string;
  session?: string | null;
  hot?: boolean;
  hotBy?: string | null;
  since?: string;
  keptUntil?: string;
  id?: number | string | null;
};

/** What an edit answers: the fields each one sets (the header's). */
export type QueueResult = {
  id?: number | string | null;
  place?: number;
  refused?: string;
  holder?: QueueEntry;
  gone?: boolean;
  left?: boolean;
};

/** One edit of the queue. */
export type QueueEdit = (
  entries: QueueEntry[],
  args: QueueArgs | undefined,
  now: Now,
) => { entries: QueueEntry[]; result: QueueResult };

/** A clock reading. */
type Now = number | string | Date;

/** A queue edit's arguments that can't be read. */
export class QueueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QueueError";
  }
}

const ms = (now: Now) => {
  const t = typeof now === "number" ? now : Date.parse(now instanceof Date ? now.toISOString() : now);
  if (Number.isNaN(t)) throw new QueueError(`not a time: ${now}`);
  return t;
};
const isoOf = (t: number) => new Date(t).toISOString();
const idKey = (e: QueueEntry) => (e.id == null ? Infinity : Number(e.id));
const group = (e: QueueEntry) => (e.mergingAt ? 0 : e.hot ? 1 : 2);
const timeKey = (e: QueueEntry) => {
  const t = Date.parse(e.enqueuedAt);
  return Number.isNaN(t) ? Infinity : t;
};

/** The entries in queue order; the first is the head. */
export const order = (entries: QueueEntry[]) =>
  [...entries].sort((a, b) => group(a) - group(b) || timeKey(a) - timeKey(b) || idKey(a) - idKey(b));

/** Stamp headAt on the first of ORDERED (when unset) and clear it on the others. */
function heads(ordered: QueueEntry[], stamp: string): QueueEntry[] {
  return ordered.map((e, i) => {
    if (i === 0) return e.headAt ? e : { ...e, headAt: stamp };
    return e.headAt ? { ...e, headAt: null } : e;
  });
}

/**
 * Drop the expired entries; stamp the head; note one past the cap.
 */
export function sweep(entries: QueueEntry[], now: Now, { cap = capMs() }: { cap?: number } = {}) {
  const t = ms(now);
  const stamp = isoOf(t);
  const dropped = [];
  const notes = [];
  let live: QueueEntry[] = [];
  for (const e of order(entries)) {
    if (t - ms(e.renewedAt) > LEASE_MS) {
      dropped.push({ entry: e, why: "expired" });
      if (e.mergingAt) notes.push({ entry: e, why: "expired" });
    } else live.push(e);
  }
  live = heads(live, stamp);
  const head = live[0];
  if (head && t - ms(head.headAt!) > cap) {
    // A merging head is noted once; one that has not begun, again each cap interval.
    const due = !head.notedAt || (!head.mergingAt && t - ms(head.notedAt) >= cap);
    if (due) {
      live[0] = { ...head, notedAt: stamp };
      notes.push({ entry: live[0], why: head.mergingAt ? "merging" : "kept" });
    }
  }
  return { entries: live, dropped, notes };
}

const text = (v: unknown, name: string, edit: string) => {
  if (typeof v !== "string" || !v) throw new QueueError(`${edit}: no ${name}`);
  return v;
};

/** ENTRIES ordered, the head stamped, and ENTRY's place in them (-1 when absent). */
function settle(entries: QueueEntry[], entry: QueueEntry | null, stamp: string) {
  const ordered = order(entries);
  return { entries: heads(ordered, stamp), place: entry ? ordered.indexOf(entry) : -1 };
}

const holderName = (e: QueueEntry) => `${e.machine}${e.session ? ` (${e.session})` : ""}`;

/** Add an entry, or give back the one this machine has for the branch. */
export function join(entries: QueueEntry[], args: QueueArgs | undefined, now: Now) {
  const a: QueueArgs = args ?? {};
  const project = text(a.project, "project", "join");
  const branch = text(a.branch, "branch", "join");
  const machine = text(a.machine, "machine", "join");
  const kind = a.kind ?? "land";
  if (!KINDS.includes(kind))
    throw new QueueError(`join: no kind ${JSON.stringify(kind)} (${KINDS.join(", ")})`);
  const hot = Boolean(a.hot);
  if (hot && !HOT_BY.includes(a.hotBy as string))
    throw new QueueError(`join: a hot entry needs hotBy (${HOT_BY.join(", ")})`);
  const t = ms(now);
  const stamp = isoOf(t);
  const have = entries.find((e) => e.branch === branch);
  if (have && have.machine !== machine)
    return {
      entries,
      result: { refused: `${project}'s ${branch} is already queued from ${holderName(have)}`, holder: have },
    };
  if (have) {
    const renewed = { ...have, renewedAt: stamp };
    const s = settle(
      entries.map((e) => (e === have ? renewed : e)),
      renewed,
      stamp,
    );
    return { entries: s.entries, result: { id: have.id, place: s.place } };
  }
  const since = Date.parse(a.since as string);
  const kept = !Number.isNaN(since) && since < t && t <= Date.parse(a.keptUntil as string);
  // The head, or the head a hot entry passed: the earliest not hot (a kept time is never
  // before it, so the entries not hot keep their order by time). Equal, the id puts the
  // new entry behind.
  const floor = Math.min(...entries.filter((e) => !e.hot).map(timeKey));
  const entry: QueueEntry = {
    id: null,
    project,
    branch,
    kind,
    machine,
    session: typeof a.session === "string" && a.session ? a.session : null,
    hot,
    hotBy: hot ? (a.hotBy as string) : null,
    enqueuedAt: kept ? isoOf(Number.isFinite(floor) ? Math.max(since, floor) : since) : stamp,
    renewedAt: stamp,
    headAt: null,
    mergingAt: null,
    notedAt: null,
  };
  const s = settle([...entries, entry], entry, stamp);
  return { entries: s.entries, result: { id: null, place: s.place } };
}

const byId = (entries: QueueEntry[], args: QueueArgs | undefined, edit: string) => {
  const id = Number(args?.id);
  if (!Number.isSafeInteger(id)) throw new QueueError(`${edit}: no id`);
  return { id, entry: entries.find((e) => Number(e.id) === id) ?? null };
};

/** Stamp an entry's renewedAt; answer its place, or gone. */
export function renew(entries: QueueEntry[], args: QueueArgs | undefined, now: Now) {
  const { id, entry } = byId(entries, args, "renew");
  if (!entry) return { entries, result: { gone: true } };
  const stamp = isoOf(ms(now));
  const renewed = { ...entry, renewedAt: stamp };
  const s = settle(
    entries.map((e) => (e === entry ? renewed : e)),
    renewed,
    stamp,
  );
  return { entries: s.entries, result: { id, place: s.place } };
}

/** The head begins its merge: stamp mergingAt. */
export function commit(entries: QueueEntry[], args: QueueArgs | undefined, now: Now) {
  const { id, entry } = byId(entries, args, "commit");
  if (!entry) return { entries, result: { refused: `entry ${id} is no longer in the queue`, gone: true } };
  const stamp = isoOf(ms(now));
  const ordered = order(entries);
  const place = ordered.indexOf(entry);
  if (place !== 0)
    return {
      entries,
      result: { refused: `${entry.branch} is not the head (place ${place}; ${ordered[0].branch} is)` },
    };
  // The merge's start frees notedAt for the merging note; a repeated commit keeps it.
  const merging = {
    ...entry,
    renewedAt: stamp,
    mergingAt: entry.mergingAt ?? stamp,
    notedAt: entry.mergingAt ? entry.notedAt : null,
  };
  const s = settle(
    entries.map((e) => (e === entry ? merging : e)),
    merging,
    stamp,
  );
  return { entries: s.entries, result: { id, place: s.place } };
}

/** Remove an entry by id. */
export function leave(entries: QueueEntry[], args: QueueArgs | undefined, now: Now) {
  const { entry } = byId(entries, args, "leave");
  if (!entry) return { entries, result: { left: false } };
  const s = settle(
    entries.filter((e) => e !== entry),
    null,
    isoOf(ms(now)),
  );
  return { entries: s.entries, result: { left: true } };
}

/** The edits landing.edit runs, by name. */
export const EDITS: Record<"join" | "renew" | "commit" | "leave", QueueEdit> = { join, renew, commit, leave };

const REASON: Record<string, string> = {
  kept:
    "is past the cap as head and has not begun its merge: it stays head until the holder " +
    "leaves, or until its lease lapses once the holder is gone",
  expired: "stopped renewing while merging and was dropped: main may be half landed",
  merging: "is past the cap as head and still merging",
};

/**
 * The coordinator's note for a sweep's note, cut to MAX characters.
 */
export function noteText({
  entry,
  why,
  next,
  max,
}: {
  entry: QueueEntry;
  why: string;
  next?: QueueEntry | null;
  max: number;
}) {
  const line =
    `landing queue: ${entry.project}'s ${entry.branch} (${entry.kind ?? "land"}) on ${holderName(entry)} ` +
    `${REASON[why] ?? why}` +
    (why === "expired" ? `; head now: ${next && next.id !== entry.id ? next.branch : "none"}` : "");
  return line.length > max ? `${line.slice(0, Math.max(0, max - 1))}…` : line;
}
