// The seats' fence at the hub's one entry for operations (lead-handover, RISA-6352): hub-ops.ts runOp hands every
// operation that is an act of a role (FENCED) a database face that first asks whether the caller's launch was replaced
// in its seat (db/migrations/043-seats.sql), in the act's own transaction, which holds the seat's row for share: a
// takeover waits for the act, and an act that waited on a takeover is refused. What is read, what a machine says of
// itself and what settles a landing already begun is OPEN.
//
// A launch the hub doesn't know passes (a builder's, an older release's), and so does a call with none (a user's
// terminal, the dispatcher's own work). messages.sync is open here and judges each message by the launch that
// wrote it (loops/messaging/hub-messages.ts), as the one who sends the outbox is often another.
import { migrationFiles, schemaOf } from "./hub-db.ts";
import type { Db, Tx } from "./hub-db.ts";

/** The operations refused from a replaced launch. */
export const FENCED: ReadonlySet<string> = new Set([
  "claims.edit",
  "messages.taken",
  "messages.read",
  "messages.drop",
  "keys.replace",
  "mailbox.file",
  "mailbox.shown",
  "mailbox.release",
  "mailbox.done",
  "mailbox.move",
  "notes.add",
  "notes.done",
  "records.put",
  "records.import",
  "records.delete",
  "answers.add",
  "answers.applied",
  "answers.import",
  "skeptic.record",
  "skeptic.use",
  "skeptic.planStart",
  "skeptic.landed",
  "skeptic.import",
  "requests.create",
  "requests.change",
  "requests.prune",
  "asks.create",
  "asks.update",
  "asks.archive",
  "asks.import",
  "asks.claimPush",
  "asks.pushSent",
  "backlog.write",
  "backlog.import",
  "backlog.confirm",
]);

/** The operations any caller may run. */
export const OPEN: ReadonlySet<string> = new Set([
  "claims.list",
  "messages.sync",
  "messages.untaken",
  "messages.sent",
  "messages.states",
  "messages.thread",
  "keys.publish",
  "keys.get",
  "mailbox.list",
  "mailbox.summary",
  "turns.append",
  "turns.last",
  "turns.stored",
  "turns.draft",
  "run_turns.append",
  "run_turns.positions",
  "files.put",
  "files.expire",
  "files.stale",
  "console.send",
  "console.cancel",
  "console.lookup",
  "console.bind",
  "console.take",
  "console.taken",
  "console.reject",
  "console.seen",
  "console.unanswered",
  "console.refuse",
  "console.expire",
  "console.queued",
  "console.picture",
  "console.strays",
  "console.sweep",
  "console.switch",
  "console.switched",
  "courier.beat",
  "courier.last",
  "facts.publish",
  "facts.list",
  "leads.edit",
  "leads.list",
  "seats.take",
  "seats.beat",
  "seats.yield",
  "seats.retire",
  "seats.list",
  "seats.mine",
  "notes.list",
  "records.list",
  "answers.list",
  "store.moved",
  "landing.edit",
  "landing.list",
  "journal.step",
  "journal.drop",
  "journal.list",
  "skeptic.get",
  "skeptic.list",
  "skeptic.planStartOf",
  "skeptic.landedAt",
  "requests.list",
  "asks.get",
  "asks.list",
  "asks.openCards",
  "asks.state",
  "phone.file",
  "phone.over",
  "phone.claim",
  "phone.sent",
  "phone.failed",
  "phone.open",
  "phone.unsent",
  "backlog.state",
  "backlog.read",
  "backlog.statuses",
  "cost.put",
  "cost.rows",
  "cost.topics",
  "cost.projects",
  "provider_usage.put",
]);

/** The caller's launch was replaced in its seat: its act was not done. */
export class SeatLost extends Error {
  name = "SeatLost";
}
/** Whether E says so, here or from the hub's child. */
export const isSeatLost = (e: unknown): e is Error => (e as { name?: unknown } | null)?.name === "SeatLost";

type Lost = { role: string; project: string; listed: number; number: number; machine: string | null };
/** SeatLost's one line. */
export const lostWords = ({ role, project, listed, number, machine }: Lost): string =>
  `${role} of ${project} was taken over (number ${listed}, now ${number}, on ${machine ?? "no machine yet"}): nothing was done; this session is closed`;

/** A caller that froze inside a fenced act holds up a takeover this long at most. */
const FROZEN = "30s";

/**
 * Those of LAUNCHES replaced in their seats, each with why, read in T with the seats held for share to its end: a
 * seat being taken meanwhile is waited for, and read as it is then.
 */
async function replacedIn(t: Tx, launches: string[]): Promise<Map<string, string>> {
  await t.query(`select set_config('idle_in_transaction_session_timeout', '${FROZEN}', true)`);
  const rows = await t.query(
    `select l.launch, l.number as listed, s.project, s.role, s.number, s.machine
     from seat_launches l join seats s on s.project = l.project and s.role = l.role
     where l.launch in (select jsonb_array_elements_text($1::text::jsonb))
     order by s.project, s.role for share of s`,
    [JSON.stringify(launches)],
  );
  const lost = rows
    .map((r) => ({ ...r, listed: Number(r.listed), number: Number(r.number) }))
    .filter((r) => r.listed < r.number);
  return new Map(lost.map((r) => [r.launch, lostWords(r)]));
}

/** replacedIn on a hub that may be below the seats' migration, where nobody was. */
export async function replacedLaunches(t: Tx, launches: string[]): Promise<Map<string, string>> {
  const needed = migrationFiles().find((f) => f.name === "seats")?.n ?? Infinity;
  if (!launches.length || (await schemaOf(t)) < needed) return new Map();
  return replacedIn(t, launches);
}

/** Whether LAUNCH ever sat in a seat; on a hub with no seats, none did. */
async function everSat(db: Db, launch: string): Promise<boolean> {
  try {
    return (await db.query("select 1 from seat_launches where launch = $1", [launch])).length > 0;
  } catch (e) {
    // The driver's "no such table": a hub below the seats' migration.
    if ((e as { code?: unknown } | null)?.code === "42P01") return false;
    throw e;
  }
}

/** DB as an act of LAUNCH's gets it: each transaction, and each statement by itself, asks first whether it was replaced. */
export function fencedDb(db: Db, launch: string): Db {
  const tx: Db["tx"] = (fn) =>
    db.tx(async (t) => {
      const why = (await replacedIn(t, [launch])).get(launch);
      if (why) throw new SeatLost(why);
      return fn(t);
    });
  return {
    ...db,
    tx,
    query: (text, params) => tx((t) => t.query(text, params)),
    exec: (script) => tx((t) => t.exec(script)),
  };
}

/** Whether OP with ARGS only says what a merge already in did: a landing was asked for its seat before it merged. */
const settles = (op: string, args: unknown): boolean =>
  op === "claims.edit" && (args as { edit?: unknown } | null)?.edit === "land";

/** DB for operation OP with ARGS called by LAUNCH: fenced when OP is an act and the launch has sat in a seat. */
export const dbFor = async (db: Db, op: string, launch: unknown, args?: unknown): Promise<Db> =>
  typeof launch === "string" && launch && FENCED.has(op) && !settles(op, args) && (await everSat(db, launch))
    ? fencedDb(db, launch)
    : db;
