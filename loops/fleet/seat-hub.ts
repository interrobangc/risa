// The seats on the hub (lead-handover, RISA-6352): the operations loops/store/hub-ops.ts OPS holds, async functions
// of (db, args) as lead-hub.ts's are. Each edit runs in one transaction under the project's lock (the lease's own, so
// an older release's take waits too), judges by seat-rules.ts at the hub's now() and writes
// what changed. A fenced call (loops/store/seat-fence.ts) holds the same row for share, so no takeover crosses it.
//
// - seats.take({ project, role, machine, launch, onlyEmpty? }): { ready, seat, changed, refused }; the launch is
//   listed under the seat's number, and the launches listed over a year ago go.
// - seats.beat({ machine, seats: [{ project, role, launch }] }): { ready, beaten }, how many were its own.
// - seats.yield({ project, role, launch, why }): { ready, seat, changed }.
// - seats.retire({ project, role, launch? }): { ready, seat, changed }; given LAUNCH, only while it sits there.
// - seats.list({ project? }): { ready, now, seats }, each with `lapsed` and `yielded` judged at the hub's now().
// - seats.mine({ launch }): { ready, mine: { seat, number, current } | null }: the seat LAUNCH sat in, the number it
//   sat under, and whether that is still the seat's.
//
// The project's `leads` row is kept in step with its dispatcher seat, for older releases and risa-console. A row of
// another machine's that hasn't lapsed is an older release's lead: no seat is taken beside it, and a take or beat
// that finds it empties every seat of the project.
//
// On a hub below seatsSchema() each answers { ready: false } and queries nothing more.
import { migrationFiles, schemaOf } from "../store/hub-db.ts";
import { LEADS_LOCK } from "./lead-hub.ts";
import { LAPSE_MS } from "./lead-rules.ts";
import {
  SEAT_ROLES,
  beatSeat,
  retireSeat,
  seatLapsed,
  seatYielded,
  takeSeat,
  yieldSeat,
} from "./seat-rules.ts";
import type { Seat, SeatEdit, SeatRole } from "./seat-rules.ts";

/** The migration that adds `seats`: a hub below it has none. */
export const seatsSchema = () => migrationFiles().find((f) => f.name === "seats")?.n ?? Infinity;

/** How long a launch stays listed: a machine asleep for months is still refused. */
const LISTED = "1 year";

type Query = (sql: string, params?: unknown[]) => Promise<any[]>;
type SeatsDb = { query: Query };
type SeatsTxDb = SeatsDb & { tx: <T>(run: (t: SeatsDb) => Promise<T>) => Promise<T> };
/**
 * What else happens as MACHINE, not there before, takes a seat, or takes or beats again in its own that had lapsed
 * (others may have stood in for its role meanwhile): in the take's or the beat's own transaction.
 */
export type OnTaken = (
  t: SeatsDb,
  seat: { project: string; role: SeatRole; machine: string },
) => Promise<unknown>;

const iso = (v: unknown) => (v instanceof Date ? v : new Date(v as string)).toISOString();
const isoOrNull = (v: unknown) => (v == null ? null : iso(v));
const named = (v: unknown): v is string => typeof v === "string" && v !== "";

const COLUMNS =
  "project, role, number, machine, launch, taken_at, beat_at, yield_since, yield_why, doubted_at";
const toSeat = (r: any): Seat => ({
  project: r.project,
  role: r.role,
  number: Number(r.number),
  machine: r.machine ?? null,
  launch: r.launch ?? null,
  takenAt: iso(r.taken_at),
  beatAt: iso(r.beat_at),
  yieldSince: isoOrNull(r.yield_since),
  yieldWhy: r.yield_why ?? null,
  doubtedAt: isoOrNull(r.doubted_at),
});

/** An argument each of NAMES must name; ROLE one of the four. */
function checked(op: string, a: any, names: string[]) {
  for (const name of names) if (!named(a?.[name])) throw new Error(`${op}: no ${name}`);
  if (names.includes("role") && !SEAT_ROLES.includes(a.role))
    throw new Error(`${op}: no role ${JSON.stringify(a.role)} (${SEAT_ROLES.join(", ")})`);
}

