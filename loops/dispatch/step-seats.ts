// The seats of the project's standing sessions as a step of the tick (lead-handover, RISA-6352): each of the
// coordinator, the tender and the backlog chat has its own, held by the launch that runs it, on whichever machine.
// The reading (seatsStep) says of each kind whose it is to open, for the keep-alive, the rotations and the reports.
// The act (seatedStep) brings this machine's sessions level with it: one with no seat yet takes an empty one, a seat
// whose session can't work here now says so, and a session replaced in its seat is closed.
import { toolCmd } from "../config/config.ts";
import { SESSION_SEATS, isSessionSeat } from "../fleet/door.ts";
import type { SeatRow, SessionSeat } from "../fleet/door.ts";
import { isHeadless } from "../sessions/door.ts";
import type { Drain } from "../scheduling/door.ts";
import { DISPATCH_SESSION } from "../shared/dispatch-names.ts";
import { hubConfigured } from "../store/hub-outage.ts";
import { workOffWhy } from "./keep-alive.ts";
import { startHeld } from "./login-check.ts";
import type { Logins } from "./login-check.ts";
import type { homeModule } from "./project-load.ts";
import { readState } from "./state.ts";
import type { DispatchState } from "./state.ts";
import type { HubCall } from "./step-early.ts";
import { stepDoor } from "./step-door.ts";
import type { StepDoor } from "./step-door.ts";
import type { LeadNow } from "./step-lead.ts";
import type { Say, Step, StepFacts } from "./step.ts";

/** Whose KIND's session is to open, as this tick read it. */
export type KindSeat = {
  /** Why it isn't this machine's to open, or null. */
  why: string | null;
  /** Another machine was read as the one that has it. */
  away: boolean;
  /** Nobody was read to have it. */
  vacant: boolean;
  /** This machine is the one that reports it down: it sits there, or, where nobody able does, it leads the project. */
  minds: boolean;
};
export type SeatsNow = {
  /** Whether the project's roles have seats; false: all of it goes by who leads, as ever. */
  used: boolean;
  of: Record<SessionSeat, KindSeat>;
  /** The seats as read, by role; null: they weren't. */
  rows: Partial<Record<string, SeatRow>> | null;
};

type Home = NonNullable<typeof homeModule>;
const on = (row: SeatRow | undefined) => row?.machine ?? null;

/** KIND's by its seat ROW, for the machine ME. */
function kindSeat(kind: SessionSeat, row: SeatRow | undefined, { me, holds }: LeadNow): KindSeat {
  const machine = on(row);
  const free = !row || machine === null || row.lapsed || row.yielded;
  const away = !free && machine !== me;
  const why = away ? `it sits on ${machine} (${toolCmd.prd} seats retire ${kind} frees it)` : null;
  return { why, away, vacant: machine === null, minds: free ? holds === true : machine === me };
}

/** The same for every kind, by FN. */
const each = (fn: (kind: SessionSeat) => KindSeat) =>
  Object.fromEntries(SESSION_SEATS.map((kind) => [kind, fn(kind)])) as SeatsNow["of"];

/** Whose each standing session is to open. With no seats in use, by who leads the project. */
export const seatsStep: Step<{ home: typeof homeModule; hub: HubCall | null; lead: LeadNow }, SeatsNow> = {
  name: "seats",
  runs: () => true,
  fails: "throws",
  step({ env, mode }, { home, hub, lead }) {
    const { notLead, away, vacant, target } = lead;
    const byLead = { used: false, rows: null, of: each(() => ({ why: notLead, away, vacant, minds: true })) };
    if (!home || !target) return byLead;
    // A store and no hub set: nobody can say who has what, as the lead's own answer says.
    if (!hub && !hubConfigured(env)) return byLead;
    const unread = (why: string): SeatsNow => ({
      used: true,
      rows: null,
      of: each(() => ({ why, away: false, vacant: false, minds: false })),
    });
    if (mode.hubDown) return unread("the hub is down, so who has its seat isn't known");
    const r = home.seatsNow(target.project, { env, ...(hub ? { hub } : {}) });
    if ("unknown" in r) return unread(`who has its seat isn't known (${r.unknown})`);
    const rows = Object.fromEntries(r.seats.map((s) => [s.role, s]));
    return { used: true, rows, of: each((kind) => kindSeat(kind, rows[kind], lead)) };
  },
};

/** What a seat of this machine's goes by: the usage, the logins, and each kind's own model's limit. */
type Able = { drain: Drain; logins: Logins | null | undefined; spent: (kind: string) => boolean };

/**
 * Why KIND's session can't work on this machine now, or null; in fixed words, as a changed one is written again. The
 * backlog chat gives way for the work switch alone: the user talks in it, and a limit is over in hours.
 */
export function cantWork(
  kind: SessionSeat,
  work: Parameters<typeof workOffWhy>[0],
  { drain, logins, spent }: Able,
): string | null {
  if (workOffWhy(work)) return "the work switch is off";
  if (kind === "backlog") return null;
  if (drain.state === "limited") return "its account is at its usage limit";
  if (startHeld(logins, kind)) return "its account is logged out";
  return spent(kind) ? "its model's own limit is spent" : null;
}

/** A session of a standing kind that runs here, by its record. */
type Sitting = { kind: SessionSeat; launch: string | null; pid: number; headless: boolean };

/** The standing sessions live here for sure, and not in the middle of a start or a rotation. */
function sittingHere({ g }: StepFacts): Sitting[] {
  return g.facts.sessions.flatMap((s): Sitting[] => {
    const record = g.records.find((r) => r.name === s.name)?.record;
    if (!isSessionSeat(s.name) || !record || !s.live || s.unknown || s.starting || s.rotating) return [];
    const launch = typeof record.launchId === "string" && record.launchId ? record.launchId : null;
    return [{ kind: s.name, launch, pid: Number(record.pid), headless: isHeadless(record) }];
  });
}

