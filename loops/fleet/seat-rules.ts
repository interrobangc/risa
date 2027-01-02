// The seats' rules (lead-handover, RISA-6352): each thing a project has one of has a seat on the hub
// (db/migrations/043-seats.sql), held by a running launch and not by a machine. Its number goes up whenever another
// machine takes it or it is emptied, never down, so what a launch of a lower number sends can be refused. The edits
// are pure, `(row, asked, now) → { row, changed, refused }`, never changing their input; NOW is the hub's own time in
// milliseconds (seat-hub.ts).
//
// Imports nothing: the hub's child loads it on every call, so it stays light.

/** What a project has one of. */
export const SEAT_ROLES = ["coordinator", "tender", "dispatcher", "backlog"] as const;
export type SeatRole = (typeof SEAT_ROLES)[number];
/** The seats a session sits in; the dispatcher's is a process's. */
export const SESSION_SEATS = ["coordinator", "tender", "backlog"] as const;
export type SessionSeat = (typeof SESSION_SEATS)[number];
/** Whether NAME is a role a session sits in. */
export const isSessionSeat = (name: unknown): name is SessionSeat =>
  (SESSION_SEATS as readonly unknown[]).includes(name);

/** A seat unbeaten this long may be asked for by another machine. */
export const SEAT_LAPSE_MS = 8 * 60_000;
/** Asked for, it has this long to beat again before it is taken: a hub that was away moves nothing. */
export const DOUBT_MS = 2 * 60_000;
/** A seat whose holder has said this long that it can't work is taken. */
export const YIELD_MS = 5 * 60_000;

export type Seat = {
  project: string;
  role: SeatRole;
  number: number;
  /** Null: nobody sits there. */
  machine: string | null;
  launch: string | null;
  takenAt: string;
  beatAt: string;
  yieldSince: string | null;
  yieldWhy: string | null;
  doubtedAt: string | null;
};

/** Why a take was refused: another machine holds it, or has two minutes left to beat, or this launch was replaced. */
export type SeatRefused = { why: "held" | "doubted" | "replaced"; machine: string | null };
export type SeatEdit = { row: Seat | null; changed: boolean; refused: SeatRefused | null };

const iso = (ms: number) => new Date(ms).toISOString();
/** How long ago AT was; one that can't be read: forever. */
const since = (at: string | null, now: number) => {
  const t = Date.parse(at ?? "");
  return Number.isFinite(t) ? now - t : Infinity;
};

/** Whether ROW's holder hasn't beaten for SEAT_LAPSE_MS; an empty seat's never has. */
export const seatLapsed = (row: Seat, now: number): boolean =>
  row.machine === null || since(row.beatAt, now) >= SEAT_LAPSE_MS;

/** Whether ROW's holder has said for YIELD_MS that it can't work. */
export const seatYielded = (row: Seat, now: number): boolean =>
  row.yieldSince !== null && since(row.yieldSince, now) >= YIELD_MS;

const same = (row: Seat | null, refused: SeatRefused | null = null): SeatEdit => ({
  row,
  changed: false,
  refused,
});

export type Taker = {
  project: string;
  role: SeatRole;
  machine: string;
  launch: string;
  /** The number this launch is listed under already; null: it has sat nowhere. */
  listed?: number | null;
  /** Take the seat only while nobody sits there. */
  onlyEmpty?: boolean;
};

/**
 * MACHINE takes the seat for LAUNCH. An empty one, one another machine has left unbeaten and then doubted, and one
 * it has yielded are taken under the next number. The machine's own is its new launch's, the number kept: a
 * restart or a rotation on one machine replaces nobody.
 */
export function takeSeat(row: Seat | null, asked: Taker, now: number): SeatEdit {
  const { project, role, machine, launch, listed = null, onlyEmpty = false } = asked;
  if (row && listed !== null && listed < row.number)
    return same(row, { why: "replaced", machine: row.machine });
  const sit = (number: number, takenAt = iso(now)): SeatEdit => ({
    row: {
      project,
      role,
      number,
      machine,
      launch,
      takenAt,
      beatAt: iso(now),
      yieldSince: null,
      yieldWhy: null,
      doubtedAt: null,
    },
    changed: true,
    refused: null,
  });
  if (!row) return sit(1);
  if (row.machine === null) return sit(row.number + 1);
  if (row.machine === machine && row.launch === launch) return same(row);
  if (onlyEmpty) return same(row, { why: "held", machine: row.machine });
  if (row.machine === machine) return sit(row.number, row.takenAt);
  if (seatYielded(row, now)) return sit(row.number + 1);
  if (!seatLapsed(row, now)) return same(row, { why: "held", machine: row.machine });
  const refused = { why: "doubted" as const, machine: row.machine };
  if (row.doubtedAt === null) return { row: { ...row, doubtedAt: iso(now) }, changed: true, refused };
  if (since(row.doubtedAt, now) < DOUBT_MS) return same(row, refused);
  return sit(row.number + 1);
}

/** The seat's own launch says it works; any other's beat changes nothing. */
export function beatSeat(row: Seat | null, launch: string, now: number): SeatEdit {
  if (!row || row.launch === null || row.launch !== launch) return same(row);
  return { row: { ...row, beatAt: iso(now), doubtedAt: null }, changed: true, refused: null };
}

/** The seat's own launch says WHY it can't work now (null: it can again); a changed reason keeps its start. */
export function yieldSeat(row: Seat | null, launch: string, why: string | null, now: number): SeatEdit {
  if (!row || row.launch === null || row.launch !== launch || row.yieldWhy === why) return same(row);
  const yieldSince = why === null ? null : (row.yieldSince ?? iso(now));
  return { row: { ...row, yieldSince, yieldWhy: why }, changed: true, refused: null };
}

/** The seat is emptied under a new number, so whoever sat there is replaced; given LAUNCH, only while it sits there. */
export function retireSeat(row: Seat | null, launch: string | null = null): SeatEdit {
  if (!row || row.machine === null || (launch !== null && row.launch !== launch)) return same(row);
  const empty = { machine: null, launch: null, yieldSince: null, yieldWhy: null, doubtedAt: null };
  return { row: { ...row, ...empty, number: row.number + 1 }, changed: true, refused: null };
}