const write = (t: SeatsDb, s: Seat) =>
  t.query(
    `insert into seats (${COLUMNS}) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     on conflict (project, role) do update set number = excluded.number, machine = excluded.machine,
       launch = excluded.launch, taken_at = excluded.taken_at, beat_at = excluded.beat_at,
       yield_since = excluded.yield_since, yield_why = excluded.yield_why, doubted_at = excluded.doubted_at`,
    [
      s.project,
      s.role,
      s.number,
      s.machine,
      s.launch,
      s.takenAt,
      s.beatAt,
      s.yieldSince,
      s.yieldWhy,
      s.doubtedAt,
    ],
  );

/** What an edit reads under the project's lock: the hub's time, the project's seats, its `leads` row. */
type Held = { t: SeatsDb; now: number; seats: Seat[]; lead: { machine: string; lapsed: boolean } | null };

/**
 * RUN in one transaction that holds PROJECT's lock: only its holder edits the seats. The rows aren't locked as they
 * are read: an edit waits only for the acts that hold the very row it writes, so no two can wait on each other.
 */
const held = <T>(db: SeatsTxDb, project: string, run: (h: Held) => Promise<T>): Promise<T> =>
  db.tx(async (t) => {
    await t.query("select pg_advisory_xact_lock($1, hashtext($2))", [LEADS_LOCK, project]);
    const rows = await t.query(`select ${COLUMNS} from seats where project = $1 order by role`, [project]);
    const [l] = await t.query("select machine, renewed_at from leads where project = $1", [project]);
    // Read after the locks: a wait for one must not age what it then judges by.
    const now = Date.parse(iso((await t.query("select clock_timestamp() as now"))[0].now));
    const lead = l ? { machine: l.machine, lapsed: now - Date.parse(iso(l.renewed_at)) > LAPSE_MS } : null;
    return run({ t, now, seats: rows.map(toSeat), lead });
  });

const seatOf = (h: Held, role: SeatRole) => h.seats.find((s) => s.role === role) ?? null;

/** The machine an older release leads on, or null: the `leads` row is this dispatcher seat's, or ASKER's own, or lapsed. */
function olderLead(h: Held, asker: string): string | null {
  const { lead } = h;
  if (!lead || lead.lapsed || lead.machine === asker) return null;
  return lead.machine === seatOf(h, "dispatcher")?.machine ? null : lead.machine;
}

/** Every seat of the project emptied, the `leads` row left to the older release that wrote it. */
async function emptyAll(h: Held) {
  for (const s of h.seats) {
    const r = retireSeat(s);
    if (r.changed && r.row) await write(h.t, r.row);
  }
}

/** EDIT's row written, and the `leads` row with it when it is the dispatcher's. */
async function settle({ t }: Held, { row, changed }: SeatEdit) {
  if (!changed || !row) return;
  await write(t, row);
  if (row.role !== "dispatcher") return;
  if (row.machine === null) await t.query("delete from leads where project = $1", [row.project]);
  else
    await t.query(
      `insert into leads (project, machine, since, renewed_at) values ($1, $2, $3, $4)
       on conflict (project) do update set machine = excluded.machine, since = excluded.since,
         renewed_at = excluded.renewed_at`,
      [row.project, row.machine, row.takenAt, row.beatAt],
    );
}

/** Whether MACHINE works in a seat where, by its row BEFORE, it didn't: another's, nobody's, or lapsed, its own too. */
const worksAgain = (before: Seat | null, machine: string, now: number): boolean =>
  before?.machine !== machine || seatLapsed(before, now);

const ready = async (db: SeatsDb) => (await schemaOf(db)) >= seatsSchema();

const take = (onTaken: OnTaken) => async (db: SeatsTxDb, a: any) => {
  checked("seats.take", a, ["project", "role", "machine", "launch"]);
  if (!(await ready(db))) return { ready: false };
  const { project, role, machine, launch } = a;
  return held(db, project, async (h) => {
    const older = olderLead(h, machine);
    if (older !== null) {
      await emptyAll(h);
      return { ready: true, seat: null, changed: false, refused: { why: "older", machine: older } };
    }
    const before = seatOf(h, role);
    const [was] = await h.t.query("select project, role, number from seat_launches where launch = $1", [
      launch,
    ]);
    if (was && (was.project !== project || was.role !== role))
      throw new Error(`seats.take: launch ${launch} sat as ${was.role} of ${was.project}`);
    const listed = was ? Number(was.number) : null;
    const asked = { project, role, machine, launch, listed, onlyEmpty: a.onlyEmpty === true };
    const r = takeSeat(before, asked, h.now);
    // A doubted seat keeps its holder's `leads` row as it is: only a sitting changes that.
    if (r.refused && r.changed && r.row) await write(h.t, r.row);
    if (!r.refused) {
      await settle(h, r);
      if (r.row)
        await h.t.query(
          `insert into seat_launches (launch, project, role, number, at) values ($1, $2, $3, $4, $5)
           on conflict (launch) do update set number = excluded.number, at = excluded.at`,
          [launch, project, role, r.row.number, new Date(h.now).toISOString()],
        );
      await h.t.query(`delete from seat_launches where at < now() - interval '${LISTED}'`);
      if (r.changed && worksAgain(before, machine, h.now)) await onTaken(h.t, { project, role, machine });
    }
    return { ready: true, seat: r.row, changed: r.changed, refused: r.refused };
  });
};