/** What the act goes by and through; TOLD: the state as it was, with what was told already. */
type Act = {
  home: Home;
  project: string;
  me: string;
  opts: { env: NodeJS.ProcessEnv; hub?: HubCall };
  told: DispatchState;
  door: StepDoor;
};

/** Whether session S was replaced in ROW, its kind's seat: its number is older, or nobody gave it one and another machine sits there. */
function replaced(s: Sitting, row: SeatRow, { home, me, opts }: Act): boolean {
  if (s.launch === row.launch) return false;
  const elsewhere = on(row) !== null && on(row) !== me;
  if (s.launch === null) return elsewhere;
  const r = home.seatMine(s.launch, opts);
  if ("unknown" in r) return false;
  return r.mine ? !r.mine.current : elsewhere;
}

/** Closes S, replaced in ROW, and reports it once; a second tick that finds it still up kills it. */
function close(s: Sitting, row: SeatRow, { told, door }: Act, say: Say) {
  const { kind, launch, pid, headless } = s;
  const id = launch ?? String(pid);
  const again = told.seatClosed?.[kind] === id;
  const how = door.end({ name: kind, pid, headless, signal: again ? "SIGKILL" : "SIGTERM" });
  const now = on(row) ? `${on(row)} runs it now` : "it was freed for another machine";
  say(`seats: closed ${kind} here (${how}): ${now}`);
  if (again) return;
  const text = `The ${kind} session on this machine was closed: ${now}. What it sent after that was refused.`;
  const failed = door.report({ topic: "dispatch", text, session: DISPATCH_SESSION });
  if (failed !== null) return say(`seats: filing the report failed: ${failed}`);
  door.update((st) => void (st.seatClosed = { ...st.seatClosed, [kind]: id }));
}

/** One with no launch of its own (a terminal's, from before the seats) can be given no seat: told once, to be closed by hand. */
function tellUnseated({ kind, pid }: Sitting, { told, door }: Act, say: Say) {
  const id = String(pid);
  if (told.seatUnadopted?.[kind] === id) return;
  const text = `The ${kind} session on this machine was opened in a terminal by an older release, so it has no seat and could be opened a second time on another machine. Please close it: a new one opens by itself.`;
  const failed = door.report({ topic: "dispatch", text, session: DISPATCH_SESSION });
  if (failed !== null) return say(`seats: filing the report failed: ${failed}`);
  door.update((st) => void (st.seatUnadopted = { ...st.seatUnadopted, [kind]: id }));
  say(`seats: ${kind} has no launch of its own, so no seat: reported`);
}

/** S brought level with its seat, ROW: seated while nobody is, or closed when it was replaced. */
function level(s: Sitting, row: SeatRow | undefined, act: Act, say: Say) {
  const { home, project, me, opts } = act;
  if (row && replaced(s, row, act)) return close(s, row, act, say);
  if (on(row) !== null) return;
  if (s.launch === null) return tellUnseated(s, act, say);
  const r = home.takeSeat({ project, role: s.kind, launch: s.launch, machine: me, onlyEmpty: true }, opts);
  if ("unknown" in r) return say(`seats: ${s.kind} has none yet: ${r.unknown}`);
  say(
    r.taken === true
      ? `seats: ${s.kind} sits here (number ${r.number})`
      : `seats: ${s.kind} has none yet: ${r.why}`,
  );
}

/** Says, where this machine has KIND's seat, whether its session can't work here now; only a change is written. */
function giveWay(kind: SessionSeat, row: SeatRow | undefined, why: string | null, act: Act, say: Say) {
  const { home, project, me, opts } = act;
  if (!row?.launch || on(row) !== me || row.yieldWhy === why) return;
  const r = home.yieldSeat({ project, role: kind, launch: row.launch, why }, opts);
  if ("unknown" in r) return say(`seats: ${kind} couldn't say how it stands: ${r.unknown}`);
  say(
    why ? `seats: ${kind} gives way to a machine that can run it: ${why}` : `seats: ${kind} can work again`,
  );
}

type Seated = { home: typeof homeModule; hub: HubCall | null; lead: LeadNow; seats: SeatsNow } & Omit<
  Able,
  "spent"
> & {
    spent: (kind: string, say: Say) => boolean;
  };

/** Each standing session here, and each seat of this machine's, brought level through DOOR. */
export function actOnSeats(
  facts: StepFacts,
  { home, hub, lead, seats, ...able }: Seated,
  told: DispatchState,
  door: StepDoor,
  say: Say,
) {
  const { rows } = seats;
  if (!home || !rows || !lead.target) return;
  const opts = { env: facts.env, log: say, ...(hub ? { hub } : {}) };
  const act = { home, project: lead.target.project, me: lead.me, opts, told, door };
  const can = { ...able, spent: (kind: string) => able.spent(kind, say) };
  for (const s of sittingHere(facts)) level(s, rows[s.kind], act, say);
  for (const kind of SESSION_SEATS)
    giveWay(kind, rows[kind], cantWork(kind, facts.g.facts.work, can), act, say);
}

/** Every machine's own sessions, each tick. Seats that weren't read give, take and close nothing. */
export const seatedStep: Step<Seated, void> = {
  name: "seats",
  runs: ({ dryRun, hubDown }) => !dryRun && !hubDown,
  fails: "said",
  step: (facts, given, say) => actOnSeats(facts, given, readState(facts.p.state), stepDoor(facts), say),
};
