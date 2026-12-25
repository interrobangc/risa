// The lead given up for a machine that can do its work (RISA-5481): one that can't open the project's standing
// sessions (its usage draining or limited, keeping them turned off, their login out) while one of them is down
// gives the lease up, once another machine works on the project with room on an account. Given, never left to
// lapse: the row goes before anyone may take it, so no two machines act as the lead. The giver then takes no free
// lease for OFFER_MS, whether or not it has room again, and takes it back if nobody wanted it; one a user moves
// back to it meanwhile it keeps. The hub judges by its own clock whether the lease may go (fleet's offerLead: held
// half an hour, a user's `risa lead take` included), so two machines that both can't never pass it each tick.
// With no other such machine known, the lead stays: its other work goes on. It stays too while the backlog or the
// coordinator is live here: those are left running when a lease moves, and the new lead would open a second.
import type { MachineRecord } from "../fleet/door.ts";
import { type Drain, drainLineFor, headroomAccount } from "../scheduling/door.ts";
import { COORDINATOR_KIND } from "../shared/dispatch-names.ts";
import { drainHeld, hubConfigured, isUp, keepAliveDecision, keepOff, keptKinds } from "./keep-alive.ts";
import { startHeld } from "./login-check.ts";
import type { Logins } from "./login-check.ts";
import { readState } from "./state.ts";
import type { StepFacts } from "./step.ts";

/** What the keep-alive opens by: this machine's usage, and its logins. */
export type Opens = { drain: Drain; logins: Logins | null | undefined };

/** How long a machine that gave the lease up leaves it free for another's tick. */
export const OFFER_MS = 5 * 60_000;

/** Whether a lease given up at OFFEREDAT is still left for another machine. Pure. */
export const offering = (offeredAt: number | undefined, now: number) =>
  typeof offeredAt === "number" && now >= offeredAt && now - offeredAt < OFFER_MS;

/**
 * Why this machine can't open a standing session of the project that is down now, or null: none is, it can, or
 * its backlog or coordinator is up here (isUp), so another lead would open a second one.
 */
export function cannotOpen(
  { p, g, env }: Pick<StepFacts, "p" | "g" | "env">,
  { drain, logins }: Opens,
): string | null {
  // The inbox session goes by its own lease.
  const kinds = keptKinds(env, { hub: hubConfigured(env) }).filter((k) => k !== "inbox");
  const { sessions, now, work } = g.facts;
  const keep = readState(p.state).keepAlive ?? {};
  if (["backlog", COORDINATOR_KIND].some((kind) => isUp(kind, { sessions, keep, now }))) return null;
  const down = keepAliveDecision({ kinds, sessions, keep, now, work }).filter((d) => d.action === "open");
  if (!down.length) return null;
  const why = keepOff(env) ?? drainHeld(drain);
  if (why) return why;
  for (const { kind } of down) {
    const held = startHeld(logins, kind);
    if (held) return held;
  }
  return null;
}

/** The machines of RECORDS but MACHINE that work on PROJECT. Pure. */
export const othersOn = (
  records: Record<string, MachineRecord>,
  { project, machine }: { project: string; machine: string },
) =>
  Object.values(records).filter(
    (r) => r.machine !== machine && r.projects.some((x) => x.project === project && x.ready),
  );

/**
 * Another machine working on PROJECT with an account a start could open on, or null. By scheduling's own rule
 * (headroomAccount) over every machine's record: an account is one login wherever it is used, so one full here is
 * full there too, though that machine hasn't read it. Pure.
 */
export function machineWithRoom(
  records: Record<string, MachineRecord>,
  {
    project,
    machine,
    now,
    line = drainLineFor(),
  }: { project: string; machine: string; now: number; line?: number },
): string | null {
  const room = (r: MachineRecord) => {
    // A record names its accounts without their folders, which the rule doesn't read.
    const accounts = r.accounts.map(({ name }) => ({ name, dir: "" }));
    const drains = Object.fromEntries(accounts.map((a) => [a.name, line]));
    return headroomAccount({ accounts, fleet: records, drains, now }) !== null;
  };
  return othersOn(records, { project, machine }).find(room)?.machine ?? null;
}