const beat = (onTaken: OnTaken) => async (db: SeatsTxDb, a: any) => {
  checked("seats.beat", a, ["machine"]);
  const asked: any[] = Array.isArray(a.seats) ? a.seats : [];
  for (const s of asked) checked("seats.beat", s, ["project", "role", "launch"]);
  if (!(await ready(db))) return { ready: false };
  let beaten = 0;
  // A transaction each: two rows held at once could cross an act that holds one of them.
  for (const { project, role, launch } of asked)
    beaten += await held(db, project, async (h) => {
      if (olderLead(h, a.machine) !== null) {
        await emptyAll(h);
        return 0;
      }
      const row = seatOf(h, role);
      const r = row?.machine === a.machine ? beatSeat(row, launch, h.now) : null;
      if (!r?.changed) return 0;
      await settle(h, r);
      if (worksAgain(row, a.machine, h.now)) await onTaken(h.t, { project, role, machine: a.machine });
      return 1;
    });
  return { ready: true, beaten };
};

async function yields(db: SeatsTxDb, a: any) {
  checked("seats.yield", a, ["project", "role", "launch"]);
  const why = named(a.why) ? a.why : null;
  if (!(await ready(db))) return { ready: false };
  return held(db, a.project, async (h) => {
    const r = yieldSeat(seatOf(h, a.role), a.launch, why, h.now);
    if (r.changed && r.row) await write(h.t, r.row);
    return { ready: true, seat: r.row, changed: r.changed };
  });
}

async function retire(db: SeatsTxDb, a: any) {
  checked("seats.retire", a, ["project", "role"]);
  if (!(await ready(db))) return { ready: false };
  return held(db, a.project, async (h) => {
    const r = retireSeat(seatOf(h, a.role), named(a.launch) ? a.launch : null);
    await settle(h, r);
    return { ready: true, seat: r.row, changed: r.changed };
  });
}

async function list(db: SeatsDb, a?: any) {
  if (!(await ready(db))) return { ready: false };
  const project = named(a?.project) ? a.project : null;
  const rows = await db.query(
    `select ${COLUMNS}, now() as now from seats where ($1::text is null or project = $1) order by project, role`,
    [project],
  );
  const now = iso(rows[0]?.now ?? (await db.query("select now() as now"))[0].now);
  const at = Date.parse(now);
  const seats = rows
    .map(toSeat)
    .map((s) => ({ ...s, lapsed: seatLapsed(s, at), yielded: seatYielded(s, at) }));
  return { ready: true, now, seats };
}

async function mine(db: SeatsDb, a: any) {
  checked("seats.mine", a, ["launch"]);
  if (!(await ready(db))) return { ready: false };
  const [r] = await db.query(
    `select l.number as listed, ${COLUMNS.split(", ")
      .map((c) => `s.${c}`)
      .join(", ")} from seat_launches l join seats s on s.project = l.project and s.role = l.role
     where l.launch = $1`,
    [a.launch],
  );
  if (!r) return { ready: true, mine: null };
  const seat = toSeat(r);
  const number = Number(r.listed);
  return { ready: true, mine: { seat, number, current: number >= seat.number } };
}

/** The operations the hub serves (its hub-ops.ts), by name; ONTAKEN is what the hub does as a seat changes machine. */
export const seatOps = (onTaken: OnTaken) => ({
  "seats.take": take(onTaken),
  "seats.beat": beat(onTaken),
  "seats.yield": yields,
  "seats.retire": retire,
  "seats.list": list,
  "seats.mine": mine,
});
