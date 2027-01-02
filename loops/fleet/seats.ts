// The seats, as the other areas use them (lead-handover, RISA-6352): each thing a project has one of (SEAT_ROLES) is
// a seat on the hub (seat-hub.ts, seat-rules.ts), held by the running launch that took it. Every call goes through
// viaHub and answers `unknown` with its reason when the hub can't say: nothing is taken on a guess.
import { toolCmd } from "../config/config.ts";
import { machineName } from "../config/machine-name.ts";
import { cacheDir, defaultHub, defaultLog, hubConfigured, unserved, viaHub } from "../store/live-backend.ts";
import { seatLaunchOf } from "../store/seat-launch.ts";
import { targetOf } from "./fleet-digest.ts";
import { isSessionSeat } from "./seat-rules.ts";
import type { Seat, SeatRole } from "./seat-rules.ts";

type Env = Record<string, string | undefined>;
type Hub = (op: string, args?: any) => any;
export type SeatOpts = {
  hub?: Hub | null;
  env?: Env;
  log?: (line: string) => void;
  dir?: string;
  now?: number;
  /** Ask the hub itself, whatever this machine last found of it: for a check right before an act. */
  direct?: boolean;
};

/** What a hub below the seats' migration answers. */
const NO_SEATS = "the hub has no seats table yet (it runs an older schema)";

/** A seat as the hub lists it: `lapsed` and `yielded` judged by the hub's clock. */
export type SeatRow = Seat & { lapsed: boolean; yielded: boolean };
/** A take's answer: taken under a number, refused with why, or unknown: the hub can't say. */
export type SeatTaken = { taken: true; number: number } | { taken: false; why: string } | { unknown: string };

function ask(op: string, args: unknown, o: SeatOpts): { result: any } | { unknown: string } {
  const env = (o.env ?? process.env) as NodeJS.ProcessEnv;
  if (!o.hub && !hubConfigured(env)) return { unknown: "no hub is set on this machine" };
  const run = o.hub ?? defaultHub(env);
  let result: any;
  if (o.direct)
    try {
      result = run(op, args);
    } catch (e) {
      if (!unserved(e)) throw e;
      return { unknown: `the hub can't be asked (${e instanceof Error ? e.message : String(e)})` };
    }
  else {
    const r = viaHub(() => run(op, args), {
      log: o.log ?? defaultLog,
      dir: o.dir ?? cacheDir(env),
      now: o.now ?? Date.now(),
      kind: "seats",
    });
    if (r.down === true) return { unknown: "the hub can't be reached" };
    result = r.result;
  }
  if (result?.ready !== true) return { unknown: NO_SEATS };
  return { result };
}

/**
 * Whether a project's roles have seats at all: it has an inbox store and this machine a hub. Without, all of it runs
 * here with no seat.
 */
export const seatsUsed = (config: Record<string, any>, env: Env = process.env): boolean =>
  hubConfigured(env as NodeJS.ProcessEnv) && targetOf(config, env) !== null;

/** The command that frees ROLE's seat. */
const retireLine = (role: SeatRole) => `${toolCmd.prd} seats retire ${role}`;

/** A take's refusal in words, for the one who asked. */
function refusedWords({ why, machine }: { why: string; machine: string | null }, role: SeatRole) {
  const on = machine ?? "no machine";
  if (why === "older") return `an older release leads on ${on}`;
  if (why === "replaced") return `this launch was taken over (the seat is now on ${on})`;
  if (why === "doubted") return `it sits on ${on}, which has gone quiet: it is taken in two minutes at most`;
  return `it sits on ${on} (${retireLine(role)} frees it)`;
}

/** LAUNCH takes ROLE's seat in PROJECT for MACHINE; ONLYEMPTY: only while nobody sits there. */
export function takeSeat(
  a: { project: string; role: SeatRole; launch: string; machine?: string; onlyEmpty?: boolean },
  o: SeatOpts = {},
): SeatTaken {
  const r = ask("seats.take", { ...a, machine: a.machine ?? machineName(o.env) }, o);
  if ("unknown" in r) return r;
  if (r.result.refused) return { taken: false, why: refusedWords(r.result.refused, a.role) };
  return { taken: true, number: r.result.seat.number };
}

/** LAUNCH, which sits in ROLE's seat, can't work now, and why; null: it can again. */
export const yieldSeat = (
  a: { project: string; role: SeatRole; launch: string; why: string | null },
  o: SeatOpts = {},
): { changed: boolean } | { unknown: string } => {
  const r = ask("seats.yield", a, o);
  return "unknown" in r ? r : { changed: r.result.changed === true };
};

/** ROLE's seat emptied, so any able machine takes it; given LAUNCH, only while that sits there. */
export const retireSeat = (
  a: { project: string; role: SeatRole; launch?: string },
  o: SeatOpts = {},
): { seat: Seat | null; changed: boolean } | { unknown: string } => {
  const r = ask("seats.retire", a, o);
  return "unknown" in r ? r : { seat: r.result.seat, changed: r.result.changed === true };
};

/** Every seat of PROJECT (null: of every project). */
export function seatsNow(
  project: string | null,
  o: SeatOpts = {},
): { seats: SeatRow[] } | { unknown: string } {
  const r = ask("seats.list", project === null ? {} : { project }, o);
  return "unknown" in r ? r : { seats: r.result.seats };
}

/** The seat LAUNCH sat in, and whether its number still stands; null: it sat in none. */
export function seatMine(
  launch: string,
  o: SeatOpts = {},
): { mine: { seat: Seat; number: number; current: boolean } | null } | { unknown: string } {
  const r = ask("seats.mine", { launch }, o);
  return "unknown" in r ? r : { mine: r.result.mine };
}

/** Whether ENV's process acts for a seat's role: only such a caller's landing or ship asks the hub of its seat. */
export const actsInSeat = (env: Env): boolean =>
  seatLaunchOf(env) !== null && Boolean(env.RISA_SEAT_LAUNCH || isSessionSeat(env.RISA_SESSION_NAME));

/**
 * Why the caller ENV names must not go on with an act the hub doesn't see (a push, a tag), or null: its seat was
 * taken over (REPLACED), or the hub can't say. Asked only of a caller of a seat's role; any other makes no hub call.
 */
export function seatLost(o: SeatOpts = {}): { why: string; replaced: boolean } | null {
  const env = o.env ?? process.env;
  const launch = seatLaunchOf(env);
  // With no hub there are no seats.
  if (launch === null || !actsInSeat(env) || (!o.hub && !hubConfigured(env as NodeJS.ProcessEnv)))
    return null;
  const r = seatMine(launch, { ...o, direct: true });
  // A hub below the migration never had a seat to lose.
  if ("unknown" in r)
    return r.unknown === NO_SEATS
      ? null
      : { why: `whether this session still holds its seat isn't known: ${r.unknown}`, replaced: false };
  if (!r.mine || r.mine.current) return null;
  const { seat, number } = r.mine;
  const on = seat.machine ?? "no machine yet";
  const why = `${seat.role} of ${seat.project} was taken over (number ${number}, now ${seat.number}, on ${on}): this session is closed`;
  return { why, replaced: true };
}
